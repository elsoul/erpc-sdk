"""The public shapes of a local build, its constants, and its internal errors."""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final, Literal, NotRequired, TypeAlias, TypedDict

import httpx

from ..bridge._request import SOLANA_JUPITER_V6
from ..bridge._types import MayanSwiftV2Quote, MayanSwiftV2UnsignedTransaction


class MayanSwiftV2LocalContext(TypedDict):
    quote: MayanSwiftV2Quote
    swapperAddress: str
    destinationAddress: str
    orderNonce: str


class MayanSwiftV2LocalSourceSwapInstructionAccount(TypedDict):
    pubkey: str
    isSigner: bool
    isWritable: bool


class MayanSwiftV2LocalSourceSwapInstruction(TypedDict):
    programId: str
    accounts: list[MayanSwiftV2LocalSourceSwapInstructionAccount]
    dataBase64: str


class MayanSwiftV2LocalSourceSwapNone(TypedDict):
    kind: Literal["none"]


class MayanSwiftV2LocalSourceSwapEvmRouter(TypedDict):
    kind: Literal["evm-router"]
    routerAddress: str
    calldata: str
    rawResponseSha256: str
    rawProviderSourceSwapJson: str


class MayanSwiftV2LocalSourceSwapSolanaJupiter(TypedDict):
    kind: Literal["solana-jupiter-v6"]
    instructions: list[MayanSwiftV2LocalSourceSwapInstruction]
    addressLookupTableAddresses: list[str]
    rawResponseSha256: str
    rawProviderSourceSwapJson: str


MayanSwiftV2LocalSourceSwapPlan: TypeAlias = (
    MayanSwiftV2LocalSourceSwapNone
    | MayanSwiftV2LocalSourceSwapEvmRouter
    | MayanSwiftV2LocalSourceSwapSolanaJupiter
)


class MayanSwiftV2SourceSwapPlan(TypedDict):
    planKind: Literal["mayan-swift-v2-local-source-swap"]
    providerId: Literal["mayan-swift-v2"]
    capabilityId: str
    sourceChainId: str
    destinationChainId: str
    sourceTokenDeploymentId: str
    destinationTokenDeploymentId: str
    quoteId: str
    rawQuoteSha256: str
    orderNonce: str
    swapperAddress: str
    destinationAddress: str
    orderHash: str
    quoteBindingHash: str
    minimumIntermediateAmount: str
    sourceSwap: MayanSwiftV2LocalSourceSwapPlan
    planHash: str


class MayanSwiftV2LocalBuildRequest(MayanSwiftV2LocalContext):
    """What a local build takes.

    `minimumSourceUsdcAmount` is the least USDC, in its smallest units, that the swap of your
    EURC may give. Without it the SDK compares the quote with a price that it reads from the
    source chain.
    """

    sourceSwapPlan: MayanSwiftV2SourceSwapPlan
    minimumSourceUsdcAmount: NotRequired[str | None]


class MayanSwiftV2LocalEvmRpcCode(TypedDict):
    address: str
    keccak256: str


class MayanSwiftV2LocalEvmRpcEvidence(TypedDict):
    kind: Literal["evm"]
    rpcChainId: Literal["0x1"]
    code: list[MayanSwiftV2LocalEvmRpcCode]


class MayanSwiftV2LocalSolanaRpcLookupTableEvidence(TypedDict):
    address: str
    dataSha256: str


class MayanSwiftV2LocalSolanaRpcEvidence(TypedDict):
    kind: Literal["solana"]
    genesisHash: str
    blockhashContextSlot: str
    accountContextSlot: str
    recentBlockhash: str
    lastValidBlockHeight: str
    lookupTables: list[MayanSwiftV2LocalSolanaRpcLookupTableEvidence]


MayanSwiftV2LocalSourceRpcEvidence: TypeAlias = (
    MayanSwiftV2LocalEvmRpcEvidence | MayanSwiftV2LocalSolanaRpcEvidence
)


class MayanSwiftV2LocalConstruction(TypedDict):
    mode: Literal["local"]
    referenceCommit: Literal["c4c98031aaad9264d17630d7b4de0cb18688cf78"]
    orderNonce: str
    orderHash: str
    minimumIntermediateAmount: str
    effectiveDependencies: list[str]
    sourceRpcEvidence: MayanSwiftV2LocalSourceRpcEvidence


class MayanSwiftV2LocalBuildValidation(TypedDict):
    level: Literal["local-structural"]
    quoteSignatureLocallyVerified: Literal[False]
    planBindingLocallyVerified: Literal[True]
    transactionBytesLocallyConstructed: Literal[True]
    settlementLocallyVerified: Literal[False]


