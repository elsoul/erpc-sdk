# frozen_string_literal: true

# Makes the source-swap plan of an order, and checks a plan that comes back.

module ERPC
  module MayanSwiftV2BridgeLocal
    module_function

    def validate_source_swap_envelope(quote, route, raw, state_address, state_token_account, swapper_address, minimum_intermediate_amount)
      local_invalid! if route.is_usdc
      if route.source_chain_id == MayanSwiftV2BridgeClient::ETHEREUM_CHAIN_ID
        local_invalid! unless raw.keys.sort == %w[swapRouterAddress swapRouterCalldata]
        router = normalize_evm_address(raw["swapRouterAddress"])
        source_swap = quote["sourceSwap"]
        local_invalid! unless source_swap.is_a?(Hash) && source_swap["routerAddress"] == router && source_swap["routerKind"] == "provider-selected-evm"
        calldata = raw["swapRouterCalldata"]
        local_invalid! unless calldata.is_a?(String) && HEX_BYTES.match?(calldata)
        local_invalid! unless calldata != "0x" && calldata.downcase.start_with?(EVM_SOURCE_SWAP_SELECTOR) && hex_to_bytes(calldata).bytesize <= MAX_ROUTER_CALLDATA_BYTES
        return { "kind" => "evm-router", "routerAddress" => router, "calldata" => calldata.downcase, "rawResponseSha256" => "", "rawProviderSourceSwapJson" => "" }
      end
      token_ledger = raw.fetch("tokenLedgerInstruction", :__bridge_missing__)
      local_invalid! if token_ledger != :__bridge_missing__ && !token_ledger.nil?
      compute_value = raw["computeBudgetInstructions"]
      setup_value = raw["setupInstructions"]
      swap_value = raw.fetch("swapInstruction", :__bridge_missing__)
      local_invalid! unless compute_value.is_a?(Array) && setup_value.is_a?(Array) && swap_value.is_a?(Hash)
      cleanup = raw.fetch("cleanupInstruction", :__bridge_missing__)
      local_invalid! if cleanup != :__bridge_missing__ && !cleanup.nil?
      local_invalid! unless raw["otherInstructions"].is_a?(Array) && raw["otherInstructions"].empty?
      simulation_error = raw.fetch("simulationError", :__bridge_missing__)
      local_invalid! if simulation_error != :__bridge_missing__ && !simulation_error.nil?
      separate_swap = raw.fetch("separateSwapTx", :__bridge_missing__)
      local_invalid! if separate_swap != :__bridge_missing__ && ![false, nil].include?(separate_swap)
      jito = raw.fetch("jito", :__bridge_missing__)
      local_invalid! if jito != :__bridge_missing__ && ![false, nil].include?(jito)
      compute = compute_value.map { |item| instruction_from_raw(item) }
      setup = setup_value.map { |item| instruction_from_raw(item) }
      swap = instruction_from_raw(swap_value)
      validate_compute_instructions(compute)
      validate_ata_setup(setup, swapper_address, state_address, route.source_usdc_address)
      validate_jupiter_instruction(swap, route, quote, state_token_account, swapper_address, minimum_intermediate_amount, raw)
      provider_alts = raw["addressLookupTableAddresses"]
      local_invalid! unless provider_alts.is_a?(Array) && provider_alts.length <= MAX_LOOKUP_TABLES && provider_alts.all? { |address| address.is_a?(String) && canonical_solana_address(address) == address }
      priority_fee = raw.fetch("prioritizationFeeLamports", :__bridge_missing__)
      local_invalid! if priority_fee != :__bridge_missing__ && (!priority_fee.is_a?(Integer) || priority_fee.negative?)
      compute_limit = raw.fetch("computeUnitLimit", :__bridge_missing__)
      local_invalid! if compute_limit != :__bridge_missing__ && (!compute_limit.is_a?(Integer) || !compute_limit.between?(0, 1_400_000))
      { "kind" => "solana-jupiter-v6", "instructions" => compute + setup + [swap], "addressLookupTableAddresses" => provider_alts, "rawResponseSha256" => "", "rawProviderSourceSwapJson" => "" }
    end

    def context_mapping(value, build:)
      local_invalid! unless value.is_a?(Hash) && value.keys.all? { |key| key.is_a?(String) }
      expected = build ? %w[destinationAddress orderNonce quote sourceSwapPlan swapperAddress] : %w[destinationAddress orderNonce quote swapperAddress]
      local_invalid! unless value.keys.sort == expected.sort
      value
    end

    def validate_local_expiry(quote, client)
      deadline = uint64(quote.fetch("deadline"), positive: true)
      now = client.instance_variable_get(:@clock).call.to_i
      local_invalid! if now + client.config.minimum_quote_validity_seconds > deadline
    rescue KeyError, NoMethodError
      local_invalid!
    end

    def prepare_source_swap(client, context, options = nil)
      options ||= {}
      value = Nested.deep_dup(context)
      begin
        value = context_mapping(value, build: false)
        quote = value.fetch("quote")
        local_invalid! unless quote.is_a?(Hash)
        route = validate_local_route(quote, client)
        parsed_quote = parse_source_quote(quote, route)
        swapper = normalize_local_address(value.fetch("swapperAddress"), route.source_chain_id)
        destination = normalize_local_address(value.fetch("destinationAddress"), route.destination_chain_id)
        nonce = value.fetch("orderNonce")
        local_invalid! unless nonce.is_a?(String) && NONCE.match?(nonce)
        validate_destination_minimum_compatibility(quote.fetch("minimumAmountOut"), parsed_quote.root)
        validate_local_expiry(quote, client)
        raw_quote = quote.fetch("rawSignedQuoteJson")
        local_invalid! unless raw_quote.is_a?(String)
        raw_sha = sha256_hex(raw_quote)
        order_hash = hash_order(quote, route, swapper, destination, nonce, parsed_quote.cancel_fee, parsed_quote.refund_fee, parsed_quote.mode)
        binding = quote_binding_hash(route, quote, raw_sha, nonce, swapper, destination)
      rescue BridgeError
        raise
      rescue LocalValidationError, KeyError, TypeError, ArgumentError
        fail_local(BridgeErrorCode::LOCAL_PLAN_INVALID)
      rescue StandardError
        fail_local(BridgeErrorCode::LOCAL_PLAN_INVALID)
      end

      source_swap = if route.is_usdc
                       { "kind" => "none" }
                     else
                       begin
                         endpoint = endpoint_url(config_value(local_build_config(client), "source_swap_endpoint", "sourceSwapEndpoint"))
                         from_token = parsed_quote.raw["fromToken"]
                         local_invalid! unless from_token.is_a?(Hash)
                         url = if route.source_chain_id == MayanSwiftV2BridgeClient::ETHEREUM_CHAIN_ID
                                 source_swap_url(endpoint, "evm", [
                                   ["forwarderAddress", ETHEREUM_FORWARDER_PROVIDER],
                                   ["slippageBps", quote.fetch("slippageBps")],
                                   ["fromToken", from_token["contract"]],
                                   ["middleToken", route.source_usdc_address],
                                   ["chainName", route.source_name],
                                   ["amountIn64", quote.fetch("amountIn")],
                                   ["sdkVersion", MAYAN_ORACLE_SDK_VERSION]
                                 ])
                               else
                                 state_address = find_program_address(["STATE_SOURCE".b, hex_to_bytes(order_hash), write_uint16_le(2)], SOLANA_SWIFT_PROGRAM).first
                                 minimum_number = Float(raw_number_lexeme(parsed_quote.root, "minMiddleAmount"))
                                 local_invalid! unless minimum_number.finite? && minimum_number.positive?
                                 source_swap_url(endpoint, "solana", [
                                   ["minMiddleAmount", minimum_number],
                                   ["middleToken", route.source_usdc_address],
                                   ["userWallet", swapper],
                                   ["slippageBps", quote.fetch("slippageBps")],
                                   ["fromToken", route.source_token_address],
                                   ["amountIn64", quote.fetch("amountIn")],
                                   ["depositMode", "SWIFT"],
                                   ["fillMaxAccounts", false],
                                   ["chainName", route.source_name],
                                   ["userLedger", state_address],
                                   ["sdkVersion", MAYAN_ORACLE_SDK_VERSION]
                                 ])
                               end
                         text, _root, raw = source_swap_request(client, url, options)
                         if route.source_chain_id == MayanSwiftV2BridgeClient::SOLANA_CHAIN_ID
                           state_address = find_program_address(["STATE_SOURCE".b, hex_to_bytes(order_hash), write_uint16_le(2)], SOLANA_SWIFT_PROGRAM).first
                           state_token = associated_token_address(state_address, route.source_usdc_address, true)
                         else
                           state_address = ""
                           state_token = ""
                         end
                         normalized = validate_source_swap_envelope(quote, route, raw, state_address, state_token, swapper, parsed_quote.minimum_intermediate_amount)
                         local_invalid! if normalized["kind"] == "none"
                         normalized["rawResponseSha256"] = sha256_hex(text)
                         normalized["rawProviderSourceSwapJson"] = text
                         normalized
                       rescue BridgeError
                         raise
                       rescue LocalValidationError, KeyError, TypeError, ArgumentError
                         fail_local(BridgeErrorCode::LOCAL_PLAN_INVALID)
                       rescue StandardError
                         fail_local(BridgeErrorCode::LOCAL_PLAN_INVALID)
                       end
                     end

      plan = {
        "planKind" => "mayan-swift-v2-local-source-swap",
        "providerId" => "mayan-swift-v2",
        "capabilityId" => route.capability_id,
        "sourceChainId" => route.source_chain_id,
        "destinationChainId" => route.destination_chain_id,
        "sourceTokenDeploymentId" => route.source_token_deployment_id,
        "destinationTokenDeploymentId" => route.destination_token_deployment_id,
        "quoteId" => quote.fetch("quoteId"),
        "rawQuoteSha256" => raw_sha,
        "orderNonce" => nonce,
        "swapperAddress" => swapper,
        "destinationAddress" => destination,
        "orderHash" => order_hash,
        "quoteBindingHash" => binding,
        "minimumIntermediateAmount" => parsed_quote.minimum_intermediate_amount,
        "sourceSwap" => source_swap,
        "planHash" => plan_hash(binding, source_swap)
      }
      Nested.deep_freeze(plan)
    rescue BridgeError
      raise
    rescue StandardError
      fail_local(BridgeErrorCode::LOCAL_PLAN_INVALID)
    end

    def exact_keys?(value, expected)
      value.is_a?(Hash) && value.keys.sort == expected.sort && value.length == expected.length
    end

    def validate_plan(request, route, parsed_quote, plan, raw_quote_sha256, order_hash, binding, swapper_address, destination_address, build_code)
      expected_keys = %w[planKind providerId capabilityId sourceChainId destinationChainId sourceTokenDeploymentId destinationTokenDeploymentId quoteId rawQuoteSha256 orderNonce swapperAddress destinationAddress orderHash quoteBindingHash minimumIntermediateAmount sourceSwap planHash]
      local_invalid! unless exact_keys?(plan, expected_keys)
      quote = request.fetch("quote")
      local_invalid! unless quote.is_a?(Hash)
      expected = {
        "planKind" => "mayan-swift-v2-local-source-swap", "providerId" => "mayan-swift-v2", "capabilityId" => route.capability_id,
        "sourceChainId" => route.source_chain_id, "destinationChainId" => route.destination_chain_id,
        "sourceTokenDeploymentId" => route.source_token_deployment_id, "destinationTokenDeploymentId" => route.destination_token_deployment_id,
        "quoteId" => quote["quoteId"], "rawQuoteSha256" => raw_quote_sha256, "orderNonce" => request["orderNonce"],
        "swapperAddress" => swapper_address, "destinationAddress" => destination_address, "orderHash" => order_hash,
        "quoteBindingHash" => binding, "minimumIntermediateAmount" => parsed_quote.minimum_intermediate_amount
      }
      local_invalid! unless expected.all? { |key, value| plan[key] == value }
      source_swap = plan["sourceSwap"]
      local_invalid! unless source_swap.is_a?(Hash)
      normalized_source_swap = if route.is_usdc
                                 local_invalid! unless exact_keys?(source_swap, ["kind"]) && source_swap["kind"] == "none"
                                 { "kind" => "none" }
                               else
                                 state_address = ""
                                 state_token = ""
                                 if route.source_chain_id == MayanSwiftV2BridgeClient::SOLANA_CHAIN_ID
                                   state_address = find_program_address(["STATE_SOURCE".b, hex_to_bytes(order_hash), write_uint16_le(2)], SOLANA_SWIFT_PROGRAM).first
                                   state_token = associated_token_address(state_address, route.source_usdc_address, true)
                                 end
                                 raw_source_text = source_swap["rawProviderSourceSwapJson"]
                                 local_invalid! unless raw_source_text.is_a?(String)
                                 _root, raw_source = local_json_object(raw_source_text)
                                 expected_source = validate_source_swap_envelope(quote, route, raw_source, state_address, state_token, swapper_address, parsed_quote.minimum_intermediate_amount)
                                 actual_blank = source_swap.reject { |key, _| %w[rawResponseSha256 rawProviderSourceSwapJson].include?(key) }
                                 expected_blank = expected_source.reject { |key, _| %w[rawResponseSha256 rawProviderSourceSwapJson].include?(key) }
                                 local_invalid! unless actual_blank == expected_blank
                                 local_invalid! unless source_swap["rawResponseSha256"] == sha256_hex(raw_source_text)
                                 source_swap
                               end
      local_invalid! unless plan["planHash"] == plan_hash(binding, normalized_source_swap)
      Nested.deep_dup(plan)
    rescue BridgeError
      raise
    rescue StandardError
      fail_local(build_code)
    end
  end
end
