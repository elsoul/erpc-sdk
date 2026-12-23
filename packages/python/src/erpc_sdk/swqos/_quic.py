"""The QUIC layer: the only module that imports `aioquic` and `cryptography`.

`Swqos.connect` imports it on first use, so `import erpc_sdk.swqos` works without the
`swqos` extra. Everything the client needs from `aioquic` is read through its public
API: the connection, its events, and the `QuicLoggerTrace` hooks, which are the one
place `aioquic` reports a received HANDSHAKE_DONE, a received CONNECTION_CLOSE, a
received ACK and a received STOP_SENDING frame at the moment the frame is read.
"""

from __future__ import annotations

import asyncio
import ssl
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Final

from aioquic.asyncio.protocol import QuicConnectionProtocol
from aioquic.quic import events
from aioquic.quic.configuration import QuicConfiguration
from aioquic.quic.connection import NetworkAddress, QuicConnection
from aioquic.quic.exceptions import QuicError
from aioquic.quic.logger import QuicLogger, QuicLoggerTrace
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
# The packet type `aioquic` names the application-data packets in its trace.
_ONE_RTT: Final = "1RTT"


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


@dataclass(frozen=True, slots=True)
class PeerClose:
    """A CONNECTION_CLOSE frame the peer sent."""

    error_code: int
    reason: str


def _consume(future: asyncio.Future[None]) -> None:
    # A receipt nobody awaited must not log "exception was never retrieved".
    if not future.cancelled():
        future.exception()


class StreamWatch:
    """What the connection learned about one transaction stream.

    `handed_off` resolves once the stream's last byte (its FIN) has left in a packet,
    `acknowledged` once the peer has acknowledged every byte and the FIN. Either
    fails with a `SwqosSendError` when the connection is lost or the peer stops the stream.
    """

    def __init__(self, stream_id: int, size: int) -> None:
        loop = asyncio.get_running_loop()
        self.stream_id = stream_id
        self.size = size
        self.handed_off: asyncio.Future[None] = loop.create_future()
        self.acknowledged: asyncio.Future[None] = loop.create_future()
        self.acked: list[tuple[int, int]] = []
        self.fin_acked = False
        self.handed_off.add_done_callback(_consume)
        self.acknowledged.add_done_callback(_consume)

    def add_acked(self, offset: int, length: int, fin: bool) -> None:
        self.fin_acked = self.fin_acked or fin
        merged: list[tuple[int, int]] = []
        for start, end in sorted([*self.acked, (offset, offset + length)]):
            if merged and start <= merged[-1][1]:
                merged[-1] = (merged[-1][0], max(merged[-1][1], end))
            else:
                merged.append((start, end))
        self.acked = merged

    @property
    def fully_acked(self) -> bool:
        return self.fin_acked and len(self.acked) == 1 and self.acked[0] == (0, self.size)

    def fail(self, error: Callable[[bool], SwqosSendError]) -> None:
        """Fails what is still pending; `error` is told whether the bytes were handed off."""
        if not self.handed_off.done():
            self.handed_off.set_exception(error(False))
        if not self.acknowledged.done():
            self.acknowledged.set_exception(error(True))


@dataclass(frozen=True, slots=True)
class _SentFrame:
    stream_id: int
    offset: int
    length: int
    fin: bool


def _nothing() -> None:
    return None


