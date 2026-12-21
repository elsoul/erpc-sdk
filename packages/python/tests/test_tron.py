from __future__ import annotations

from erpc_sdk.base import BaseRpcClient
from erpc_sdk.tron import TronClient, TronRpcClient, create_tron_client


class _Transport:
    endpoint = "https://tron.example/"

    async def request(self, method: str, params: list[object], _options: object) -> str:
        self.last = (method, params)
        return "0x2b6653dc"


async def test_tron_keeps_provider_root_and_raw_address_values() -> None:
    transport = _Transport()
    rpc = create_tron_client(transport).rpc
    assert rpc.endpoint == "https://tron.example/"
    await rpc.eth_get_balance("0x41abcdef", "latest").send()
    assert transport.last == ("eth_getBalance", ["0x41abcdef", "latest"])


def test_a_tron_client_can_be_built_and_compared_from_its_rpc_client_alone() -> None:
    rpc = create_tron_client(_Transport()).rpc
    assert isinstance(rpc, TronRpcClient)
    assert not isinstance(rpc, BaseRpcClient)
    client = TronClient(rpc)
    assert client == TronClient(rpc=rpc)
    assert client.wallet.endpoint == client.wallet_solidity.endpoint == ""
