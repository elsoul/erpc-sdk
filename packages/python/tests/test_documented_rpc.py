from __future__ import annotations

import asyncio
import json
import re
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import pytest
from websockets.asyncio.server import ServerConnection, serve
from websockets.http11 import Request, Response

import erpc_sdk
import erpc_sdk.subscriptions as subscription_module
from erpc_sdk import (
    ErpcClient,
    ErpcClientConfig,
    ErpcHttpError,
    ErpcInvalidResponseError,
    ErpcJsonRpcError,
    ErpcNotConfiguredError,
    ErpcTransportError,
    RpcEndpointConfig,
)

_ROOT = Path(__file__).resolve().parents[3]
_VECTORS = json.loads((_ROOT / "registry" / "fixtures" / "documented-rpc-vectors.json").read_text())
_METHODS = {vector["wireOperation"]: vector for vector in _VECTORS["methods"]}
_GENERIC = {"endpoint", "raw", "request", "batch"}
_CHAINS = pytest.mark.parametrize(
    "chain", _VECTORS["clients"], ids=lambda chain: chain["namespace"]
)

Call = dict[str, Any]


@asynccontextmanager
async def _answering(
    result_json: Callable[[Call], str], config: ErpcClientConfig | None = None
) -> AsyncIterator[tuple[ErpcClient, list[Any]]]:
    """A client whose endpoint answers with JSON text, and the bodies it was sent."""
    sent: list[Any] = []

    def reply(call: Call) -> str:
        return f'{{"jsonrpc":"2.0","id":{call["id"]},"result":{result_json(call)}}}'

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        sent.append(body)
        if isinstance(body, list):
            return httpx.Response(200, text=f"[{','.join(reply(call) for call in body[::-1])}]")
        return httpx.Response(200, text=reply(body))

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    client = ErpcClient(config or ErpcClientConfig("documented-key"), http_client=http)
    try:
        yield client, sent
    finally:
        await client.close()
        await http.aclose()


def _rpc(client: ErpcClient, namespace: str) -> Any:
    return getattr(client, namespace.removesuffix(".rpc")).rpc


def _snake(name: str) -> str:
    return re.sub(r"[A-Z]", lambda letter: f"_{letter[0].lower()}", name)


@_CHAINS
async def test_offers_exactly_the_documented_methods_and_sends_each_once(chain: Any) -> None:
    async with _answering(lambda call: _METHODS[call["method"]]["resultJson"]) as (client, sent):
        rpc = _rpc(client, chain["namespace"])
        names = {_METHODS[wire]["publicNames"]["python"] for wire in chain["wireOperations"]}
        assert {name for name in dir(rpc) if not name.startswith("_")} == names | _GENERIC
        constant = f"{chain['namespace'].removesuffix('.rpc').upper()}_RPC_METHODS"
        assert getattr(erpc_sdk, constant) == tuple(chain["wireOperations"])

        for wire in chain["wireOperations"]:
            vector = _METHODS[wire]
            method = getattr(rpc, vector["publicNames"]["python"])
            keywords = map(_snake, vector["parameterNames"])
            required = vector["params"][: vector["requiredCount"]]
            sent.clear()
            for pending in (
                method(**dict(zip(keywords, vector["params"], strict=True))),
                method(*required),
            ):
                assert await pending.send() == json.loads(vector["resultJson"])
            assert [(body["method"], body["params"]) for body in sent] == [
                (wire, vector["params"]),
                (wire, required),
            ]


@_CHAINS
async def test_sends_one_batch_in_call_order_and_refuses_one_above_the_limit(chain: Any) -> None:
    async with _answering(lambda call: str(call["id"])) as (client, sent):
        rpc = _rpc(client, chain["namespace"])
        limit = chain["batchLimit"]
        call = {"method": "eth_chainId", "params": []}
        assert await rpc.batch([call] * limit).send() == list(range(1, limit + 1))
        assert await rpc.batch([]).send() == []
        with pytest.raises(ErpcInvalidResponseError):
            await rpc.batch([call] * (limit + 1)).send()
        assert len(sent) == 1


async def _answer_with_paths(sent: list[Any]) -> ErpcClient:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        calls = body if isinstance(body, list) else [body]
        sent.extend((request.url.path, call["method"], call.get("params")) for call in calls)
        replies = [
            {"jsonrpc": "2.0", "id": call["id"], "result": _result(call["method"])}
            for call in calls
        ]
        return httpx.Response(200, json=replies if isinstance(body, list) else replies[0])

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return ErpcClient(ErpcClientConfig("documented-key"), http_client=http)


def _result(method: str) -> Any:
    return json.loads(_METHODS[method]["resultJson"]) if method in _METHODS else None


