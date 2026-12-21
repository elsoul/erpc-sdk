"""Monad JSON-RPC client."""

from __future__ import annotations

from dataclasses import dataclass

from ._documented_rpc_methods import MONAD_RPC_METHODS, MonadRpcClient
from .base import _EvmHttpTransport


@dataclass(frozen=True, slots=True)
class MonadClient:
    rpc: MonadRpcClient


def create_monad_client(transport: _EvmHttpTransport) -> MonadClient:
    return MonadClient(rpc=MonadRpcClient(transport))


__all__ = [
    "MONAD_RPC_METHODS",
    "MonadClient",
    "MonadRpcClient",
    "create_monad_client",
]
