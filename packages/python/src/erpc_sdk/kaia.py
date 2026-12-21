"""Kaia JSON-RPC client."""

from __future__ import annotations

from dataclasses import dataclass

from ._documented_rpc_methods import KAIA_RPC_METHODS, KaiaRpcClient
from .base import _EvmHttpTransport


@dataclass(frozen=True, slots=True)
class KaiaClient:
    rpc: KaiaRpcClient


def create_kaia_client(transport: _EvmHttpTransport) -> KaiaClient:
    return KaiaClient(rpc=KaiaRpcClient(transport))


__all__ = [
    "KAIA_RPC_METHODS",
    "KaiaClient",
    "KaiaRpcClient",
    "create_kaia_client",
]
