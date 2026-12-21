from __future__ import annotations

import pytest

from erpc_sdk.hyperliquid import create_hyperliquid_client


class _Transport:
    endpoint = "https://hyperliquid.example/"

    async def request(self, method: str, params: list[object], _options: object) -> str:
        self.last = (method, params)
        return "0x3e7"


@pytest.mark.asyncio
async def test_hyperliquid_targets_hyperevm() -> None:
    transport = _Transport()
    rpc = create_hyperliquid_client(transport).rpc
    await rpc.eth_chain_id().send()
    assert transport.last == ("eth_chainId", [])
