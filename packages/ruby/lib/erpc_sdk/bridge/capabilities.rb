# frozen_string_literal: true

# Directions the adapter supports, and the check of a request against the
# capability list and the token catalog.

module ERPC
  module BridgeCapabilities
    def self.records
      parsed = JSON.parse(BRIDGE_CAPABILITIES_JSON)
      parsed.is_a?(Array) ? parsed : []
    rescue JSON::ParserError
      []
    end
  end
  private_constant :BridgeCapabilities

  class MayanSwiftV2BridgeClient
    private

    def direction_facts(source_chain_id, destination_chain_id, source_token_id, destination_token_id)
      if source_chain_id == ETHEREUM_CHAIN_ID && destination_chain_id == SOLANA_CHAIN_ID
        is_eurc = source_token_id == ETHEREUM_EURC_DEPLOYMENT_ID && destination_token_id == SOLANA_EURC_DEPLOYMENT_ID
        is_usdc = source_token_id == ETHEREUM_USDC_DEPLOYMENT_ID && destination_token_id == SOLANA_USDC_DEPLOYMENT_ID
        fail_bridge(BridgeErrorCode::UNSUPPORTED_ROUTE) unless is_eurc || is_usdc
        asset = is_eurc ? "eurc" : "usdc"
        return DirectionFacts.new(
          asset: asset,
          bridge_capability_id: is_eurc ? "bridge-mayan-swift-v2-eurc-eth-sol" : "bridge-mayan-swift-v2-usdc-eth-sol",
          source_chain_id: source_chain_id, destination_chain_id: destination_chain_id,
          source_token_deployment_id: source_token_id, destination_token_deployment_id: destination_token_id,
          source_token_address: is_eurc ? ETHEREUM_EURC_ADDRESS : ETHEREUM_USDC_ADDRESS,
          destination_token_address: is_eurc ? SOLANA_EURC_ADDRESS : SOLANA_USDC_ADDRESS,
          source_token_standard: "erc20", destination_token_standard: "spl-token",
          source_provider_chain_id: ETHEREUM_PROVIDER_CHAIN_ID, destination_provider_chain_id: SOLANA_PROVIDER_CHAIN_ID,
          source_wormhole_chain_id: ETHEREUM_WORMHOLE_CHAIN_ID, destination_wormhole_chain_id: SOLANA_WORMHOLE_CHAIN_ID,
          source_name: ETHEREUM_NAME, destination_name: SOLANA_NAME,
          source_token_name: is_eurc ? "EuroC" : "USD Coin",
          destination_token_name: is_eurc ? "EuroC" : "USD Coin",
          source_token_mint: is_eurc ? "" : MAYAN_USDC_MINT,
          destination_token_mint: is_eurc ? SOLANA_EURC_ADDRESS : SOLANA_USDC_ADDRESS,
          source_usdc_deployment_id: ETHEREUM_USDC_DEPLOYMENT_ID,
          source_usdc_address: ETHEREUM_USDC_ADDRESS, source_usdc_standard: "erc20",
          swift_contract: ETHEREUM_SWIFT_CONTRACT,
          forwarder_function_selector: is_eurc ? ETHEREUM_EURC_FORWARDER_SELECTOR : ETHEREUM_USDC_FORWARDER_SELECTOR,
          jupiter_program_address: nil,
          dependencies: is_eurc ? BASE_DEPENDENCIES : DIRECT_USDC_DEPENDENCIES,
          source_swap_required: is_eurc
        )
      end
      if source_chain_id == SOLANA_CHAIN_ID && destination_chain_id == ETHEREUM_CHAIN_ID
        is_eurc = source_token_id == SOLANA_EURC_DEPLOYMENT_ID && destination_token_id == ETHEREUM_EURC_DEPLOYMENT_ID
        is_usdc = source_token_id == SOLANA_USDC_DEPLOYMENT_ID && destination_token_id == ETHEREUM_USDC_DEPLOYMENT_ID
        fail_bridge(BridgeErrorCode::UNSUPPORTED_ROUTE) unless is_eurc || is_usdc
        asset = is_eurc ? "eurc" : "usdc"
        return DirectionFacts.new(
          asset: asset,
          bridge_capability_id: is_eurc ? "bridge-mayan-swift-v2-eurc-sol-eth" : "bridge-mayan-swift-v2-usdc-sol-eth",
          source_chain_id: source_chain_id, destination_chain_id: destination_chain_id,
          source_token_deployment_id: source_token_id, destination_token_deployment_id: destination_token_id,
          source_token_address: is_eurc ? SOLANA_EURC_ADDRESS : SOLANA_USDC_ADDRESS,
          destination_token_address: is_eurc ? ETHEREUM_EURC_ADDRESS : ETHEREUM_USDC_ADDRESS,
          source_token_standard: "spl-token", destination_token_standard: "erc20",
          source_provider_chain_id: SOLANA_PROVIDER_CHAIN_ID, destination_provider_chain_id: ETHEREUM_PROVIDER_CHAIN_ID,
          source_wormhole_chain_id: SOLANA_WORMHOLE_CHAIN_ID, destination_wormhole_chain_id: ETHEREUM_WORMHOLE_CHAIN_ID,
          source_name: SOLANA_NAME, destination_name: ETHEREUM_NAME,
          source_token_name: is_eurc ? "EuroC" : "USD Coin",
          destination_token_name: is_eurc ? "EuroC" : "USD Coin",
          source_token_mint: is_eurc ? SOLANA_EURC_ADDRESS : SOLANA_USDC_ADDRESS,
          destination_token_mint: is_eurc ? "" : MAYAN_USDC_MINT,
          source_usdc_deployment_id: SOLANA_USDC_DEPLOYMENT_ID,
          source_usdc_address: SOLANA_USDC_ADDRESS, source_usdc_standard: "spl-token",
          swift_contract: SOLANA_SWIFT_PROGRAM,
          forwarder_function_selector: nil,
          jupiter_program_address: is_eurc ? SOLANA_JUPITER_V6 : nil,
          dependencies: is_eurc ? BASE_DEPENDENCIES + ["jupiter-v6-source-swap"] : DIRECT_USDC_DEPENDENCIES,
          source_swap_required: is_eurc
        )
      end
      fail_bridge(BridgeErrorCode::UNSUPPORTED_ROUTE)
    end

    def catalog_token_matches?(deployment_id, chain_id, address, standard)
      token = TokenCatalog.get_token_deployment(deployment_id)
      return false unless token && token[:status] == "active" && token[:address].is_a?(String)

      address_matches = chain_id == ETHEREUM_CHAIN_ID ? token[:address].casecmp?(address) : token[:address] == address
      token[:deployment_id] == deployment_id && token[:chain_id] == chain_id && address_matches &&
        token[:standard] == standard && token[:decimals] == 6
    end

    def validate_capability(facts)
      capability = BridgeCapabilities.records.find do |entry|
        entry.is_a?(Hash) && entry["bridgeCapabilityId"] == facts.bridge_capability_id &&
          entry["sourceChainId"] == facts.source_chain_id && entry["destinationChainId"] == facts.destination_chain_id &&
          entry["sourceTokenDeploymentId"] == facts.source_token_deployment_id &&
          entry["destinationTokenDeploymentId"] == facts.destination_token_deployment_id
      end
      fail_bridge(BridgeErrorCode::UNSUPPORTED_ROUTE) unless capability
      expected = {
        "bridgeCapabilityId" => facts.bridge_capability_id,
        "providerId" => "mayan-swift-v2", "capabilityKind" => "external-provider-dynamic",
        "sourceChainId" => facts.source_chain_id, "destinationChainId" => facts.destination_chain_id,
        "sourceTokenDeploymentId" => facts.source_token_deployment_id,
        "destinationTokenDeploymentId" => facts.destination_token_deployment_id,
        "sourceTokenAddress" => facts.source_token_address, "destinationTokenAddress" => facts.destination_token_address,
        "sourceTokenStandard" => facts.source_token_standard, "destinationTokenStandard" => facts.destination_token_standard,
        "sourceTokenDecimals" => 6, "destinationTokenDecimals" => 6,
        "sourceProviderChainName" => facts.source_name, "destinationProviderChainName" => facts.destination_name,
        "sourceProviderChainId" => facts.source_provider_chain_id,
        "destinationProviderChainId" => facts.destination_provider_chain_id,
        "sourceWormholeChainId" => facts.source_wormhole_chain_id,
        "destinationWormholeChainId" => facts.destination_wormhole_chain_id,
        "sourceUsdcDeploymentId" => facts.source_usdc_deployment_id,
        "sourceUsdcAddress" => facts.source_usdc_address, "sourceUsdcStandard" => facts.source_usdc_standard,
        "sourceUsdcDecimals" => 6, "swiftContract" => facts.swift_contract,
        "forwarderAddress" => facts.source_chain_id == ETHEREUM_CHAIN_ID ? ETHEREUM_FORWARDER : nil,
        "forwarderFunctionSelector" => facts.forwarder_function_selector,
        "jupiterProgramAddress" => facts.jupiter_program_address,
        "builderEndpoint" => DEFAULT_BUILDER_ENDPOINT, "explorerEndpoint" => DEFAULT_EXPLORER_ENDPOINT,
        "dependencies" => facts.dependencies,
        "status" => "active"
      }
      fail_bridge(BridgeErrorCode::UNSUPPORTED_ROUTE) unless strict_equal?(capability, expected)
      Nested.deep_freeze(capability)
    end

    def validate_route(value)
      request = require_record(value, BridgeErrorCode::INVALID_ARGUMENT)
      exact_keys(request, %w[sourceChainId destinationChainId sourceTokenDeploymentId destinationTokenDeploymentId amountIn slippageBps], BridgeErrorCode::INVALID_ARGUMENT)
      source_chain_id = require_string(request["sourceChainId"], BridgeErrorCode::INVALID_ARGUMENT)
      destination_chain_id = require_string(request["destinationChainId"], BridgeErrorCode::INVALID_ARGUMENT)
      source_token_id = require_string(request["sourceTokenDeploymentId"], BridgeErrorCode::INVALID_ARGUMENT)
      destination_token_id = require_string(request["destinationTokenDeploymentId"], BridgeErrorCode::INVALID_ARGUMENT)
      amount = normalize_positive_uint64(request["amountIn"], BridgeErrorCode::INVALID_ARGUMENT).first
      slippage = normalize_slippage(request["slippageBps"], BridgeErrorCode::INVALID_ARGUMENT)
      facts = direction_facts(source_chain_id, destination_chain_id, source_token_id, destination_token_id)
      unless catalog_token_matches?(facts.source_token_deployment_id, facts.source_chain_id, facts.source_token_address, facts.source_token_standard) &&
             catalog_token_matches?(facts.destination_token_deployment_id, facts.destination_chain_id, facts.destination_token_address, facts.destination_token_standard) &&
             catalog_token_matches?(facts.source_usdc_deployment_id, facts.source_chain_id, facts.source_usdc_address, facts.source_usdc_standard)
        fail_bridge(BridgeErrorCode::UNSUPPORTED_ROUTE)
      end
      capability = validate_capability(facts)
      NormalizedRoute.new(
        request: {
          "sourceChainId" => source_chain_id, "destinationChainId" => destination_chain_id,
          "sourceTokenDeploymentId" => source_token_id, "destinationTokenDeploymentId" => destination_token_id,
          "amountIn" => amount, "slippageBps" => slippage
        }, facts: facts, capability: capability
      )
    end
  end
end
