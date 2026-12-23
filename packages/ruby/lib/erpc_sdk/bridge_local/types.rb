# frozen_string_literal: true

# Constants and internal values of local construction.

module ERPC
  module MayanSwiftV2BridgeLocal
    ETHEREUM_FORWARDER_PROVIDER = "0x337685fdaB40D39bd02028545a4FfA7D287cC3E2"
    SOLANA_SWIFT_PROGRAM = "mayan34VedncxdK2XobtvWFDXQASUTBXhUVzt2kKgny"
    SOLANA_JUPITER_V6 = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"
    SOLANA_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
    SOLANA_ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
    SOLANA_SYSTEM_PROGRAM = "11111111111111111111111111111111"
    SOLANA_SYSVAR_RENT = "SysvarRent111111111111111111111111111111111"
    SOLANA_COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111"
    SOLANA_CPI_PROXY_PROGRAM = "D8C8iW6zmoKg5TRr8nQ7h14TMWqQX8FiBdj2ju5MF3wa"
    SOLANA_ANCHOR_EVENT_AUTHORITY = "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf"
    SOLANA_FEE_MANAGER_PROGRAM = "5VtQHnhs2pfVEr68qQsbTRwKh4JV5GTu9mBHgHFxpHeQ"
    SOLANA_MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"
    SOLANA_MAYAN_LOOKUP_TABLE = "Ff3yi1meWQQ19VPZMzGg6H8JQQeRudiV7QtVtyzJyoht"
    SOLANA_ADDRESS_LOOKUP_TABLE_OWNER = "AddressLookupTab1e1111111111111111111111111"
    SOLANA_ROUTE_V2_DISCRIMINATOR = "bb64facc31c4af14"
    SOLANA_ROUTE_V2_WHIRLPOOL_TAIL = "000001000000110010270001"
    SOLANA_ROUTE_V2_RAYDIUM_TAIL = "0000010000001a10270001"
    SOLANA_WHIRLPOOL_PROGRAM = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc"
    SOLANA_WHIRLPOOL_POOL = "ArisQNcbjXPJD7RgPRvysatX3xcfHPTbcTkfD8kDoZ9i"
    SOLANA_RAYDIUM_CLMM_PROGRAM = "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK"
    SOLANA_RAYDIUM_CLMM_POOL = "2zVV22uNWdJNmkXpj5vCrMzwHGBoJdsyV7qACh29sK1w"
    SOLANA_WHIRLPOOL_TICK_ARRAY_0 = "6i68TM44UYSawGAS4Bx1vX31Af7QNZaRNBLUbc4r8exB"
    SOLANA_WHIRLPOOL_TICK_ARRAY_1 = "8aq9zUXe37KLtXSaEYt7oq65oNAJiu1my2kRNMRPhTD5"
    SOLANA_WHIRLPOOL_TICK_ARRAY_2 = "7qscKXFXCd1WQinZJvSDLsGLTTEwjmd88a871pz2V3Ja"
    SOLANA_WHIRLPOOL_ORACLE = "CaohZGaBaLmXyFQ4cLc83wGZTET7Mt9xMtUqR9EGaMHF"
    SOLANA_WHIRLPOOL_REWARD_VAULT = "7Mr4WYMiGPAXkyt9ePsHHmV6ust3U6dHwBmyfMRiHPA7"
    SOLANA_WHIRLPOOL_REMAINING = "9BjNZYSCZ3ac3XUYVKte4YYtmBGd7ATKfRshTGN99NxQ"
    SOLANA_RAYDIUM_CONFIG = "9iFER3bpjf1PTTCQCfTRu17EJgvsxo9pVyA9QWwEuX4x"
    SOLANA_RAYDIUM_OBSERVATION = "GFwsANMCPK8W3WhqTnwVP8JiwHaAr3cNDe5TJqgHHSPe"
    SOLANA_RAYDIUM_TICK_ARRAY_0 = "ECw2X1TYbsrqFgdiYApNpn2ggznbj8pL5tREpY9Fb8jY"
    SOLANA_RAYDIUM_TICK_ARRAY_1 = "2UQncszfVU7igwDiGN3jq2sUKzziLxDZqNsJEXzEob5x"
    SOLANA_RAYDIUM_TICK_ARRAY_2 = "BVvv13QAQjPYKTWrpX7wQbhBAu3pbWwTb8P9SAqgRNKQ"
    SOLANA_RAYDIUM_TICK_ARRAY_3 = "4HSR9WBSHgw7n5V8WGYYhLW8g92RPSrgnf2CHzbeQrrr"
    SOLANA_RAYDIUM_ORACLE = "HssFpWsQcNbJXBro1NVWCFAYEh8jp6NJV2nyFhE1zMGj"
    SOLANA_RAYDIUM_REMAINING = "DKcmVcrXuiF5FZre6h8GqurR2sKChUGBakxdTX7dSDw9"
    SOLANA_INIT_ORDER_DISCRIMINATOR = "204c290c27a284db"
    EVM_SOURCE_SWAP_SELECTOR = "0x3f0bde25"
    SOLANA_MAYAN_SOURCE_SWAP_ENDPOINT = "https://price-api.mayan.finance/v3"
    MAYAN_REFERENCE_COMMIT = "c4c98031aaad9264d17630d7b4de0cb18688cf78"
    MAYAN_ORACLE_SDK_VERSION = "15_2_2"

    MAX_RESPONSE_BYTES = 1024 * 1024
    MAX_JSON_DEPTH = 32
    MAX_ROUTER_CALLDATA_BYTES = 16_384
    MAX_SOLANA_SWAP_ACCOUNTS = 64
    MAX_SOLANA_SWAP_DATA_BYTES = 4096
    MAX_LOOKUP_TABLES = 8
    MAX_LOOKUP_TABLE_ADDRESSES = 256
    MAX_SOLANA_TRANSACTION_BYTES = 1232
    UINT64_MAX = (1 << 64) - 1
    MAX_SAFE_INTEGER = (1 << 53) - 1
    RESPONSE_DISPOSAL_TIMEOUT = 0.05
    STREAM_QUEUE_CAPACITY = 8
    EVM_ADDRESS = /\A0x[0-9a-fA-F]{40}\z/.freeze
    HEX_BYTES = /\A0x(?:[0-9a-fA-F]{2})*\z/.freeze
    UINT64 = /\A(?:0|[1-9][0-9]*)\z/.freeze
    NONCE = /\A0x[0-9a-f]{32}\z/.freeze
    PLAIN_DECIMAL = /\A(?:0|[1-9][0-9]*)(?:\.[0-9]+)?\z/.freeze
    BASE64 = /\A(?:[A-Za-z0-9+\/]{4})*(?:[A-Za-z0-9+\/]{2}==|[A-Za-z0-9+\/]{3}=)?\z/.freeze
    BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
    BASE58_INDEX = BASE58_ALPHABET.each_char.with_index.to_h.freeze

    LocalCapability = Struct.new(
      :row, :is_usdc,
      keyword_init: true
    ) do
      def capability_id = row.fetch("bridgeCapabilityId")
      def source_chain_id = row.fetch("sourceChainId")
      def destination_chain_id = row.fetch("destinationChainId")
      def source_token_deployment_id = row.fetch("sourceTokenDeploymentId")
      def destination_token_deployment_id = row.fetch("destinationTokenDeploymentId")
      def source_token_address = row.fetch("sourceTokenAddress")
      def destination_token_address = row.fetch("destinationTokenAddress")
      def source_usdc_address = row.fetch("sourceUsdcAddress")
      def source_usdc_deployment_id = row.fetch("sourceUsdcDeploymentId")
      def source_name = row.fetch("sourceProviderChainName")
      def destination_name = row.fetch("destinationProviderChainName")
      def source_provider_chain_id = row.fetch("sourceProviderChainId")
      def destination_provider_chain_id = row.fetch("destinationProviderChainId")
      def source_wormhole_chain_id = row.fetch("sourceWormholeChainId")
      def destination_wormhole_chain_id = row.fetch("destinationWormholeChainId")
      def source_token_standard = row.fetch("sourceTokenStandard")
      def destination_token_standard = row.fetch("destinationTokenStandard")
      def source_usdc_standard = row.fetch("sourceUsdcStandard")
      def swift_contract = row.fetch("swiftContract")
      def dependencies = row.fetch("dependencies")
    end

    ParsedSourceQuote = Struct.new(
      :raw, :root, :minimum_intermediate_amount, :mode,
      :cancel_fee, :refund_fee, :submit_fee, :suggested_priority_fee,
      keyword_init: true
    )
    LookupTable = Struct.new(:address, :addresses, :data, keyword_init: true)
    SourceRpcResult = Struct.new(:evidence, :lookup_tables, :recent_blockhash, keyword_init: true)
    KeyMeta = Struct.new(:signer, :writable, :invoked, keyword_init: true)
    LocalValidationError = Class.new(StandardError)
    LocalResponseTooLarge = Class.new(StandardError)
    LocalResponseInvalidEncoding = Class.new(StandardError)
  end
end
