# frozen_string_literal: true

# The public methods of the swap client.

module ERPC
  # Configured RPC-backed exact-input quote client.
  class SwapClient
    def initialize(ethereum_transport:, avalanche_transport:)
      @ethereum_transport = ethereum_transport
      @avalanche_transport = avalanche_transport
      # Tests replace this private implementation slot with a fixed clock for
      # fixture replay. There is no public time or clock bypass.
      @clock = -> { Time.now.to_i }
    end

    # Execute an exact-input quote through the configured EVM transport.
    # The request is normalized and copied before the first RPC call.
    def quote_exact_input(request)
      normalized = normalize_request(request)
      unless normalized.pool.fetch(:adapter).fetch(:kind) == SUPPORTED_QUOTE_ADAPTER &&
             normalized.dex.fetch(:adapter_kind) == SUPPORTED_QUOTE_ADAPTER
        return domain_error("SWAP_UNSUPPORTED_ADAPTER")
      end

      transport = case normalized.chain_id
                  when DexChainIDs::ETHEREUM_MAINNET then @ethereum_transport
                  when DexChainIDs::AVALANCHE_C_MAINNET then @avalanche_transport
                  else return domain_error("SWAP_UNSUPPORTED_ADAPTER")
                  end

      state = read_evm_state(transport, normalized)
      assert_freshness(state.initial, state.latest_after_reads, normalized.freshness)
      calculated = calculate_quote(normalized, state)
      # Recheck at completion so a clock change while the buffered state is
      # being decoded cannot turn an old quote into a fresh one.
      assert_freshness(state.initial, state.latest_after_reads, normalized.freshness)
      build_quote_result(normalized, state, calculated)
    end

    # Prepare an unsigned ERC-20-to-ERC-20 router transaction from a fresh
    # local quote and router preflight. No allowance, signature, or send is
    # produced by this method.
    def prepare_exact_input_swap(request, options = nil, **keyword_options)
      options = keyword_options unless keyword_options.empty?
      execution = normalize_execution_request(request)
      context = prepare_execution_context(execution, options)
      context.preparation
    end

    # Simulate the prepared router call against the quote block. The caller's
    # allowance is read first; an insufficient allowance never reaches the
    # router simulation.
    def simulate_exact_input_swap(request, options = nil, **keyword_options)
      options = keyword_options unless keyword_options.empty?
      execution = normalize_execution_request(request)
      context = prepare_execution_context(execution, options)
      simulate_execution_context(context, options)
    end

    private

    def check_execution_options(options)
      return if options.nil?

      cancelled = if options.is_a?(Hash)
                    options[:cancelled] || options["cancelled"] || options[:aborted] || options["aborted"]
                  elsif options.respond_to?(:cancelled?)
                    options.cancelled?
                  elsif options.respond_to?(:aborted?)
                    options.aborted?
                  end
      return unless cancelled

      reason = if options.is_a?(Hash)
                 options[:reason] || options["reason"]
               end
      raise reason if reason.is_a?(Exception)

      raise TransportError, "Swap operation was cancelled", cause: nil
    end

    def deep_freeze(value)
      case value
      when Hash
        value.each { |key, child| deep_freeze(key); deep_freeze(child) }
      when Array
        value.each { |child| deep_freeze(child) }
      end
      value.freeze
    end
  end
end
