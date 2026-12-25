# frozen_string_literal: true

require_relative "bridge_changes"

# What Ruby adds to the shared cases: the reason of a refusal in a copied or a rebuilt error, and
# the ways to pass the caller's own minimum.
class BridgeLocalReasonsTest < Minitest::Test
  include BridgeLocalCases

  BUILD_INVALID = "BRIDGE_LOCAL_BUILD_INVALID"
  REASONS = %w[
    refund-fees-too-high deadline-too-far minimum-too-low route-not-supported
    insufficient-balance wallet-not-supported price-unavailable transaction-too-large
  ].freeze

  def test_a_copy_of_an_error_keeps_the_reason
    error = ERPC::BridgeError.new(BUILD_INVALID, nil, "price-unavailable".dup)
    assert [error.reason, error.message].all?(&:frozen?)
    [error, error.dup, Marshal.load(Marshal.dump(error))].each do |copy|
      assert_equal [BUILD_INVALID, nil, "price-unavailable", "Bridge local unsigned build is invalid: price-unavailable"], [copy.code, copy.status, copy.reason, copy.message]
    end
  end

  # An adapter of the caller may raise any bridge error, with any text in it.
  def test_a_rebuilt_error_keeps_only_a_known_reason_of_a_local_step
    codes = [BUILD_INVALID, "BRIDGE_LOCAL_PLAN_INVALID"]
    codes.product(REASONS).each { |code, reason| assert_equal reason, rebuilt(code, reason).reason }
    others = codes.product(["a secret", "Price-unavailable", "", 7, nil]) + [["BRIDGE_TIMEOUT", "price-unavailable"], ["other", "price-unavailable"]]
    others.each do |code, reason|
      error = rebuilt(code, reason)
      assert_nil error.reason, [code, reason].inspect
      assert_equal ERPC::BRIDGE_ERROR_MESSAGES.fetch(error.code), error.message
    end
  end

  # `false` is not `nil`: it must neither pass as a minimum nor leave out the price.
  def test_a_minimum_that_would_have_no_effect_is_refused
    id = "build-eurc-ethereum-to-solana"
    request = order(id).merge("sourceSwapPlan" => plan(id))
    client = client(id)
    [
      -> { client.build_local_unsigned(request.merge("minimumSourceUsdcAmount" => false)) },
      -> { client.build_local_unsigned(request.merge(minimumSourceUsdcAmount: "1")) },
      -> { client.build_local_unsigned(request, minimumSourceUsdcAmount: "1") },
      -> { client.build_local_unsigned(request, minimum_source_usdc_amount: "1") },
      -> { client.build_local_unsigned(request, { "minimumSourceUSDCAmount" => "1" }) },
      -> { client.build_local_unsigned(request, Object.new, minimumSourceUsdcAmount: "1") }
    ].each { |call| assert_code(BUILD_INVALID, &call) }
    assert_equal "eip155:1", client.build_local_unsigned(request, cancelled: false).fetch("sourceChainId")
  end

  # Callers of the older form say nothing of an amount: they get what they always got.
  def test_the_source_chain_can_be_read_without_an_amount
    id = "build-eurc-solana-to-ethereum"
    client = client(id)
    route = ERPC::MayanSwiftV2BridgeLocal.validate_local_route(order(id).fetch("quote"), client)
    result = ERPC::MayanSwiftV2BridgeLocal.fetch_source_rpc(client, route, plan(id), {})
    assert_equal ["solana", nil, nil], [result.evidence.fetch("kind"), result.wallet, result.price]
  end

  private

  def rebuilt(code, reason)
    assert_raises(ERPC::BridgeError) { ERPC.raise_safe_bridge_error(ERPC::BridgeError.new(code, nil, reason)) }
  end
end
