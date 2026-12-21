from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
import pytest

import erpc_sdk
from erpc_sdk import (
    ErpcClient,
    ErpcClientConfig,
    ErpcConfigError,
    ErpcHttpError,
    ErpcInvalidResponseError,
    ErpcJsonRpcError,
    ErpcNotConfiguredError,
    NearAccessKeyReference,
    NearBlockReference,
    NearChunkReference,
    NearEpochReference,
    NearTransactionReference,
    NearWaitUntil,
    RpcEndpointConfig,
)

_ROOT = Path(__file__).resolve().parents[3]
_VECTORS = json.loads((_ROOT / "registry" / "fixtures" / "documented-rpc-vectors.json").read_text())
_SERVICES = pytest.mark.parametrize(
    "service", _VECTORS["services"], ids=lambda service: service["methodSetId"]
)
_CHAINS = pytest.mark.parametrize("chain", ["bitcoin", "near"])
_HOSTED = ErpcClientConfig("service-key")
# The methods of earlier releases, which have tests of their own.
_RELEASED = {
    "bitcoin-extended": {
        "estimate_smart_fee",
        "get_best_block_hash",
        "get_block",
        "get_block_count",
        "get_block_hash",
        "get_block_header",
        "get_blockchain_info",
        "get_mempool_info",
        "get_network_info",
        "get_raw_mempool",
        "get_raw_transaction",
        "get_tx_out",
    },
    "near-extended": {"block", "status", "view_account"},
}

Call = dict[str, Any]


@asynccontextmanager
async def _answering(
    reply: Callable[[Call], str], config: ErpcClientConfig = _HOSTED, status: int = 200
) -> AsyncIterator[tuple[ErpcClient, list[httpx.Request]]]:
    """A client whose endpoint answers with JSON text, and the requests it was sent."""
    sent: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        body = json.loads(request.content)
        if isinstance(body, list):
            return httpx.Response(status, text=f"[{','.join(reply(call) for call in body[::-1])}]")
        return httpx.Response(status, text=reply(body))

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler), follow_redirects=True)
    async with http, ErpcClient(config, http_client=http) as client:
        yield client, sent


def _envelope(result: str) -> Callable[[Call], str]:
    return lambda call: f'{{"jsonrpc":"2.0","id":{call["id"]},"result":{result}}}'


def _surface(client: ErpcClient, method_set_id: str) -> Any:
    return {
        "bitcoin-extended": client.bitcoin.rpc,
        "near-extended": client.near.rpc,
        "tron-wallet": client.tron.wallet,
        "tron-wallet-solidity": client.tron.wallet_solidity,
    }[method_set_id]


def _public(value: object) -> set[str]:
    return {name for name in dir(value) if not name.startswith("_")}


def _block(value: Any) -> NearBlockReference:
    if "finality" in value:
        return NearBlockReference(finality=value["finality"])
    block_id = value["blockId"]
    build = NearBlockReference.height if isinstance(block_id, int) else NearBlockReference.hash
    return build(block_id)


# Builds the reference a vector describes from its TypeScript form.
_REFERENCES: dict[str, Callable[[Any], object]] = {
    "near-access-keys": lambda keys: [
        NearAccessKeyReference(key["accountId"], key["publicKey"]) for key in keys
    ],
    "near-block": _block,
    "near-chunk": lambda value: (
        NearChunkReference.hash(value["chunkId"])
        if "chunkId" in value
        else NearChunkReference.in_block(value["blockId"], value["shardId"])
    ),
    "near-epoch": lambda value: (
        NearEpochReference.hash(value["epochId"])
        if "epochId" in value
        else NearEpochReference.of_block(value["blockId"])
    ),
    "near-transaction": lambda value: (
        NearTransactionReference.hash(value["hash"], value["senderAccountId"])
        if "hash" in value
        else NearTransactionReference.signed(value["signedTxBase64"])
    ),
    "near-wait-until": NearWaitUntil,
}


def _arguments(method: Any) -> list[Any]:
    return [
        _REFERENCES.get(kind, lambda value: value)(value)
        for kind, value in zip(method["parameterTypes"], method["arguments"], strict=True)
    ]