class MayanSwiftV2LocalBuild(TypedDict):
    buildKind: Literal["mayan-swift-v2-local-unsigned"]
    providerId: Literal["mayan-swift-v2"]
    capabilityId: str
    quote: MayanSwiftV2Quote
    sourceChainId: str
    destinationChainId: str
    sourceSwapPlan: MayanSwiftV2SourceSwapPlan
    transaction: MayanSwiftV2UnsignedTransaction
    allowance: dict[str, str] | None
    construction: MayanSwiftV2LocalConstruction
    validation: MayanSwiftV2LocalBuildValidation


@dataclass(frozen=True, repr=False, slots=True)
class LocalRuntime:
    local_build: Mapping[str, object] | None
    http_client: httpx.AsyncClient
    timeout: float
    minimum_quote_validity_seconds: int


class _LocalValidationError(Exception):
    """Internal marker for a local plan/build validation failure.

    It has a reason when the caller can do something about it.
    """

    def __init__(self, reason: str | None = None) -> None:
        super().__init__(reason)
        self.reason = reason


ETHEREUM_FORWARDER_PROVIDER: Final = "0x337685fdaB40D39bd02028545a4FfA7D287cC3E2"
SOLANA_TOKEN_PROGRAM: Final = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
SOLANA_ASSOCIATED_TOKEN_PROGRAM: Final = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
SOLANA_SYSTEM_PROGRAM: Final = "11111111111111111111111111111111"
SOLANA_SYSVAR_RENT: Final = "SysvarRent111111111111111111111111111111111"
SOLANA_COMPUTE_BUDGET_PROGRAM: Final = "ComputeBudget111111111111111111111111111111"
SOLANA_CPI_PROXY_PROGRAM: Final = "D8C8iW6zmoKg5TRr8nQ7h14TMWqQX8FiBdj2ju5MF3wa"
SOLANA_ANCHOR_EVENT_AUTHORITY: Final = "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf"
SOLANA_FEE_MANAGER_PROGRAM: Final = "5VtQHnhs2pfVEr68qQsbTRwKh4JV5GTu9mBHgHFxpHeQ"
SOLANA_MAINNET_GENESIS_HASH: Final = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"
SOLANA_MAYAN_LOOKUP_TABLE: Final = "Ff3yi1meWQQ19VPZMzGg6H8JQQeRudiV7QtVtyzJyoht"
SOLANA_ADDRESS_LOOKUP_TABLE_OWNER: Final = "AddressLookupTab1e1111111111111111111111111"
SOLANA_ROUTE_V2_DISCRIMINATOR: Final = "bb64facc31c4af14"
SOLANA_WHIRLPOOL_PROGRAM: Final = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc"
SOLANA_RAYDIUM_CLMM_PROGRAM: Final = "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK"
# The programs that a route may name. A program can call only the programs that its instruction
# names, so no exchange of a route can use the wallet's signature anywhere else.
SOLANA_ROUTE_PROGRAMS: Final = (
    SOLANA_TOKEN_PROGRAM,
    SOLANA_JUPITER_V6,
    SOLANA_WHIRLPOOL_PROGRAM,
    SOLANA_RAYDIUM_CLMM_PROGRAM,
)
# Compares accounts with given values, and writes nothing. Nobody can change this program.
SOLANA_LIGHTHOUSE_PROGRAM: Final = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"
# How much of each account of a route is read. A token account has 165 bytes.
SOLANA_ACCOUNT_READ_BYTES: Final = 1024
# What an order may take of the wallet's SOL, for the rent of its accounts and the fees.
SOLANA_LAMPORT_BUDGET: Final = 10_000_000
# Chainlink EUR / USD on Ethereum. A new value comes at least once a day.
ETHEREUM_EURO_PRICE_FEED: Final = "0xb49f677943bc038e9857d61e7d053caa2c1734c1"
ETHEREUM_PRICE_MAX_AGE_SECONDS: Final = 90_000
# Pyth EURC / USD on Solana. A new value comes about every minute.
SOLANA_EURC_PRICE_ACCOUNT: Final = "HyBsZY1UiGttbQ3ppBmnFVss9rmDAEvEbtYxdfjNAqBZ"
SOLANA_EURC_PRICE_FEED: Final = "76fa85158bf14ede77087fe3ae472f66213f6ea2f5b411cb2de472794990fa5c"
SOLANA_PYTH_RECEIVER_PROGRAM: Final = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ"
SOLANA_PRICE_MAX_AGE_SECONDS: Final = 3600
# How far below the price the least USDC may be, beside the slippage that the caller chose.
PRICE_ALLOWANCE_BPS: Final = 100
# How long an order may lock the tokens. The provider's own orders last less than an hour.
MAX_ORDER_SECONDS: Final = 86_400
# What a refund may cost beside the share that the caller already agreed to lose: 10 USDC.
REFUND_FEE_ALLOWANCE: Final = 10_000_000
SOLANA_INIT_ORDER_DISCRIMINATOR: Final = "204c290c27a284db"
SOLANA_MAYAN_SOURCE_SWAP_ENDPOINT: Final = "https://price-api.mayan.finance/v3"
MAYAN_REFERENCE_COMMIT: Final = "c4c98031aaad9264d17630d7b4de0cb18688cf78"
MAYAN_ORACLE_SDK_VERSION: Final = "15_2_2"
MAX_ROUTER_CALLDATA_BYTES: Final = 16_384
MAX_SOLANA_SWAP_ACCOUNTS: Final = 64
MAX_SOLANA_SWAP_DATA_BYTES: Final = 4096
MAX_LOOKUP_TABLES: Final = 8
MAX_LOOKUP_TABLE_ADDRESSES: Final = 256
MAX_SOLANA_TRANSACTION_BYTES: Final = 1232
EVM_ADDRESS_RE: Final = re.compile(r"0x[0-9a-fA-F]{40}")
HEX_BYTES_RE: Final = re.compile(r"0x(?:[0-9a-fA-F]{2})*")
UINT64_RE: Final = re.compile(r"(?:0|[1-9][0-9]*)")
NONCE_RE: Final = re.compile(r"0x[0-9a-f]{32}")
PLAIN_DECIMAL_RE: Final = re.compile(r"(?:0|[1-9][0-9]*)(?:\.[0-9]+)?")
EVM_SIGNATURE_RE: Final = re.compile(r"0x[0-9a-fA-F]{130}")

