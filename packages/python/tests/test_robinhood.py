from __future__ import annotations

import pytest

from erpc_sdk.robinhood import create_robinhood_client


class _Transport:
    endpoint = "https://robinhood.example/"

    async def request(self, method: str, params: list[object], _options: object) -> str:
        self.last = (method, params)
        return "0x1237"


@pytest.mark.asyncio
async def test_robinhood_means_public_chain_reads() -> None:
    transport = _Transport()
    rpc = create_robinhood_client(transport).rpc
    await rpc.eth_chain_id().send()
    assert transport.last == ("eth_chainId", [])
