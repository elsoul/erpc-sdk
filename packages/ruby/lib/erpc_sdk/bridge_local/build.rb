# frozen_string_literal: true

# Builds the unsigned transaction.

module ERPC
  module MayanSwiftV2BridgeLocal
    module_function

    # Whom a build relies on. `with_price` says that it was compared with a price.
    def local_build_dependencies(route, with_price = false)
      from_ethereum = route.source_chain_id == MayanSwiftV2BridgeClient::ETHEREUM_CHAIN_ID
      dependencies = route.dependencies - ["mayan-hosted-transaction-builder"]
      dependencies << (from_ethereum ? "configured-ethereum-rpc" : "configured-solana-rpc")
      dependencies << (from_ethereum ? "chainlink-eur-usd-price" : "pyth-eurc-usd-price") if with_price
      dependencies << "lighthouse-assertions" unless from_ethereum || route.is_usdc
      dependencies
    end

    def build_local_unsigned(client, request, options = nil)
      options ||= {}
      value = Nested.deep_dup(request)
      begin
        value = context_mapping(value, build: true)
        quote = value.fetch("quote")
        local_invalid! unless quote.is_a?(Hash)
        route = validate_local_route(quote, client)
        parsed_quote = parse_source_quote(quote, route)
        swapper = normalize_local_address(value.fetch("swapperAddress"), route.source_chain_id)
        destination = normalize_local_address(value.fetch("destinationAddress"), route.destination_chain_id)
        nonce = value.fetch("orderNonce")
        local_invalid! unless nonce.is_a?(String) && NONCE.match?(nonce)
        validate_local_expiry(quote, client)
        own_minimum = value["minimumSourceUsdcAmount"]
        refuse!("minimum-too-low") if !own_minimum.nil? && uint64(parsed_quote.minimum_intermediate_amount, positive: true) < uint64(own_minimum, positive: true)
        raw_quote = quote.fetch("rawSignedQuoteJson")
        local_invalid! unless raw_quote.is_a?(String)
        raw_sha = sha256_hex(raw_quote)
        order_hash = hash_order(quote, route, swapper, destination, nonce, parsed_quote.cancel_fee, parsed_quote.refund_fee, parsed_quote.mode)
        binding = quote_binding_hash(route, quote, raw_sha, nonce, swapper, destination)
        plan = validate_plan(value, route, parsed_quote, value.fetch("sourceSwapPlan"), raw_sha, order_hash, binding, swapper, destination, BridgeErrorCode::LOCAL_BUILD_INVALID)
      rescue StandardError => error
        fail_step(error, BridgeErrorCode::LOCAL_BUILD_INVALID)
      end

      rpc = fetch_source_rpc(client, route, plan, options, uint64(quote.fetch("amountIn"), positive: true), own_minimum.nil?)
      begin
        check_minimum(quote, parsed_quote.minimum_intermediate_amount, rpc.price) if rpc.price
        transaction = if route.source_chain_id == MayanSwiftV2BridgeClient::ETHEREUM_CHAIN_ID
                        { "kind" => "evm-unsigned-transaction", "chainId" => MayanSwiftV2BridgeClient::ETHEREUM_CHAIN_ID, "from" => swapper, "to" => MayanSwiftV2BridgeClient::ETHEREUM_FORWARDER, "data" => build_evm_order_call(quote, route, plan, swapper, destination, parsed_quote.minimum_intermediate_amount, parsed_quote.cancel_fee, parsed_quote.refund_fee, parsed_quote.mode, nonce), "value" => "0" }
                      else
                        local_invalid! if rpc.recent_blockhash.nil?
                        instructions = build_solana_instructions(quote, route, plan, swapper, destination, parsed_quote.minimum_intermediate_amount, parsed_quote.cancel_fee, parsed_quote.refund_fee, parsed_quote.submit_fee, parsed_quote.mode, nonce, parsed_quote.suggested_priority_fee, rpc.wallet)
                        { "kind" => "solana-v0-unsigned-transaction", "chainId" => MayanSwiftV2BridgeClient::SOLANA_CHAIN_ID, "feePayer" => swapper, "transactionBase64" => compile_solana_v0(swapper, rpc.recent_blockhash, instructions, rpc.lookup_tables) }
                      end
        allowance = route.source_chain_id == MayanSwiftV2BridgeClient::ETHEREUM_CHAIN_ID ? { "tokenDeploymentId" => route.source_token_deployment_id, "tokenAddress" => route.source_token_address, "owner" => swapper, "spender" => MayanSwiftV2BridgeClient::ETHEREUM_FORWARDER, "requiredAmount" => quote.fetch("amountIn") } : nil
        {
          "buildKind" => "mayan-swift-v2-local-unsigned", "providerId" => "mayan-swift-v2", "capabilityId" => route.capability_id,
          "quote" => Nested.deep_dup(quote), "sourceChainId" => route.source_chain_id, "destinationChainId" => route.destination_chain_id,
          "sourceSwapPlan" => Nested.deep_dup(plan), "transaction" => transaction, "allowance" => allowance,
          "construction" => { "mode" => "local", "referenceCommit" => MAYAN_REFERENCE_COMMIT, "orderNonce" => nonce, "orderHash" => order_hash, "minimumIntermediateAmount" => parsed_quote.minimum_intermediate_amount, "effectiveDependencies" => local_build_dependencies(route, !rpc.price.nil?), "sourceRpcEvidence" => rpc.evidence },
          "validation" => { "level" => "local-structural", "quoteSignatureLocallyVerified" => false, "planBindingLocallyVerified" => true, "transactionBytesLocallyConstructed" => true, "settlementLocallyVerified" => false }
        }
      rescue StandardError => error
        fail_step(error, BridgeErrorCode::LOCAL_BUILD_INVALID)
      end
    end

    class << self
      alias prepareSourceSwap prepare_source_swap
      alias buildLocalUnsigned build_local_unsigned
    end
  end
end
