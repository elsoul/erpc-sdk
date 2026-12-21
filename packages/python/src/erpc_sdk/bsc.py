"""BNB Smart Chain JSON-RPC client."""

from __future__ import annotations

from dataclasses import dataclass

from ._documented_rpc_methods import BSC_RPC_METHODS, BscRpcClient
from .base import _EvmHttpTransport


@dataclass(frozen=True, slots=True)
class BscClient:
    rpc: BscRpcClient


def create_bsc_client(transport: _EvmHttpTransport) -> BscClient:
    return BscClient(rpc=BscRpcClient(transport))


__all__ = [
    "BSC_RPC_METHODS",
    "BscClient",
    "BscRpcClient",
    "create_bsc_client",
]