@pytest.mark.parametrize("chain", _VECTORS["extras"], ids=lambda chain: chain["namespace"])
async def test_ethereum_and_avalanche_send_their_other_methods_once(chain: Any) -> None:
    sent: list[Any] = []
    client = await _answer_with_paths(sent)
    name = chain["namespace"].removesuffix(".rpc")
    path = {"avalanche": "/ava/ext/bc/C/rpc", "ethereum": "/eth"}[name]
    offered = tuple(chain["wireOperations"])
    assert getattr(erpc_sdk, f"{name.upper()}_EXTRA_RPC_METHODS") == offered
    rpc = _rpc(client, chain["namespace"])
    for wire in offered:
        vector = _METHODS[wire]
        method = getattr(rpc, vector["publicNames"]["python"])
        keywords = map(_snake, vector["parameterNames"])
        required = vector["params"][: vector["requiredCount"]]
        sent.clear()
        for pending in (
            method(**dict(zip(keywords, vector["params"], strict=True))),
            method(*required),
        ):
            assert await pending.send() == _result(wire)
        assert sent == [(path, wire, vector["params"]), (path, wire, required)]
    other = {"avalanche": "trace_call", "ethereum": "eth_get_asset_balance"}[name]
    assert not hasattr(rpc, other)
    await client.close()


async def test_avalanche_sends_a_native_raw_call_to_the_shared_path() -> None:
    sent: list[Any] = []
    client = await _answer_with_paths(sent)
    calls: list[Any] = [{"method": "eth_chainId"}, {"method": "eth_accounts"}]
    await client.avalanche.rpc.batch(calls).send()
    await client.avalanche.rpc.raw("platform.getHeight", {}).send()
    await client.avalanche.p_chain.request("getHeight").send()
    assert [(method, path) for path, method, _ in sent] == [
        ("eth_chainId", "/ava/ext/bc/C/rpc"),
        ("eth_accounts", "/ava/ext/bc/C/rpc"),
        ("platform.getHeight", "/ava"),
        ("platform.getHeight", "/ava"),
    ]
    await client.close()


async def test_undocumented_parameters_are_sent_as_given() -> None:
    async with _answering(lambda _: "{}") as (client, sent):
        await client.hyperliquid.rpc.hl_get_block("0x1", {"full": True}, None).send()
        assert sent[0]["params"] == ["0x1", {"full": True}, None]


async def test_a_skipped_middle_argument_is_sent_as_null() -> None:
    async with _answering(lambda _: '"0x"') as (client, sent):
        override = {"0xabc": {"balance": "0x1"}}
        await client.polygon.rpc.eth_call({"to": "0xabc"}, state_override=override).send()
        assert sent[0]["params"] == [{"to": "0xabc"}, None, override]


async def test_a_documented_result_of_the_wrong_json_type_is_returned_only_by_raw() -> None:
    wrong = {
        "hex": "1",
        "nullable-hex": "1",
        "string": "null",
        "boolean": "1",
        "address-list": '["0x1", 1]',
    }
    checked = set()
    async with _answering(lambda call: wrong[_METHODS[call["method"]]["result"]]) as (client, _):
        for rpc, chain in ((client.kaia.rpc, "kaia"), (client.base.rpc, "base")):
            wires = next(
                item["wireOperations"]
                for item in _VECTORS["clients"]
                if item["namespace"] == f"{chain}.rpc"
            )
            for wire in wires:
                vector = _METHODS[wire]
                if vector["result"] not in wrong:
                    continue
                checked.add(vector["result"])
                method = getattr(rpc, vector["publicNames"]["python"])
                for pending in (method(*vector["params"]), rpc.request(wire, [])):
                    with pytest.raises(ErpcInvalidResponseError):
                        await pending.send()
                assert await rpc.raw(wire, []).send() == json.loads(wrong[vector["result"]])
    assert checked == set(wrong)


async def test_raw_sends_any_method_while_request_accepts_only_documented_ones() -> None:
    async with _answering(lambda _: '{"height":9007199254740993}') as (client, sent):
        raw = client.monad.rpc.raw("custom_method", {"named": 1})
        assert await raw.send() == {"height": 9007199254740993}
        assert await client.monad.rpc.request("eth_syncing").send() == {"height": 9007199254740993}
        assert sent == [
            {"jsonrpc": "2.0", "id": 1, "method": "custom_method", "params": {"named": 1}},
            {"jsonrpc": "2.0", "id": 2, "method": "eth_syncing"},
        ]
        with pytest.raises(erpc_sdk.ErpcConfigError):
            client.monad.rpc.request("custom_method")


async def test_a_signed_transaction_is_sent_once_and_its_redirect_is_not_followed() -> None:
    urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        urls.append(str(request.url))
        return httpx.Response(307, headers={"location": "https://redirect.example/"})

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler), follow_redirects=True)
    async with http, ErpcClient(ErpcClientConfig("key"), http_client=http) as client:
        with pytest.raises(ErpcHttpError):
            await client.arc.rpc.eth_send_raw_transaction("0x02").send()
        assert urls == ["https://arc.erpc.global/?api-key=key"]


