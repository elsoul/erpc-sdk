"""`Swqos` against local stand-in entries (`tests/support/swqos_entry.py`); nothing here
connects to a real entry or to the network beyond 127.0.0.1."""

from __future__ import annotations

import asyncio
import gc
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Any

import pytest
from support.swqos_entry import (
    NOT_ALLOWLISTED_REASON,
    EntryOptions,
    FakeEntry,
    random_identity,
)

from erpc_sdk.swqos import (
    CONNECTIONS_PER_MINUTE,
    DEFAULT_PROVIDER,
    ConfigErrorKind,
    ConnectErrorKind,
    SendErrorKind,
    Swqos,
    SwqosCheckError,
    SwqosConfigError,
    SwqosConnectError,
    SwqosError,
    SwqosIdentity,
    SwqosProvider,
    SwqosRegion,
    SwqosSendError,
    SwqosWarningKind,
    _budget,
)
from erpc_sdk.swqos._budget import PROCESS_BUDGET, ConnectionBudget

_ROOT = Path(__file__).resolve().parents[3]
_VECTORS = {
    entry["name"]: bytes.fromhex(entry["hex"])
    for entry in json.loads((_ROOT / "registry" / "swqos-check-vectors.json").read_text())[
        "vectors"
    ]
}

Region = SwqosRegion
StartEntry = Callable[..., Awaitable[FakeEntry]]
Connect = Callable[..., Awaitable[Swqos]]


@pytest.fixture
async def start_entry() -> AsyncIterator[StartEntry]:
    entries: list[FakeEntry] = []

    async def start(**options: Any) -> FakeEntry:
        entry = await FakeEntry.start(EntryOptions(**options))
        entries.append(entry)
        return entry

    yield start
    for entry in entries:
        await entry.stop()


@pytest.fixture
async def connect() -> AsyncIterator[Connect]:
    """Opens a client on stand-in entries, and closes every one at the end of the test."""
    clients: list[Swqos] = []

    async def open_client(
        identity: SwqosIdentity, *entries: tuple[SwqosRegion, FakeEntry], **options: Any
    ) -> Swqos:
        options.setdefault("regions", [region for region, _ in entries])
        client = await Swqos.connect(
            identity=identity,
            endpoints={region: entry.address for region, entry in entries},
            **options,
        )
        clients.append(client)
        return client

    yield open_client
    for client in clients:
        await client.close()


class Clock:
    """A clock the test moves: it advances by `step` seconds on every reading and by
    `advance` when the test says so."""

    def __init__(self, step: float = 0.0) -> None:
        self.now = 1000.0
        self.step = step

    def __call__(self) -> float:
        reading = self.now
        self.now += self.step
        return reading

    def advance(self, seconds: float) -> None:
        self.now += seconds


class WatchedBudget(ConnectionBudget):
    """The process budget on a clock the test moves, noting each attempt it counts."""

    def __init__(self) -> None:
        self.clock = Clock()
        super().__init__(clock=self.clock)
        self.counted = asyncio.Event()

    def take(self, identity: bytes, provider: SwqosProvider = DEFAULT_PROVIDER) -> None:
        super().take(identity, provider)
        self.counted.set()


@pytest.fixture
def budget(monkeypatch: pytest.MonkeyPatch) -> WatchedBudget:
    """Replaces the budget every client in this process shares, for the length of one test."""
    watched = WatchedBudget()
    monkeypatch.setattr(_budget, "PROCESS_BUDGET", watched)
    return watched


async def eventually(condition: Callable[[], bool]) -> None:
    """Waits until `condition` holds, for at most five seconds."""
    async with asyncio.timeout(5):
        while not condition():
            await asyncio.sleep(0.005)


async def all_closed(swqos: Swqos) -> None:
    await eventually(lambda: not any(info.open for info in swqos.connections))


def assert_spent(budget: WatchedBudget, identity: SwqosIdentity, spent: int) -> None:
    """The identity has used exactly `spent` of its connection budget: the rest fit, and the
    next one is refused."""
    for _ in range(CONNECTIONS_PER_MINUTE - spent):
        budget.take(identity.public_key_bytes)
    with pytest.raises(SwqosConnectError) as refused:
        budget.take(identity.public_key_bytes)
    assert refused.value.kind is ConnectErrorKind.CONNECT_BUDGET_EXHAUSTED


