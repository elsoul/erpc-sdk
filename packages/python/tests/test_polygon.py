from __future__ import annotations

import pytest

from erpc_sdk.polygon import create_polygon_client


class _Transport:
    endpoint = "https://polygon.example/"

    def __init__(self) -> None:
        self.calls: list[tuple[str, list[object]]] = []

    async def request(self, method: str, params: list[object], _options: object) -> str:
        self.calls.append((method, params))
        return "0x89"


@pytest.mark.asyncio
async def test_polygon_sends_generated_methods_and_positional_params() -> None:
    transport = _Transport()
    rpc = create_polygon_client(transport).rpc
    await rpc.eth_chain_id().send()
    await rpc.eth_get_balance("0xabc", "latest").send()
    await rpc.eth_call({"to": "0xabc"}).send()
    assert transport.calls == [
        ("eth_chainId", []),
        ("eth_getBalance", ["0xabc", "latest"]),
        ("eth_call", [{"to": "0xabc"}]),
    ]
