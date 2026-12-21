"""TRON JSON-RPC and node HTTP API client."""

from __future__ import annotations

from dataclasses import dataclass, field

from ._documented_rpc_methods import (
    TRON_RPC_METHODS,
    TronRpcClient,
    TronWalletMethods,
    TronWalletSolidityMethods,
)
from .base import _EvmHttpTransport
from .tron_transport import TronHttpTransport, TronJsonValue, TronPendingRequest


class TronWalletClient(TronWalletMethods):
    """The node's ``/wallet`` HTTP API: the latest state, and broadcasting."""

    __slots__ = ()


class TronWalletSolidityClient(TronWalletSolidityMethods):
    """The node's ``/walletsolidity`` HTTP API: solidified state only."""

    __slots__ = ()


@dataclass(frozen=True, slots=True)
class TronClient:
    """``wallet`` and ``wallet_solidity`` are unconfigured when only ``rpc`` is given."""

    rpc: TronRpcClient
    wallet: TronWalletClient = field(
        default_factory=lambda: TronWalletClient(TronHttpTransport()), compare=False
    )
    wallet_solidity: TronWalletSolidityClient = field(
        default_factory=lambda: TronWalletSolidityClient(TronHttpTransport()), compare=False
    )


def create_tron_client(
    transport: _EvmHttpTransport, http: TronHttpTransport | None = None
) -> TronClient:
    rpc = TronRpcClient(transport)
    if http is None:
        return TronClient(rpc)
    return TronClient(rpc, TronWalletClient(http), TronWalletSolidityClient(http))


__all__ = [
    "TRON_RPC_METHODS",
    "TronClient",
    "TronJsonValue",
    "TronPendingRequest",
    "TronRpcClient",
    "TronWalletClient",
    "TronWalletSolidityClient",
    "create_tron_client",
]
