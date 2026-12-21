"""Polygon JSON-RPC client."""

from __future__ import annotations

from dataclasses import dataclass

from ._documented_rpc_methods import POLYGON_RPC_METHODS, PolygonRpcClient
from .base import _EvmHttpTransport


@dataclass(frozen=True, slots=True)
class PolygonClient:
    rpc: PolygonRpcClient


def create_polygon_client(transport: _EvmHttpTransport) -> PolygonClient:
    return PolygonClient(rpc=PolygonRpcClient(transport))


__all__ = [
    "POLYGON_RPC_METHODS",
    "PolygonClient",
    "PolygonRpcClient",
    "create_polygon_client",
]