class WatchTrace(QuicLoggerTrace):
    """A qlog trace that keeps nothing and follows what the client needs.

    `aioquic` calls the `encode_*` hooks for frames it reads and for frames it writes;
    `receiving` is set by `WatchProtocol` around the reading of a datagram, so the hooks
    below act only on frames the peer sent.
    """

    def __init__(self, *, is_client: bool, odcid: bytes, region: SwqosRegion) -> None:
        super().__init__(is_client=is_client, odcid=odcid)
        self.region = region
        self.receiving = False
        self.handshake_done = False
        self.peer_close: PeerClose | None = None
        self.smoothed_rtt = 0.0
        self.received_type = ""
        self.in_flight: dict[int, list[_SentFrame]] = {}
        self.watches: dict[int, StreamWatch] = {}
        self.on_handshake_done: Callable[[], None] = _nothing
        self.on_peer_close: Callable[[PeerClose], None] = lambda _close: None

    # Streams

    def watch(self, stream_id: int, size: int) -> StreamWatch:
        watch = StreamWatch(stream_id, size)
        self.watches[stream_id] = watch
        return watch

    def forget(self, stream_id: int) -> None:
        self.watches.pop(stream_id, None)

    def fail_all(self, detail: str) -> None:
        """Fails every stream still pending: the connection is gone."""
        pending = list(self.watches.values())
        self.watches.clear()
        self.in_flight.clear()
        for watch in pending:
            watch.fail(
                lambda handed_off: SwqosSendError(
                    SendErrorKind.CONNECTION_LOST,
                    region=self.region,
                    handed_off=handed_off,
                    detail=peer_text(detail),
                )
            )

    # What the peer sent

    def encode_handshake_done_frame(self) -> dict[str, Any]:
        if self.receiving and not self.handshake_done:
            self.handshake_done = True
            self.on_handshake_done()
        return super().encode_handshake_done_frame()

    def encode_connection_close_frame(
        self, *, error_code: int, frame_type: int | None, reason_phrase: str
    ) -> dict[str, Any]:
        if self.receiving and self.peer_close is None:
            self.peer_close = PeerClose(error_code, reason_phrase)
            self.on_peer_close(self.peer_close)
        return super().encode_connection_close_frame(
            error_code=error_code, frame_type=frame_type, reason_phrase=reason_phrase
        )

    def encode_ack_frame(self, *, ranges: Any, delay: float) -> dict[str, Any]:
        acked = list(ranges)
        if self.receiving and self.received_type == _ONE_RTT:
            self.acknowledge(acked)
        return super().encode_ack_frame(ranges=acked, delay=delay)

    def encode_stop_sending_frame(self, *, error_code: int, stream_id: int) -> dict[str, Any]:
        # `aioquic` fires `StopSendingReceived` only before the application ended the
        # stream, and a transaction is written with its FIN in one call, so the frame
        # is read here.
        if self.receiving:
            watch = self.watches.pop(stream_id, None)
            if watch is not None:
                watch.fail(
                    lambda _handed_off: SwqosSendError(
                        SendErrorKind.STREAM_STOPPED, region=self.region, code=error_code
                    )
                )
        return super().encode_stop_sending_frame(error_code=error_code, stream_id=stream_id)

    def acknowledge(self, ranges: list[range]) -> None:
        for number in [number for number in self.in_flight if any(number in r for r in ranges)]:
            for frame in self.in_flight.pop(number):
                watch = self.watches.get(frame.stream_id)
                if watch is None:
                    continue
                watch.add_acked(frame.offset, frame.length, frame.fin)
                if watch.fully_acked:
                    del self.watches[frame.stream_id]
                    if not watch.acknowledged.done():
                        watch.acknowledged.set_result(None)

    # qlog events

    def log_event(self, *, name: str, data: dict[str, Any]) -> None:
        match name:
            case "quic:packet_received":
                self.received_type = data.get("header", {}).get("packet_type", "")
            case "quic:packet_sent":
                self.record_packet_sent(data)
            case "quic:packet_lost":
                header = data.get("header", {})
                if header.get("packet_type") == _ONE_RTT:
                    # What was lost is sent again in a new packet, which is tracked there.
                    self.in_flight.pop(header.get("packet_number", -1), None)
            case "quic:recovery_metrics_updated":
                smoothed = data.get("smoothed_rtt")
                if isinstance(smoothed, (int, float)):
                    self.smoothed_rtt = smoothed / 1000

    def record_packet_sent(self, data: dict[str, Any]) -> None:
        header = data.get("header", {})
        if header.get("packet_type") != _ONE_RTT:
            return
        frames: list[_SentFrame] = []
        for frame in data.get("frames", ()):
            if frame.get("frame_type") != "stream":
                continue
            stream_id = frame["stream_id"]
            watch = self.watches.get(stream_id)
            if watch is None:
                continue
            fin = bool(frame.get("fin", False))
            frames.append(_SentFrame(stream_id, frame["offset"], frame["raw"]["length"], fin))
            if fin and not watch.handed_off.done():
                watch.handed_off.set_result(None)
        if frames:
            self.in_flight[header["packet_number"]] = frames


class WatchLogger(QuicLogger):
    """Hands the connection a `WatchTrace` and keeps no events."""

    def __init__(self, region: SwqosRegion) -> None:
        super().__init__()
        self.region = region
        self.trace: WatchTrace | None = None

    def start_trace(self, is_client: bool, odcid: bytes) -> QuicLoggerTrace:
        self.trace = WatchTrace(is_client=is_client, odcid=odcid, region=self.region)
        return self.trace

    def end_trace(self, trace: QuicLoggerTrace) -> None:
        return None


class WatchProtocol(QuicConnectionProtocol):
    """Drives one connection and tells its trace which frames the peer sent."""

    def __init__(self, quic: QuicConnection, trace: WatchTrace) -> None:
        super().__init__(quic)
        self.trace = trace
        self.terminated: events.ConnectionTerminated | None = None
        self.peer_certificates: list[x509.Certificate] = []
        self.released = asyncio.Event()
        self.on_terminated: Callable[[events.ConnectionTerminated], None] = lambda _event: None

    def datagram_received(self, data: bytes | str, addr: NetworkAddress) -> None:
        self.trace.receiving = True
        try:
            super().datagram_received(data, addr)
        finally:
            self.trace.receiving = False

    def transmit(self) -> None:
        # Writing a datagram logs frames too; none of them is the peer's.
        resume = self.trace.receiving
        self.trace.receiving = False
        try:
            super().transmit()
        finally:
            self.trace.receiving = resume

    def connection_lost(self, exc: Exception | None) -> None:
        self.released.set()
        super().connection_lost(exc)

    def quic_event_received(self, event: events.QuicEvent) -> None:
        if isinstance(event, events.HandshakeCompleted):
            self.peer_certificates = list(event.peer_certificates)
        elif isinstance(event, events.ConnectionTerminated) and self.terminated is None:
            self.terminated = event
            self.on_terminated(event)
        super().quic_event_received(event)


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
