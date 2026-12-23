# frozen_string_literal: true

# Checks the router and prepares the unsigned transaction of a swap.

module ERPC
  class SwapClient
    private

    def prepare_execution_context(execution, options)
      check_execution_options(options)
      normalized = execution.normalized
      capability = execution_capability_for(normalized)
      transport = execution_transport_for(normalized)

      state = read_evm_state(transport, normalized)
      assert_freshness(state.initial, state.latest_after_reads, normalized.freshness)
      quote = build_quote_result(normalized, state, calculate_quote(normalized, state))
      assert_execution_deadline(execution, state.initial.timestamp, execution_current_time)

      input_address = execution_token_address(normalized.input)
      output_address = execution_token_address(normalized.output)
      selector = rpc_selector(state.initial.hash)
      router_address = capability.fetch("routerAddress")

      router_code_raw = rpc_request(
        transport,
        "eth_getCode",
        [router_address, selector]
      )
      router_code = parse_execution_hex_bytes(router_code_raw)
      return execution_domain_error(SwapExecutionErrorCode::INVALID_SIMULATION) if router_code.length <= 2

      router_factory_raw = rpc_request(
        transport,
        "eth_call",
        [abi_call(router_address, ROUTER_FACTORY_SELECTOR), selector]
      )
      router_factory = parse_execution_address_word(router_factory_raw)
      return execution_domain_error(SwapExecutionErrorCode::PROGRAM_MISMATCH) unless router_factory == capability.fetch("factoryAddress")

      wrapped_native_raw = rpc_request(
        transport,
        "eth_call",
        [abi_call(router_address, capability.fetch("wrappedNativeFunctionSelector")), selector]
      )
      wrapped_native = parse_execution_address_word(wrapped_native_raw)
      return execution_domain_error(SwapExecutionErrorCode::PROGRAM_MISMATCH) unless wrapped_native == capability.fetch("wrappedNativeTokenAddress")

      amounts_out_raw = rpc_request(
        transport,
        "eth_call",
        [
          abi_call(
            router_address,
            execution_get_amounts_out_data(normalized.amount_in, input_address, output_address)
          ),
          selector
        ]
      )
      amounts_out = parse_execution_uint_array_of_two(amounts_out_raw)
      quote_amount_out = parse_decimal_quantity(quote.fetch("amountOut"), "SWAP_ARITHMETIC")
      return execution_domain_error(SwapExecutionErrorCode::INVALID_SIMULATION) unless
        amounts_out[0] == normalized.amount_in && amounts_out[1] == quote_amount_out

      latest_after_router_reads = parse_block_header(
        rpc_request(transport, "eth_getBlockByNumber", ["latest", false])
      )
      assert_freshness(
        state.initial,
        latest_after_router_reads,
        normalized.freshness
      )

      preparation = build_execution_preparation(execution, capability, quote)
      assert_execution_deadline(execution, state.initial.timestamp, execution_current_time)
      PreparedExecutionContext.new(
        normalized: execution,
        capability: capability,
        transport: transport,
        state: state,
        quote: quote,
        preparation: preparation
      ).freeze
    end

    def execution_transport_for(normalized)
      case normalized.chain_id
      when DexChainIDs::ETHEREUM_MAINNET
        @ethereum_transport
      when DexChainIDs::AVALANCHE_C_MAINNET
        @avalanche_transport
      else
        execution_domain_error(SwapExecutionErrorCode::UNSUPPORTED_EXECUTION)
      end
    end

    def execution_token_address(token)
      address = token[:address]
      return execution_domain_error(SwapExecutionErrorCode::INVALID_SIMULATION) unless evm_address?(address)

      address.downcase.freeze
    end

    def encode_execution_address_argument(address)
      return execution_domain_error(SwapExecutionErrorCode::INVALID_SIMULATION) unless evm_address?(address)

      "0" * 24 + address[2..].downcase
    end

    def encode_execution_uint256_word(value)
      return execution_domain_error(SwapExecutionErrorCode::INVALID_SIMULATION) unless value.is_a?(Integer) && value.between?(0, UINT256_MAX)

      format("%064x", value)
    end

    def execution_get_amounts_out_data(amount_in, input_address, output_address)
      ROUTER_GET_AMOUNTS_OUT_SELECTOR +
        encode_execution_uint256_word(amount_in) +
        encode_execution_uint256_word(0x40) +
        encode_execution_uint256_word(2) +
        encode_execution_address_argument(input_address) +
        encode_execution_address_argument(output_address)
    end

    def execution_swap_data(amount_in, minimum_amount_out, input_address, output_address, recipient, deadline)
      SWAP_EXECUTION_FUNCTION_SELECTOR +
        encode_execution_uint256_word(amount_in) +
        encode_execution_uint256_word(minimum_amount_out) +
        encode_execution_uint256_word(0xa0) +
        encode_execution_address_argument(recipient) +
        encode_execution_uint256_word(deadline) +
        encode_execution_uint256_word(2) +
        encode_execution_address_argument(input_address) +
        encode_execution_address_argument(output_address)
    end

    def build_execution_preparation(execution, capability, quote)
      normalized = execution.normalized
      input_address = execution_token_address(normalized.input)
      output_address = execution_token_address(normalized.output)
      quote_amount_out = parse_decimal_quantity(quote.fetch("amountOut"), "SWAP_ARITHMETIC")
      minimum_amount_out = checked_uint256(
        quote_amount_out * (10_000 - execution.slippage_bps)
      ) / 10_000
      return execution_domain_error(SwapExecutionErrorCode::INVALID_ARGUMENT) if minimum_amount_out.zero?

      preparation = {
        "preparationKind" => "evm-router-v2-exact-input",
        "executionCapabilityId" => capability.fetch("swapExecutionCapabilityId"),
        "executionCapabilityDigest" => SWAP_EXECUTION_CAPABILITIES_CONTENT_DIGEST,
        "quote" => quote,
        "minimumAmountOut" => minimum_amount_out.to_s,
        "slippageBps" => execution.slippage_bps,
        "deadline" => execution.deadline,
        "recipient" => execution.recipient,
        "path" => [
          {
            "tokenDeploymentId" => normalized.input.fetch(:deployment_id),
            "address" => input_address,
            "standard" => "erc20",
            "representationKind" => normalized.input.fetch(:representation_kind)
          },
          {
            "tokenDeploymentId" => normalized.output.fetch(:deployment_id),
            "address" => output_address,
            "standard" => "erc20",
            "representationKind" => normalized.output.fetch(:representation_kind)
          }
        ],
        "transaction" => {
          "kind" => "evm-unsigned-transaction",
          "chainId" => quote.fetch("chainId"),
          "from" => execution.sender,
          "to" => capability.fetch("routerAddress"),
          "data" => execution_swap_data(
            normalized.amount_in,
            minimum_amount_out,
            input_address,
            output_address,
            execution.recipient,
            execution.deadline_value
          ),
          "value" => "0"
        },
        "allowance" => {
          "tokenDeploymentId" => normalized.input.fetch(:deployment_id),
          "tokenAddress" => input_address,
          "owner" => execution.sender,
          "spender" => capability.fetch("routerAddress"),
          "requiredAmount" => quote.fetch("amountIn")
        }
      }
      Nested.deep_freeze(preparation)
    end

    def assert_execution_deadline(execution, quote_timestamp, completion_clock)
      return true if execution.deadline_value > quote_timestamp && execution.deadline_value > completion_clock

      execution_domain_error(SwapExecutionErrorCode::INVALID_ARGUMENT)
    end
  end
end
