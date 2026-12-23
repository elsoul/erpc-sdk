# frozen_string_literal: true

# Constants of the adapter, and the checks of single values.

module ERPC
  class MayanSwiftV2BridgeClient
    ETHEREUM_CHAIN_ID = TokenChainIDs::ETHEREUM_MAINNET
    SOLANA_CHAIN_ID = TokenChainIDs::SOLANA_MAINNET
    ETHEREUM_NAME = "ethereum"
    SOLANA_NAME = "solana"
    ETHEREUM_PROVIDER_CHAIN_ID = 1
    SOLANA_PROVIDER_CHAIN_ID = 0
    ETHEREUM_WORMHOLE_CHAIN_ID = 2
    SOLANA_WORMHOLE_CHAIN_ID = 1
    ETHEREUM_EURC_DEPLOYMENT_ID = "deployment-0011"
    SOLANA_EURC_DEPLOYMENT_ID = "deployment-0013"
    ETHEREUM_USDC_DEPLOYMENT_ID = "deployment-0008"
    SOLANA_USDC_DEPLOYMENT_ID = "deployment-0010"
    ETHEREUM_EURC_ADDRESS = "0x1abaea1f7c830bd89acc67ec4af516284b1bc33c"
    SOLANA_EURC_ADDRESS = "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr"
    ETHEREUM_USDC_ADDRESS = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"
    SOLANA_USDC_ADDRESS = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
    ETHEREUM_SWIFT_CONTRACT = "0x40ffe85a28dc9993541449464d7529a922142960"
    SOLANA_SWIFT_PROGRAM = "mayan34VedncxdK2XobtvWFDXQASUTBXhUVzt2kKgny"
    ETHEREUM_FORWARDER = "0x337685fdab40d39bd02028545a4ffa7d287cc3e2"
    SOLANA_JUPITER_V6 = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"
    ETHEREUM_EURC_FORWARDER_SELECTOR = "0x30dedc57"
    ETHEREUM_USDC_FORWARDER_SELECTOR = "0xe4269fc4"
    ETHEREUM_FORWARDER_SELECTOR = ETHEREUM_EURC_FORWARDER_SELECTOR
    MAYAN_USDC_MINT = "A9mUU4qviSctJVPJdBJWkb28deg915LYJKrzQ19ji3FM"
    DEFAULT_BUILDER_ENDPOINT = MayanSwiftV2BridgeConfig::DEFAULT_BUILDER_ENDPOINT
    DEFAULT_EXPLORER_ENDPOINT = MayanSwiftV2BridgeConfig::DEFAULT_EXPLORER_ENDPOINT
    DEFAULT_TIMEOUT = MayanSwiftV2BridgeConfig::DEFAULT_TIMEOUT
    MAX_RESPONSE_BYTES = 1024 * 1024
    MAX_RAW_QUOTE_BYTES = 256 * 1024
    MAX_QUOTES = 16
    UINT64_MAX = (1 << 64) - 1
    MAX_SAFE_INTEGER = (1 << 53) - 1
    BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
    BASE58_INDEX = BASE58_ALPHABET.each_char.with_index.to_h.freeze
    BASE_DEPENDENCIES = [
      "mayan-hosted-quote-api",
      "mayan-hosted-transaction-builder",
      "mayan-hosted-source-swap-builder",
      "swift-auction-solvers",
      "relayers",
      "wormhole-guardian-messaging",
      "mayan-explorer-indexer"
    ].freeze
    DIRECT_USDC_DEPENDENCIES = [
      "mayan-hosted-quote-api",
      "mayan-hosted-transaction-builder",
      "swift-auction-solvers",
      "relayers",
      "wormhole-guardian-messaging",
      "mayan-explorer-indexer"
    ].freeze

    EVM_ADDRESS = /\A0x[0-9a-fA-F]{40}\z/.freeze
    EVM_HASH = /\A0x[0-9a-fA-F]{64}\z/.freeze
    QUOTE_ID = /\A0x[0-9a-fA-F]{32}\z/.freeze
    EVM_SIGNATURE = /\A0x[0-9a-fA-F]{130}\z/.freeze
    HEX_BYTES = /\A0x[0-9a-fA-F]*\z/.freeze
    POSITIVE_UINT64 = /\A[1-9][0-9]*\z/.freeze
    CANONICAL_UINT64 = /\A(?:0|[1-9][0-9]*)\z/.freeze
    BASE64 = /\A(?:[A-Za-z0-9+\/]{4})*(?:[A-Za-z0-9+\/]{2}==|[A-Za-z0-9+\/]{3}=)?\z/.freeze
    QUOTE_KEYS = %w[
      quoteKind providerId sourceChainId destinationChainId sourceTokenDeploymentId
      destinationTokenDeploymentId amountIn expectedAmountOut minimumAmountOut
      minimumReceived deadline slippageBps quoteId providerSignature sourceSwap
      dependencies quoteVerification rawSignedQuoteJson
    ].freeze
    SOURCE_SWAP_KEYS = %w[
      required inputTokenDeploymentId intermediateTokenDeploymentId
      intermediateTokenAddress intermediateTokenStandard intermediateTokenDecimals
      providerMinimumAmount routerKind routerAddress
    ].freeze

    private

    def require_record(value, code)
      fail_bridge(code) unless value.is_a?(Hash) && value.keys.all? { |key| key.is_a?(String) }
      value
    end

    def require_string(value, code, allow_empty: false)
      fail_bridge(code) unless value.is_a?(String) && (allow_empty || !value.empty?)
      value
    end

    def exact_keys(value, expected, code)
      fail_bridge(code) unless value.keys.sort == expected.sort && value.length == expected.length
    end

    def normalize_evm_address(value, code)
      address = require_string(value, code)
      fail_bridge(code) unless EVM_ADDRESS.match?(address) && address.downcase != "0x#{'0' * 40}"
      address.downcase
    end

    def normalize_positive_uint64(value, code)
      text = require_string(value, code)
      fail_bridge(code) unless text.length <= 20 && POSITIVE_UINT64.match?(text)
      parsed = Integer(text, 10)
      fail_bridge(code) if parsed <= 0 || parsed > UINT64_MAX
      [text, parsed]
    rescue ArgumentError
      fail_bridge(code)
    end

    def normalize_canonical_uint64(value, code)
      text = require_string(value, code)
      fail_bridge(code) unless text.length <= 20 && CANONICAL_UINT64.match?(text)
      parsed = Integer(text, 10)
      fail_bridge(code) if parsed > UINT64_MAX
      [text, parsed]
    rescue ArgumentError
      fail_bridge(code)
    end

    def normalize_slippage(value, code)
      fail_bridge(code) unless value.is_a?(Integer) && !value.is_a?(TrueClass) && value.between?(0, 500)
      value
    end
  end
end
