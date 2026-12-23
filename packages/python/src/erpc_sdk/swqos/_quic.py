"""The QUIC layer: only this module and `_quic_watch` import `aioquic` and `cryptography`.

`Swqos.connect` imports it on first use, so `import erpc_sdk.swqos` works without the
`swqos` extra.
"""

from __future__ import annotations

import asyncio
import ssl
from dataclasses import dataclass
from typing import Final

from aioquic.quic import events
from aioquic.quic.configuration import QuicConfiguration
from aioquic.quic.connection import QuicConnection
from aioquic.quic.exceptions import QuicError
from cryptography import x509
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from .._swqos_data import ALPN, ENTRY_MAX_IDLE_TIMEOUT_MS, SERVER_NAME, SwqosRegion
from ..bridge._wire import _base58_encode
from ._cert import certificate_public_key, client_certificate_der
from ._errors import (
    ConfigErrorKind,
    ConnectErrorKind,
    SendErrorKind,
    SwqosConfigError,
    SwqosConnectError,
    SwqosSendError,
    peer_text,
)
from ._identity import SwqosIdentity
from ._quic_watch import PeerClose, StreamWatch, WatchLogger, WatchProtocol

KEEP_ALIVE_INTERVAL: Final = 1.0
"""Seconds between keep-alive pings (the Agave QUIC client value); `aioquic` has no keep-alive."""

IDLE_TIMEOUT: Final = ENTRY_MAX_IDLE_TIMEOUT_MS / 1000
"""Seconds of silence before a connection closes (the Agave QUIC client value)."""

MAX_DATAGRAM_SIZE: Final = 1452
"""One 1232-byte transaction plus QUIC overhead fits one datagram of this size."""

# QUIC error code for the TLS `no_application_protocol` alert (`0x100 + 120`).
_NO_APPLICATION_PROTOCOL: Final = 0x100 + 120
# QUIC error codes that carry a TLS alert (`0x100 + alert`).
_TLS_ALERTS: Final = range(0x100, 0x200)
# What `aioquic` reports, without a received close frame, when its own timers end a connection.
_LOCAL_TIMEOUT_REASONS: Final = frozenset({"Idle timeout", "Handshake timeout"})


@dataclass(frozen=True, slots=True, repr=False)
class ClientTls:
    """The client certificate and key every region's connection presents."""

    certificate: x509.Certificate
    handshake_signer: Ed25519PrivateKey

    def __repr__(self) -> str:
        return "ClientTls(...)"


def client_tls(identity: SwqosIdentity) -> ClientTls:
    """The certificate (Agave's layout, an invalid X.509 signature) and key for `identity`."""
    try:
        certificate = x509.load_der_x509_certificate(
            client_certificate_der(identity.public_key_bytes)
        )
        private_key = Ed25519PrivateKey.from_private_bytes(identity._seed_bytes())
    except (ValueError, TypeError) as error:
        # The type alone: a message could quote the key bytes.
        failure = type(error).__name__
    else:
        return ClientTls(certificate=certificate, handshake_signer=private_key)
    # Raised outside the `except` block, so the library's error is not kept as its context.
    raise SwqosConfigError(ConfigErrorKind.TRANSPORT, detail=failure)


