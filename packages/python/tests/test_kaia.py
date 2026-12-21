from __future__ import annotations

import pytest

from erpc_sdk.kaia import create_kaia_client


class _Transport:
    endpoint = "https://kaia.example/"

    async def request(self, method: str, params: list[object], _options: object) -> str:
        self.last = (method, params)
        return "0x2019"


@pytest.mark.asyncio
async def test_kaia_preserves_exact_positional_reads() -> None:
    transport = _Transport()
    rpc = create_kaia_client(transport).rpc
    await rpc.eth_get_balance("0xabc", "latest").send()
    assert transport.last == ("eth_getBalance", ["0xabc", "latest"])
