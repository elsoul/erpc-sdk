# frozen_string_literal: true

# Works out the amount of an exact-input quote, and builds the quote.

module ERPC
  class SwapClient
    private

    def calculate_quote(normalized, state)
      fee_numerator = parse_decimal_quantity(
        normalized.pool.fetch(:adapter).fetch(:fee_numerator),
        "SWAP_ARITHMETIC"
      )
      fee_denominator = parse_decimal_quantity(
        normalized.pool.fetch(:adapter).fetch(:fee_denominator),
        "SWAP_ARITHMETIC"
      )
      return domain_error("SWAP_ARITHMETIC") if fee_denominator <= fee_numerator

      token0 = TokenCatalog.get_token_deployment(normalized.pool.fetch(:token0_deployment_id))
      token0_address = token0 && token0[:address]
      input_address = normalized.input[:address]
      output_address = normalized.output[:address]
      return domain_error("SWAP_INVALID_POOL_STATE") unless token0_address && input_address && output_address

      input_is_token0 = input_address.casecmp?(token0_address)
      output_is_token0 = output_address.casecmp?(token0_address)
      return domain_error("SWAP_INVALID_POOL_STATE") if input_is_token0 == output_is_token0

      reserve_in, reserve_out = input_is_token0 ? [state.reserve0, state.reserve1] : [state.reserve1, state.reserve0]
      return domain_error("SWAP_INSUFFICIENT_LIQUIDITY") if reserve_in.zero? || reserve_out.zero?

      fee_factor = fee_denominator - fee_numerator
      adjusted = checked_uint256(normalized.amount_in * fee_factor)
      reserve_product = checked_uint256(reserve_in * fee_denominator)
      denominator = checked_uint256(reserve_product + adjusted)
      return domain_error("SWAP_ARITHMETIC") if denominator.zero?
      numerator = checked_uint256(adjusted * reserve_out)
      amount_out = checked_uint256(numerator / denominator)
      return domain_error("SWAP_INSUFFICIENT_LIQUIDITY") if amount_out.zero? || amount_out > reserve_out

      CalculatedQuote.new(
        amount_out: amount_out,
        fee_numerator: fee_numerator,
        fee_denominator: fee_denominator
      )
    end

    def build_quote_result(normalized, state, calculated)
      fee = {
        "numerator" => calculated.fee_numerator.to_s,
        "denominator" => calculated.fee_denominator.to_s
      }.freeze
      snapshot = {
        "kind" => "evm-block",
        "blockNumber" => state.initial.number.to_s,
        "blockHash" => state.initial.hash,
        "blockTimestamp" => state.initial.timestamp.to_s
      }.freeze
      {
        "quoteKind" => "exact-input",
        "chainId" => normalized.chain_id,
        "poolDefinitionId" => normalized.pool_definition_id,
        "dexDeploymentId" => normalized.dex.fetch(:dex_deployment_id),
        "adapterKind" => normalized.pool.fetch(:adapter).fetch(:kind),
        "inputTokenDeploymentId" => normalized.input_token_deployment_id,
        "outputTokenDeploymentId" => normalized.output_token_deployment_id,
        "amountIn" => normalized.amount_in.to_s,
        "amountOut" => calculated.amount_out.to_s,
        "fee" => fee,
        "snapshot" => snapshot,
        "tokenCatalogDigest" => TokenCatalog::TOKEN_CATALOG_CONTENT_DIGEST,
        "dexCatalogDigest" => DexCatalog::DEX_CATALOG_CONTENT_DIGEST
      }.freeze
    end
  end
end
