"""Soneium JSON-RPC client."""

from __future__ import annotations

from dataclasses import dataclass

from ._documented_rpc_methods import SONEIUM_RPC_METHODS, SoneiumRpcClient
from .base import _EvmHttpTransport


@dataclass(frozen=True, slots=True)
class SoneiumClient:
    rpc: SoneiumRpcClient


def create_soneium_client(transport: _EvmHttpTransport) -> SoneiumClient:
    return SoneiumClient(rpc=SoneiumRpcClient(transport))


__all__ = [
    "SONEIUM_RPC_METHODS",
    "SoneiumClient",
    "SoneiumRpcClient",
    "create_soneium_client",
]
