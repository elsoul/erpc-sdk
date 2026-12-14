"""Connections and sends.

The QUIC layer (`_quic`) is imported by `Swqos.connect`, not by this module, so importing
`erpc_sdk.swqos` needs no extra.
"""

from __future__ import annotations

import asyncio
import importlib
import ipaddress
import math
import os
import time
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from types import ModuleType, TracebackType
from typing import TYPE_CHECKING, Self

from .._swqos_data import DEFAULT_QUIC_ADDRESSES, SwqosProvider, SwqosRegion
from . import _budget
from ._check import CheckedTransaction, check_transaction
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

if TYPE_CHECKING:
    from ._quic import ClientTls, QuicLink, StreamWatch

DEFAULT_CONNECT_TIMEOUT = 5.0
DEFAULT_SEND_TIMEOUT = 2.0
REOPEN_FAILURE_MEMORY = 1.0
"""Seconds a failed re-open of a region is remembered: re-opens in that time skip the region
and keep its error instead of spending the connection budget on it again."""


class SwqosWarningKind(StrEnum):
    REGION_UNAVAILABLE = "region_unavailable"


@dataclass(frozen=True, slots=True)
class SwqosWarning:
    """Something worth knowing that did not stop the connection."""

    kind: SwqosWarningKind
    """What happened: a `nearest` candidate that could not be connected."""
    region: SwqosRegion
    """Region."""
    reason: str
    """Why (entry-supplied text, escaped and bounded)."""


@dataclass(frozen=True, slots=True)
class ConnectionInfo:
    """A connection's details."""

    region: SwqosRegion
    """Region."""
    address: str
    """Entry address, `host:port`."""
    handshake: float
    """Seconds from the first packet until the entry confirmed the handshake."""
    rtt: float
    """Round-trip estimate in seconds when the handshake completed."""
    server_identity: str | None
    """The public key of the certificate the entry presented, in base58, when readable.
    Reported for diagnostics only: the SDK does not compare it with any expected key,
    because the provider does not keep it stable."""
    open: bool
    """Whether the connection is still open."""


class SendReceipt:
    """What `Swqos.send` handed to QUIC."""

    __slots__ = ("_handed_off_at", "_region", "_transaction", "_watch")

    def __init__(
        self,
        transaction: CheckedTransaction,
        region: SwqosRegion,
        handed_off_at: datetime,
        watch: StreamWatch,
    ) -> None:
        self._transaction = transaction
        self._region = region
        self._handed_off_at = handed_off_at
        self._watch = watch

    @property
    def signature(self) -> str:
        """The first signature (the transaction id) in base58."""
        return self._transaction.signature

    @property
    def region(self) -> SwqosRegion:
        """The region the stream was written to."""
        return self._region

    @property
    def size(self) -> int:
        """Bytes written."""
        return self._transaction.size

    @property
    def handed_off_at(self) -> datetime:
        """When the bytes were handed to QUIC (UTC)."""
        return self._handed_off_at

    @property
    def transaction(self) -> CheckedTransaction:
        """What the pre-send check read."""
        return self._transaction

    async def acknowledged(self) -> None:
        """Waits until the QUIC stack of whoever answered the connection has acknowledged
        every byte.

        It does not show that the provider's entry received or forwarded the transaction,
        or that the transaction landed. This costs about one round trip plus the peer's
        ACK delay. Raises `SwqosSendError` when the connection is lost or the entry stops
        the stream first; wrap it in `asyncio.timeout` to bound the wait.
        """
        await asyncio.shield(self._watch.acknowledged)

    def __repr__(self) -> str:
        return (
            f"SendReceipt(signature={self.signature!r}, region={self._region!r}, "
            f"size={self.size}, handed_off_at={self._handed_off_at.isoformat()})"
        )


@dataclass(frozen=True, slots=True)
class _Target:
    region: SwqosRegion
    host: str
    port: int


class _Slot:
    """One region in send order: where it connects, its connection, and how its last re-open
    failed."""

    __slots__ = ("link", "reopen_failure", "target")

    def __init__(self, target: _Target, link: QuicLink | None) -> None:
        self.target = target
        self.link = link
        self.reopen_failure: tuple[float, SwqosConnectError] | None = None


