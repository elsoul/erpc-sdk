"""Hyperliquid HyperEVM JSON-RPC client."""

from __future__ import annotations

from dataclasses import dataclass

from ._documented_rpc_methods import HYPERLIQUID_RPC_METHODS, HyperliquidRpcClient
from .base import _EvmHttpTransport


@dataclass(frozen=True, slots=True)
class HyperliquidClient:
    rpc: HyperliquidRpcClient


def create_hyperliquid_client(transport: _EvmHttpTransport) -> HyperliquidClient:
    return HyperliquidClient(rpc=HyperliquidRpcClient(transport))


__all__ = [
    "HYPERLIQUID_RPC_METHODS",
    "HyperliquidClient",
    "HyperliquidRpcClient",
    "create_hyperliquid_client",
]
