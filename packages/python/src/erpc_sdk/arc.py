"""Arc JSON-RPC client."""

from __future__ import annotations

from dataclasses import dataclass

from ._documented_rpc_methods import ARC_RPC_METHODS, ArcRpcClient
from .base import _EvmHttpTransport


@dataclass(frozen=True, slots=True)
class ArcClient:
    rpc: ArcRpcClient


def create_arc_client(transport: _EvmHttpTransport) -> ArcClient:
    return ArcClient(rpc=ArcRpcClient(transport))


__all__ = [
    "ARC_RPC_METHODS",
    "ArcClient",
    "ArcRpcClient",
    "create_arc_client",
]
