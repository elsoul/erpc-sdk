"""The Solana, Ethereum and Avalanche clients, and how the settings make each of them."""

from __future__ import annotations

from dataclasses import dataclass

import httpx

from ..config import ErpcClientConfig, endpoint_with_path, websocket_url
from ..ethereum import AvalancheRpcNamespace, EthereumRpcNamespace
from ..rpc import (
    AVALANCHE_AVAX_METHODS,
    AVALANCHE_INDEX_METHODS,
    AVALANCHE_INFO_METHODS,
    AVALANCHE_P_CHAIN_METHODS,
    AVALANCHE_PROPOSER_VM_METHODS,
    AVALANCHE_X_CHAIN_METHODS,
    SOLANA_ANALYTICS_METHODS,
    SOLANA_DAS_METHODS,
    SOLANA_HISTORY_METHODS,
    SOLANA_LEADER_METHODS,
    SOLANA_RPC_METHODS,
    RpcNamespace,
)
from ..subscriptions import EthereumSubscriptions, SolanaSubscriptions
from ..transport import HttpJsonRpcTransport
from ._transports import (
    _legacy_rpc_transport,
    _rpc_transport,
    _shared_or_unavailable,
    _websocket_transport,
)


@dataclass(frozen=True, slots=True)
class SolanaClient:
    rpc: RpcNamespace
    das: RpcNamespace
    history: RpcNamespace
    leaders: RpcNamespace
    analytics: RpcNamespace
    subscriptions: SolanaSubscriptions


@dataclass(frozen=True, slots=True)
class EthereumClient:
    rpc: EthereumRpcNamespace
    subscriptions: EthereumSubscriptions


@dataclass(frozen=True, slots=True)
class AvalancheIndexClient:
    c_chain_blocks: RpcNamespace
    p_chain_blocks: RpcNamespace
    x_chain_blocks: RpcNamespace
    x_chain_transactions: RpcNamespace


@dataclass(frozen=True, slots=True)
class AvalancheClient:
    """Avalanche C-Chain, native-chain, and Index API client."""

    rpc: AvalancheRpcNamespace
    avax: RpcNamespace
    x_chain: RpcNamespace
    p_chain: RpcNamespace
    proposer_vm: RpcNamespace
    info: RpcNamespace
    index: AvalancheIndexClient
    subscriptions: EthereumSubscriptions


def _solana_client(config: ErpcClientConfig, client: httpx.AsyncClient) -> SolanaClient:
    solana_transport = _rpc_transport(
        config,
        config.solana_rpc,
        config.endpoint,
        "solana.rpc",
        client,
    )
    solana_das_transport = _shared_or_unavailable(
        solana_transport, config, config.solana_rpc, "solana.das"
    )
    solana_history_transport = _shared_or_unavailable(
        solana_transport, config, config.solana_rpc, "solana.history"
    )
    solana_leaders_transport = _shared_or_unavailable(
        solana_transport, config, config.solana_rpc, "solana.leaders"
    )
    solana_analytics_transport = _shared_or_unavailable(
        solana_transport, config, config.solana_rpc, "solana.analytics"
    )
    solana_ws = _websocket_transport(
        config,
        config.solana_rpc,
        websocket_url(config.endpoint, config.api_key or "")
        if config.api_key is not None
        else "",
        "solana.subscriptions",
    )
    return SolanaClient(
        rpc=RpcNamespace(
            solana_transport,
            SOLANA_RPC_METHODS,
            parameter_mode="positional",
            batch_policy="solana-standard",
        ),
        das=RpcNamespace(solana_das_transport, SOLANA_DAS_METHODS, parameter_mode="named"),
        history=RpcNamespace(
            solana_history_transport, SOLANA_HISTORY_METHODS, parameter_mode="positional"
        ),
        leaders=RpcNamespace(
            solana_leaders_transport,
            SOLANA_LEADER_METHODS,
            parameter_mode="positional",
            batch_policy="unsupported",
        ),
        analytics=RpcNamespace(
            solana_analytics_transport,
            SOLANA_ANALYTICS_METHODS,
            parameter_mode="positional",
        ),
        subscriptions=SolanaSubscriptions(solana_ws),
    )


