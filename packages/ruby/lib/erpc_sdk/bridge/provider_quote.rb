# frozen_string_literal: true

# Reads one provider quote and checks every field against the request.

module ERPC
  class MayanSwiftV2BridgeClient
    private

    def provider_string(node, key, allow_empty: false)
      value = required_node(node, key).value
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless value.is_a?(String) && (allow_empty || !value.empty?)
      value
    end

    def provider_boolean(node, key)
      value = required_node(node, key).value
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless value == true || value == false
      value
    end

    def provider_number(node, key)
      value = required_node(node, key).value
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless value.is_a?(Numeric) && value.finite?
      value
    end

    def provider_integer(node, key)
      value = provider_number(node, key)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless value.to_i == value && value.to_i.abs <= MAX_SAFE_INTEGER
      value.to_i
    end

    def provider_uint64(node, key, positive:)
      value = required_node(node, key).value
      positive ? normalize_positive_uint64(value, BridgeErrorCode::PROVIDER_INVALID_RESPONSE) : normalize_canonical_uint64(value, BridgeErrorCode::PROVIDER_INVALID_RESPONSE)
    end

    def provider_address_equals?(value, expected)
      return false unless value.is_a?(String)
      EVM_ADDRESS.match?(value) ? value.casecmp?(expected) : value == expected
    end

    def provider_address(node, key, expected)
      value = provider_string(node, key)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_address_equals?(value, expected)
      EVM_ADDRESS.match?(value) ? value.downcase : value
    end

    def provider_token(node, address:, standard:, chain_id:, wormhole_chain_id:, mint:, name:)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless node.object_entries && node.value.is_a?(Hash)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_address_equals?(provider_string(node, "contract"), address)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_string(node, "mint", allow_empty: true) == mint
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_address_equals?(provider_string(node, "realOriginContractAddress"), address)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_string(node, "name") == name
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_string(node, "standard") == standard
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_integer(node, "chainId") == chain_id
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_integer(node, "wChainId") == wormhole_chain_id
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_integer(node, "realOriginChainId") == wormhole_chain_id
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_integer(node, "decimals") == 6
    end

    def ensure_quote_deadline(deadline)
      fail_bridge(BridgeErrorCode::QUOTE_EXPIRED) if deadline < @clock.call.to_i + @config.minimum_quote_validity_seconds
    end

    def validate_provider_quote(node, text, request, facts)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless node.object_entries && node.value.is_a?(Hash)
      raw = text[node.start...node.end]
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) if raw.bytesize > MAX_RAW_QUOTE_BYTES
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_string(node, "type") == "SWIFT"
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_string(node, "swiftVersion") == "V2"
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) if provider_boolean(node, "gasless")
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_string(node, "fromChain") == facts.source_name
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_string(node, "toChain") == facts.destination_name
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_integer(node, "slippageBps") == request.fetch("slippageBps")
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) if provider_boolean(node, "onlyBridging")

      effective_amount = provider_uint64(node, "effectiveAmountIn64", positive: true)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless effective_amount.first == request.fetch("amountIn")
      expected_amount = provider_uint64(node, "expectedAmountOutBaseUnits", positive: true)
      minimum_amount = provider_uint64(node, "minAmountOutBaseUnits", positive: true)
      minimum_received = provider_uint64(node, "minReceivedBaseUnits", positive: true)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) if minimum_amount.last > expected_amount.last || minimum_received.last > minimum_amount.last
      deadline = provider_uint64(node, "deadline64", positive: true)
      ensure_quote_deadline(deadline.last)

      provider_token(required_node(node, "fromToken"), address: facts.source_token_address, standard: facts.source_chain_id == ETHEREUM_CHAIN_ID ? "erc20" : "spl", chain_id: facts.source_provider_chain_id, wormhole_chain_id: facts.source_wormhole_chain_id, mint: facts.source_token_mint, name: facts.source_token_name)
      provider_token(required_node(node, "toToken"), address: facts.destination_token_address, standard: facts.destination_chain_id == ETHEREUM_CHAIN_ID ? "erc20" : "spl", chain_id: facts.destination_provider_chain_id, wormhole_chain_id: facts.destination_wormhole_chain_id, mint: facts.destination_token_mint, name: facts.destination_token_name)
      provider_standard = facts.source_chain_id == ETHEREUM_CHAIN_ID ? "erc20" : "spl"
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_address(node, "swiftInputContract", facts.source_usdc_address) == facts.source_usdc_address
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_string(node, "swiftInputContractStandard") == provider_standard
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_integer(node, "swiftInputDecimals") == 6
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_address(node, "swiftMayanContract", facts.swift_contract) == facts.swift_contract

      middle = required_node(node, "minMiddleAmount")
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless middle.raw_number && middle.value.is_a?(Numeric) && middle.value.finite? && middle.value.positive?
      evm_router = object_value(node, "evmSwapRouterAddress")
      if facts.source_swap_required && facts.source_chain_id == ETHEREUM_CHAIN_ID
        router_address = normalize_evm_address(provider_string(node, "evmSwapRouterAddress"), BridgeErrorCode::PROVIDER_INVALID_RESPONSE)
        router_kind = "provider-selected-evm"
      elsif facts.source_swap_required
        router_address = SOLANA_JUPITER_V6
        router_kind = "jupiter-v6"
        fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless evm_router == :__bridge_missing__ || evm_router.nil?
      else
        fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless evm_router == :__bridge_missing__ || evm_router.nil?
        router_address = nil
        router_kind = nil
      end
      quote_id = provider_string(node, "quoteId")
      signature = provider_string(node, "signature")
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless QUOTE_ID.match?(quote_id) && EVM_SIGNATURE.match?(signature)

      dependencies = facts.dependencies
      {
        "quoteKind" => "mayan-swift-v2", "providerId" => "mayan-swift-v2",
        "sourceChainId" => request.fetch("sourceChainId"), "destinationChainId" => request.fetch("destinationChainId"),
        "sourceTokenDeploymentId" => facts.source_token_deployment_id,
        "destinationTokenDeploymentId" => facts.destination_token_deployment_id,
        "amountIn" => effective_amount.first, "expectedAmountOut" => expected_amount.first,
        "minimumAmountOut" => minimum_amount.first, "minimumReceived" => minimum_received.first,
        "deadline" => deadline.first, "slippageBps" => request.fetch("slippageBps"),
        "quoteId" => quote_id.downcase, "providerSignature" => signature.downcase,
        "sourceSwap" => {
          "required" => facts.source_swap_required,
          "inputTokenDeploymentId" => facts.source_swap_required ? facts.source_token_deployment_id : facts.source_usdc_deployment_id,
          "intermediateTokenDeploymentId" => facts.source_usdc_deployment_id,
          "intermediateTokenAddress" => facts.source_usdc_address,
          "intermediateTokenStandard" => provider_standard, "intermediateTokenDecimals" => 6,
          "providerMinimumAmount" => middle.raw_number,
          "routerKind" => router_kind, "routerAddress" => router_address
        },
        "dependencies" => dependencies,
        "quoteVerification" => "provider-signed-not-locally-verified",
        "rawSignedQuoteJson" => raw
      }
    end
  end
end
