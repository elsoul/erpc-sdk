"""What the peer sent on one connection, and what became of each stream.

Everything the client needs from `aioquic` is read through its public
API: the connection, its events, and the `QuicLoggerTrace` hooks, which are the one
place `aioquic` reports a received HANDSHAKE_DONE, a received CONNECTION_CLOSE, a
received ACK and a received STOP_SENDING frame at the moment the frame is read.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Final

from aioquic.asyncio.protocol import QuicConnectionProtocol
from aioquic.quic import events
from aioquic.quic.connection import NetworkAddress, QuicConnection
from aioquic.quic.logger import QuicLogger, QuicLoggerTrace
from cryptography import x509

from .._swqos_data import SwqosRegion
from ._errors import SendErrorKind, SwqosSendError, peer_text

# The packet type `aioquic` names the application-data packets in its trace.
_ONE_RTT: Final = "1RTT"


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