async def test_connect_waits_for_the_entry_to_confirm_and_records_its_server_identity(
    start_entry: StartEntry, connect: Connect
) -> None:
    entry = await start_entry()

    swqos = await connect(random_identity(), (Region.FRANKFURT, entry))

    (info,) = swqos.connections
    assert info.region is Region.FRANKFURT
    # The entry's key is random, so no bundled data could hold it: the SDK records the key
    # it saw and compares it with nothing.
    assert info.server_identity == entry.server_identity
    assert info.open
    assert info.address == entry.address
    assert 0 < info.handshake < 5
    assert swqos.warnings == ()
    assert entry.connections == 1


async def test_an_unregistered_identity_is_not_allowlisted_and_a_registered_one_connects(
    start_entry: StartEntry, connect: Connect
) -> None:
    registered, stranger = random_identity(), random_identity()
    entry = await start_entry(allowlist=frozenset({registered.public_key_bytes}))

    with pytest.raises(SwqosConnectError) as refused:
        await connect(stranger, (Region.AMSTERDAM, entry))

    error = refused.value
    assert error.kind is ConnectErrorKind.NOT_ALLOWLISTED
    assert error.region is Region.AMSTERDAM
    assert error.identity == stranger.public_key
    assert error.reason == NOT_ALLOWLISTED_REASON
    assert "https://dashboard.erpc.global/en/user/swqos" in error.next_step()
    message = str(error)
    assert message.endswith(f"Detail from the entry: {NOT_ALLOWLISTED_REASON}")
    assert message.index("not registered") < message.index(error.next_step())
    assert not message.startswith(NOT_ALLOWLISTED_REASON)
    assert entry.connections == 0

    swqos = await connect(registered, (Region.AMSTERDAM, entry))
    assert swqos.connections[0].open


async def test_any_other_refusal_keeps_its_code_and_an_escaped_bounded_reason(
    start_entry: StartEntry, connect: Connect
) -> None:
    hidden = "؜  ​‌‍⁠﻿\U000e0001­️"
    entry = await start_entry(
        reject_reason=f"identity suspended\n\x1b[2K‮{hidden}" + "x" * 400,
        reject_alert=0x37,
    )

    with pytest.raises(SwqosConnectError) as refused:
        await connect(random_identity(), (Region.FRANKFURT, entry))

    error = refused.value
    assert error.kind is ConnectErrorKind.REJECTED
    assert error.code == 0x137
    reason = error.reason
    assert reason is not None
    assert reason.startswith("identity suspended\\n\\u{1b}[2K\\u{202e}\\u{61c}")
    assert all(" " <= character <= "~" for character in reason)
    assert reason.endswith("x...")
    assert len(reason) == 256 + len("...")
    assert str(error).count("\n") == 0


async def test_an_entry_on_another_application_protocol_is_an_alpn_mismatch(
    start_entry: StartEntry, connect: Connect
) -> None:
    entry = await start_entry(alpn="another-protocol")

    with pytest.raises(SwqosConnectError) as refused:
        await connect(random_identity(), (Region.LONDON, entry))

    assert refused.value.kind is ConnectErrorKind.ALPN_MISMATCH
    assert refused.value.region is Region.LONDON


async def test_an_entry_that_does_not_answer_times_out(
    start_entry: StartEntry, connect: Connect
) -> None:
    deaf = await start_entry()
    deaf.drop_incoming_datagrams()

    with pytest.raises(SwqosConnectError) as refused:
        await connect(random_identity(), (Region.TOKYO, deaf), connect_timeout=0.3)

    assert refused.value.kind is ConnectErrorKind.TIMEOUT
    assert refused.value.after == pytest.approx(0.3)


async def test_an_entry_that_does_not_hold_the_key_of_its_certificate_is_refused(
    start_entry: StartEntry, connect: Connect
) -> None:
    # The certificate names someone else's key; the handshake is signed with the entry's own.
    entry = await start_entry(certificate_key=random_identity().public_key_bytes)

    with pytest.raises(SwqosConnectError) as refused:
        await connect(random_identity(), (Region.FRANKFURT, entry))

    assert refused.value.kind is ConnectErrorKind.SERVER_AUTHENTICATION_FAILED
    assert refused.value.region is Region.FRANKFURT
    assert "Do not send" in refused.value.next_step()
    assert entry.connections == 0


