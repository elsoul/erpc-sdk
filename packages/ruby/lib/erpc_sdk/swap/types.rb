# frozen_string_literal: true

# Internal values that carry one swap request from its checks to its result.

module ERPC
  class SwapClient
    NormalizedFreshness = Struct.new(
      :max_block_age_seconds,
      :max_block_lag,
      :max_clock_skew_seconds,
      keyword_init: true
    )
    NormalizedRequest = Struct.new(
      :chain_id,
      :pool_definition_id,
      :input_token_deployment_id,
      :output_token_deployment_id,
      :amount_in_text,
      :amount_in,
      :freshness,
      :pool,
      :dex,
      :input,
      :output,
      keyword_init: true
    )
    BlockHeader = Struct.new(:number, :hash, :timestamp, keyword_init: true)
    EvmState = Struct.new(
      :initial,
      :latest_after_reads,
      :reserve0,
      :reserve1,
      keyword_init: true
    )
    CalculatedQuote = Struct.new(
      :amount_out,
      :fee_numerator,
      :fee_denominator,
      keyword_init: true
    )
    ExecutionRequestSnapshot = Struct.new(
      :quote_request,
      :sender,
      :recipient,
      :slippage_bps,
      :deadline,
      keyword_init: true
    )
    NormalizedExecutionRequest = Struct.new(
      :normalized,
      :sender,
      :recipient,
      :slippage_bps,
      :deadline,
      :deadline_value,
      keyword_init: true
    )
    PreparedExecutionContext = Struct.new(
      :normalized,
      :capability,
      :transport,
      :state,
      :quote,
      :preparation,
      keyword_init: true
    )

    private_constant :NormalizedFreshness
    private_constant :NormalizedRequest
    private_constant :BlockHeader
    private_constant :EvmState
    private_constant :CalculatedQuote
    private_constant :ExecutionRequestSnapshot
    private_constant :NormalizedExecutionRequest
    private_constant :PreparedExecutionContext
  end
end