class QuicLink:
    """One open connection to one entry."""

    def __init__(
        self,
        *,
        region: SwqosRegion,
        address: str,
        transport: asyncio.DatagramTransport,
        protocol: WatchProtocol,
    ) -> None:
        self.region = region
        self.address = address
        self.handshake = 0.0
        self.rtt = 0.0
        self.server_identity: str | None = None
        self._transport = transport
        self._protocol = protocol
        self._trace = protocol.trace
        self._settled = asyncio.Event()
        self._closed = False
        self._keep_alive_task: asyncio.Task[None] | None = None
        self._trace.on_handshake_done = self._handshake_done
        self._trace.on_peer_close = self._peer_closed
        protocol.on_terminated = self._terminated

    @property
    def is_open(self) -> bool:
        return (
            not self._closed
            and self._trace.peer_close is None
            and not self._protocol.quic_connection.is_closing()
        )

    # Connecting

    async def settle(self, timeout: float, identity: str, started: float) -> None:
        """Waits until the entry confirms the handshake, or refuses or loses the connection."""
        try:
            async with asyncio.timeout(timeout):
                await self._settled.wait()
        except TimeoutError:
            raise SwqosConnectError(
                ConnectErrorKind.TIMEOUT, region=self.region, after=timeout
            ) from None
        # Accepted means the entry sent HANDSHAKE_DONE before closing: a close frame that
        # came first, or in the same datagram, refuses the connection.
        close = self._trace.peer_close
        if close is not None:
            raise self._classify(close.error_code, close.reason, False, identity, timeout)
        ended = self._protocol.terminated
        if ended is not None:
            raise self._classify(ended.error_code, ended.reason_phrase, True, identity, timeout)
        self.handshake = asyncio.get_running_loop().time() - started
        self.rtt = self._trace.smoothed_rtt
        self.server_identity = self._server_identity()
        self._keep_alive_task = asyncio.create_task(self._keep_alive())

    def _classify(
        self, code: int, reason: str, raised_here: bool, identity: str, timeout: float
    ) -> SwqosConnectError:
        """Sorts a close into a typed error: the application-protocol alert, a TLS failure
        raised by this client, an allowlist reason, then everything else with its code."""
        region = self.region
        if raised_here and reason in _LOCAL_TIMEOUT_REASONS:
            return SwqosConnectError(ConnectErrorKind.TIMEOUT, region=region, after=timeout)
        if code == _NO_APPLICATION_PROTOCOL:
            return SwqosConnectError(ConnectErrorKind.ALPN_MISMATCH, region=region)
        lowered = reason.lower()
        if raised_here and code in _TLS_ALERTS:
            # `aioquic` raises the alert without text when a signature does not verify.
            return SwqosConnectError(
                ConnectErrorKind.SERVER_AUTHENTICATION_FAILED,
                region=region,
                reason=reason or f"TLS alert {code - 0x100}",
            )
        if "whitelist" in lowered or "allowlist" in lowered:
            return SwqosConnectError(
                ConnectErrorKind.NOT_ALLOWLISTED, region=region, identity=identity, reason=reason
            )
        return SwqosConnectError(
            ConnectErrorKind.REJECTED, region=region, code=code, reason=reason
        )

    def _server_identity(self) -> str | None:
        certificates = self._protocol.peer_certificates
        if not certificates:
            return None
        key = certificate_public_key(certificates[0].public_bytes(serialization.Encoding.DER))
        return None if key is None else _base58_encode(key)

    # Sending

    async def hand_off(self, transaction: bytes, timeout: float) -> StreamWatch:
        """Writes `transaction` to one new stream and waits until its last byte has left.

        A stream the entry has no room for stays queued inside `aioquic`, so a send that
        cannot be handed off within `timeout` resets its stream instead of leaving the bytes
        to go out later.
        """
        if not self.is_open:
            raise SwqosSendError(
                SendErrorKind.CONNECTION_LOST,
                region=self.region,
                handed_off=False,
                detail="the connection is closed",
            )
        quic = self._protocol.quic_connection
        stream_id = quic.get_next_available_stream_id(is_unidirectional=True)
        watch = self._trace.watch(stream_id, len(transaction))
        quic.send_stream_data(stream_id, transaction, end_stream=True)
        self._protocol.transmit()
        try:
            async with asyncio.timeout(timeout):
                await watch.handed_off
        except TimeoutError:
            self._withdraw(watch)
            raise SwqosSendError(
                SendErrorKind.TIMEOUT, region=self.region, after=timeout
            ) from None
        except BaseException:
            self._withdraw(watch)
            raise
        return watch

    def _withdraw(self, watch: StreamWatch) -> None:
        self._trace.forget(watch.stream_id)
        if watch.fully_acked or not self.is_open:
            return
        try:
            self._protocol.quic_connection.reset_stream(watch.stream_id, 0)
            self._protocol.transmit()
        except QuicError:
            pass

    # Keeping and ending the connection

    async def _keep_alive(self) -> None:
        quic = self._protocol.quic_connection
        uid = 0
        while True:
            await asyncio.sleep(KEEP_ALIVE_INTERVAL)
            if quic.is_closing():
                return
            uid += 1
            quic.send_ping(uid)
            self._protocol.transmit()

    def _handshake_done(self) -> None:
        self._settled.set()

    def _peer_closed(self, close: PeerClose) -> None:
        self._settled.set()
        self._trace.fail_all(f"closed by the entry (code {close.error_code:#x}): {close.reason}")

    def _terminated(self, event: events.ConnectionTerminated) -> None:
        self._settled.set()
        self._trace.fail_all(f"closed (code {event.error_code:#x}): {event.reason_phrase}")
        self._stop()

    def _stop(self) -> None:
        if self._keep_alive_task is not None:
            self._keep_alive_task.cancel()
            self._keep_alive_task = None
        self._transport.close()

    def close(self, reason: str = "closed by client") -> None:
        """Closes the connection and fails what was still waiting for an acknowledgement."""
        if self._closed:
            return
        self._closed = True
        self._trace.fail_all(reason)
        self._protocol.close(reason_phrase=reason)
        self._stop()

    async def wait_closed(self, limit: float = 0.5) -> None:
        """Waits briefly for the close to be written out and the socket released."""
        try:
            async with asyncio.timeout(limit):
                await self._protocol.released.wait()
        except TimeoutError:
            pass