def _ethereum_client(
    config: ErpcClientConfig, ethereum_transport: HttpJsonRpcTransport
) -> EthereumClient:
    ethereum_ws = _websocket_transport(
        config,
        config.ethereum_rpc,
        websocket_url(config.endpoint, config.api_key or "", "/eth")
        if config.api_key is not None
        else "",
        "ethereum.subscriptions",
    )
    return EthereumClient(
        rpc=EthereumRpcNamespace(ethereum_transport),
        subscriptions=EthereumSubscriptions(ethereum_ws),
    )


def _avalanche_client(
    config: ErpcClientConfig,
    client: httpx.AsyncClient,
    avalanche_transport: HttpJsonRpcTransport,
) -> AvalancheClient:
    avalanche_legacy_transport = _legacy_rpc_transport(
        config,
        endpoint_with_path(config.avalanche_endpoint, "/ava"),
        "avalanche.avax",
        client,
    )
    avalanche_x_chain_transport = _shared_or_unavailable(
        avalanche_legacy_transport, config, None, "avalanche.x_chain"
    )
    avalanche_p_chain_transport = _shared_or_unavailable(
        avalanche_legacy_transport, config, None, "avalanche.p_chain"
    )
    avalanche_proposer_vm_transport = _shared_or_unavailable(
        avalanche_legacy_transport, config, None, "avalanche.proposer_vm"
    )
    avalanche_info_transport = _shared_or_unavailable(
        avalanche_legacy_transport, config, None, "avalanche.info"
    )

    def avalanche_index_transport(path: str, namespace: str) -> HttpJsonRpcTransport:
        return _legacy_rpc_transport(
            config,
            endpoint_with_path(config.avalanche_endpoint, path),
            namespace,
            client,
        )

    avalanche_ws = _websocket_transport(
        config,
        config.avalanche_c_rpc,
        websocket_url(config.avalanche_endpoint, config.api_key or "", "/ava-ws")
        if config.api_key is not None
        else "",
        "avalanche.subscriptions",
    )
    return AvalancheClient(
        rpc=AvalancheRpcNamespace(avalanche_transport),
        avax=RpcNamespace(
            avalanche_legacy_transport,
            AVALANCHE_AVAX_METHODS,
            parameter_mode="named",
            batch_policy="unsupported",
            method_prefix="avax",
        ),
        x_chain=RpcNamespace(
            avalanche_x_chain_transport,
            AVALANCHE_X_CHAIN_METHODS,
            parameter_mode="named",
            batch_policy="unsupported",
            method_prefix="avm",
        ),
        p_chain=RpcNamespace(
            avalanche_p_chain_transport,
            AVALANCHE_P_CHAIN_METHODS,
            parameter_mode="named",
            batch_policy="unsupported",
            method_prefix="platform",
        ),
        proposer_vm=RpcNamespace(
            avalanche_proposer_vm_transport,
            AVALANCHE_PROPOSER_VM_METHODS,
            parameter_mode="named",
            batch_policy="unsupported",
            method_prefix="proposervm",
        ),
        info=RpcNamespace(
            avalanche_info_transport,
            AVALANCHE_INFO_METHODS,
            parameter_mode="named",
            batch_policy="unsupported",
            method_prefix="info",
        ),
        index=AvalancheIndexClient(
            c_chain_blocks=RpcNamespace(
                avalanche_index_transport(
                    "/ava/ext/index/C/block", "avalanche.index.c_chain_blocks"
                ),
                AVALANCHE_INDEX_METHODS,
                parameter_mode="named",
                batch_policy="unsupported",
                method_prefix="index",
            ),
            p_chain_blocks=RpcNamespace(
                avalanche_index_transport(
                    "/ava/ext/index/P/block", "avalanche.index.p_chain_blocks"
                ),
                AVALANCHE_INDEX_METHODS,
                parameter_mode="named",
                batch_policy="unsupported",
                method_prefix="index",
            ),
            x_chain_blocks=RpcNamespace(
                avalanche_index_transport(
                    "/ava/ext/index/X/block", "avalanche.index.x_chain_blocks"
                ),
                AVALANCHE_INDEX_METHODS,
                parameter_mode="named",
                batch_policy="unsupported",
                method_prefix="index",
            ),
            x_chain_transactions=RpcNamespace(
                avalanche_index_transport(
                    "/ava/ext/index/X/tx", "avalanche.index.x_chain_transactions"
                ),
                AVALANCHE_INDEX_METHODS,
                parameter_mode="named",
                batch_policy="unsupported",
                method_prefix="index",
            ),
        ),
        subscriptions=EthereumSubscriptions(avalanche_ws),
    )
