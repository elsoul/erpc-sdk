"""The RPC namespaces of Ethereum and the Avalanche C-Chain."""

from __future__ import annotations

from ._documented_rpc_methods import (
    AVALANCHE_EXTRA_RPC_METHODS,
    ETHEREUM_EXTRA_RPC_METHODS,
    AvalancheExtraMethods,
    EthereumExtraMethods,
)
from .rpc import ETHEREUM_RPC_METHODS, RpcNamespace
from .transport import HttpJsonRpcTransport


class EthereumRpcNamespace(RpcNamespace, EthereumExtraMethods):
    """Every method of ``ETHEREUM_RPC_METHODS`` and ``ETHEREUM_EXTRA_RPC_METHODS``."""

    def __init__(self, transport: HttpJsonRpcTransport) -> None:
        super().__init__(
            transport,
            ETHEREUM_RPC_METHODS + ETHEREUM_EXTRA_RPC_METHODS,
            parameter_mode="positional",
        )
        self._namespace = self


class AvalancheRpcNamespace(RpcNamespace, AvalancheExtraMethods):
    """Every method of ``ETHEREUM_RPC_METHODS`` and ``AVALANCHE_EXTRA_RPC_METHODS``."""

    def __init__(self, transport: HttpJsonRpcTransport) -> None:
        super().__init__(
            transport,
            ETHEREUM_RPC_METHODS + AVALANCHE_EXTRA_RPC_METHODS,
            parameter_mode="positional",
        )
        self._namespace = self
