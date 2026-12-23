"""The default endpoints, and the default timeout."""

from __future__ import annotations

from .._rpc_network_contract_data import RPC_NETWORK_CONTRACT as _RPC_NETWORK_CONTRACT

DEFAULT_ENDPOINT = "https://edge.erpc.global"
DEFAULT_AVALANCHE_ENDPOINT = "https://ava-rpc.erpc.global"
DEFAULT_ACCOUNT_ENDPOINT = "https://solana-rpc.erpc.global"
DEFAULT_USER_ENDPOINT = "https://user-api.erpc.global"
DEFAULT_TIMEOUT = 30.0


def _generated_public_default(client_contract_id: str) -> str:
    """Read one public hosted spelling from the private generated projection."""
    clients = _RPC_NETWORK_CONTRACT.get("clientContracts")
    if not isinstance(clients, list):
        raise RuntimeError("generated RPC contract has no client contracts")
    client = next(
        (
            candidate
            for candidate in clients
            if isinstance(candidate, dict)
            and candidate.get("clientContractId") == client_contract_id
        ),
        None,
    )
    if not isinstance(client, dict):
        raise RuntimeError(f"missing generated RPC client contract: {client_contract_id}")
    modes = client.get("endpointModes")
    if not isinstance(modes, list):
        raise RuntimeError(f"missing generated endpoint modes: {client_contract_id}")
    hosted = next(
        (
            candidate
            for candidate in modes
            if isinstance(candidate, dict) and candidate.get("mode") == "hosted"
        ),
        None,
    )
    value = hosted.get("publicDefault") if isinstance(hosted, dict) else None
    if not isinstance(value, str) or not value:
        raise RuntimeError(f"missing generated public endpoint: {client_contract_id}")
    return value


DEFAULT_BASE_ENDPOINT = _generated_public_default("client-base-rpc")
DEFAULT_ARBITRUM_ENDPOINT = _generated_public_default("client-arbitrum-rpc")
DEFAULT_POLYGON_ENDPOINT = _generated_public_default("client-polygon-rpc")
DEFAULT_BSC_ENDPOINT = _generated_public_default("client-bsc-rpc")
DEFAULT_OPTIMISM_ENDPOINT = _generated_public_default("client-optimism-rpc")
DEFAULT_KAIA_ENDPOINT = _generated_public_default("client-kaia-rpc")
DEFAULT_SONEIUM_ENDPOINT = _generated_public_default("client-soneium-rpc")
DEFAULT_MONAD_ENDPOINT = _generated_public_default("client-monad-rpc")
DEFAULT_HYPERLIQUID_ENDPOINT = _generated_public_default("client-hyperliquid-rpc")
DEFAULT_ARC_ENDPOINT = _generated_public_default("client-arc-rpc")
DEFAULT_ROBINHOOD_ENDPOINT = _generated_public_default("client-robinhood-rpc")
DEFAULT_NEAR_ENDPOINT = _generated_public_default("client-near-rpc")
DEFAULT_TRON_ENDPOINT = _generated_public_default("client-tron-rpc")
DEFAULT_SUI_ENDPOINT = _generated_public_default("client-sui-grpc")