@_SERVICES
async def test_offers_exactly_the_documented_methods(service: Any) -> None:
    async with _answering(_envelope("{}")) as (client, _):
        generic = {"batch", "raw", "request"} if service["batchLimit"] else set()
        names = {method["publicNames"]["python"] for method in service["methods"]}
        released = _RELEASED.get(service["methodSetId"], set())
        assert _public(_surface(client, service["methodSetId"])) == (
            names | released | generic | {"endpoint"}
        )
        if service["batchLimit"]:
            constant = f"{service['methodSetId'].split('-')[0].upper()}_RPC_METHODS"
            assert getattr(erpc_sdk, constant) == tuple(service["wireOperations"])


@_SERVICES
async def test_sends_each_method_once_with_its_documented_parameters(service: Any) -> None:
    hosted_http = service["batchLimit"] is None
    results = {method["wireOperation"]: method["resultJson"] for method in service["methods"]}
    result = ""

    def reply(call: Call) -> str:
        return result if hosted_http else _envelope(result)(call)

    async with _answering(reply) as (client, sent):
        for method in service["methods"]:
            result = results[method["wireOperation"]]
            call = getattr(
                _surface(client, service["methodSetId"]), method["publicNames"]["python"]
            )
            arguments = _arguments(method)
            for given, params in (
                (arguments, method["params"]),
                (arguments[: method["requiredCount"]], method["requiredParams"]),
            ):
                sent.clear()
                assert await call(*given).send() == json.loads(result)
                assert len(sent) == 1
                body = json.loads(sent[0].content)
                if hosted_http:
                    url = f"https://tron.erpc.global{method['wireOperation']}?api-key=service-key"
                    assert str(sent[0].url) == url
                    assert body == params
                else:
                    assert (body["method"], body["params"]) == (method["wireOperation"], params)


@_SERVICES
async def test_rejects_a_typed_result_of_the_wrong_json_type(service: Any) -> None:
    async with _answering(_envelope('{"unexpected":1}')) as (client, _):
        for method in service["methods"]:
            if method["result"] == "json":
                continue
            call = getattr(
                _surface(client, service["methodSetId"]), method["publicNames"]["python"]
            )
            with pytest.raises(ErpcInvalidResponseError):
                await call(*_arguments(method)).send()


async def test_an_omitted_middle_bitcoin_argument_is_null_and_one_string_is_no_list() -> None:
    async with _answering(_envelope('"id"')) as (client, sent):
        rpc = client.bitcoin.rpc
        await rpc.send_raw_transaction("00", max_burn_amount=Decimal("0.00000001")).send()
        assert sent[0].content.endswith(b'"params":["00",null,0.00000001]}')
        with pytest.raises(ErpcConfigError):
            rpc.get_tx_out_proof("transaction-id")
        assert len(sent) == 1


@_CHAINS
async def test_generic_calls_return_exact_json_and_request_knows_only_documented_names(
    chain: str,
) -> None:
    async with _answering(_envelope('{"n":9007199254740993,"d":1.10}')) as (client, sent):
        rpc = getattr(client, chain).rpc
        documented = {"bitcoin": "getdifficulty", "near": "gas_price"}[chain]
        exact = {"n": 9007199254740993, "d": Decimal("1.10")}
        assert await rpc.request(documented).send() == exact
        assert await rpc.raw("custom_method", {"named": Decimal("0.10")}).send() == exact
        assert [json.loads(item.content)["params"] for item in sent] == [[], {"named": 0.1}]
        with pytest.raises(ErpcConfigError):
            rpc.request("custom_method")


@_CHAINS
async def test_sends_one_batch_in_call_order_and_refuses_101_calls(chain: str) -> None:
    async with _answering(lambda call: _envelope(str(call["id"]))(call)) as (client, sent):
        rpc = getattr(client, chain).rpc
        assert await rpc.batch([{"method": "status"}] * 100).send() == list(range(1, 101))
        assert json.loads(sent[0].content)[0]["params"] == []
        with pytest.raises(ErpcInvalidResponseError):
            await rpc.batch([{"method": "status"}] * 101).send()
        assert await rpc.batch([]).send() == []
        assert len(sent) == 1


@_CHAINS
@pytest.mark.parametrize("ids", [(1,), (1, 1), (1, 3), (1, 2, 2)])
async def test_refuses_a_batch_answer_without_every_id_exactly_once(
    chain: str, ids: tuple[int, ...]
) -> None:
    answer = json.dumps([{"jsonrpc": "2.0", "id": item, "result": "x"} for item in ids])
    http = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, text=answer))
    )
    async with http, ErpcClient(_HOSTED, http_client=http) as client:
        with pytest.raises(ErpcInvalidResponseError):
            await getattr(client, chain).rpc.batch([{"method": "a"}, {"method": "b"}]).send()