class Swqos:
    """Connections to SWQoS Premium entries that send signed Solana transactions.

    Each region holds one QUIC connection, kept alive with a 1-second keep-alive and a
    30-second idle timeout. A transaction is one unidirectional stream; `send` returns once
    the bytes are handed to QUIC and never resends on its own, to the same region or
    another. Closed connections are re-opened by `send` (see `Swqos.send`). Open one with
    `Swqos.connect`, and `close` it or use `async with`.

    The SDK accepts signed transactions with or without a tip instruction. Without a tip,
    the transaction is still sent to the leader's TPU over the staked SWQoS connection. If
    it carries a tip that meets the conditions in the SWQoS Premium guide and the slot's
    leader runs a block engine that SWQoS Premium is connected to, the transaction is also
    sent to that block engine. In other slots, the tip adds no delivery path.
    """

    __slots__ = (
        "_clock",
        "_closed",
        "_connect_timeout",
        "_identity",
        "_provider",
        "_quic",
        "_reopen_failure",
        "_reopen_lock",
        "_reopens_finished",
        "_send_timeout",
        "_slots",
        "_tls",
        "_warnings",
    )

    _clock: Callable[[], float]
    _closed: bool
    _connect_timeout: float
    _identity: SwqosIdentity
    _provider: SwqosProvider
    _quic: ModuleType
    _reopen_failure: SwqosConnectError | None
    _reopen_lock: asyncio.Lock
    _reopens_finished: int
    _send_timeout: float
    _slots: list[_Slot]
    _tls: ClientTls
    _warnings: list[SwqosWarning]

    def __init__(self, *args: object, **kwargs: object) -> None:
        raise TypeError("open connections with `await Swqos.connect(...)`")

    @classmethod
    async def connect(
        cls,
        *,
        identity: SwqosIdentity | None = None,
        identity_env: str | None = None,
        identity_file: str | os.PathLike[str] | None = None,
        regions: Iterable[SwqosRegion] | None = None,
        nearest: int | None = None,
        endpoints: Mapping[SwqosRegion, str] | None = None,
        connect_timeout: float = DEFAULT_CONNECT_TIMEOUT,
        send_timeout: float = DEFAULT_SEND_TIMEOUT,
        provider: SwqosProvider = _budget.DEFAULT_PROVIDER,
    ) -> Self:
        """Opens the connections. Returns once every named region (or every kept `nearest`
        region) has confirmed the handshake.

        Pass exactly one of `identity`, `identity_env` (the name of an environment variable
        holding a Solana keypair JSON array) and `identity_file` (the path of one).

        `regions` are connected once each, and `send` uses the first live one in this order.
        `nearest` handshakes once with every candidate (`regions`, or every region when none
        are given) and keeps the `nearest` with the shortest handshake, fastest first; the
        others are closed. Each candidate uses one unit of the identity's connection budget.
        It measures the round trip from here to each entry, not how fast an entry reaches the
        current leader.

        `endpoints` overrides the `host:port` of a region (the default comes from the SDK
        data and can go stale when the provider moves an entry); the host is an IP address.
        `connect_timeout` is the seconds allowed for one handshake, until the entry confirms
        it or closes the connection. `send_timeout` is the seconds allowed for one send to
        hand its bytes to QUIC.

        An option that is wrong by itself or together with another (two identity sources, an
        unknown region or provider, a timeout that is not a positive number) raises
        `SwqosConfigError` of kind `invalid_option`, which names the option and never repeats
        its value.
        """
        prepared = _prepare(identity, identity_env, identity_file, connect_timeout, send_timeout)
        # Dropped before anything is raised, as in `SwqosIdentity.from_file`: these may hold a
        # key, a path or a variable name (`tests/test_swqos_identity_traceback.py`).
        del identity, identity_env, identity_file
        if isinstance(prepared, Exception):
            raise prepared
        quic, identity = prepared
        try:
            provider = SwqosProvider(provider)
        except (ValueError, TypeError):
            raise _invalid_option("provider", "is not a provider the SDK knows") from None
        if nearest is not None and (isinstance(nearest, bool) or not isinstance(nearest, int)):
            raise _invalid_option("nearest", "must be an integer")
        if endpoints is not None and not isinstance(endpoints, Mapping):
            raise _invalid_option("endpoints", "must map each region to a `host:port` address")
        try:
            candidates = [SwqosRegion(region) for region in regions] if regions is not None else []
        except (ValueError, TypeError):
            raise _invalid_option(
                "regions", "must be an iterable of regions the SDK knows"
            ) from None
        if not candidates and nearest is not None:
            candidates = list(SwqosRegion)
        if not candidates:
            raise SwqosConfigError(ConfigErrorKind.NO_REGIONS)
        for index, region in enumerate(candidates):
            if region in candidates[:index]:
                raise SwqosConfigError(ConfigErrorKind.DUPLICATE_REGION, region=region)
        if nearest is not None and (nearest < 1 or nearest > len(candidates)):
            raise SwqosConfigError(
                ConfigErrorKind.INVALID_NEAREST, requested=nearest, available=len(candidates)
            )
        tls = quic.client_tls(identity)
        targets = [_target(region, endpoints) for region in candidates]

        client = object.__new__(cls)
        client._clock = time.monotonic
        client._closed = False
        client._connect_timeout = connect_timeout
        client._identity = identity
        client._provider = provider
        client._quic = quic
        client._reopen_failure = None
        client._reopen_lock = asyncio.Lock()
        client._reopens_finished = 0
        client._send_timeout = send_timeout
        client._slots = []
        client._tls = tls
        client._warnings = []

        attempts = [asyncio.ensure_future(client._connect_one(target)) for target in targets]
        try:
            await asyncio.wait(attempts)
        except BaseException:
            for attempt in attempts:
                attempt.cancel()
            await asyncio.gather(*attempts, return_exceptions=True)
            for attempt in attempts:
                if not attempt.cancelled() and attempt.exception() is None:
                    attempt.result().close()
            raise
        live: list[tuple[_Target, QuicLink]] = []
        first_error: SwqosConnectError | None = None
        failure: BaseException | None = None
        for target, attempt in zip(targets, attempts, strict=True):
            error = attempt.exception()
            if error is None:
                live.append((target, attempt.result()))
            elif not isinstance(error, SwqosConnectError):
                failure = failure or error
            elif nearest is not None:
                client._warnings.append(
                    SwqosWarning(
                        SwqosWarningKind.REGION_UNAVAILABLE,
                        target.region,
                        peer_text(error.message_with_detail()),
                    )
                )
                first_error = first_error or error
            elif failure is None:
                failure = error
        if failure is not None:
            for _, link in live:
                link.close("connect failed")
            raise failure
        if nearest is not None:
            live.sort(key=lambda pair: pair[1].handshake)
            for _, link in live[nearest:]:
                link.close("not among the nearest")
            live = live[:nearest]
            if not live:
                raise first_error or SwqosConnectError(
                    ConnectErrorKind.TIMEOUT, region=candidates[0], after=connect_timeout
                )
        client._slots = [_Slot(target, link) for target, link in live]
        return client

    @property
    def provider(self) -> SwqosProvider:
        """The provider this client is connected to."""
        return self._provider

    @property
    def identity(self) -> str:
        """The identity public key in base58."""
        return self._identity.public_key

    @property
    def connections(self) -> tuple[ConnectionInfo, ...]:
        """The current connections, in send order."""
        return tuple(
            ConnectionInfo(
                region=link.region,
                address=link.address,
                handshake=link.handshake,
                rtt=link.rtt,
                server_identity=link.server_identity,
                open=link.is_open,
            )
            for slot in self._slots
            if (link := slot.link) is not None
        )

    @property
    def warnings(self) -> tuple[SwqosWarning, ...]:
        """Warnings recorded while connecting (for example a `nearest` candidate that could
        not be connected)."""
        return tuple(self._warnings)

    async def send(self, transaction: bytes | bytearray | memoryview) -> SendReceipt:
        """Checks `transaction` and writes it to one stream on the first open connection, in
        configured order.

        Closed connections are re-opened first, in that order and within the identity's
        connection budget, only when none is open. A send that waited for another send's
        re-open gets that re-open's error instead of re-opening again, and a region whose
        re-open failed, or was cut short because its send was cancelled, is not tried again
        for one second. A refusal by the connection budget is not remembered.

        Returns once the bytes are handed to QUIC; use `SendReceipt.acknowledged` to wait
        until whoever answered the connection has acknowledged them. A failed send is never
        retried automatically, to the same region or another. Raises `SwqosCheckError` before
        anything is written when the transaction fails the check, and `SwqosSendError` after
        `close`.
        """
        checked = check_transaction(transaction)
        data = bytes(transaction)
        link = await self._usable_link()
        watch = await link.hand_off(data, self._send_timeout)
        return SendReceipt(checked, link.region, datetime.now(UTC), watch)

    async def close(self) -> None:
        """Closes every connection and waits briefly for the close to be sent. Closing twice
        does nothing."""
        self._closed = True
        links = [slot.link for slot in self._slots if slot.link is not None]
        for slot in self._slots:
            slot.link = None
        for link in links:
            link.close()
        for link in links:
            await link.wait_closed()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        await self.close()

    async def _connect_one(self, target: _Target) -> QuicLink:
        # Counted before the attempt, as every connection spends the identity's budget.
        _budget.PROCESS_BUDGET.take(self._identity.public_key_bytes, provider=self._provider)
        link: QuicLink = await self._quic.open_link(
            region=target.region,
            host=target.host,
            port=target.port,
            tls=self._tls,
            identity=self._identity.public_key,
            connect_timeout=self._connect_timeout,
        )
        return link

    def _first_open(self) -> QuicLink | None:
        return next(
            (slot.link for slot in self._slots if slot.link is not None and slot.link.is_open),
            None,
        )

    def _refuse_when_closed(self) -> None:
        if self._closed:
            raise SwqosSendError(
                SendErrorKind.CONNECTION_LOST,
                region=self._slots[0].target.region,
                handed_off=False,
                detail="the client is closed",
            )

    async def _usable_link(self) -> QuicLink:
        """The first open connection in send order. Only when none is open are the closed ones
        re-opened. A send that waited while another re-open finished and failed raises its
        error without re-opening."""
        self._refuse_when_closed()
        seen = self._reopens_finished
        link = self._first_open()
        if link is not None:
            return link
        # Held while closed connections are re-opened, so concurrent sends do not each spend
        # the connection budget.
        async with self._reopen_lock:
            self._refuse_when_closed()
            link = self._first_open()
            if link is not None:
                return link
            if self._reopens_finished != seen and self._reopen_failure is not None:
                raise self._reopen_failure.with_traceback(None)
            try:
                link = await self._reopen_closed()
            except SwqosConnectError as error:
                self._record_reopen(error)
                raise
            self._record_reopen(None)
            return link

    def _record_reopen(self, error: SwqosConnectError | None) -> None:
        """Counts a finished re-open and keeps the error it raised, unless the connection
        budget refused it."""
        self._reopens_finished += 1
        refused = error is not None and error.kind is ConnectErrorKind.CONNECT_BUDGET_EXHAUSTED
        self._reopen_failure = None if refused else error

    async def _reopen_closed(self) -> QuicLink:
        """Re-opens the closed connections in send order, within the connection budget, until
        one opens. A region whose re-open failed within `REOPEN_FAILURE_MEMORY` is skipped and
        its error kept; a refusal by the connection budget is not kept, and a re-open
        cancelled before it finishes is kept as `reopen_cancelled`."""
        first_error: SwqosConnectError | None = None
        for slot in self._slots:
            if slot.reopen_failure is not None:
                failed_at, remembered = slot.reopen_failure
                if self._clock() - failed_at < REOPEN_FAILURE_MEMORY:
                    first_error = first_error or remembered
                    continue
            try:
                link = await self._connect_one(slot.target)
            except SwqosConnectError as error:
                if error.kind is not ConnectErrorKind.CONNECT_BUDGET_EXHAUSTED:
                    slot.reopen_failure = (self._clock(), error)
                first_error = first_error or error
                continue
            except BaseException:
                # Cancelled (or failed unexpectedly) before the handshake finished: the budget
                # it spent is not spent on this region again within the memory.
                slot.reopen_failure = (
                    self._clock(),
                    SwqosConnectError(ConnectErrorKind.REOPEN_CANCELLED, region=slot.target.region),
                )
                raise
            if self._closed:
                link.close()
                self._refuse_when_closed()
            previous, slot.link, slot.reopen_failure = slot.link, link, None
            if previous is not None:
                previous.close("replaced by a re-open")
            return link
        raise (
            first_error
            or SwqosConnectError(ConnectErrorKind.CONNECT_BUDGET_EXHAUSTED, retry_after=0.0)
        ).with_traceback(None)

    def __repr__(self) -> str:
        return f"Swqos(identity={self.identity!r}, connections={list(self.connections)!r})"


