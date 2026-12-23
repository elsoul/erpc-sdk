# frozen_string_literal: true

# Simulates a prepared swap at the block of its quote.

module ERPC
  class SwapClient
    private

    def simulate_execution_context(context, options)
      check_execution_options(options)
      execution = context.normalized
      capability = context.capability
      transport = context.transport
      state = context.state
      preparation = context.preparation
      selector = rpc_selector(state.initial.hash)
      allowance_data = ERC20_ALLOWANCE_SELECTOR +
        encode_execution_address_argument(execution.sender) +
        encode_execution_address_argument(capability.fetch("routerAddress"))
      allowance_raw = rpc_request(
        transport,
        "eth_call",
        [abi_call(preparation.fetch("allowance").fetch("tokenAddress"), allowance_data), selector]
      )
      current_allowance = parse_execution_uint_word(
        allowance_raw,
        code: SwapExecutionErrorCode::INSUFFICIENT_ALLOWANCE
      )
      return execution_domain_error(SwapExecutionErrorCode::INSUFFICIENT_ALLOWANCE) if current_allowance < execution.normalized.amount_in

      simulation_raw = begin
        rpc_request(
          transport,
          "eth_call",
          [
            {
              "from" => preparation.fetch("transaction").fetch("from"),
              "to" => preparation.fetch("transaction").fetch("to"),
              "data" => preparation.fetch("transaction").fetch("data"),
              "value" => "0x0"
            },
            selector
          ]
        )
      rescue JsonRpcError => error
        return execution_domain_error(SwapExecutionErrorCode::SIMULATION_REVERTED) if recognized_execution_revert?(error)

        raise
      end

      latest_after_simulation = parse_block_header(
        rpc_request(transport, "eth_getBlockByNumber", ["latest", false])
      )
      assert_freshness(
        state.initial,
        latest_after_simulation,
        execution.normalized.freshness
      )

      amounts = parse_execution_uint_array_of_two(simulation_raw)
      quote_amount_out = parse_decimal_quantity(preparation.fetch("quote").fetch("amountOut"), "SWAP_ARITHMETIC")
      minimum_amount_out = parse_decimal_quantity(preparation.fetch("minimumAmountOut"), "SWAP_ARITHMETIC")
      return execution_domain_error(SwapExecutionErrorCode::INVALID_SIMULATION) unless
        amounts[0] == execution.normalized.amount_in &&
        amounts[1] == quote_amount_out &&
        amounts[1] >= minimum_amount_out

      assert_execution_deadline(execution, state.initial.timestamp, execution_current_time)
      Nested.deep_freeze(
        "simulationKind" => "evm-call",
        "preparation" => preparation,
        "snapshot" => preparation.fetch("quote").fetch("snapshot"),
        "currentAllowance" => current_allowance.to_s,
        "amounts" => amounts.map(&:to_s),
        "amountOut" => amounts[1].to_s
      )
    end

    def recognized_execution_revert?(error)
      return false unless error.is_a?(JsonRpcError)
      return false unless [-32_000, -32_015, -32_603, 3].include?(error.code)

      message = error.message.to_s.downcase
      message.include?("execution reverted") ||
        message.include?("transaction reverted") ||
        message.include?("vm execution error") ||
        message.match?(/\Arevert(?:ed)?(?:\b|:)/)
    end
  end
end
