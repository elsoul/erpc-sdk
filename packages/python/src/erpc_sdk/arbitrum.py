"""Arbitrum JSON-RPC client."""

from __future__ import annotations

from dataclasses import dataclass

from ._documented_rpc_methods import ARBITRUM_RPC_METHODS, ArbitrumRpcClient, BaseRpcClient
from .base import _EvmHttpTransport

# Earlier releases derived this client from Base's, so an ``isinstance`` check
# passed. It still does, without the Base methods Arbitrum does not document.
BaseRpcClient.register(ArbitrumRpcClient)


@dataclass(frozen=True, slots=True)
class ArbitrumClient:
    rpc: ArbitrumRpcClient


def create_arbitrum_client(transport: _EvmHttpTransport) -> ArbitrumClient:
    return ArbitrumClient(rpc=ArbitrumRpcClient(transport))


__all__ = [
    "ARBITRUM_RPC_METHODS",
    "ArbitrumClient",
    "ArbitrumRpcClient",
    "create_arbitrum_client",
]
