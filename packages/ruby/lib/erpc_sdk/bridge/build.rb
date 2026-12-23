# frozen_string_literal: true

# The build request: its addresses, its quote, and the unsigned transaction that
# comes back.

module ERPC
  class MayanSwiftV2BridgeClient
    private

    def build_request_snapshot(value)
      request = require_record(Nested.deep_dup(value), BridgeErrorCode::INVALID_ARGUMENT)
      exact_keys(request, %w[quote swapperAddress destinationAddress refundAddress].select { |key| request.key?(key) }, BridgeErrorCode::INVALID_ARGUMENT) if request.keys.any? { |key| !%w[quote swapperAddress destinationAddress refundAddress].include?(key) }
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) unless request.key?("quote") && request.key?("swapperAddress") && request.key?("destinationAddress")
      quote = Nested.deep_dup(request.fetch("quote"))
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) unless quote.is_a?(Hash)
      request.merge("quote" => quote)
    rescue TypeError, NoMethodError
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT)
    end

    def normalize_chain_address(value, chain_id, code)
      return normalize_evm_address(value, code) if chain_id == ETHEREUM_CHAIN_ID

      address = require_string(value, code)
      base58_decode(address, 32, code)
      address
    end

    def is_canonical_solana_address?(value)
      return false unless value.is_a?(String)
      base58_decode(value, 32, BridgeErrorCode::INVALID_ARGUMENT)
      true
    rescue BridgeError
      false
    end

    def reject_address_from_other_chain(value, expected_chain_id)
      evm = value.is_a?(String) && EVM_ADDRESS.match?(value) && value.downcase != "0x#{'0' * 40}"
      solana = is_canonical_solana_address?(value)
      fail_bridge(BridgeErrorCode::QUOTE_MISMATCH) if (expected_chain_id == ETHEREUM_CHAIN_ID && solana) || (expected_chain_id == SOLANA_CHAIN_ID && evm)
    end

    def normalize_destination_address(value, destination_chain_id)
      normalize_chain_address(value, destination_chain_id, BridgeErrorCode::INVALID_ARGUMENT)
    end

    def build_route_from_quote(quote)
      normalized = validate_normalized_quote_shape(quote, BridgeErrorCode::QUOTE_MISMATCH)
      fail_bridge(BridgeErrorCode::QUOTE_MISMATCH) unless strict_equal?(quote, normalized)
      route = validate_route(
        "sourceChainId" => normalized.fetch("sourceChainId"),
        "destinationChainId" => normalized.fetch("destinationChainId"),
        "sourceTokenDeploymentId" => normalized.fetch("sourceTokenDeploymentId"),
        "destinationTokenDeploymentId" => normalized.fetch("destinationTokenDeploymentId"),
        "amountIn" => normalized.fetch("amountIn"), "slippageBps" => normalized.fetch("slippageBps")
      )
      [route, normalized]
    rescue BridgeError => error
      ERPC.raise_safe_bridge_error(error)
    rescue StandardError
      fail_bridge(BridgeErrorCode::QUOTE_MISMATCH)
    end

    def validate_raw_quote_for_build(quote, route)
      raw = quote.fetch("rawSignedQuoteJson")
      root = parse_provider_response(raw)
      fail_bridge(BridgeErrorCode::QUOTE_MISMATCH) unless root.object_entries && root.start.zero? && root.end == raw.length
      rebuilt = begin
        validate_provider_quote(root, raw, route.request, route.facts)
      rescue BridgeError => error
        ERPC.raise_safe_bridge_error(error) if error.code == BridgeErrorCode::QUOTE_EXPIRED
        fail_bridge(BridgeErrorCode::QUOTE_MISMATCH)
      end
      fail_bridge(BridgeErrorCode::QUOTE_MISMATCH) unless strict_equal?(rebuilt, quote)
      Nested.deep_dup(quote)
    rescue BridgeError => error
      ERPC.raise_safe_bridge_error(error) if error.code == BridgeErrorCode::QUOTE_MISMATCH || error.code == BridgeErrorCode::QUOTE_EXPIRED
      fail_bridge(BridgeErrorCode::QUOTE_MISMATCH)
    rescue StandardError
      fail_bridge(BridgeErrorCode::QUOTE_MISMATCH)
    end

    def numeric_zero?(value)
      return false if value == true || value == false
      return value.finite? && value.zero? if value.is_a?(Numeric)
      value.is_a?(String) && (value == "0" || value.match?(/\A0x0+\z/i))
    end

    def validate_evm_build_result(wrapper, swapper_address, facts)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_string(wrapper, "chainCategory") == "evm" && provider_string(wrapper, "quoteType") == "SWIFT"
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) if provider_boolean(wrapper, "gasless")
      transaction = required_node(wrapper, "transaction")
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless transaction.object_entries && transaction.value.is_a?(Hash)
      to = provider_string(transaction, "to")
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_address_equals?(to, ETHEREUM_FORWARDER)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_integer(transaction, "chainId") == 1
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless numeric_zero?(object_value(transaction, "value"))
      data = provider_string(transaction, "data").downcase
      selector = facts.forwarder_function_selector
      # EURC's swap-and-forward call has the provider's fixed 13-word
      # envelope. Direct USDC forwarding has nine static words plus the
      # dynamic bytes length word.
      minimum_words = facts.asset == "usdc" ? 10 : 13
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless selector.is_a?(String) && HEX_BYTES.match?(data) && data.length.even? && data.start_with?(selector) && data.length >= 2 + 8 + minimum_words * 64
      {
        "kind" => "evm-unsigned-transaction", "chainId" => ETHEREUM_CHAIN_ID,
        "from" => swapper_address, "to" => ETHEREUM_FORWARDER, "data" => data, "value" => "0"
      }
    end

    def validate_solana_build_result(wrapper, swapper_address)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_string(wrapper, "chainCategory") == "svm" && provider_string(wrapper, "quoteType") == "SWIFT"
      gasless = object_value(wrapper, "gasless")
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless gasless == :__bridge_missing__ || gasless == false
      encoded = validate_solana_transaction(required_node(wrapper, "transaction").value, swapper_address)
      { "kind" => "solana-v0-unsigned-transaction", "chainId" => SOLANA_CHAIN_ID, "feePayer" => swapper_address, "transactionBase64" => encoded }
    end

    def validate_build_response(root, raw_text, quote, facts, swapper_address)
      fail_bridge(BridgeErrorCode::BUILD_INVALID) unless root.object_entries && root.value.is_a?(Hash) && object_value(root, "success") == true
      wrapper = required_node(root, "transaction")
      fail_bridge(BridgeErrorCode::BUILD_INVALID) unless wrapper.object_entries && wrapper.value.is_a?(Hash)
      signers = object_value(wrapper, "signers")
      fail_bridge(BridgeErrorCode::BUILD_INVALID) unless signers == :__bridge_missing__ || signers.nil? || (signers.is_a?(Array) && signers.empty?)
      swap_message = object_value(wrapper, "swapMessageV0Params")
      fail_bridge(BridgeErrorCode::BUILD_INVALID) unless swap_message == :__bridge_missing__ || swap_message.nil?
      transaction = begin
        facts.source_chain_id == ETHEREUM_CHAIN_ID ? validate_evm_build_result(wrapper, swapper_address, facts) : validate_solana_build_result(wrapper, swapper_address)
      rescue BridgeError => error
        ERPC.raise_safe_bridge_error(error) if error.code == BridgeErrorCode::BUILD_INVALID
        fail_bridge(BridgeErrorCode::BUILD_INVALID)
      end
      {
        "buildKind" => "mayan-swift-v2-unsigned", "providerId" => "mayan-swift-v2",
        "quote" => Nested.deep_dup(quote), "sourceChainId" => quote.fetch("sourceChainId"),
        "destinationChainId" => quote.fetch("destinationChainId"), "transaction" => transaction,
        "allowance" => facts.source_chain_id == ETHEREUM_CHAIN_ID ? {
          "tokenDeploymentId" => facts.source_token_deployment_id, "tokenAddress" => facts.source_token_address,
          "owner" => swapper_address, "spender" => ETHEREUM_FORWARDER, "requiredAmount" => quote.fetch("amountIn")
        } : nil,
        "validation" => {
          "level" => "structural", "quoteSignatureLocallyVerified" => false,
          "transactionSemanticsLocallyVerified" => false, "settlementLocallyVerified" => false
        },
        "rawProviderBuildJson" => raw_text
      }
    end
  end
end