@_CHAINS
@pytest.mark.parametrize("whole", [False, True])
async def test_raises_a_batch_error_without_the_api_key(chain: str, whole: bool) -> None:
    error = {"code": -32000, "message": "no service-key", "data": {"key": "service-key"}}
    answer: Any = {"jsonrpc": "2.0", "id": None if whole else 1, "error": error}
    http = httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda _: httpx.Response(200, json=answer if whole else [answer])
        )
    )
    async with http, ErpcClient(_HOSTED, http_client=http) as client:
        with pytest.raises(ErpcJsonRpcError) as captured:
            await getattr(client, chain).rpc.batch([{"method": "a"}]).send()
    assert captured.value.rpc_code == -32000
    assert "service-key" not in f"{captured.value!r} {captured.value.data!r}"


_FORMS = [(kind, form) for kind, forms in _VECTORS["nearSelectors"].items() for form in forms]
_CALLERS: dict[str, Callable[[Any, Any], Any]] = {
    "near-access-keys": lambda rpc, keys: rpc.experimental_single_access_key_changes(
        keys, NearBlockReference.final()
    ),
    "near-block": lambda rpc, block: rpc.view_code("alice.near", block),
    "near-block-id": lambda rpc, block: rpc.gas_price(block),
    "near-chunk": lambda rpc, chunk: rpc.chunk(chunk),
    "near-epoch": lambda rpc, epoch: rpc.validators(epoch),
    "near-transaction": lambda rpc, transaction: rpc.tx(transaction),
    "near-wait-until": lambda rpc, status: rpc.send_tx("c2lnbmVk", status),
}


@pytest.mark.parametrize(("kind", "form"), _FORMS)
async def test_sends_every_form_of_a_near_reference(kind: str, form: Any) -> None:
    async with _answering(_envelope("{}")) as (client, sent):
        argument = _REFERENCES.get(kind, lambda value: value)(form["argument"])
        await _CALLERS[kind](client.near.rpc, argument).send()
        params = json.loads(sent[0].content)["params"]
        if isinstance(params, list):
            assert params == list(form["params"].values())
        else:
            assert params.items() >= form["params"].items()


async def test_refuses_an_invalid_near_reference_before_sending() -> None:
    class Injected(NearChunkReference):
        pass

    async with _answering(_envelope("{}")) as (client, sent):
        rpc = client.near.rpc
        calls: list[Callable[[], object]] = [
            lambda: NearChunkReference(),
            lambda: NearChunkReference(chunk_id="a", block_id="b", shard_id=0),
            lambda: NearChunkReference(block_id="b"),
            lambda: NearEpochReference(),
            lambda: NearEpochReference(epoch_id="a", block_id=1),
            lambda: NearTransactionReference(tx_hash="a"),
            lambda: NearTransactionReference("a", "alice.near", "c2lnbmVk"),
            lambda: NearAccessKeyReference("alice.near", ""),
            lambda: rpc.chunk(Injected(chunk_id="a")),
            lambda: rpc.view_code("alice.near", NearBlockReference()),
            lambda: rpc.validators({"epoch_id": "a"}),  # type: ignore[arg-type]
            lambda: rpc.send_tx("c2lnbmVk", "SOON"),
            lambda: rpc.gas_price(-1),
            lambda: rpc.gas_price(2**64),
            lambda: rpc.gas_price(True),
            lambda: rpc.experimental_receipt_to_tx("receipt", shard_id=-1),
        ]
        for call in calls:
            with pytest.raises(ErpcConfigError):
                call()
        assert sent == []


async def test_tron_http_keeps_every_digit_of_an_integer_in_both_directions() -> None:
    async with _answering(lambda _: '{"balance":9223372036854775807,"fee":0.10}') as (client, sent):
        body = {"call_value": 9223372036854775807}
        result = await client.tron.wallet.trigger_constant_contract(body).send()
        assert result == {"balance": 9223372036854775807, "fee": Decimal("0.10")}
        assert sent[0].content == b'{"call_value":9223372036854775807}'
        with pytest.raises(ErpcConfigError):
            client.tron.wallet.estimate_energy([])  # type: ignore[arg-type]


