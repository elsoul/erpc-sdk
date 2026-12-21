"""Robinhood Chain JSON-RPC client."""

from __future__ import annotations

from dataclasses import dataclass

from ._documented_rpc_methods import ROBINHOOD_RPC_METHODS, RobinhoodRpcClient
from .base import _EvmHttpTransport


@dataclass(frozen=True, slots=True)
class RobinhoodClient:
    rpc: RobinhoodRpcClient


def create_robinhood_client(transport: _EvmHttpTransport) -> RobinhoodClient:
    return RobinhoodClient(rpc=RobinhoodRpcClient(transport))


__all__ = [
    "ROBINHOOD_RPC_METHODS",
    "RobinhoodClient",
    "RobinhoodRpcClient",
    "create_robinhood_client",
]
