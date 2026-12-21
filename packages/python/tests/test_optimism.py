from __future__ import annotations

import pytest

from erpc_sdk.optimism import create_optimism_client


class _Transport:
    endpoint = "https://optimism.example/"

    async def request(self, method: str, params: list[object], _options: object) -> str:
        self.last = (method, params)
        return "0xa"


@pytest.mark.asyncio
async def test_optimism_keeps_raw_hex_and_call_shape() -> None:
    transport = _Transport()
    rpc = create_optimism_client(transport).rpc
    assert await rpc.eth_chain_id().send() == "0xa"
    await rpc.eth_call({"to": "0xabc"}, "safe", {"state": "0x1"}).send()
    assert transport.last == ("eth_call", [{"to": "0xabc"}, "safe", {"state": "0x1"}])