def _prepare(
    identity: SwqosIdentity | None,
    identity_env: str | None,
    identity_file: str | os.PathLike[str] | None,
    connect_timeout: float,
    send_timeout: float,
) -> tuple[ModuleType, SwqosIdentity] | SwqosConfigError | TypeError:
    """What `Swqos.connect` checks first, in this order: the identity source, the timeouts, the
    QUIC layer, the identity itself. A failure is returned, not raised, so this frame, which holds
    `identity_env` and `identity_file`, is never on its traceback."""
    provided = [value for value in (identity, identity_env, identity_file) if value is not None]
    if len(provided) > 1:
        return _invalid_option(
            "identity", "pass exactly one of identity, identity_env and identity_file"
        )
    for name, seconds in (("connect_timeout", connect_timeout), ("send_timeout", send_timeout)):
        if not _is_positive_seconds(seconds):
            return _invalid_option(name, "must be a positive, finite number of seconds")
    quic = _load_quic()
    if isinstance(quic, SwqosConfigError):
        return quic
    resolved: SwqosIdentity | SwqosConfigError | TypeError
    if identity_env is not None:
        resolved = SwqosIdentity._from_env(identity_env, "identity_env")
    elif identity_file is not None:
        resolved = SwqosIdentity._from_file(identity_file, "identity_file")
    elif identity is None:
        return SwqosConfigError(ConfigErrorKind.MISSING_IDENTITY)
    elif isinstance(identity, SwqosIdentity):
        resolved = identity
    else:
        return _invalid_option("identity", "must be a SwqosIdentity")
    if isinstance(resolved, Exception):
        return resolved
    return quic, resolved


