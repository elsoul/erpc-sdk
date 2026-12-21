from __future__ import annotations

import pytest

from erpc_sdk.monad import create_monad_client


class _Transport:
    endpoint = "https://monad.example/"

    async def request(self, method: str, params: list[object], _options: object) -> str:
        self.last = (method, params)
        return "0x8f"


@pytest.mark.asyncio
async def test_monad_preserves_exact_positional_reads() -> None:
    transport = _Transport()
    rpc = create_monad_client(transport).rpc
    await rpc.eth_get_balance("0xabc").send()
    assert transport.last == ("eth_getBalance", ["0xabc"])
