"""A local stand-in for an SWQoS Premium QUIC entry, on `aioquic`.

It listens on a loopback UDP port, speaks the entry's ALPN, requires a client certificate,
and answers an unregistered key the way the real entries do: a TLS handshake_failure close
(code 0x128) with the reason `unexpected error: Pubkey is not present in whitelist`, sent
before HANDSHAKE_DONE. It records every connection and the bytes of every stream it
receives.

`aioquic` has no public way to ask a client for a certificate and to refuse it from inside
the handshake, so this module uses two of its private hooks, on the connections of the
entry it starts and nowhere else: `tls.Context._request_client_certificate` (marked "For
test purposes only" upstream) and `tls.Context._server_handle_certificate`. A third,
`QuicConnection._local_max_streams_uni`, sets how many unidirectional streams the entry
allows. Each is set on the connection object the entry created, so it ends with the
connection and no other test or entry sees it.
"""

from __future__ import annotations

import asyncio
import os
import socket
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from aioquic import tls
from aioquic.asyncio.protocol import QuicConnectionProtocol
from aioquic.asyncio.server import QuicServer
from aioquic.quic import events
from aioquic.quic.configuration import QuicConfiguration
from aioquic.quic.connection import NetworkAddress, QuicConnection
from aioquic.quic.logger import QuicLogger, QuicLoggerTrace
from cryptography import x509
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from erpc_sdk.swqos import (
    ALPN,
    SwqosIdentity,
    certificate_public_key,
    client_certificate_der,
)

NOT_ALLOWLISTED_REASON = "unexpected error: Pubkey is not present in whitelist"
_HANDSHAKE_FAILURE = 40


def random_identity() -> SwqosIdentity:
    """A fresh identity; its seed exists only in memory."""
    return SwqosIdentity.from_seed(os.urandom(32))


@dataclass(frozen=True)
class EntryOptions:
    """How the stand-in behaves."""

    allowlist: frozenset[bytes] | None = None
    """Public keys accepted; `None` accepts every key."""
    alpn: str = ALPN
    """The application protocol the entry speaks."""
    max_uni_streams: int = 256
    """Unidirectional streams the client may open at once."""
    delay: float = 0.0
    """Seconds every datagram is held before the entry reads it."""
    reject_reason: str | None = None
    """Refuse every client certificate with this reason."""
    reject_alert: int = _HANDSHAKE_FAILURE
    """The TLS alert number of that refusal; the QUIC close code is `0x100 + alert`."""
    certificate_key: bytes | None = None
    """Present a certificate for this public key while signing the handshake with the
    entry's own key."""
    stop_streams_with: int | None = None
    """Answer every stream with STOP_SENDING and this error code once its first bytes arrive.
    A stream whose bytes and FIN all arrive together is complete, and a complete stream
    cannot be stopped: send more than one datagram's worth, or set `stream_window`."""
    stream_window: int = 4096
    """Bytes a client may send on one stream before the entry raises the limit."""


@dataclass
class _Record:
    certificate_checks: int = 0
    connections: int = 0
    closed: int = 0
    streams: list[bytes] = field(default_factory=list)
    pings: list[float] = field(default_factory=list)
    dropped: int = 0


class _EntryTrace(QuicLoggerTrace):
    """Notes the PING frames the entry reads (it never keeps qlog events)."""

    def __init__(self, *, is_client: bool, odcid: bytes) -> None:
        super().__init__(is_client=is_client, odcid=odcid)
        self.receiving = False
        self.on_ping: Callable[[], None] = lambda: None

    def encode_ping_frame(self) -> dict[str, Any]:
        if self.receiving:
            self.on_ping()
        return super().encode_ping_frame()

    def log_event(self, *, name: str, data: dict[str, Any]) -> None:
        return None


class _EntryLogger(QuicLogger):
    def __init__(self) -> None:
        super().__init__()
        self.latest: _EntryTrace | None = None

    def start_trace(self, is_client: bool, odcid: bytes) -> QuicLoggerTrace:
        self.latest = _EntryTrace(is_client=is_client, odcid=odcid)
        return self.latest

    def end_trace(self, trace: QuicLoggerTrace) -> None:
        return None