@pytest.mark.parametrize(
    "config",
    [
        ErpcClientConfig("node-secret"),
        ErpcClientConfig(
            kaia_rpc=RpcEndpointConfig(
                "https://node.example/?token=node-secret", headers={"x-token": "node-secret"}
            )
        ),
    ],
)
async def test_batch_and_raw_errors_carry_no_credential(config: ErpcClientConfig) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        error = {"code": -32000, "message": "node-secret", "data": {"node-secret": "node-secret"}}
        if isinstance(body, list):
            return httpx.Response(200, json=[{"id": call["id"], "error": error} for call in body])
        return httpx.Response(200, json={"id": body["id"], "error": error})

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    async with http, ErpcClient(config, http_client=http) as client:
        rpc = client.kaia.rpc
        for pending in (rpc.raw("custom_method"), rpc.batch([{"method": "eth_chainId"}])):
            with pytest.raises(ErpcJsonRpcError) as captured:
                await pending.send()
            assert "node-secret" not in f"{captured.value} {captured.value.data!r}"
            assert "node-secret" not in f"{pending!r} {client.kaia!r} {rpc.endpoint}"


class _Connection:
    """A WebSocket that gives every request the same answer."""

    def __init__(self, answer: dict[str, Any] | None = None) -> None:
        self.closed = False
        self._answer = answer or {"result": "0xsub"}
        self._messages: asyncio.Queue[dict[str, Any]] = asyncio.Queue()

    def __aiter__(self) -> _Connection:
        return self

    async def __anext__(self) -> str:
        return json.dumps(await self._messages.get())

    async def send(self, raw: str) -> None:
        await self._messages.put({"id": json.loads(raw)["id"], **self._answer})

    async def push_head(self) -> None:
        head = {"subscription": "0xsub", "result": {"number": "0x1"}}
        await self._messages.put({"method": "eth_subscription", "params": head})

    async def close(self) -> None:
        self.closed = True


async def test_base_subscriptions_use_the_hosted_root_or_the_direct_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    connections: dict[str, _Connection] = {}

    async def connect(url: str, *, open_timeout: float) -> _Connection:
        del open_timeout
        return connections.setdefault(url, _Connection())

    monkeypatch.setattr(subscription_module, "_DirectConnect", connect)
    node = "https://node.example/rpc"
    async with (
        ErpcClient(ErpcClientConfig("base-key")) as hosted,
        ErpcClient(
            ErpcClientConfig(base_rpc=RpcEndpointConfig(node, "wss://node.example/socket"))
        ) as direct,
        ErpcClient(ErpcClientConfig("base-key", base_rpc=RpcEndpointConfig(node))) as http_only,
    ):
        for client in (hosted, direct):
            heads = await client.base.subscriptions.subscribe("newHeads")
            await list(connections.values())[-1].push_head()
            async with asyncio.timeout(5):
                assert await anext(heads) == {"number": "0x1"}
        with pytest.raises(ErpcNotConfiguredError) as captured:
            await http_only.base.subscriptions.subscribe("newHeads")
        assert captured.value.namespace == "base.subscriptions"
    assert list(connections) == [
        "wss://base.erpc.global/?api-key=base-key",
        "wss://node.example/socket",
    ]
    assert all(connection.closed for connection in connections.values())


async def test_base_subscriptions_never_show_the_path_of_a_direct_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    error = {"code": -32000, "message": "no path-secret", "data": {"url": "/v1/path-secret"}}
    connection = _Connection({"error": error})

    async def connect(url: str, *, open_timeout: float) -> _Connection:
        assert url == "wss://node.example:8443/v1/path-secret"
        return connection

    monkeypatch.setattr(subscription_module, "_DirectConnect", connect)
    config = ErpcClientConfig(
        base_rpc=RpcEndpointConfig(
            "https://node.example/rpc", "wss://node.example:8443/v1/path-secret"
        )
    )
    async with ErpcClient(config) as client:
        subscriptions = client.base.subscriptions
        assert subscriptions.endpoint == "wss://node.example:8443/"
        with pytest.raises(ErpcJsonRpcError) as captured:
            await subscriptions.subscribe("newHeads")
        shown = f"{captured.value!r} {captured.value} {captured.value.data!r}"
        assert "path-secret" not in f"{shown} {config!r} {client.base!r} {subscriptions!r}"
    assert "path-secret" not in repr(config.base_rpc)


async def test_a_websocket_redirect_never_receives_the_transaction() -> None:
    reached: list[str] = []

    async def record(connection: ServerConnection) -> None:
        reached.append(connection.request.path if connection.request else "")

    async with serve(record, "127.0.0.1", 0) as other:
        host = f"ws://127.0.0.1:{next(iter(other.sockets)).getsockname()[1]}/stolen"

        def redirect(connection: ServerConnection, request: Request) -> Response:
            del request
            response = connection.respond(307, "")
            response.headers["Location"] = host
            return response

        async with serve(record, "127.0.0.1", 0, process_request=redirect) as node:
            url = f"ws://127.0.0.1:{next(iter(node.sockets)).getsockname()[1]}/v1"
            config = ErpcClientConfig(base_rpc=RpcEndpointConfig("https://node.example", url))
            async with ErpcClient(config) as client:
                with pytest.raises(ErpcTransportError):
                    await client.base.subscriptions.raw("eth_sendRawTransaction", ["0x00"])
    assert reached == []
