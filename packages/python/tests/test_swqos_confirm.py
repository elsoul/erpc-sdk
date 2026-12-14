"""`swqos_confirm` against a stand-in RPC behind `httpx.MockTransport`; nothing here opens a
socket. The stand-in answers each read from a script, so every outcome is decided by the
slots and statuses the test lists, not by timing."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

import httpx
import pytest

from erpc_sdk import ErpcClient, ErpcClientConfig, RpcEndpointConfig
from erpc_sdk.errors import ErpcHttpError, ErpcJsonRpcError
from erpc_sdk.swqos import (
    BlockhashExpired,
    ConfirmErrorKind,
    ConfirmOptions,
    Failed,
    Landed,
    LandingQuery,
    SendReceipt,
    SwqosCommitment,
    SwqosConfirmError,
    SwqosError,
    SwqosRegion,
    TimedOut,
    check_transaction,
    swqos_confirm,
)

_ROOT = Path(__file__).resolve().parents[3]
_VECTORS = {
    entry["name"]: bytes.fromhex(entry["hex"])
    for entry in json.loads((_ROOT / "registry" / "swqos-check-vectors.json").read_text())[
        "vectors"
    ]
}

_NULL = None
_Answers = list[tuple[int, Any]]


@dataclass
class LandingRpc:
    """A stand-in RPC for landing reads. Each list answers its reads in order with
    `(context slot, value)` pairs and repeats its last pair. A status read must say whether it
    searches transaction history and a blockhash read must ask for processed or finalized
    commitment; any other read gets an RPC error."""

    statuses: _Answers
    """`getSignatureStatuses` with `searchTransactionHistory: false`."""
    history: _Answers
    """`getSignatureStatuses` with `searchTransactionHistory: true`."""
    processed: _Answers
    """`isBlockhashValid` at processed commitment."""
    finalized: _Answers
    """`isBlockhashValid` at finalized commitment."""
    reads: list[str] = field(default_factory=list)
    """The reads made, in order: `status`, `history`, `processed`, `finalized`."""
    requests: list[dict[str, Any]] = field(default_factory=list)
    _answered: dict[str, int] = field(default_factory=dict)

    @classmethod
    def without_status(
        cls,
        processed: list[tuple[int, bool]],
        finalized: list[tuple[int, bool]],
        slot: int,
    ) -> LandingRpc:
        """An RPC that has no status for the transaction in any read."""
        return cls(
            statuses=[(500, _NULL), (slot, _NULL)],
            history=[(slot, _NULL)],
            processed=list(processed),
            finalized=list(finalized),
        )

    def _read(self, body: dict[str, Any]) -> str:
        params = body.get("params", [None, {}])[1]
        match body["method"]:
            case "getSignatureStatuses":
                return "history" if params.get("searchTransactionHistory") is True else "status"
            case "isBlockhashValid":
                return str(params.get("commitment", "default"))
            case other:
                return str(other)

    def handle(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        self.requests.append(body)
        read = self._read(body)
        answers = {
            "status": self.statuses,
            "history": self.history,
            "processed": self.processed,
            "finalized": self.finalized,
        }.get(read)
        if answers is None:
            error = {"code": -32602, "message": f"refused read: {read}"}
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "error": error})
        self.reads.append(read)
        index = self._answered.get(read, 0)
        self._answered[read] = index + 1
        slot, value = answers[min(index, len(answers) - 1)]
        wrapped = [value] if read in ("status", "history") else value
        return httpx.Response(
            200,
            json={
                "jsonrpc": "2.0",
                "id": body["id"],
                "result": {"context": {"slot": slot}, "value": wrapped},
            },
        )

    def count(self, read: str) -> int:
        return self.reads.count(read)


def _status(slot: int, commitment: str, err: Any = None) -> dict[str, Any]:
    confirmations = None if commitment == "finalized" else 0
    return {
        "slot": slot,
        "confirmations": confirmations,
        "err": err,
        "confirmationStatus": commitment,
    }


SHORT = ConfirmOptions(timeout=0.3, poll_interval=0.05, initial_timeout=0.0)
"""A short read that makes the blockhash reads from its first poll."""

SEVERAL_READS = replace(SHORT, timeout=1.0, poll_interval=0.02)
"""Room for many polls, for a test whose outcome needs several reads."""


@pytest.fixture
async def solana_of() -> AsyncIterator[Any]:
    """Builds a Solana client whose RPC is `handler`, and closes every one at the end."""
    opened: list[tuple[ErpcClient, httpx.AsyncClient]] = []

    def build(handler: Any) -> Any:
        http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        erpc = ErpcClient(
            ErpcClientConfig(solana_rpc=RpcEndpointConfig("https://rpc.example.test/")),
            http_client=http,
        )
        opened.append((erpc, http))
        return erpc.solana

    yield build
    for erpc, http in opened:
        await erpc.close()
        await http.aclose()


async def confirm_against(
    solana_of: Any,
    rpc: LandingRpc,
    options: ConfirmOptions,
    transaction: str = "legacy_valid",
) -> Any:
    checked = check_transaction(_VECTORS[transaction])
    return await swqos_confirm(solana_of(rpc.handle), checked, options)


# 24: landed, failed and timed out


async def test_a_transaction_at_the_wanted_commitment_is_reported_landed(solana_of: Any) -> None:
    rpc = LandingRpc.without_status([(500, True)], [(500, True)], 500)
    rpc.statuses = [(500, _status(410, "confirmed"))]

    landing = await confirm_against(solana_of, rpc, SHORT)

    assert landing == Landed(slot=410, commitment=SwqosCommitment.CONFIRMED)


async def test_a_landed_transaction_that_failed_is_reported_failed_with_the_error_as_returned(
    solana_of: Any,
) -> None:
    error = {"InstructionError": [0, "Custom"]}
    rpc = LandingRpc.without_status([(500, True)], [(500, True)], 500)
    rpc.statuses = [(500, _status(411, "finalized", error))]

    landing = await confirm_against(solana_of, rpc, SHORT)

    assert landing == Failed(slot=411, commitment=SwqosCommitment.FINALIZED, error=error)


async def test_a_transaction_seen_below_the_wanted_commitment_times_out_with_its_slot(
    solana_of: Any,
) -> None:
    rpc = LandingRpc.without_status([(500, True)], [(500, True)], 500)
    rpc.statuses = [(500, _status(412, "processed"))]

    landing = await confirm_against(solana_of, rpc, SHORT)

    assert landing == TimedOut(seen_in_slot=412)


async def test_a_transaction_never_seen_times_out_without_a_slot(solana_of: Any) -> None:
    rpc = LandingRpc.without_status([(500, True)], [(500, True)], 500)

    landing = await confirm_against(solana_of, rpc, SHORT)

    assert landing == TimedOut(seen_in_slot=None)


async def test_the_wanted_commitment_decides_whether_a_confirmed_status_is_enough(
    solana_of: Any,
) -> None:
    rpc = LandingRpc.without_status([(500, True)], [(500, True)], 500)
    rpc.statuses = [(500, _status(410, "confirmed"))]

    landing = await confirm_against(
        solana_of, rpc, replace(SHORT, commitment=SwqosCommitment.FINALIZED)
    )

    assert landing == TimedOut(seen_in_slot=410)


async def test_a_landing_read_makes_only_the_two_reads_and_never_sends(solana_of: Any) -> None:
    rpc = LandingRpc.without_status([(500, True), (649, False)], [(610, False)], 650)

    await confirm_against(solana_of, rpc, SEVERAL_READS)

    assert {request["method"] for request in rpc.requests} <= {
        "getSignatureStatuses",
        "isBlockhashValid",
    }


# 25-27: expiry is not shown


async def test_a_blockhash_known_only_at_processed_is_not_reported_expired(
    solana_of: Any,
) -> None:
    rpc = LandingRpc.without_status([(500, True)], [(500, False)], 500)

    landing = await confirm_against(solana_of, rpc, SHORT)

    assert landing == TimedOut(seen_in_slot=None)


async def test_a_durable_nonce_transaction_is_never_reported_expired(solana_of: Any) -> None:
    rpc = LandingRpc.without_status([(500, True), (650, False)], [(610, False)], 650)

    landing = await confirm_against(solana_of, rpc, SHORT, "legacy_durable_nonce")

    assert landing == TimedOut(seen_in_slot=None)
    assert set(rpc.reads) == {"status"}, rpc.reads


async def test_a_blockhash_already_expired_at_the_first_read_is_not_reported_expired(
    solana_of: Any,
) -> None:
    # A transaction that landed long ago has left the RPC's recent status cache, and its
    # blockhash has expired since.
    rpc = LandingRpc.without_status([(500, False)], [(500, False)], 500)

    landing = await confirm_against(solana_of, rpc, SHORT)

    assert landing == TimedOut(seen_in_slot=None)
    assert rpc.count("processed") > 0
    assert rpc.count("history") == 0


# 28: expiry is shown


async def test_a_blockhash_seen_valid_and_then_expired_is_reported_expired(
    solana_of: Any,
) -> None:
    options = ConfirmOptions(timeout=10.0, poll_interval=0.01, initial_timeout=0.3)
    # Found valid at processed in slot 500, then expired at processed and in the finalized
    # bank at slot 610, and the history read 150 slots after the valid read still finds no
    # status.
    rpc = LandingRpc.without_status([(500, True), (649, False)], [(610, False)], 650)
    loop_started = datetime.now(UTC)

    landing = await confirm_against(solana_of, rpc, options)

    assert landing == BlockhashExpired()
    assert (datetime.now(UTC) - loop_started).total_seconds() >= options.initial_timeout
    assert (rpc.count("processed"), rpc.count("finalized"), rpc.count("history")) == (2, 1, 1)
    assert rpc.reads[-6:] == ["status", "processed", "status", "processed", "finalized", "history"]


# 29-32: expiry is not shown when the banks or the distance do not allow it


async def test_a_status_read_more_than_150_slots_after_the_valid_read_is_not_reported_expired(
    solana_of: Any,
) -> None:
    # A transaction that landed just after slot 500 may have left the status cache by 651.
    rpc = LandingRpc.without_status([(500, True), (651, False)], [(610, False)], 651)

    landing = await confirm_against(
        solana_of, rpc, ConfirmOptions(timeout=2.0, poll_interval=0.02, initial_timeout=0.0)
    )

    assert landing == TimedOut(seen_in_slot=None)
    assert rpc.count("history") >= 2, rpc.reads


async def _confirm_with_valid_read_at_500(
    solana_of: Any, finalized_at: int, status_at: int
) -> tuple[Any, LandingRpc]:
    """Reads a landing from an RPC that finds the blockhash valid at processed in the bank at
    slot 500 once, then expired in the finalized bank at `finalized_at`, and answers the status
    reads from then on, the history reads among them, from the bank at `status_at`."""
    rpc = LandingRpc.without_status(
        [(500, True), (status_at, False)], [(finalized_at, False)], status_at
    )
    landing = await confirm_against(solana_of, rpc, SEVERAL_READS)
    assert rpc.count("finalized") >= 2, rpc.reads
    return landing, rpc


async def test_an_expired_read_from_a_bank_older_than_the_valid_read_is_not_reported_expired(
    solana_of: Any,
) -> None:
    # A finalized bank behind the one that found the blockhash valid may not know it yet.
    landing, _ = await _confirm_with_valid_read_at_500(solana_of, 499, 500)

    assert landing == TimedOut(seen_in_slot=None)


async def test_a_status_read_from_a_bank_older_than_the_expired_read_is_not_reported_expired(
    solana_of: Any,
) -> None:
    # A landing in slot 600 is not in the bank at slot 599.
    landing, _ = await _confirm_with_valid_read_at_500(solana_of, 600, 599)

    assert landing == TimedOut(seen_in_slot=None)


async def test_a_status_read_from_a_bank_older_than_the_valid_read_is_not_reported_expired(
    solana_of: Any,
) -> None:
    # A landing in slot 500 is not in the bank at slot 499.
    landing, _ = await _confirm_with_valid_read_at_500(solana_of, 500, 499)

    assert landing == TimedOut(seen_in_slot=None)


# 33-35: a sighting or a finding overrides expiry


async def test_a_transaction_seen_once_is_never_reported_expired(solana_of: Any) -> None:
    # Seen at processed in slot 501, on a branch the RPC node later left.
    rpc = LandingRpc.without_status([(500, True), (502, False)], [(502, False)], 502)
    rpc.statuses = [(500, _NULL), (501, _status(501, "processed")), (502, _NULL)]

    landing = await confirm_against(solana_of, rpc, SEVERAL_READS)

    assert landing == TimedOut(seen_in_slot=501)
    # Status reads went on after the one that saw it.
    assert rpc.count("status") >= 3, rpc.reads


async def test_a_blockhash_expired_only_at_processed_is_not_reported_expired(
    solana_of: Any,
) -> None:
    # The processed bank may sit on a branch that the cluster abandons; the finalized bank at
    # slot 610 still finds the blockhash valid.
    rpc = LandingRpc.without_status([(500, True), (640, False)], [(610, True)], 650)

    landing = await confirm_against(solana_of, rpc, SEVERAL_READS)

    assert landing == TimedOut(seen_in_slot=None)
    assert rpc.count("finalized") > 0, rpc.reads
    assert rpc.count("history") == 0, rpc.reads


async def test_a_landing_found_only_in_transaction_history_is_reported_landed(
    solana_of: Any,
) -> None:
    # The status reads without history miss a transaction rooted in slot 600; the history read
    # finds it.
    rpc = LandingRpc.without_status([(500, True), (640, False)], [(610, False)], 650)
    rpc.history = [(650, _status(600, "finalized"))]

    landing = await confirm_against(solana_of, rpc, replace(SEVERAL_READS, timeout=10.0))

    assert landing == Landed(slot=600, commitment=SwqosCommitment.FINALIZED)


# What the read is given


async def test_a_receipt_and_a_checked_transaction_ask_for_the_same_signature_and_blockhash(
    solana_of: Any,
) -> None:
    checked = check_transaction(_VECTORS["legacy_valid"])
    # `acknowledged` is not used here; the receipt's own transaction is what the read takes.
    receipt = SendReceipt(checked, SwqosRegion.LONDON, datetime.now(UTC), cast(Any, None))
    query = LandingQuery.from_transaction(checked)
    assert LandingQuery.from_receipt(receipt) == query
    assert query == LandingQuery(
        signature=checked.signature,
        recent_blockhash=checked.recent_blockhash,
        uses_durable_nonce=False,
    )
    asked: list[Any] = []
    for sent in (receipt, checked, query):
        rpc = LandingRpc.without_status([(500, True), (649, False)], [(610, False)], 650)
        rpc.statuses = [(500, _status(410, "confirmed"))]
        landing = await swqos_confirm(solana_of(rpc.handle), sent, SHORT)
        assert landing == Landed(slot=410, commitment=SwqosCommitment.CONFIRMED)
        asked.append(rpc.requests[0]["params"][0])
    assert asked == [[checked.signature]] * 3


def test_a_durable_nonce_transaction_makes_a_query_that_skips_the_blockhash() -> None:
    checked = check_transaction(_VECTORS["legacy_durable_nonce"])

    assert LandingQuery.from_transaction(checked).uses_durable_nonce is True


def test_the_default_options_are_a_confirmed_landing_read_of_ninety_seconds() -> None:
    options = ConfirmOptions()

    assert (
        options.commitment,
        options.timeout,
        options.poll_interval,
        options.initial_timeout,
    ) == (
        SwqosCommitment.CONFIRMED,
        90.0,
        0.4,
        5.0,
    )


@pytest.mark.parametrize("name", ["timeout", "poll_interval", "initial_timeout"])
@pytest.mark.parametrize("value", [-1.0, float("nan"), float("inf"), True, "1"])
def test_a_time_that_would_end_the_read_at_once_or_never_is_refused(name: str, value: Any) -> None:
    with pytest.raises(ValueError, match=name):
        ConfirmOptions(**{name: value})


def test_a_commitment_given_as_its_name_is_read_as_that_commitment() -> None:
    options = ConfirmOptions(commitment=cast(Any, "finalized"))

    assert options.commitment is SwqosCommitment.FINALIZED
    with pytest.raises(ValueError):
        ConfirmOptions(commitment=cast(Any, "rooted"))


# Errors


async def test_an_rpc_error_ends_the_read_as_an_rpc_confirm_error_with_its_next_step(
    solana_of: Any,
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        error = {"code": -32005, "message": "node is behind"}
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "error": error})

    with pytest.raises(SwqosConfirmError) as raised:
        await swqos_confirm(solana_of(handler), check_transaction(_VECTORS["legacy_valid"]), SHORT)

    error = raised.value
    assert error.kind is ConfirmErrorKind.RPC
    assert isinstance(error.cause, ErpcJsonRpcError)
    assert error.__cause__ is error.cause
    assert isinstance(error, SwqosError)
    assert error.next_step() == "Check the RPC endpoint and API key, then read the status again."
    assert str(error).endswith(error.next_step())
    assert "node is behind" in str(error)


async def test_an_http_failure_ends_the_read_as_an_rpc_confirm_error(solana_of: Any) -> None:
    with pytest.raises(SwqosConfirmError) as raised:
        await swqos_confirm(
            solana_of(lambda request: httpx.Response(503)),
            check_transaction(_VECTORS["legacy_valid"]),
            SHORT,
        )

    assert raised.value.kind is ConfirmErrorKind.RPC
    assert isinstance(raised.value.cause, ErpcHttpError)


async def test_an_rpc_error_from_the_history_read_ends_the_read(solana_of: Any) -> None:
    # An RPC that keeps no transaction history refuses the read that proves expiry.
    rpc = LandingRpc.without_status([(500, True), (649, False)], [(610, False)], 650)

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        if (
            body["method"] == "getSignatureStatuses"
            and body["params"][1]["searchTransactionHistory"]
        ):
            error = {"code": -32009, "message": "history is not kept"}
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "error": error})
        return rpc.handle(request)

    with pytest.raises(SwqosConfirmError) as raised:
        await swqos_confirm(
            solana_of(handler),
            check_transaction(_VECTORS["legacy_valid"]),
            replace(SEVERAL_READS, timeout=10.0),
        )

    assert raised.value.kind is ConfirmErrorKind.RPC
    assert "history is not kept" in str(raised.value)


@pytest.mark.parametrize(
    ("result", "method"),
    [
        ({"context": {"slot": 1}, "value": []}, "getSignatureStatuses"),
        ({"context": {"slot": 1}, "value": "no"}, "getSignatureStatuses"),
        ({"context": {}, "value": [None]}, "getSignatureStatuses"),
        (
            {"context": {"slot": 1}, "value": [{"slot": 1, "confirmationStatus": "rooted"}]},
            "getSignatureStatuses",
        ),
        (
            {"context": {"slot": 1}, "value": [{"confirmationStatus": "confirmed"}]},
            "getSignatureStatuses",
        ),
        ({"context": {"slot": True}, "value": [None]}, "getSignatureStatuses"),
        ([1], "getSignatureStatuses"),
    ],
)
async def test_a_status_answer_of_an_unexpected_shape_is_reported_with_its_method(
    solana_of: Any, result: Any, method: str
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "result": result})

    with pytest.raises(SwqosConfirmError) as raised:
        await swqos_confirm(solana_of(handler), check_transaction(_VECTORS["legacy_valid"]), SHORT)

    error = raised.value
    assert (error.kind, error.method) == (ConfirmErrorKind.UNEXPECTED_RESPONSE, method)
    assert error.next_step() == "Check that the endpoint is a Solana JSON-RPC endpoint."
    assert method in str(error)


@pytest.mark.parametrize(
    "answer",
    [
        {"context": {"slot": 500}, "value": "yes"},
        {"context": {"slot": 500}},
        {"value": True},
        {"context": {"slot": -1}, "value": True},
    ],
)
async def test_a_blockhash_answer_of_an_unexpected_shape_is_reported_with_its_method(
    solana_of: Any, answer: Any
) -> None:
    rpc = LandingRpc.without_status([(500, True)], [(500, True)], 500)

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        if body["method"] == "isBlockhashValid":
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "result": answer})
        return rpc.handle(request)

    with pytest.raises(SwqosConfirmError) as raised:
        await swqos_confirm(solana_of(handler), check_transaction(_VECTORS["legacy_valid"]), SHORT)

    assert (raised.value.kind, raised.value.method) == (
        ConfirmErrorKind.UNEXPECTED_RESPONSE,
        "isBlockhashValid",
    )


def test_a_confirm_error_refuses_to_be_built_without_the_field_its_kind_names() -> None:
    with pytest.raises(ValueError):
        SwqosConfirmError(ConfirmErrorKind.RPC)
    with pytest.raises(ValueError):
        SwqosConfirmError(ConfirmErrorKind.UNEXPECTED_RESPONSE)