@pytest.mark.parametrize("whole_batch", [False, True])
@pytest.mark.parametrize(
    "chain", ["avalanche", "bitcoin", "ethereum", "near", "polygon", "solana", "tron"]
)
async def test_errors_carry_no_spelling_of_a_direct_endpoint_credential(
    chain: str, whole_batch: bool
) -> None:
    echoes = [
        *("alpha+one%2Ftwo", "alpha+one/two", "alpha%2Bone%2ftwo", "bravo%2Fthree"),
        *("bravo/three", "charlie%2Ffour", "charlie/four", "delta-five", "echo-six"),
        *("fox6", "%3Dfox6", "%2Ffox6", "\\u0026fox6", "\\nfox6"),
    ]
    revert = "0x08c379a0" + "1".zfill(64)
    error = {"code": -32000, "message": " ".join(echoes), "data": [revert, *echoes]}

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        if isinstance(body, list) and not whole_batch:
            answers = [{"jsonrpc": "2.0", "id": call["id"], "error": error} for call in body]
            return httpx.Response(200, json=answers)
        identifier = None if isinstance(body, list) else body["id"]
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": identifier, "error": error})

    endpoint = RpcEndpointConfig(
        "https://node.example/evm/1/alpha+one%2Ftwo?bravo%2Fthree&key=charlie%2Ffour&tag=fox6",
        headers={"Authorization": "Token delta-five", "X-Node-Key": "Bearer echo-six"},
    )
    field = "avalanche_c_rpc" if chain == "avalanche" else f"{chain}_rpc"
    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    async with http, ErpcClient(ErpcClientConfig(**{field: endpoint}), http_client=http) as client:
        rpc = getattr(client, chain).rpc
        for pending in (rpc.raw("a"), rpc.batch([{"method": "a"}])):
            with pytest.raises(ErpcJsonRpcError) as captured:
                await pending.send()
            data = captured.value.data
            assert isinstance(data, list) and data[0] == revert
            shown = f"{captured.value!r} {captured.value} {data!r}"
            assert not re.search("alpha|bravo|charlie|delta|echo|fox6", shown)


async def test_tron_http_uses_a_direct_url_with_its_own_query_and_headers_only() -> None:
    config = ErpcClientConfig(
        headers={"x-global": "global"},
        tron_http=RpcEndpointConfig(
            "https://node.example/v1/path-secret?token=a%2Fb", headers={"x-node": "header-secret"}
        ),
    )
    async with _answering(lambda _: "{}", config) as (client, sent):
        await client.tron.wallet_solidity.get_now_block().send()
        assert [(str(item.url), item.content) for item in sent] == [
            (
                "https://node.example/v1/path-secret/walletsolidity/getnowblock?token=a%2Fb",
                b"{}",
            )
        ]
        assert sent[0].headers["x-node"] == "header-secret"
        assert "x-global" not in sent[0].headers
        assert client.tron.wallet.endpoint == "https://node.example/"
        with pytest.raises(ErpcNotConfiguredError):
            await client.tron.rpc.eth_chain_id().send()
        assert not re.search("secret|a%2Fb", f"{config!r} {client.tron!r}")


@pytest.mark.parametrize("api_key", ["service-key", None])
async def test_tron_http_stays_unconfigured_when_only_the_json_rpc_url_is_direct(
    api_key: str | None,
) -> None:
    config = ErpcClientConfig(api_key, tron_rpc=RpcEndpointConfig("https://node.example/jsonrpc"))
    async with _answering(lambda _: "{}", config) as (client, sent):
        for wallet in (client.tron.wallet, client.tron.wallet_solidity):
            with pytest.raises(ErpcNotConfiguredError) as captured:
                await wallet.get_now_block().send()
            assert captured.value.namespace == "tron.wallet"
            assert wallet.endpoint == ""
        assert sent == []


def test_tron_http_takes_no_websocket_url() -> None:
    endpoint = RpcEndpointConfig("https://node.example", "wss://node.example")
    with pytest.raises(ErpcConfigError):
        ErpcClientConfig("service-key", tron_http=endpoint)


async def test_tron_http_reports_a_failed_broadcast_once_and_returns_an_error_answer() -> None:
    for status in (307, 502):
        async with _answering(lambda _: "{}", status=status) as (client, sent):
            with pytest.raises(ErpcHttpError) as captured:
                await client.tron.wallet.broadcast_hex("00").send()
            assert captured.value.status == status
            assert len(sent) == 1
            assert "service-key" not in f"{captured.value!r}"
    async with _answering(lambda _: '{"Error":"bad address"}') as (client, _):
        assert await client.tron.wallet.get_account("41").send() == {"Error": "bad address"}
