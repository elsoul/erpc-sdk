from __future__ import annotations

import pytest

from erpc_sdk.bsc import create_bsc_client


class _Transport:
    endpoint = "https://bsc.example/"

    async def request(self, method: str, params: list[object], _options: object) -> str:
        self.last = (method, params)
        return "0x38"


@pytest.mark.asyncio
async def test_bsc_omits_an_absent_block() -> None:
    transport = _Transport()
    rpc = create_bsc_client(transport).rpc
    await rpc.eth_get_balance("0xabc").send()
    assert transport.last == ("eth_getBalance", ["0xabc"])