class _Connection(QuicConnectionProtocol):
    def __init__(self, quic: QuicConnection, entry: FakeEntry, trace: _EntryTrace) -> None:
        super().__init__(quic)
        self.entry = entry
        self.trace = trace
        self.buffers: dict[int, bytearray] = {}
        self.stopped: set[int] = set()
        trace.on_ping = entry._note_ping
        original_initialize: Callable[[bytes], None] = quic._initialize

        def initialize(peer_cid: bytes) -> None:
            limit = quic._local_max_streams_uni
            limit.value = limit.sent = entry.options.max_uni_streams
            original_initialize(peer_cid)
            quic.tls._request_client_certificate = True
            original_certificate = quic.tls._server_handle_certificate

            def handle_certificate(input_buf: Any) -> None:
                original_certificate(input_buf)
                self.entry._check_client_certificate(quic.tls._peer_certificate)

            quic.tls._server_handle_certificate = handle_certificate

        quic._initialize = initialize

    def datagram_received(self, data: bytes | str, addr: NetworkAddress) -> None:
        if self.entry.dropping:
            self.entry.record.dropped += 1
            self.entry._changed()
            return
        if self.entry.options.delay > 0:
            asyncio.get_running_loop().call_later(
                self.entry.options.delay, self._read, data, addr
            )
        else:
            self._read(data, addr)

    def _read(self, data: bytes | str, addr: NetworkAddress) -> None:
        self.trace.receiving = True
        try:
            super().datagram_received(data, addr)
        finally:
            self.trace.receiving = False

    def transmit(self) -> None:
        resume = self.trace.receiving
        self.trace.receiving = False
        try:
            super().transmit()
        finally:
            self.trace.receiving = resume

    def quic_event_received(self, event: events.QuicEvent) -> None:
        record = self.entry.record
        if isinstance(event, events.HandshakeCompleted):
            record.connections += 1
            self.entry._changed()
        elif isinstance(event, events.StreamDataReceived):
            buffer = self.buffers.setdefault(event.stream_id, bytearray())
            buffer += event.data
            if event.end_stream:
                record.streams.append(bytes(buffer))
                self.entry._changed()
            code = self.entry.options.stop_streams_with
            if code is not None and event.stream_id not in self.stopped:
                self.stopped.add(event.stream_id)
                # Called before the datagram is answered, so STOP_SENDING leaves ahead of the
                # ACK `aioquic` delays by its ack delay.
                self.quic_connection.stop_stream(event.stream_id, code)
        elif isinstance(event, events.ConnectionTerminated):
            record.closed += 1
            self.entry._changed()
        super().quic_event_received(event)