async def test_send_writes_one_stream_with_the_exact_bytes(
    start_entry: StartEntry, connect: Connect
) -> None:
    entry = await start_entry()
    swqos = await connect(random_identity(), (Region.TOKYO, entry))
    transaction = _VECTORS["v1_above_legacy_limit"]

    receipt = await swqos.send(transaction)

    assert receipt.region is Region.TOKYO
    assert receipt.size == len(transaction)
    assert receipt.signature == receipt.transaction.signature
    assert await entry.wait_until(lambda entry: bool(entry.streams))
    assert entry.streams == [transaction]


async def test_send_refuses_a_transaction_that_fails_the_check_before_opening_a_stream(
    start_entry: StartEntry, connect: Connect
) -> None:
    entry = await start_entry()
    swqos = await connect(random_identity(), (Region.SINGAPORE, entry))

    with pytest.raises(SwqosCheckError):
        await swqos.send(_VECTORS["legacy_empty_signature"])
    # A stream written first would reach the entry before this one does.
    await swqos.send(_VECTORS["legacy_valid"])

    assert await entry.wait_until(lambda entry: bool(entry.streams))
    assert entry.streams == [_VECTORS["legacy_valid"]]


async def test_acknowledged_returns_once_the_entry_has_acknowledged_every_byte(
    start_entry: StartEntry, connect: Connect
) -> None:
    entry = await start_entry()
    swqos = await connect(random_identity(), (Region.NY, entry))
    receipt = await swqos.send(_VECTORS["v1_above_legacy_limit"])

    async with asyncio.timeout(5):
        await receipt.acknowledged()
        await receipt.acknowledged()

    assert entry.streams == [_VECTORS["v1_above_legacy_limit"]]


async def test_acknowledged_fails_with_a_typed_error_when_the_connection_ends_before_the_ack(
    start_entry: StartEntry, connect: Connect
) -> None:
    deaf = await start_entry()
    swqos = await connect(random_identity(), (Region.NY, deaf))
    assert await deaf.wait_until(lambda entry: entry.connections == 1)
    deaf.drop_incoming_datagrams()
    receipt = await swqos.send(_VECTORS["legacy_valid"])

    with pytest.raises(TimeoutError):
        async with asyncio.timeout(0.3):
            await receipt.acknowledged()
    deaf.close_all_connections()

    async with asyncio.timeout(5):
        with pytest.raises(SwqosSendError) as lost:
            await receipt.acknowledged()
    assert lost.value.kind is SendErrorKind.CONNECTION_LOST
    assert lost.value.handed_off is True
    assert lost.value.region is Region.NY
    assert deaf.streams == []
    assert not swqos.connections[0].open


async def test_acknowledged_waits_for_the_bytes_sent_again_after_a_packet_is_lost(
    start_entry: StartEntry, connect: Connect
) -> None:
    entry = await start_entry()
    swqos = await connect(random_identity(), (Region.NY, entry))
    assert await entry.wait_until(lambda entry: entry.connections == 1)
    transaction = _VECTORS["v1_above_legacy_limit"]

    # Everything the client sends until the entry listens again is lost, the first
    # transmission of this stream with it; only a copy sent later can complete it.
    entry.drop_incoming_datagrams()
    receipt = await swqos.send(transaction)
    assert await entry.wait_until(lambda entry: entry.datagrams_dropped >= 3)
    assert entry.streams == []
    entry.resume_incoming_datagrams()

    async with asyncio.timeout(10):
        await receipt.acknowledged()
    assert entry.streams == [transaction]


async def test_concurrent_sends_each_get_their_own_stream_and_each_is_acknowledged(
    start_entry: StartEntry, connect: Connect
) -> None:
    entry = await start_entry()
    swqos = await connect(random_identity(), (Region.FRANKFURT, entry), send_timeout=10)
    names = ["legacy_valid", "v0_valid", "v1_valid", "v1_above_legacy_limit", "v1_durable_nonce"]
    sent = [_VECTORS[names[index % len(names)]] for index in range(300)]

    async with asyncio.timeout(30):
        receipts = await asyncio.gather(*(swqos.send(transaction) for transaction in sent))
        await asyncio.gather(*(receipt.acknowledged() for receipt in receipts))

    # More than the entry's 256 concurrent streams: the rest waited for it to read the first.
    assert await entry.wait_until(lambda entry: len(entry.streams) == len(sent))
    assert sorted(entry.streams) == sorted(sent)
    assert [receipt.size for receipt in receipts] == [len(transaction) for transaction in sent]


