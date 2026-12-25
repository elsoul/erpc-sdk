# frozen_string_literal: true

# The provider quote behind an order, and the bytes and hashes of that order.

module ERPC
  module MayanSwiftV2BridgeLocal
    module_function

    def now_seconds(client)
      client.instance_variable_get(:@clock).call.to_i
    end

    # An order locks the tokens until its deadline, when nobody fills it.
    def validate_local_expiry(quote, client)
      left = uint64(quote.fetch("deadline"), positive: true) - now_seconds(client)
      fail_local(BridgeErrorCode::QUOTE_EXPIRED) if left < client.config.minimum_quote_validity_seconds
      refuse!("deadline-too-far") if left > MAX_ORDER_SECONDS
    end

    # A refund takes these fees out of the order. Beside 10 USDC, they may take no larger share of
    # it than the caller agreed to lose when the order is filled.
    def check_refund_fees(quote, minimum_intermediate_amount, fees)
      amount_in = uint64(quote.fetch("amountIn"), positive: true)
      agreed = [amount_in - uint64(quote.fetch("minimumAmountOut"), positive: true), 0].max
      refuse!("refund-fees-too-high") if (fees - REFUND_FEE_ALLOWANCE) * amount_in > uint64(minimum_intermediate_amount, positive: true) * agreed
    end

    def parse_source_quote(quote, route)
      raw_text = quote.fetch("rawSignedQuoteJson")
      root, raw = local_json_object(raw_text)
      minimum_lexeme = raw_number_lexeme(root, "minMiddleAmount")
      from_token = node_value(root, "fromToken")
      to_token = node_value(root, "toToken")
      local_invalid! unless from_token.is_a?(Hash) && to_token.is_a?(Hash)
      source_standard = route.source_chain_id == MayanSwiftV2BridgeClient::ETHEREUM_CHAIN_ID ? "erc20" : "spl"
      destination_standard = route.destination_chain_id == MayanSwiftV2BridgeClient::ETHEREUM_CHAIN_ID ? "erc20" : "spl"
      source_swap = quote.fetch("sourceSwap")
      local_invalid! unless source_swap.is_a?(Hash)
      local_invalid! unless raw["signature"].is_a?(String) && MayanSwiftV2BridgeClient::EVM_SIGNATURE.match?(raw["signature"]) &&
        raw["signature"].casecmp?(quote.fetch("providerSignature"))
      local_invalid! unless raw["slippageBps"] == quote.fetch("slippageBps")
      local_invalid! unless source_swap["providerMinimumAmount"] == minimum_lexeme
      raw_router = raw.fetch("evmSwapRouterAddress", :__bridge_missing__)
      if route.is_usdc || route.source_chain_id == MayanSwiftV2BridgeClient::SOLANA_CHAIN_ID
        local_invalid! unless raw_router == :__bridge_missing__ || raw_router.nil?
      else
        local_invalid! unless raw_router.is_a?(String) && EVM_ADDRESS.match?(raw_router) &&
          source_swap["routerKind"] == "provider-selected-evm" && raw_address_equals(raw_router, source_swap["routerAddress"])
        raw_calldata = raw["evmSwapRouterCalldata"]
        local_invalid! unless raw_calldata.nil? || raw_calldata.is_a?(String) && HEX_BYTES.match?(raw_calldata) &&
          raw_calldata != "0x" && hex_to_bytes(raw_calldata).bytesize <= MAX_ROUTER_CALLDATA_BYTES
      end
      local_invalid! unless raw["type"] == "SWIFT" && raw["swiftVersion"] == "V2" && raw["gasless"] == false &&
        raw["onlyBridging"] == false && raw.fetch("swiftWrapAndLock", false) == false &&
        raw["fromChain"] == route.source_name && raw["toChain"] == route.destination_name &&
        raw["effectiveAmountIn64"] == quote["amountIn"] && raw["expectedAmountOutBaseUnits"] == quote["expectedAmountOut"] &&
        raw["minAmountOutBaseUnits"] == quote["minimumAmountOut"] && raw["minReceivedBaseUnits"] == quote["minimumReceived"] &&
        raw["deadline64"] == quote["deadline"] && raw["quoteId"].is_a?(String) && raw["quoteId"].casecmp?(quote["quoteId"].to_s) &&
        raw["swiftInputDecimals"] == 6 && raw_address_equals(raw["swiftInputContract"], route.source_usdc_address) &&
        raw["swiftInputContractStandard"] == source_standard && raw_address_equals(raw["swiftMayanContract"], route.swift_contract) &&
        %w[referrerBps protocolBps gasDrop].all? { |key| raw_number_zero(raw[key]) } &&
        raw_address_equals(from_token["contract"], route.source_token_address) && from_token["standard"] == source_standard && from_token["decimals"] == 6 &&
        raw_address_equals(to_token["contract"], route.destination_token_address) && to_token["standard"] == destination_standard && to_token["decimals"] == 6
      mode = raw["swiftAuctionMode"]
      local_invalid! unless mode == 2 || mode == 3
      expected_mode = route.is_usdc ? 3 : 2
      local_invalid! unless mode == expected_mode
      local_invalid! if mode == 3 && (raw["expectedAmountOutBaseUnits"] != raw["minAmountOutBaseUnits"] || raw["minAmountOutBaseUnits"] != raw["minReceivedBaseUnits"])
      local_invalid! if raw.key?("memoHex")
      %w[customPayload referrer referrerAddress swiftRefundAddress permit approval approvalBatch separateSwapTx jito extraInstructions].each do |key|
        value = raw.fetch(key, :__bridge_missing__)
        local_invalid! if value != :__bridge_missing__ && ![nil, false, ""].include?(value)
      end
      minimum_intermediate_amount = exact_intermediate_amount(minimum_lexeme, route.is_usdc, quote.fetch("amountIn"))
      unless route.is_usdc
        numeric = Float(minimum_lexeme)
        local_invalid! unless numeric.finite? && numeric.positive?
      end
      parsed = ParsedSourceQuote.new(
        raw: raw, root: root, minimum_intermediate_amount: minimum_intermediate_amount,
        mode: mode, cancel_fee: raw_uint64(raw, "cancelRelayerFee64"),
        refund_fee: raw_uint64(raw, "refundRelayerFee64"), submit_fee: raw_uint64(raw, "submitRelayerFee64"),
        suggested_priority_fee: raw_optional_bounded_integer(raw, "suggestedPriorityFee", 100_000)
      )
      # The wallet submits its own order, and the Swift program on Solana then allows no fee for it.
      local_invalid! if route.source_chain_id == MayanSwiftV2BridgeClient::SOLANA_CHAIN_ID && parsed.submit_fee != 0
      validate_destination_minimum_compatibility(quote.fetch("minimumAmountOut"), root)
      check_refund_fees(quote, minimum_intermediate_amount, parsed.cancel_fee + parsed.refund_fee)
      parsed
    rescue KeyError, TypeError, ArgumentError
      local_invalid!
    end

    def swift_random(quote_id, order_nonce)
      hex_to_bytes(quote_id) + hex_to_bytes(order_nonce)
    end

    def write_uint16_be(value)
      local_invalid! unless value.is_a?(Integer) && value >= 0 && value <= 0xffff
      [value].pack("n")
    end

    def write_uint16_le(value)
      local_invalid! unless value.is_a?(Integer) && value >= 0 && value <= 0xffff
      [value].pack("v")
    end

    def write_uint64_be(value)
      local_invalid! unless value.is_a?(Integer) && value >= 0 && value <= UINT64_MAX
      [value].pack("Q>")
    end

    def write_uint64_le(value)
      local_invalid! unless value.is_a?(Integer) && value >= 0 && value <= UINT64_MAX
      [value].pack("Q<")
    end

    def zero32
      "\0".b * 32
    end

    def order_preimage(quote, route, swapper_address, destination_address, order_nonce, cancel_fee, refund_fee, mode)
      parts = [
        "\x01".b,
        native_address_bytes(swapper_address, route.source_chain_id),
        write_uint16_be(route.source_wormhole_chain_id),
        native_address_bytes(route.source_usdc_address, route.source_chain_id),
        native_address_bytes(destination_address, route.destination_chain_id),
        write_uint16_be(route.destination_wormhole_chain_id),
        native_address_bytes(route.destination_token_address, route.destination_chain_id),
        write_uint64_be(uint64(quote.fetch("minimumAmountOut"), positive: true)),
        write_uint64_be(0), write_uint64_be(cancel_fee), write_uint64_be(refund_fee),
        write_uint64_be(uint64(quote.fetch("deadline"), positive: true)), zero32,
        [0, 0, mode].pack("C3"), swift_random(quote.fetch("quoteId"), order_nonce), zero32
      ]
      result = concat(*parts)
      local_invalid! unless result.bytesize == 272
      result
    end

    def hash_order(quote, route, swapper_address, destination_address, order_nonce, cancel_fee, refund_fee, mode)
      "0x#{keccak_hex(order_preimage(quote, route, swapper_address, destination_address, order_nonce, cancel_fee, refund_fee, mode))}"
    end

    def quote_binding_hash(route, quote, raw_quote_sha256, order_nonce, swapper_address, destination_address)
      value = {
        "capabilityId" => route.capability_id,
        "destinationAddress" => destination_address,
        "destinationChainId" => route.destination_chain_id,
        "destinationTokenDeploymentId" => route.destination_token_deployment_id,
        "orderNonce" => order_nonce,
        "quoteId" => quote.fetch("quoteId"),
        "rawQuoteSha256" => raw_quote_sha256,
        "sourceChainId" => route.source_chain_id,
        "sourceTokenDeploymentId" => route.source_token_deployment_id,
        "swapperAddress" => swapper_address
      }
      sha256_hex(stable_json(value))
    end

    def source_swap_hash_projection(source_swap)
      return source_swap if source_swap["kind"] == "none"

      source_swap.reject { |key, _| key == "rawProviderSourceSwapJson" }
    end

    def plan_hash(binding, source_swap)
      sha256_hex(stable_json("quoteBindingHash" => binding, "sourceSwap" => source_swap_hash_projection(source_swap)))
    end

    private_class_method :now_seconds, :check_refund_fees
  end
end