class FakeEntry:
    """A running stand-in entry; stop it with `stop`."""

    def __init__(self, options: EntryOptions) -> None:
        self.options = options
        self.record = _Record()
        self.dropping = False
        self.rejecting = False
        self.address = ""
        self.identity = random_identity()
        self._seed = b""
        self._connections: list[_Connection] = []
        self._waiters: list[asyncio.Future[None]] = []
        self._transport: asyncio.DatagramTransport | None = None
        self._server: QuicServer | None = None
        self._logger = _EntryLogger()

    @classmethod
    async def start(cls, options: EntryOptions | None = None) -> FakeEntry:
        """Starts an entry on a loopback port of the running event loop."""
        entry = cls(options or EntryOptions())
        await entry._listen()
        return entry

    async def _listen(self) -> None:
        seed = os.urandom(32)
        self.identity = SwqosIdentity.from_seed(seed)
        presented = self.options.certificate_key or self.identity.public_key_bytes
        configuration = QuicConfiguration(
            is_client=False,
            alpn_protocols=[self.options.alpn],
            idle_timeout=30.0,
            max_data=645_120,
            max_stream_data=self.options.stream_window,
            quic_logger=self._logger,
        )
        configuration.certificate = x509.load_der_x509_certificate(
            client_certificate_der(presented)
        )
        configuration.private_key = Ed25519PrivateKey.from_private_bytes(seed)
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.bind(("127.0.0.1", 0))
        sock.setblocking(False)
        self.address = f"127.0.0.1:{sock.getsockname()[1]}"
        loop = asyncio.get_running_loop()
        self._transport, self._server = await loop.create_datagram_endpoint(
            lambda: QuicServer(configuration=configuration, create_protocol=self._create),
            sock=sock,
        )

    def _create(self, quic: QuicConnection, stream_handler: Any = None) -> _Connection:
        trace = self._logger.latest
        assert trace is not None
        connection = _Connection(quic, self, trace)
        self._connections.append(connection)
        return connection

    # What the entry did

    @property
    def server_identity(self) -> str:
        """The key the entry's certificate carries, in base58."""
        return self.identity.public_key

    @property
    def streams(self) -> list[bytes]:
        """Bytes of every complete stream received, in arrival order."""
        return list(self.record.streams)

    @property
    def connections(self) -> int:
        """Connections whose handshake the entry completed."""
        return self.record.connections

    @property
    def closed(self) -> int:
        """Connections that have ended, whoever ended them."""
        return self.record.closed

    @property
    def client_certificate_checks(self) -> int:
        return self.record.certificate_checks

    @property
    def datagrams_dropped(self) -> int:
        """Datagrams discarded while `drop_incoming_datagrams` was in effect."""
        return self.record.dropped

    @property
    def pings(self) -> list[float]:
        """`time.monotonic()` of every PING frame the entry read."""
        return list(self.record.pings)

    async def wait_until(
        self, condition: Callable[[FakeEntry], bool], timeout: float = 5.0
    ) -> bool:
        """Waits until `condition` holds, for at most `timeout` seconds."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        while not condition(self):
            remaining = deadline - loop.time()
            if remaining <= 0:
                return False
            waiter: asyncio.Future[None] = loop.create_future()
            self._waiters.append(waiter)
            try:
                await asyncio.wait_for(waiter, remaining)
            except TimeoutError:
                return condition(self)
        return True

    # What the test can make it do

    def drop_incoming_datagrams(self) -> None:
        """Discards every datagram that reaches the entry from now on, so nothing sent after
        this call is acknowledged."""
        self.dropping = True

    def resume_incoming_datagrams(self) -> None:
        """Undoes `drop_incoming_datagrams`; what was dropped stays lost."""
        self.dropping = False

    def reject_every_identity(self) -> None:
        """Refuses every client certificate from now on as not on the allowlist, the way the
        real entries answer a key they do not know."""
        self.rejecting = True

    def stop_rejecting_identities(self) -> None:
        """Undoes `reject_every_identity`; connections already refused stay refused."""
        self.rejecting = False

    def close_all_connections(
        self, code: int = 7, reason: str = "entry closed the connection"
    ) -> None:
        """Closes every open connection from the entry's side."""
        for connection in self._connections:
            connection.quic_connection.close(error_code=code, reason_phrase=reason)
            connection.transmit()

    async def stop(self) -> None:
        if self._server is not None:
            self._server.close()
            self._server = None
        await asyncio.sleep(0)

    # Hooks

    def _changed(self) -> None:
        waiters, self._waiters = self._waiters, []
        for waiter in waiters:
            if not waiter.done():
                waiter.set_result(None)

    def _note_ping(self) -> None:
        self.record.pings.append(time.monotonic())
        self._changed()

    def _check_client_certificate(self, certificate: x509.Certificate | None) -> None:
        """Refuses the client from inside the TLS handshake, as the real entries do."""
        self.record.certificate_checks += 1
        self._changed()
        options = self.options
        if self.rejecting:
            raise _alert(_HANDSHAKE_FAILURE)(NOT_ALLOWLISTED_REASON)
        if options.reject_reason is not None:
            raise _alert(options.reject_alert)(options.reject_reason)
        key = (
            None
            if certificate is None
            else certificate_public_key(certificate.public_bytes(serialization.Encoding.DER))
        )
        if key is None or (options.allowlist is not None and key not in options.allowlist):
            raise _alert(_HANDSHAKE_FAILURE)(NOT_ALLOWLISTED_REASON)


def _alert(number: int) -> type[tls.Alert]:
    """A TLS alert `aioquic` turns into the QUIC close code `0x100 + number`."""
    return type("EntryAlert", (tls.Alert,), {"description": number})
