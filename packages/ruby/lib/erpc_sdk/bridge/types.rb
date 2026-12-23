# frozen_string_literal: true

# Values the adapter passes between its parts.

module ERPC
  JsonNode = Struct.new(:value, :start, :end, :object_entries, :array_items, :raw_number,
                        keyword_init: true)
  DirectionFacts = Struct.new(
    :asset, :bridge_capability_id, :source_chain_id, :destination_chain_id,
    :source_token_deployment_id, :destination_token_deployment_id,
    :source_token_address, :destination_token_address,
    :source_token_standard, :destination_token_standard,
    :source_provider_chain_id, :destination_provider_chain_id,
    :source_wormhole_chain_id, :destination_wormhole_chain_id,
    :source_name, :destination_name, :source_token_name, :destination_token_name,
    :source_token_mint, :destination_token_mint,
    :source_usdc_deployment_id, :source_usdc_address, :source_usdc_standard,
    :swift_contract, :forwarder_function_selector, :jupiter_program_address,
    :dependencies, :source_swap_required, keyword_init: true
  )
  NormalizedRoute = Struct.new(:request, :facts, :capability, keyword_init: true)
end