async def open_link(
    *,
    region: SwqosRegion,
    host: str,
    port: int,
    tls: ClientTls,
    identity: str,
    connect_timeout: float,
) -> QuicLink:
    """Connects to one entry and returns once it has confirmed the handshake."""
    loop = asyncio.get_running_loop()
    logger = WatchLogger(region)
    configuration = QuicConfiguration(
        is_client=True,
        alpn_protocols=[ALPN],
        server_name=SERVER_NAME,
        # The entry's certificate is self-signed and carries a key the provider does not
        # keep stable, so there is no chain or name to check and no key to compare with.
        # `aioquic` still verifies the TLS 1.3 CertificateVerify signature whatever
        # `verify_mode` says (`tls.py`, `_client_handle_certificate_verify` runs
        # `_check_certificate_verify_signature` before it looks at the mode), so a peer
        # that does not hold the private key of the certificate it presents is refused
        # with TLS alert 0x133. That is the check `SelfSignedServer` keeps in the Rust client.
        verify_mode=ssl.CERT_NONE,
        idle_timeout=IDLE_TIMEOUT,
        max_datagram_size=MAX_DATAGRAM_SIZE,
        quic_logger=logger,
    )
    configuration.certificate = tls.certificate
    configuration.private_key = tls.handshake_signer
    quic = QuicConnection(configuration=configuration)
    trace = logger.trace
    if trace is None:  # pragma: no cover - `aioquic` starts the trace in the constructor
        raise SwqosConfigError(ConfigErrorKind.TRANSPORT, detail="no connection trace")
    bind = ("::", 0) if ":" in host else ("0.0.0.0", 0)
    try:
        transport, protocol = await loop.create_datagram_endpoint(
            lambda: WatchProtocol(quic, trace), local_addr=bind
        )
    except OSError as error:
        raise SwqosConnectError(
            ConnectErrorKind.UNREACHABLE, region=region, detail=peer_text(str(error))
        ) from None
    link = QuicLink(
        region=region, address=_join(host, port), transport=transport, protocol=protocol
    )
    started = loop.time()
    try:
        protocol.connect((host, port))
        await link.settle(connect_timeout, identity, started)
    except BaseException:
        link.close("connect failed")
        raise
    return link


def _join(host: str, port: int) -> str:
    return f"[{host}]:{port}" if ":" in host else f"{host}:{port}"