async def test_a_stream_the_entry_stops_after_the_hand_off_fails_acknowledged_with_its_code(
    start_entry: StartEntry, connect: Connect
) -> None:
    entry = await start_entry(stop_streams_with=9)
    swqos = await connect(random_identity(), (Region.LONDON, entry))
    # Longer than one datagram, so the entry stops the stream before its last byte arrives.
    # A garbage collection between the two datagrams would let the stop arrive first.
    gc.collect()
    receipt = await swqos.send(_VECTORS["v1_above_legacy_limit"])

    async with asyncio.timeout(5):
        with pytest.raises(SwqosSendError) as stopped:
            await receipt.acknowledged()

    assert stopped.value.kind is SendErrorKind.STREAM_STOPPED
    assert stopped.value.code == 9
    assert stopped.value.region is Region.LONDON


async def test_a_stream_the_entry_stops_before_the_hand_off_fails_the_send_with_its_code(
    start_entry: StartEntry, connect: Connect
) -> None:
    # The entry's window holds less than the transaction, so the last byte cannot leave
    # until the entry reads more, and it stops the stream instead.
    entry = await start_entry(stop_streams_with=9, stream_window=64)
    swqos = await connect(random_identity(), (Region.LONDON, entry))

    async with asyncio.timeout(5):
        with pytest.raises(SwqosSendError) as stopped:
            await swqos.send(_VECTORS["legacy_valid"])

    assert stopped.value.kind is SendErrorKind.STREAM_STOPPED
    assert stopped.value.code == 9


async def test_a_send_that_fails_is_not_written_again_to_any_region(
    start_entry: StartEntry, connect: Connect
) -> None:
    full = await start_entry(max_uni_streams=0)
    spare = await start_entry()
    swqos = await connect(
        random_identity(),
        (Region.FRANKFURT, full),
        (Region.AMSTERDAM, spare),
        send_timeout=0.3,
    )

    with pytest.raises(SwqosSendError) as failed:
        await swqos.send(_VECTORS["legacy_valid"])

    assert failed.value.kind is SendErrorKind.TIMEOUT
    assert failed.value.region is Region.FRANKFURT
    assert failed.value.after == pytest.approx(0.3)
    assert not await spare.wait_until(lambda entry: bool(entry.streams), timeout=0.3)
    assert full.streams == []
    assert (full.connections, spare.connections) == (1, 1)
    assert [info.open for info in swqos.connections] == [True, True]


async def test_a_dropped_connection_is_reopened_within_the_identity_budget(
    start_entry: StartEntry, connect: Connect, budget: WatchedBudget
) -> None:
    entry = await start_entry()
    identity = random_identity()
    swqos = await connect(identity, (Region.LONDON, entry))
    entry.close_all_connections()
    await all_closed(swqos)

    receipt = await swqos.send(_VECTORS["legacy_valid"])

    assert receipt.region is Region.LONDON
    assert await entry.wait_until(lambda entry: len(entry.streams) == 1)
    assert entry.streams == [_VECTORS["legacy_valid"]]
    assert entry.connections == 2
    # The re-opened connection is a full handshake: the entry checks the client
    # certificate again.
    assert entry.client_certificate_checks == 2
    assert [info.open for info in swqos.connections] == [True]
    assert_spent(budget, identity, 2)


async def test_a_closed_region_is_not_reopened_while_a_later_one_is_open(
    start_entry: StartEntry, connect: Connect, budget: WatchedBudget
) -> None:
    closed, open_ = await start_entry(), await start_entry()
    identity = random_identity()
    swqos = await connect(identity, (Region.FRANKFURT, closed), (Region.AMSTERDAM, open_))
    closed.close_all_connections()
    await eventually(lambda: not swqos.connections[0].open)

    receipt = await swqos.send(_VECTORS["legacy_valid"])

    assert receipt.region is Region.AMSTERDAM
    assert await open_.wait_until(lambda entry: len(entry.streams) == 1)
    assert closed.connections == 1
    assert [info.open for info in swqos.connections] == [False, True]
    assert_spent(budget, identity, 2)


