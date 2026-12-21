"""OP Mainnet JSON-RPC client."""

from __future__ import annotations

from dataclasses import dataclass

from ._documented_rpc_methods import OPTIMISM_RPC_METHODS, OptimismRpcClient
from .base import _EvmHttpTransport


@dataclass(frozen=True, slots=True)
class OptimismClient:
    rpc: OptimismRpcClient


def create_optimism_client(transport: _EvmHttpTransport) -> OptimismClient:
    return OptimismClient(rpc=OptimismRpcClient(transport))


__all__ = [
    "OPTIMISM_RPC_METHODS",
    "OptimismClient",
    "OptimismRpcClient",
    "create_optimism_client",
]