def _load_quic() -> ModuleType | SwqosConfigError:
    """The QUIC layer, or the error that says how to install it."""
    try:
        return importlib.import_module("._quic", __package__)
    except ImportError:
        pass
    return SwqosConfigError(ConfigErrorKind.QUIC_UNAVAILABLE)


def _invalid_option(option: str, reason: str) -> SwqosConfigError:
    """The one error for an option that is wrong by itself or in combination with another.
    `reason` is fixed text: it never repeats the value, which may be a secret."""
    return SwqosConfigError(ConfigErrorKind.INVALID_OPTION, option=option, reason=reason)


def _is_positive_seconds(value: object) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
        and value > 0
    )


def _target(region: SwqosRegion, endpoints: Mapping[SwqosRegion, str] | None) -> _Target:
    text = (endpoints or {}).get(region) or DEFAULT_QUIC_ADDRESSES[region]
    if not isinstance(text, str):
        raise _invalid_option("endpoints", "must map each region to a `host:port` address")
    invalid = SwqosConfigError(ConfigErrorKind.INVALID_ADDRESS, region=region, address=text)
    host, _, port = text.rpartition(":")
    bracketed = host.startswith("[") and host.endswith("]")
    try:
        address = ipaddress.ip_address(host[1:-1] if bracketed else host)
    except ValueError:
        raise invalid from None
    if (address.version == 6) != bracketed or not (port.isascii() and port.isdigit()):
        raise invalid
    number = int(port)
    if number > 65535:
        raise invalid
    return _Target(region, str(address), number)