async def test_a_failed_reopen_is_tried_once_per_region_and_not_repeated_by_waiting_sends(
    start_entry: StartEntry, connect: Connect, budget: WatchedBudget
) -> None:
    first, second = await start_entry(), await start_entry()
    identity = random_identity()
    swqos = await connect(
        identity, (Region.FRANKFURT, first), (Region.AMSTERDAM, second), connect_timeout=0.3
    )
    # Each reading is two seconds after the one before, so no failure is remembered for long
    # enough to explain what the waiting sends do.
    swqos._clock = Clock(step=2.0)
    for entry in (first, second):
        entry.close_all_connections()
    await all_closed(swqos)
    for entry in (first, second):
        entry.drop_incoming_datagrams()

    outcomes = await asyncio.gather(
        *(swqos.send(_VECTORS["legacy_valid"]) for _ in range(3)), return_exceptions=True
    )

    for outcome in outcomes:
        assert isinstance(outcome, SwqosConnectError), outcome
        assert (outcome.kind, outcome.region) == (ConnectErrorKind.TIMEOUT, Region.FRANKFURT)
    # Two connections at connect and one re-open of each region.
    assert_spent(budget, identity, 4)
    assert first.streams == [] and second.streams == []


async def test_a_send_cancelled_during_a_reopen_does_not_make_the_next_send_spend_the_budget_again(
    start_entry: StartEntry, connect: Connect, budget: WatchedBudget
) -> None:
    entry = await start_entry()
    identity = random_identity()
    swqos = await connect(identity, (Region.LONDON, entry))
    swqos._clock = Clock()
    entry.close_all_connections()
    await all_closed(swqos)
    entry.drop_incoming_datagrams()
    budget.counted.clear()

    # The caller stops waiting once the re-open has spent its budget, then sends again.
    cancelled = asyncio.ensure_future(swqos.send(_VECTORS["legacy_valid"]))
    async with asyncio.timeout(5):
        await budget.counted.wait()
    cancelled.cancel()
    with pytest.raises(asyncio.CancelledError):
        await cancelled
    async with asyncio.timeout(1):
        with pytest.raises(SwqosConnectError) as next_send:
            await swqos.send(_VECTORS["legacy_valid"])

    assert next_send.value.kind is ConnectErrorKind.REOPEN_CANCELLED
    assert next_send.value.region is Region.LONDON
    # One connection at connect and the cancelled re-open.
    assert_spent(budget, identity, 2)
    assert entry.streams == []


async def test_a_send_goes_on_to_the_next_region_when_a_reopen_is_refused(
    start_entry: StartEntry, connect: Connect, budget: WatchedBudget
) -> None:
    refusing, accepting = await start_entry(), await start_entry()
    swqos = await connect(
        random_identity(), (Region.FRANKFURT, refusing), (Region.AMSTERDAM, accepting)
    )
    refusing.reject_every_identity()
    for entry in (refusing, accepting):
        entry.close_all_connections()
    await all_closed(swqos)

    receipt = await swqos.send(_VECTORS["legacy_valid"])

    assert receipt.region is Region.AMSTERDAM
    assert await accepting.wait_until(lambda entry: len(entry.streams) == 1)
    assert refusing.streams == []
    assert refusing.client_certificate_checks == 2
    assert [info.open for info in swqos.connections] == [False, True]


