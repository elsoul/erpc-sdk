from __future__ import annotations

import pytest

from erpc_sdk.soneium import create_soneium_client


class _Transport:
    endpoint = "https://soneium.example/"

    async def request(self, method: str, params: list[object], _options: object) -> str:
        self.last = (method, params)
        return "0x0"


@pytest.mark.asyncio
async def test_soneium_sends_an_empty_parameter_list() -> None:
    transport = _Transport()
    rpc = create_soneium_client(transport).rpc
    await rpc.eth_chain_id().send()
    assert transport.last == ("eth_chainId", [])
