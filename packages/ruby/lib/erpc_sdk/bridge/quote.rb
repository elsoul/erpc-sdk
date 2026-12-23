# frozen_string_literal: true

# The quote request and its answer, and the shape of a normalized quote.

module ERPC
  class MayanSwiftV2BridgeClient
    private

    def quote_request_body(route)
      JSON.generate(
        "fromToken" => route.facts.source_token_address,
        "fromChain" => route.facts.source_name,
        "toToken" => route.facts.destination_token_address,
        "toChain" => route.facts.destination_name,
        "amountIn64" => route.request.fetch("amountIn"),
        "slippageBps" => route.request.fetch("slippageBps"),
        "swift" => true, "mctp" => false, "fastMctp" => false, "wormhole" => false,
        "monoChain" => false, "gasless" => false, "fullList" => true,
        "guaranteedOutput" => true, "gasDrop" => 0
      )
    end

    def quotes_from_response(root, text, request, facts)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless root.object_entries && root.value.is_a?(Hash)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless object_value(root, "success") == true
      quotes_node = required_node(root, "quotes")
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless quotes_node.array_items && quotes_node.array_items.length <= MAX_QUOTES
      selected = []
      quotes_node.array_items.each do |node|
        next unless node.object_entries && node.value.is_a?(Hash)
        next unless node.value["type"] == "SWIFT" && node.value["swiftVersion"] == "V2" && node.value["gasless"] == false

        selected << validate_provider_quote(node, text, request, facts)
      end
      fail_bridge(BridgeErrorCode::QUOTE_UNAVAILABLE) if selected.empty?
      selected.each { |quote| ensure_quote_deadline(normalize_positive_uint64(quote.fetch("deadline"), BridgeErrorCode::PROVIDER_INVALID_RESPONSE).last) }
      selected
    end

    def validate_normalized_quote_shape(value, code)
      quote = require_record(value, code)
      exact_keys(quote, QUOTE_KEYS, code)
      fail_bridge(code) unless quote["quoteKind"] == "mayan-swift-v2" && quote["providerId"] == "mayan-swift-v2"
      source_chain = require_string(quote["sourceChainId"], code)
      destination_chain = require_string(quote["destinationChainId"], code)
      source_token_id = require_string(quote["sourceTokenDeploymentId"], code)
      destination_token_id = require_string(quote["destinationTokenDeploymentId"], code)
      facts = begin
        direction_facts(source_chain, destination_chain, source_token_id, destination_token_id)
      rescue BridgeError => error
        fail_bridge(code) if error.code == BridgeErrorCode::UNSUPPORTED_ROUTE
        ERPC.raise_safe_bridge_error(error)
      end
      amount = normalize_positive_uint64(quote["amountIn"], code)
      expected_amount = normalize_positive_uint64(quote["expectedAmountOut"], code)
      minimum_amount = normalize_positive_uint64(quote["minimumAmountOut"], code)
      minimum_received = normalize_positive_uint64(quote["minimumReceived"], code)
      fail_bridge(code) if minimum_amount.last > expected_amount.last || minimum_received.last > minimum_amount.last
      deadline = normalize_positive_uint64(quote["deadline"], code)
      slippage = normalize_slippage(quote["slippageBps"], code)
      fail_bridge(code) unless quote["quoteVerification"] == "provider-signed-not-locally-verified"
      quote_id = require_string(quote["quoteId"], code)
      signature = require_string(quote["providerSignature"], code)
      fail_bridge(code) unless QUOTE_ID.match?(quote_id) && EVM_SIGNATURE.match?(signature)
      source_swap = require_record(quote["sourceSwap"], code)
      exact_keys(source_swap, SOURCE_SWAP_KEYS, code)
      provider_standard = facts.source_chain_id == ETHEREUM_CHAIN_ID ? "erc20" : "spl"
      fail_bridge(code) unless source_swap["required"] == facts.source_swap_required && source_swap["inputTokenDeploymentId"] == (facts.source_swap_required ? facts.source_token_deployment_id : facts.source_usdc_deployment_id) && source_swap["intermediateTokenDeploymentId"] == facts.source_usdc_deployment_id && source_swap["intermediateTokenAddress"] == facts.source_usdc_address && source_swap["intermediateTokenStandard"] == provider_standard && source_swap["intermediateTokenDecimals"] == 6
      provider_minimum = require_string(source_swap["providerMinimumAmount"], code)
      if !facts.source_swap_required
        fail_bridge(code) unless source_swap["routerKind"].nil? && source_swap["routerAddress"].nil?
        normalized_router = nil
        router_kind = nil
      elsif facts.source_chain_id == ETHEREUM_CHAIN_ID
        router = source_swap["routerAddress"]
        fail_bridge(code) unless source_swap["routerKind"] == "provider-selected-evm" && router.is_a?(String) && EVM_ADDRESS.match?(router) && router.downcase != "0x#{'0' * 40}"
        normalized_router = router.downcase
        router_kind = "provider-selected-evm"
      else
        fail_bridge(code) unless source_swap["routerKind"] == "jupiter-v6" && source_swap["routerAddress"] == SOLANA_JUPITER_V6
        normalized_router = SOLANA_JUPITER_V6
        router_kind = "jupiter-v6"
      end
      dependencies = facts.dependencies
      fail_bridge(code) unless source_swap.is_a?(Hash) && quote["dependencies"].is_a?(Array) && strict_equal?(quote["dependencies"], dependencies)
      raw = require_string(quote["rawSignedQuoteJson"], code)
      fail_bridge(code) if raw.bytesize > MAX_RAW_QUOTE_BYTES
      {
        "quoteKind" => "mayan-swift-v2", "providerId" => "mayan-swift-v2",
        "sourceChainId" => source_chain, "destinationChainId" => destination_chain,
        "sourceTokenDeploymentId" => facts.source_token_deployment_id,
        "destinationTokenDeploymentId" => facts.destination_token_deployment_id,
        "amountIn" => amount.first, "expectedAmountOut" => expected_amount.first,
        "minimumAmountOut" => minimum_amount.first, "minimumReceived" => minimum_received.first,
        "deadline" => deadline.first, "slippageBps" => slippage,
        "quoteId" => quote_id.downcase, "providerSignature" => signature.downcase,
        "sourceSwap" => {
          "required" => facts.source_swap_required,
          "inputTokenDeploymentId" => facts.source_swap_required ? facts.source_token_deployment_id : facts.source_usdc_deployment_id,
          "intermediateTokenDeploymentId" => facts.source_usdc_deployment_id,
          "intermediateTokenAddress" => facts.source_usdc_address,
          "intermediateTokenStandard" => provider_standard, "intermediateTokenDecimals" => 6,
          "providerMinimumAmount" => provider_minimum, "routerKind" => router_kind,
          "routerAddress" => normalized_router
        },
        "dependencies" => dependencies,
        "quoteVerification" => "provider-signed-not-locally-verified", "rawSignedQuoteJson" => raw
      }
    rescue BridgeError => error
      ERPC.raise_safe_bridge_error(error)
    rescue StandardError
      fail_bridge(code)
    end
  end
end