# They belong to routes that no build is bound to. Nothing uses them, and they stay until 1.0.
SOLANA_ROUTE_V2_WHIRLPOOL_TAIL: Final = "000001000000110010270001"
SOLANA_ROUTE_V2_RAYDIUM_TAIL: Final = "0000010000001a10270001"
SOLANA_WHIRLPOOL_POOL: Final = "ArisQNcbjXPJD7RgPRvysatX3xcfHPTbcTkfD8kDoZ9i"
SOLANA_RAYDIUM_CLMM_POOL: Final = "2zVV22uNWdJNmkXpj5vCrMzwHGBoJdsyV7qACh29sK1w"
SOLANA_WHIRLPOOL_TICK_ARRAY_0: Final = "6i68TM44UYSawGAS4Bx1vX31Af7QNZaRNBLUbc4r8exB"
SOLANA_WHIRLPOOL_TICK_ARRAY_1: Final = "8aq9zUXe37KLtXSaEYt7oq65oNAJiu1my2kRNMRPhTD5"
SOLANA_WHIRLPOOL_TICK_ARRAY_2: Final = "7qscKXFXCd1WQinZJvSDLsGLTTEwjmd88a871pz2V3Ja"
SOLANA_WHIRLPOOL_ORACLE: Final = "CaohZGaBaLmXyFQ4cLc83wGZTET7Mt9xMtUqR9EGaMHF"
SOLANA_WHIRLPOOL_REWARD_VAULT: Final = "7Mr4WYMiGPAXkyt9ePsHHmV6ust3U6dHwBmyfMRiHPA7"
SOLANA_WHIRLPOOL_REMAINING: Final = "9BjNZYSCZ3ac3XUYVKte4YYtmBGd7ATKfRshTGN99NxQ"
SOLANA_RAYDIUM_CONFIG: Final = "9iFER3bpjf1PTTCQCfTRu17EJgvsxo9pVyA9QWwEuX4x"
SOLANA_RAYDIUM_OBSERVATION: Final = "GFwsANMCPK8W3WhqTnwVP8JiwHaAr3cNDe5TJqgHHSPe"
SOLANA_RAYDIUM_TICK_ARRAY_0: Final = "ECw2X1TYbsrqFgdiYApNpn2ggznbj8pL5tREpY9Fb8jY"
SOLANA_RAYDIUM_TICK_ARRAY_1: Final = "2UQncszfVU7igwDiGN3jq2sUKzziLxDZqNsJEXzEob5x"
SOLANA_RAYDIUM_TICK_ARRAY_2: Final = "BVvv13QAQjPYKTWrpX7wQbhBAu3pbWwTb8P9SAqgRNKQ"
SOLANA_RAYDIUM_TICK_ARRAY_3: Final = "4HSR9WBSHgw7n5V8WGYYhLW8g92RPSrgnf2CHzbeQrrr"
SOLANA_RAYDIUM_ORACLE: Final = "HssFpWsQcNbJXBro1NVWCFAYEh8jp6NJV2nyFhE1zMGj"
SOLANA_RAYDIUM_REMAINING: Final = "DKcmVcrXuiF5FZre6h8GqurR2sKChUGBakxdTX7dSDw9"
SOLANA_RAYDIUM_JUPITER_REMAINING: Final = SOLANA_JUPITER_V6
EVM_SOURCE_SWAP_SELECTOR: Final = "0x3f0bde25"