async def test_a_failed_reopen_is_remembered_for_one_second_and_a_refused_budget_is_not(
    start_entry: StartEntry, connect: Connect, budget: WatchedBudget
) -> None:
    entry = await start_entry()
    identity = random_identity()
    swqos = await connect(identity, (Region.LONDON, entry))
    swqos._clock = budget.clock
    entry.reject_every_identity()
    entry.close_all_connections()
    await all_closed(swqos)

    async def refused() -> SwqosConnectError:
        with pytest.raises(SwqosConnectError) as error:
            await swqos.send(_VECTORS["legacy_valid"])
        return error.value

    assert (await refused()).kind is ConnectErrorKind.NOT_ALLOWLISTED
    budget.clock.advance(0.9)
    remembered = await refused()
    assert (remembered.kind, remembered.region) == (ConnectErrorKind.NOT_ALLOWLISTED, Region.LONDON)
    # The second send got the remembered failure without a handshake.
    assert entry.client_certificate_checks == 2

    entry.stop_rejecting_identities()
    budget.clock.advance(0.2)
    receipt = await swqos.send(_VECTORS["legacy_valid"])
    assert receipt.region is Region.LONDON
    assert entry.client_certificate_checks == 3

    # Three connections used; the other five use up the budget.
    for _ in range(CONNECTIONS_PER_MINUTE - 3):
        budget.take(identity.public_key_bytes)
    entry.close_all_connections()
    await all_closed(swqos)

    async def retry_after() -> float:
        error = await refused()
        assert error.kind is ConnectErrorKind.CONNECT_BUDGET_EXHAUSTED
        assert error.retry_after is not None
        return error.retry_after

    first = await retry_after()
    # Within the second the failure memory lasts: a refusal that was kept would repeat `first`.
    budget.clock.advance(0.5)
    assert await retry_after() < first


async def test_closing_while_a_send_reopens_leaves_no_connection_behind(
    start_entry: StartEntry, connect: Connect, budget: WatchedBudget
) -> None:
    entry = await start_entry()
    swqos = await connect(random_identity(), (Region.TOKYO, entry))
    entry.close_all_connections()
    await all_closed(swqos)
    entry.drop_incoming_datagrams()
    budget.counted.clear()
    sending = asyncio.ensure_future(swqos.send(_VECTORS["legacy_valid"]))
    async with asyncio.timeout(5):
        await budget.counted.wait()

    await swqos.close()
    entry.resume_incoming_datagrams()

    async with asyncio.timeout(10):
        with pytest.raises(SwqosSendError) as refused:
            await sending
    assert refused.value.kind is SendErrorKind.CONNECTION_LOST
    assert refused.value.handed_off is False
    assert swqos.connections == ()
    # The handshake that finished after the close was closed again, not kept.
    assert await entry.wait_until(lambda entry: entry.connections == 2 and entry.closed == 2)
    assert entry.streams == []


async def test_nearest_keeps_the_fastest_handshakes_and_closes_the_rest(
    start_entry: StartEntry, connect: Connect
) -> None:
    slow = await start_entry(delay=0.3)
    fast = await start_entry()
    medium = await start_entry(delay=0.15)

    swqos = await connect(
        random_identity(),
        (Region.FRANKFURT, slow),
        (Region.LONDON, fast),
        (Region.AMSTERDAM, medium),
        nearest=2,
    )

    assert [info.region for info in swqos.connections] == [Region.LONDON, Region.AMSTERDAM]
    first, second = swqos.connections
    assert first.handshake < second.handshake
    assert await slow.wait_until(lambda entry: entry.connections == 1 and entry.closed == 1)
    assert (fast.closed, medium.closed) == (0, 0)
    receipt = await swqos.send(_VECTORS["v0_valid"])
    assert receipt.region is Region.LONDON


async def test_nearest_goes_on_to_the_next_region_when_the_budget_refuses_one(
    start_entry: StartEntry, connect: Connect
) -> None:
    first, second, third = await start_entry(), await start_entry(), await start_entry()
    identity = random_identity()
    for _ in range(6):
        PROCESS_BUDGET.take(identity.public_key_bytes)

    swqos = await connect(
        identity,
        (Region.FRANKFURT, first),
        (Region.AMSTERDAM, second),
        (Region.LONDON, third),
        nearest=3,
    )

    assert {info.region for info in swqos.connections} == {Region.FRANKFURT, Region.AMSTERDAM}
    (warning,) = swqos.warnings
    assert warning.kind is SwqosWarningKind.REGION_UNAVAILABLE
    assert warning.region is Region.LONDON
    assert "budget" in warning.reason
    assert third.connections == 0


async def test_nearest_warning_ends_with_the_entrys_text_and_carries_no_next_step(
    start_entry: StartEntry, connect: Connect
) -> None:
    registered = random_identity()
    open_entry = await start_entry(allowlist=frozenset({registered.public_key_bytes}))
    refusing = await start_entry(allowlist=frozenset())

    swqos = await connect(
        registered, (Region.LONDON, open_entry), (Region.AMSTERDAM, refusing), nearest=2
    )

    (warning,) = swqos.warnings
    refusal = SwqosConnectError(
        ConnectErrorKind.NOT_ALLOWLISTED,
        region=Region.AMSTERDAM,
        identity=registered.public_key,
        reason=NOT_ALLOWLISTED_REASON,
    )
    assert refusal.next_step() not in warning.reason
    assert warning.reason.endswith(f". Detail from the entry: {NOT_ALLOWLISTED_REASON}")


