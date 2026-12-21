from __future__ import annotations

import pytest

from erpc_sdk.arc import create_arc_client


class _Transport:
    endpoint = "https://arc.example/"

    async def request(self, method: str, params: list[object], _options: object) -> str:
        self.last = (method, params)
        return "0x1234567890abcdef"


@pytest.mark.asyncio
async def test_arc_preserves_raw_balance_units() -> None:
    transport = _Transport()
    rpc = create_arc_client(transport).rpc
    assert await rpc.eth_get_balance("0xabc").send() == "0x1234567890abcdef"
    assert transport.last == ("eth_getBalance", ["0xabc"])
