"""A call without `send` returns a request. When it is printed, it says how to send it."""

from __future__ import annotations

from erpc_sdk import ErpcClient, ErpcClientConfig, NearBlockReference, RpcBatchCall

VALUE = "a-value-of-the-caller"


async def test_a_request_says_how_to_send_it() -> None:
    final = NearBlockReference.final()
    calls: list[RpcBatchCall] = [
        {"method": method, "params": [VALUE]} for method in ("a", "b", "a", "c", "d")
    ]
    async with ErpcClient(ErpcClientConfig("the-api-key")) as erpc:
        for request, methods in (
            (erpc.solana.rpc.get_balance(VALUE), "'getBalance'"),
            (erpc.solana.rpc.raw("new", [VALUE]), "'new'"),
            (erpc.base.rpc.eth_get_code(VALUE), "'eth_getCode'"),
            (erpc.base.rpc.batch(calls), "'a', 'b', 'c', ..."),
            (erpc.base.rpc.batch(calls[:3]), "'a', 'b'"),
            (erpc.base.rpc.batch(["not a call"]), "it"),
            (erpc.bitcoin.rpc.get_block(VALUE), "'getblock'"),
            (erpc.bitcoin.rpc.decode_script(VALUE), "'decodescript'"),
            (erpc.bitcoin.rpc.batch(calls), "'a', 'b', 'c', ..."),
            (erpc.near.rpc.raw("new", [VALUE]), "'new'"),
            (erpc.near.rpc.status(), "'status'"),
            (erpc.near.rpc.block(final), "'block'"),
            (erpc.near.rpc.view_account(VALUE, final), "'query'"),
            (erpc.near.rpc.gas_price(VALUE), "'gas_price'"),
            (erpc.near.rpc.batch(calls), "'a', 'b', 'c', ..."),
            (erpc.tron.wallet.get_account(VALUE), "'/wallet/getaccount'"),
            (erpc.sui.grpc.get_balance("0x2", VALUE), "'/sui.rpc.v2.StateService/GetBalance'"),
        ):
            assert repr(request) == f"<{type(request).__name__}: await .send() to send {methods}>"