async def test_a_plain_connect_that_the_budget_refuses_fails_and_closes_what_it_opened(
    start_entry: StartEntry
) -> None:
    first, second, third = await start_entry(), await start_entry(), await start_entry()
    identity = random_identity()
    for _ in range(6):
        PROCESS_BUDGET.take(identity.public_key_bytes)

    with pytest.raises(SwqosConnectError) as refused:
        await Swqos.connect(
            identity=identity,
            regions=[Region.FRANKFURT, Region.AMSTERDAM, Region.LONDON],
            endpoints={
                Region.FRANKFURT: first.address,
                Region.AMSTERDAM: second.address,
                Region.LONDON: third.address,
            },
        )

    assert refused.value.kind is ConnectErrorKind.CONNECT_BUDGET_EXHAUSTED
    assert refused.value.retry_after is not None and refused.value.retry_after > 0
    for opened in (first, second):
        assert await opened.wait_until(lambda entry: entry.connections == 1 and entry.closed == 1)


async def test_the_keep_alive_pings_the_entry_once_a_second(
    start_entry: StartEntry, connect: Connect
) -> None:
    entry = await start_entry()
    await connect(random_identity(), (Region.NY, entry))

    assert await entry.wait_until(lambda entry: len(entry.pings) >= 3, timeout=10)

    # Three pings a tenth of a second apart would pass a bare count; one second apart cannot
    # span less than two.
    assert entry.pings[2] - entry.pings[0] >= 1.8


async def test_closing_closes_every_connection_once_and_a_later_send_is_refused(
    start_entry: StartEntry
) -> None:
    entry = await start_entry()
    async with await Swqos.connect(
        identity=random_identity(),
        regions=[Region.TOKYO],
        endpoints={Region.TOKYO: entry.address},
    ) as swqos:
        assert len(swqos.connections) == 1

    assert swqos.connections == ()
    assert await entry.wait_until(lambda entry: entry.closed == 1)
    await swqos.close()
    with pytest.raises(SwqosSendError) as refused:
        await swqos.send(_VECTORS["legacy_valid"])
    assert refused.value.kind is SendErrorKind.CONNECTION_LOST
    assert refused.value.handed_off is False
    assert refused.value.region is Region.TOKYO


@pytest.mark.parametrize(
    ("options", "kind"),
    [
        ({}, ConfigErrorKind.MISSING_IDENTITY),
        ({"regions": []}, ConfigErrorKind.NO_REGIONS),
        ({"regions": [Region.LONDON, Region.LONDON]}, ConfigErrorKind.DUPLICATE_REGION),
        ({"regions": [Region.LONDON], "nearest": 0}, ConfigErrorKind.INVALID_NEAREST),
        ({"regions": [Region.LONDON], "nearest": 2}, ConfigErrorKind.INVALID_NEAREST),
        (
            {"regions": [Region.LONDON], "endpoints": {Region.LONDON: "localhost:11809"}},
            ConfigErrorKind.INVALID_ADDRESS,
        ),
        (
            {"regions": [Region.LONDON], "endpoints": {Region.LONDON: "::1:11809"}},
            ConfigErrorKind.INVALID_ADDRESS,
        ),
        (
            {"regions": [Region.LONDON], "endpoints": {Region.LONDON: "127.0.0.1:70000"}},
            ConfigErrorKind.INVALID_ADDRESS,
        ),
    ],
    ids=[
        "no-identity",
        "no-regions",
        "duplicate-region",
        "nearest-zero",
        "nearest-above-candidates",
        "host-name",
        "unbracketed-ipv6",
        "port-out-of-range",
    ],
)
async def test_an_invalid_connect_is_refused_before_any_connection(
    options: dict[str, Any], kind: ConfigErrorKind
) -> None:
    arguments: dict[str, Any] = {} if kind is ConfigErrorKind.MISSING_IDENTITY else {
        "identity": random_identity()
    }

    with pytest.raises(SwqosConfigError) as refused:
        await Swqos.connect(**arguments, **options)

    assert refused.value.kind is kind


