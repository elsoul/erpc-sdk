# frozen_string_literal: true

# Errors of swap quotes and of unsigned swap preparation, and how they are raised.

module ERPC
  # Stable local failures raised by the RPC-only exact-input quote path.
  # Transport, timeout, JSON-RPC, and adapter errors are allowed to pass
  # through unchanged so callers retain their native error and cause.
  class SwapQuoteError < Error
    MESSAGES = {
      "SWAP_INVALID_ARGUMENT" => "Swap request is invalid",
      "SWAP_UNSUPPORTED_CHAIN" => "Swap chain is unsupported",
      "SWAP_UNKNOWN_POOL" => "Swap pool is unknown",
      "SWAP_CHAIN_MISMATCH" => "Swap chain does not match the selected records",
      "SWAP_INVALID_POOL_STATE" => "Swap pool state is invalid",
      "SWAP_UNKNOWN_TOKEN" => "Swap token is unknown",
      "SWAP_TOKEN_NOT_ACTIVE" => "Swap token is not active",
      "SWAP_UNSUPPORTED_TOKEN_STANDARD" => "Swap token standard is unsupported",
      "SWAP_UNSUPPORTED_TOKEN" => "Swap token is unsupported for the selected pool",
      "SWAP_POOL_TOKEN_MISMATCH" => "Swap pool tokens do not match the request",
      "SWAP_UNSUPPORTED_ADAPTER" => "Swap adapter is unsupported",
      "SWAP_PROGRAM_MISMATCH" => "Swap program does not match the selected records",
      "SWAP_STATE_STALE" => "Swap pool state is stale",
      "SWAP_INSUFFICIENT_LIQUIDITY" => "Swap pool liquidity is insufficient",
      "SWAP_ARITHMETIC" => "Swap arithmetic overflowed or produced an invalid result"
    }.freeze

    attr_reader :code

    def initialize(code)
      @code = code.to_s.freeze
      super(MESSAGES.fetch(@code, "Swap quote failed"))
    end
  end

  # Stable machine-readable codes for unsigned swap preparation and RPC
  # simulation. The prefixed aliases keep the shared identifiers convenient
  # for callers that use the wire spelling as a Ruby constant.
  module SwapExecutionErrorCode
    INVALID_ARGUMENT = "SWAP_EXECUTION_INVALID_ARGUMENT"
    UNSUPPORTED_EXECUTION = "SWAP_UNSUPPORTED_EXECUTION"
    PROGRAM_MISMATCH = "SWAP_PROGRAM_MISMATCH"
    INSUFFICIENT_ALLOWANCE = "SWAP_INSUFFICIENT_ALLOWANCE"
    SIMULATION_REVERTED = "SWAP_SIMULATION_REVERTED"
    INVALID_SIMULATION = "SWAP_INVALID_SIMULATION"

    SWAP_EXECUTION_INVALID_ARGUMENT = INVALID_ARGUMENT
    SWAP_UNSUPPORTED_EXECUTION = UNSUPPORTED_EXECUTION
    SWAP_PROGRAM_MISMATCH = PROGRAM_MISMATCH
    SWAP_INSUFFICIENT_ALLOWANCE = INSUFFICIENT_ALLOWANCE
    SWAP_SIMULATION_REVERTED = SIMULATION_REVERTED
    SWAP_INVALID_SIMULATION = INVALID_SIMULATION

    ALL = [
      INVALID_ARGUMENT,
      UNSUPPORTED_EXECUTION,
      PROGRAM_MISMATCH,
      INSUFFICIENT_ALLOWANCE,
      SIMULATION_REVERTED,
      INVALID_SIMULATION
    ].freeze
  end

  # Stable local failures raised by unsigned preparation and simulation.
  # Quote, transport, timeout, cancellation, and non-revert JSON-RPC errors
  # retain their existing native behavior.
  class SwapExecutionError < Error
    MESSAGES = {
      SwapExecutionErrorCode::INVALID_ARGUMENT => "Swap execution request is invalid",
      SwapExecutionErrorCode::UNSUPPORTED_EXECUTION => "Swap execution is unsupported for the selected records",
      SwapExecutionErrorCode::PROGRAM_MISMATCH => "Swap program does not match the selected records",
      SwapExecutionErrorCode::INSUFFICIENT_ALLOWANCE => "Swap allowance is insufficient",
      SwapExecutionErrorCode::SIMULATION_REVERTED => "Swap simulation reverted",
      SwapExecutionErrorCode::INVALID_SIMULATION => "Swap simulation result is invalid"
    }.freeze

    attr_reader :code

    def initialize(code)
      @code = code.to_s.freeze
      super(MESSAGES.fetch(@code, "Swap execution failed"))
    end
  end

  class SwapClient
    private

    def domain_error(code)
      raise SwapQuoteError, code
    end

    def execution_domain_error(code)
      raise SwapExecutionError, code
    end
  end
end
