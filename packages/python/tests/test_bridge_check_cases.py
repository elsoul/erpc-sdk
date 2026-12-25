"""The shared check cases of the bridge.

Each one changes documents that pass as they are: what the caller gives, or what the
servers answer.
"""

from __future__ import annotations

import asyncio
import json
import time
import traceback
from pathlib import Path
from typing import Any

import httpx
import pytest

from erpc_sdk import BridgeError, BridgeErrorCode, create_mayan_swift_v2_bridge_client

_FIXTURE_PATH = Path(__file__).parents[3] / "registry/fixtures/mayan-swift-v2-check-cases.json"
_FIXTURE = json.loads(_FIXTURE_PATH.resolve().read_text(encoding="utf-8"))
_METHODS = {
    "quote": "quote_exact_input",
    "build": "build_unsigned",
    "status": "get_status",
    "prepareSourceSwap": "prepare_source_swap",
    "buildLocalUnsigned": "build_local_unsigned",
}


def _changed_texts(base: dict[str, Any], entry: dict[str, Any]) -> dict[str, str]:
    texts = dict(base["texts"])
    for change in entry["replace"]:
        name, before = change["text"], change["from"]
        assert texts[name].count(before) == 1, entry["caseId"]
        texts[name] = texts[name].replace(before, change["to"] * change.get("times", 1))
    return texts


async def _run(base: dict[str, Any], entry: dict[str, Any]) -> tuple[str, str | None, int]:
    """What the client says to a case, why, and after how many requests."""
    texts = _changed_texts(base, entry)
    request = json.loads(texts["request"])
    if "signedQuote" in texts and request["quote"] is not None:
        request["quote"]["rawSignedQuoteJson"] = texts["signedQuote"]
    requests = 0

    def answer_next(_: httpx.Request) -> httpx.Response:
        nonlocal requests
        requests += 1
        status = entry.get("status", 200) if requests == entry["requests"] else 200
        text = texts[base["answers"][requests - 1]]
        return httpx.Response(status, content=text.encode())

    transport = httpx.MockTransport(answer_next)
    async with httpx.AsyncClient(transport=transport) as http_client:
        try:
            client = create_mayan_swift_v2_bridge_client(
                json.loads(texts["config"]), http_client=http_client
            )
            await getattr(client, _METHODS[base["method"]])(request)
        except BridgeError as error:
            return error.code.value, error.reason, requests
        except Exception as error:
            return repr(error), None, requests
    return "success", None, requests


def test_every_check_case_gets_the_shared_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(time, "time", lambda: float(_FIXTURE["nowSeconds"]))
    bases = {base["baseId"]: base for base in _FIXTURE["bases"]}

    async def run_all() -> dict[str, tuple[str, str | None, int]]:
        return {
            entry["caseId"]: await _run(bases[entry["base"]], entry) for entry in _FIXTURE["cases"]
        }

    actual = asyncio.run(run_all())
    expected = {
        entry["caseId"]: (entry["expected"], entry.get("reason"), entry["requests"])
        for entry in _FIXTURE["cases"]
    }
    others = {
        case_id: (actual[case_id], answer)
        for case_id, answer in expected.items()
        if actual[case_id] != answer
    }
    assert others == {}


async def test_a_balance_that_is_true_is_no_number(monkeypatch: pytest.MonkeyPatch) -> None:
    """`True` is an `int` in Python."""
    monkeypatch.setattr(time, "time", lambda: float(_FIXTURE["nowSeconds"]))
    bases = {base["baseId"]: base for base in _FIXTURE["bases"]}
    base = bases["local-build-eurc-solana-to-ethereum"]
    answer = json.loads(base["texts"]["swapAccounts"])
    answer["result"]["value"][0]["lamports"] = True
    texts = {**base["texts"], "swapAccounts": json.dumps(answer)}
    actual = await _run({**base, "texts": texts}, {"replace": [], "requests": 4})
    assert actual == ("BRIDGE_SOURCE_RPC_INVALID_RESPONSE", None, 4)


async def test_a_node_address_that_cannot_be_used_gives_a_bridge_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The settings take no login in an address. Nothing that a program prints may show it."""
    monkeypatch.setattr(time, "time", lambda: float(_FIXTURE["nowSeconds"]))
    bases = {base["baseId"]: base for base in _FIXTURE["bases"]}
    texts = bases["local-build-usdc-ethereum-to-solana"]["texts"]
    request = json.loads(texts["request"])
    request["quote"]["rawSignedQuoteJson"] = texts["signedQuote"]
    config = json.loads(texts["config"].replace("https://", "https://name:secret@"))
    transport = httpx.MockTransport(lambda _: pytest.fail("a request was sent"))
    async with httpx.AsyncClient(transport=transport) as http_client:
        client = create_mayan_swift_v2_bridge_client(config, http_client=http_client)
        with pytest.raises(BridgeError) as caught:
            await client.build_local_unsigned(request)
    assert caught.value.code is BridgeErrorCode.SOURCE_RPC_INVALID_RESPONSE
    assert "secret" not in "".join(traceback.format_exception(caught.value))
