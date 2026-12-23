"""Standalone Mayan Swift v2 EURC and native USDC bridge client.

The bridge client is deliberately separate from :class:`ErpcClient`.  It
talks only to the explicitly configured Mayan builder and Explorer endpoints,
and returns unsigned, structurally checked provider output.  It does not sign,
submit, or verify settlement on behalf of a caller.
"""

from __future__ import annotations

from .._base58 import BASE58_ALPHABET as BASE58_ALPHABET
from .._base58 import BASE58_INDEX as BASE58_INDEX
from .._bridge_capabilities_data import (
    BRIDGE_CAPABILITIES_AS_OF_DATE,
    BRIDGE_CAPABILITIES_CONTENT_DIGEST,
)
from .._bridge_capabilities_data import BRIDGE_CAPABILITIES_JSON as BRIDGE_CAPABILITIES_JSON
from ..token_catalog import get_token_deployment as get_token_deployment
from ..types import DEFAULT_REQUEST_OPTIONS as DEFAULT_REQUEST_OPTIONS
from ..types import RequestOptions as RequestOptions
from ._client import BridgeClient, MayanSwiftV2BridgeClient, create_mayan_swift_v2_bridge_client
from ._config import MayanSwiftV2BridgeConfig, MayanSwiftV2LocalBuildConfig
from ._errors import BRIDGE_ERROR_MESSAGES, BridgeError, BridgeErrorCode
from ._request import BASE_DEPENDENCIES as BASE_DEPENDENCIES
from ._request import DEFAULT_BUILDER_ENDPOINT as DEFAULT_BUILDER_ENDPOINT
from ._request import DEFAULT_EXPLORER_ENDPOINT as DEFAULT_EXPLORER_ENDPOINT
from ._request import DEFAULT_TIMEOUT as DEFAULT_TIMEOUT
from ._request import DIRECT_USDC_DEPENDENCIES as DIRECT_USDC_DEPENDENCIES
from ._request import ETHEREUM_CHAIN_ID as ETHEREUM_CHAIN_ID
from ._request import ETHEREUM_EURC_ADDRESS as ETHEREUM_EURC_ADDRESS
from ._request import ETHEREUM_EURC_DEPLOYMENT_ID as ETHEREUM_EURC_DEPLOYMENT_ID
from ._request import ETHEREUM_EURC_FORWARDER_SELECTOR as ETHEREUM_EURC_FORWARDER_SELECTOR
from ._request import ETHEREUM_FORWARDER as ETHEREUM_FORWARDER
from ._request import ETHEREUM_FORWARDER_SELECTOR as ETHEREUM_FORWARDER_SELECTOR
from ._request import ETHEREUM_NAME as ETHEREUM_NAME
from ._request import ETHEREUM_SWIFT_CONTRACT as ETHEREUM_SWIFT_CONTRACT
from ._request import ETHEREUM_USDC_ADDRESS as ETHEREUM_USDC_ADDRESS
from ._request import ETHEREUM_USDC_DEPLOYMENT_ID as ETHEREUM_USDC_DEPLOYMENT_ID
from ._request import ETHEREUM_USDC_FORWARDER_SELECTOR as ETHEREUM_USDC_FORWARDER_SELECTOR
from ._request import MAX_JSON_DEPTH as MAX_JSON_DEPTH
from ._request import MAX_QUOTES as MAX_QUOTES
from ._request import MAX_RAW_QUOTE_BYTES as MAX_RAW_QUOTE_BYTES
from ._request import MAX_RESPONSE_BYTES as MAX_RESPONSE_BYTES
from ._request import MAX_SAFE_INTEGER as MAX_SAFE_INTEGER
from ._request import MAYAN_USDC_MINT as MAYAN_USDC_MINT
from ._request import SOLANA_CHAIN_ID as SOLANA_CHAIN_ID
from ._request import SOLANA_EURC_ADDRESS as SOLANA_EURC_ADDRESS
from ._request import SOLANA_EURC_DEPLOYMENT_ID as SOLANA_EURC_DEPLOYMENT_ID
from ._request import SOLANA_JUPITER_V6 as SOLANA_JUPITER_V6
from ._request import SOLANA_NAME as SOLANA_NAME
from ._request import SOLANA_SWIFT_PROGRAM as SOLANA_SWIFT_PROGRAM
from ._request import SOLANA_USDC_ADDRESS as SOLANA_USDC_ADDRESS
from ._request import SOLANA_USDC_DEPLOYMENT_ID as SOLANA_USDC_DEPLOYMENT_ID
from ._request import UINT64_MAX as UINT64_MAX
from ._types import (
    BridgeRequestOptions,
    MayanEvmUnsignedTransaction,
    MayanSolanaUnsignedTransaction,
    MayanSwiftV2Build,
    MayanSwiftV2BuildRequest,
    MayanSwiftV2BuildResult,
    MayanSwiftV2BuildUnsignedRequest,
    MayanSwiftV2BuildValidation,
    MayanSwiftV2Quote,
    MayanSwiftV2QuoteRequest,
    MayanSwiftV2QuoteResult,
    MayanSwiftV2SourceSwap,
    MayanSwiftV2Status,
    MayanSwiftV2StatusRequest,
    MayanSwiftV2StatusResult,
    MayanSwiftV2UnsignedTransaction,
)
from ._types import MayanSwiftV2Allowance as MayanSwiftV2Allowance

# The names imported `as` themselves stay importable from here; `__all__` never listed them.
__all__ = [
    "BRIDGE_CAPABILITIES_AS_OF_DATE",
    "BRIDGE_CAPABILITIES_CONTENT_DIGEST",
    "BRIDGE_ERROR_MESSAGES",
    "BridgeClient",
    "BridgeError",
    "BridgeErrorCode",
    "BridgeRequestOptions",
    "MayanEvmUnsignedTransaction",
    "MayanSolanaUnsignedTransaction",
    "MayanSwiftV2BridgeClient",
    "MayanSwiftV2BridgeConfig",
    "MayanSwiftV2LocalBuildConfig",
    "MayanSwiftV2Build",
    "MayanSwiftV2BuildRequest",
    "MayanSwiftV2BuildResult",
    "MayanSwiftV2BuildUnsignedRequest",
    "MayanSwiftV2BuildValidation",
    "MayanSwiftV2Quote",
    "MayanSwiftV2QuoteRequest",
    "MayanSwiftV2QuoteResult",
    "MayanSwiftV2SourceSwap",
    "MayanSwiftV2Status",
    "MayanSwiftV2StatusRequest",
    "MayanSwiftV2StatusResult",
    "MayanSwiftV2UnsignedTransaction",
    "create_mayan_swift_v2_bridge_client",
]
