"""Local unsigned construction for the Mayan Swift v2 bridge.

This module contains the bounded, read-only source-swap and source-RPC
construction path.  It deliberately does not create keys, sign, submit, or
broadcast transactions, and it never falls back to the hosted ``/build``
endpoint.
"""

from __future__ import annotations

# The package before its parts. In the other order, two threads that load them block each other.
from ..bridge import DEFAULT_BUILDER_ENDPOINT as DEFAULT_BUILDER_ENDPOINT
from ..bridge import DEFAULT_EXPLORER_ENDPOINT as DEFAULT_EXPLORER_ENDPOINT
from ..bridge import ETHEREUM_CHAIN_ID as ETHEREUM_CHAIN_ID
from ..bridge import ETHEREUM_FORWARDER as ETHEREUM_FORWARDER
from ..bridge import MAX_JSON_DEPTH as MAX_JSON_DEPTH
from ..bridge import MAX_RESPONSE_BYTES as MAX_RESPONSE_BYTES
from ..bridge import MAX_SAFE_INTEGER as MAX_SAFE_INTEGER
from ..bridge import MAYAN_USDC_MINT as MAYAN_USDC_MINT
from ..bridge import SOLANA_CHAIN_ID as SOLANA_CHAIN_ID
from ..bridge import SOLANA_JUPITER_V6 as SOLANA_JUPITER_V6
from ..bridge import SOLANA_SWIFT_PROGRAM as SOLANA_SWIFT_PROGRAM
from ..bridge import UINT64_MAX as UINT64_MAX
from ..bridge import BridgeError as BridgeError
from ..bridge import BridgeErrorCode as BridgeErrorCode
from ..bridge import MayanSwiftV2Quote as MayanSwiftV2Quote
from ..bridge import MayanSwiftV2UnsignedTransaction as MayanSwiftV2UnsignedTransaction
from ..config import RpcEndpointConfig as RpcEndpointConfig
from ..token_catalog import get_token_deployment as get_token_deployment
from ..types import DEFAULT_REQUEST_OPTIONS as DEFAULT_REQUEST_OPTIONS
from ..types import RequestOptions as RequestOptions
from ._build import build_local_unsigned
from ._plan import prepare_source_swap
from ._types import ETHEREUM_FORWARDER_PROVIDER as ETHEREUM_FORWARDER_PROVIDER
from ._types import EVM_ADDRESS_RE as EVM_ADDRESS_RE
from ._types import EVM_SIGNATURE_RE as EVM_SIGNATURE_RE
from ._types import EVM_SOURCE_SWAP_SELECTOR as EVM_SOURCE_SWAP_SELECTOR
from ._types import HEX_BYTES_RE as HEX_BYTES_RE
from ._types import MAX_LOOKUP_TABLE_ADDRESSES as MAX_LOOKUP_TABLE_ADDRESSES
from ._types import MAX_LOOKUP_TABLES as MAX_LOOKUP_TABLES
from ._types import MAX_ROUTER_CALLDATA_BYTES as MAX_ROUTER_CALLDATA_BYTES
from ._types import MAX_SOLANA_SWAP_ACCOUNTS as MAX_SOLANA_SWAP_ACCOUNTS
from ._types import MAX_SOLANA_SWAP_DATA_BYTES as MAX_SOLANA_SWAP_DATA_BYTES
from ._types import MAX_SOLANA_TRANSACTION_BYTES as MAX_SOLANA_TRANSACTION_BYTES
from ._types import MAYAN_ORACLE_SDK_VERSION as MAYAN_ORACLE_SDK_VERSION
from ._types import MAYAN_REFERENCE_COMMIT as MAYAN_REFERENCE_COMMIT
from ._types import NONCE_RE as NONCE_RE
from ._types import PLAIN_DECIMAL_RE as PLAIN_DECIMAL_RE
from ._types import SOLANA_ADDRESS_LOOKUP_TABLE_OWNER as SOLANA_ADDRESS_LOOKUP_TABLE_OWNER
from ._types import SOLANA_ANCHOR_EVENT_AUTHORITY as SOLANA_ANCHOR_EVENT_AUTHORITY
from ._types import SOLANA_ASSOCIATED_TOKEN_PROGRAM as SOLANA_ASSOCIATED_TOKEN_PROGRAM
from ._types import SOLANA_COMPUTE_BUDGET_PROGRAM as SOLANA_COMPUTE_BUDGET_PROGRAM
from ._types import SOLANA_CPI_PROXY_PROGRAM as SOLANA_CPI_PROXY_PROGRAM
from ._types import SOLANA_FEE_MANAGER_PROGRAM as SOLANA_FEE_MANAGER_PROGRAM
from ._types import SOLANA_INIT_ORDER_DISCRIMINATOR as SOLANA_INIT_ORDER_DISCRIMINATOR
from ._types import SOLANA_MAINNET_GENESIS_HASH as SOLANA_MAINNET_GENESIS_HASH
from ._types import SOLANA_MAYAN_LOOKUP_TABLE as SOLANA_MAYAN_LOOKUP_TABLE
from ._types import SOLANA_MAYAN_SOURCE_SWAP_ENDPOINT as SOLANA_MAYAN_SOURCE_SWAP_ENDPOINT
from ._types import SOLANA_RAYDIUM_CLMM_POOL as SOLANA_RAYDIUM_CLMM_POOL
from ._types import SOLANA_RAYDIUM_CLMM_PROGRAM as SOLANA_RAYDIUM_CLMM_PROGRAM
from ._types import SOLANA_RAYDIUM_CONFIG as SOLANA_RAYDIUM_CONFIG
from ._types import SOLANA_RAYDIUM_JUPITER_REMAINING as SOLANA_RAYDIUM_JUPITER_REMAINING
from ._types import SOLANA_RAYDIUM_OBSERVATION as SOLANA_RAYDIUM_OBSERVATION
from ._types import SOLANA_RAYDIUM_ORACLE as SOLANA_RAYDIUM_ORACLE
from ._types import SOLANA_RAYDIUM_REMAINING as SOLANA_RAYDIUM_REMAINING
from ._types import SOLANA_RAYDIUM_TICK_ARRAY_0 as SOLANA_RAYDIUM_TICK_ARRAY_0
from ._types import SOLANA_RAYDIUM_TICK_ARRAY_1 as SOLANA_RAYDIUM_TICK_ARRAY_1
from ._types import SOLANA_RAYDIUM_TICK_ARRAY_2 as SOLANA_RAYDIUM_TICK_ARRAY_2
from ._types import SOLANA_RAYDIUM_TICK_ARRAY_3 as SOLANA_RAYDIUM_TICK_ARRAY_3
from ._types import SOLANA_ROUTE_V2_DISCRIMINATOR as SOLANA_ROUTE_V2_DISCRIMINATOR
from ._types import SOLANA_ROUTE_V2_RAYDIUM_TAIL as SOLANA_ROUTE_V2_RAYDIUM_TAIL
from ._types import SOLANA_ROUTE_V2_WHIRLPOOL_TAIL as SOLANA_ROUTE_V2_WHIRLPOOL_TAIL
from ._types import SOLANA_SYSTEM_PROGRAM as SOLANA_SYSTEM_PROGRAM
from ._types import SOLANA_SYSVAR_RENT as SOLANA_SYSVAR_RENT
from ._types import SOLANA_TOKEN_PROGRAM as SOLANA_TOKEN_PROGRAM
from ._types import SOLANA_WHIRLPOOL_ORACLE as SOLANA_WHIRLPOOL_ORACLE
from ._types import SOLANA_WHIRLPOOL_POOL as SOLANA_WHIRLPOOL_POOL
from ._types import SOLANA_WHIRLPOOL_PROGRAM as SOLANA_WHIRLPOOL_PROGRAM
from ._types import SOLANA_WHIRLPOOL_REMAINING as SOLANA_WHIRLPOOL_REMAINING
from ._types import SOLANA_WHIRLPOOL_REWARD_VAULT as SOLANA_WHIRLPOOL_REWARD_VAULT
from ._types import SOLANA_WHIRLPOOL_TICK_ARRAY_0 as SOLANA_WHIRLPOOL_TICK_ARRAY_0
from ._types import SOLANA_WHIRLPOOL_TICK_ARRAY_1 as SOLANA_WHIRLPOOL_TICK_ARRAY_1
from ._types import SOLANA_WHIRLPOOL_TICK_ARRAY_2 as SOLANA_WHIRLPOOL_TICK_ARRAY_2
from ._types import UINT64_RE as UINT64_RE
from ._types import (
    LocalRuntime,
    MayanSwiftV2LocalBuild,
    MayanSwiftV2LocalBuildRequest,
    MayanSwiftV2LocalBuildValidation,
    MayanSwiftV2LocalConstruction,
    MayanSwiftV2LocalContext,
    MayanSwiftV2LocalEvmRpcEvidence,
    MayanSwiftV2LocalSolanaRpcEvidence,
    MayanSwiftV2LocalSolanaRpcLookupTableEvidence,
    MayanSwiftV2LocalSourceRpcEvidence,
    MayanSwiftV2LocalSourceSwapEvmRouter,
    MayanSwiftV2LocalSourceSwapInstruction,
    MayanSwiftV2LocalSourceSwapInstructionAccount,
    MayanSwiftV2LocalSourceSwapNone,
    MayanSwiftV2LocalSourceSwapPlan,
    MayanSwiftV2LocalSourceSwapSolanaJupiter,
    MayanSwiftV2SourceSwapPlan,
)
from ._types import MayanSwiftV2LocalEvmRpcCode as MayanSwiftV2LocalEvmRpcCode

# The names imported `as` themselves stay importable from here; `__all__` never listed them.
__all__ = [
    "LocalRuntime",
    "MayanSwiftV2LocalBuild",
    "MayanSwiftV2LocalBuildRequest",
    "MayanSwiftV2LocalBuildValidation",
    "MayanSwiftV2LocalConstruction",
    "MayanSwiftV2LocalContext",
    "MayanSwiftV2LocalEvmRpcEvidence",
    "MayanSwiftV2LocalSolanaRpcEvidence",
    "MayanSwiftV2LocalSolanaRpcLookupTableEvidence",
    "MayanSwiftV2LocalSourceRpcEvidence",
    "MayanSwiftV2LocalSourceSwapEvmRouter",
    "MayanSwiftV2LocalSourceSwapInstruction",
    "MayanSwiftV2LocalSourceSwapInstructionAccount",
    "MayanSwiftV2LocalSourceSwapNone",
    "MayanSwiftV2LocalSourceSwapPlan",
    "MayanSwiftV2LocalSourceSwapSolanaJupiter",
    "MayanSwiftV2SourceSwapPlan",
    "build_local_unsigned",
    "prepare_source_swap",
]
