# frozen_string_literal: true

require_relative "test_helper"

# What the error of a quote says.
class SwapErrorsTest < Minitest::Test
  WETH, USDC, ETH = ERPC::Tokens::Ethereum.fetch_values(:WETH, :USDC, :ETH)
  REQUEST = {
    chainId: ERPC::DexChainIDs::ETHEREUM_MAINNET, poolDefinitionId: ERPC::Pools::Ethereum.fetch(:UNISWAP_V2_USDC_WETH),
    inputTokenDeploymentId: WETH, outputTokenDeploymentId: USDC, amountIn: "1"
  }.freeze
  BASE = { chainId: ERPC::TokenChainIDs::BASE_MAINNET }.freeze

  def setup
    @client = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "unused"), http_adapter: FakeHttpAdapter.new { flunk })
  end

  def teardown
    @client.close
  end

  def assert_quote_error(code, text, request)
    error = assert_raises(ERPC::SwapQuoteError, request.inspect) { @client.swap.quote_exact_input(request) }
    assert_equal [code, text], [error.code, error.message], request.inspect
  end

  # A pool has WETH and WAVAX, and not the coins of the chains.
  def test_a_quote_for_the_coin_of_a_chain_names_the_tokens_to_pass
    text = "Swap token standard is unsupported; pass WETH for ETH, and WAVAX for AVAX"
    assert_quote_error("SWAP_UNSUPPORTED_TOKEN_STANDARD", text, REQUEST.merge(inputTokenDeploymentId: ETH))
  end

  # The catalog has no pool there, so a caller has no pool ID to pass.
  def test_a_quote_on_another_chain_names_the_chains_that_have_quotes
    text = "Swap chain is unsupported; quotes work on Ethereum and Avalanche C-Chain"
    wrong = { poolDefinitionId: "", inputTokenDeploymentId: nil, outputTokenDeploymentId: "a b", amountIn: 1, freshness: nil }
    [BASE, BASE.merge(wrong), REQUEST.merge(chainId: "ethereum")].each do |request|
      assert_quote_error("SWAP_UNSUPPORTED_CHAIN", text, request)
    end
  end

  def test_an_invalid_quote_request_names_the_field_and_not_its_value
    ids = ["", " ", nil, 7, "a b", "\xff"]
    {
      "chainId" => [{}, *["", " eip155:1", nil, 1].map { |value| REQUEST.merge(chainId: value) }],
      "poolDefinitionId" => [REQUEST.slice(:chainId), *ids.map { |value| REQUEST.merge(poolDefinitionId: value) }],
      "inputTokenDeploymentId" => ids.map { |value| REQUEST.merge(inputTokenDeploymentId: value, outputTokenDeploymentId: "") },
      "outputTokenDeploymentId" => ids.map { |value| REQUEST.merge(outputTokenDeploymentId: value, amountIn: "0") },
      "amountIn" => [nil, 1, "", "0", "0.5", "-1", "01", "\xff", (1 << 256).to_s].map { |value| REQUEST.merge(amountIn: value, freshness: 1) },
      "freshness" => [nil, 5, []].map { |value| REQUEST.merge(freshness: value) },
      "freshness.maxBlockAgeSeconds" => [{ maxBlockAgeSeconds: 86_401 }, { max_block_age_seconds: "1" }],
      "freshness.maxBlockLag" => [{ maxBlockLag: 1_025 }, { maxBlockLag: 1, "maxBlockLag" => 1 }],
      "freshness.maxClockSkewSeconds" => [{ maxClockSkewSeconds: 301 }, { max_clock_skew_seconds: -1 }],
      "freshness.lag" => [{ lag: 1 }],
      "chain" => [BASE.merge(chain: "base"), { "chain" => "base", from: "ETH" }],
      "chain_id" => [{ chainId: 1, chain_id: 1 }]
    }.each do |field, requests|
      requests = requests.map { |limits| REQUEST.merge(freshness: limits) } if field.start_with?("freshness.")
      requests.each { |request| assert_quote_error("SWAP_INVALID_ARGUMENT", "Swap request is invalid: #{field}", request) }
    end
    # Here a name is not known, or may be a value.
    [nil, "text", { nil => 1 }, { "a value" => 1 }, { "\xff" => 1 }, { 5 => 1 }].each do |request|
      assert_quote_error("SWAP_INVALID_ARGUMENT", "Swap request is invalid", request)
    end
    assert_quote_error("SWAP_INVALID_ARGUMENT", "Swap request is invalid: freshness", REQUEST.merge(freshness: { "a value" => 1 }))
  end

  def test_every_other_code_keeps_the_text_of_the_public_table
    ERPC::SwapQuoteError::MESSAGES.each do |code, message|
      next if %w[SWAP_UNSUPPORTED_CHAIN SWAP_UNSUPPORTED_TOKEN_STANDARD].include?(code)

      assert_equal message, ERPC::SwapQuoteError.new(code).message
    end
    assert_equal "Swap chain is unsupported", ERPC::SwapQuoteError::MESSAGES.fetch("SWAP_UNSUPPORTED_CHAIN")
    assert_equal "Swap quote failed", ERPC::SwapQuoteError.new("other").message
  end
end