async def test_an_identity_env_error_names_identity_env_and_never_from_env(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    keypair_path = "/ERPC_TEST_MARKER_KEYPAIR_PATH"
    monkeypatch.delenv("ERPC_TEST_MISSING_IDENTITY", raising=False)
    monkeypatch.setenv("ERPC_TEST_WRONG_IDENTITY", "not json")
    monkeypatch.setenv("ERPC_TEST_PATH_IDENTITY", keypair_path)

    errors = []
    for name in (
        "ERPC_TEST_MISSING_IDENTITY",
        "ERPC_TEST_WRONG_IDENTITY",
        "ERPC_TEST_PATH_IDENTITY",
    ):
        with pytest.raises(SwqosConfigError) as refused:
            await Swqos.connect(identity_env=name, regions=[Region.LONDON])
        errors.append(refused.value)

    for error in errors:
        assert "from_env" not in str(error)
        assert "identity_env" in str(error)
        assert "ERPC_TEST_" not in str(error)
    assert keypair_path not in str(errors[2])
    assert "identity_file" in errors[2].next_step()
    assert "identity_file" not in errors[1].next_step()


@pytest.mark.parametrize(
    ("options", "option"),
    [
        ({"identity_env": "ERPC_TEST_MARKER_ENV"}, "identity"),
        ({"identity": "ERPC_TEST_MARKER_IDENTITY"}, "identity"),
        ({"provider": "ERPC_TEST_MARKER_PROVIDER"}, "provider"),
        ({"regions": ["ERPC_TEST_MARKER_REGION"]}, "regions"),
        ({"regions": 7}, "regions"),
        ({"nearest": "2"}, "nearest"),
        ({"nearest": True}, "nearest"),
        ({"endpoints": ["ERPC_TEST_MARKER_ENDPOINTS"]}, "endpoints"),
        ({"endpoints": {Region.LONDON: 11809}}, "endpoints"),
        ({"connect_timeout": 0.0}, "connect_timeout"),
        ({"connect_timeout": float("nan")}, "connect_timeout"),
        ({"send_timeout": -1.0}, "send_timeout"),
        ({"send_timeout": "2"}, "send_timeout"),
    ],
    ids=[
        "two-identity-sources",
        "identity-of-another-type",
        "unknown-provider",
        "unknown-region",
        "regions-not-a-list",
        "nearest-not-a-number",
        "nearest-a-bool",
        "endpoints-not-a-mapping",
        "endpoint-address-not-text",
        "connect-timeout-zero",
        "connect-timeout-nan",
        "send-timeout-negative",
        "send-timeout-not-a-number",
    ],
)
async def test_a_wrong_option_is_one_invalid_option_error_that_names_the_option(
    options: dict[str, Any], option: str
) -> None:
    arguments: dict[str, Any] = {"identity": random_identity(), "regions": [Region.LONDON]}
    arguments.update(options)

    with pytest.raises(SwqosConfigError) as refused:
        await Swqos.connect(**arguments)

    error = refused.value
    assert error.kind is ConfigErrorKind.INVALID_OPTION
    assert ConfigErrorKind.INVALID_OPTION == "invalid_option"
    assert error.option == option
    assert error.reason
    # What was passed is never repeated: it may be a secret or the name of a variable.
    assert "ERPC_TEST_MARKER" not in f"{error} {error!r} {error.reason}"


async def test_nothing_the_client_prints_or_raises_carries_the_secret_key(
    start_entry: StartEntry, connect: Connect
) -> None:
    identity = random_identity()
    seed = identity._seed_bytes()
    forms = (seed.hex(), ",".join(str(byte) for byte in seed), repr(seed))
    entry = await start_entry(allowlist=frozenset())
    with pytest.raises(SwqosConnectError) as refused:
        await connect(identity, (Region.LONDON, entry))
    accepting = await start_entry()
    swqos = await connect(identity, (Region.LONDON, accepting))
    receipt = await swqos.send(_VECTORS["legacy_valid"])

    shown = " ".join(
        [repr(swqos), str(swqos), repr(receipt), str(refused.value), repr(refused.value)]
    )

    assert identity.public_key in repr(swqos)
    for form in forms:
        assert form not in shown
    assert isinstance(refused.value, SwqosError)
