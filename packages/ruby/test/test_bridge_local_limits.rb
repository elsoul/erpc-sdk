# frozen_string_literal: true

require_relative "bridge_changes"

# The checks of a local build that look into the bytes: the amounts and limits inside the
# instructions of a source swap, the lookup tables, and the HTTP answers of the source chain.
class BridgeLocalLimitsTest < Minitest::Test
  include BridgeLocalCases

  LOCAL = ERPC::MayanSwiftV2BridgeLocal
  SWAP = "prepare-eurc-solana-to-ethereum"
  BUILD = "build-usdc-solana-to-ethereum"
  PLAN_INVALID = "BRIDGE_LOCAL_PLAN_INVALID"
  RPC_INVALID = "BRIDGE_SOURCE_RPC_INVALID_RESPONSE"

  def test_the_limits_of_the_compute_budget
    limit = ->(units) { [2, units].pack("CV") }
    price = ->(amount) { [3, amount].pack("CQ<") }
    account = swap_answer.fetch("swapInstruction").fetch("accounts").first(1)
    budget = lambda do |datas, accounts = []|
      { "computeBudgetInstructions" => datas.map { |data| instruction(swap_answer["computeBudgetInstructions"][0], data).merge("accounts" => accounts) } }
    end
    assert_limits(
      PLAN_INVALID,
      pass: [[[]], [[limit.call(1_400_000)]], [[price.call(100_000), limit.call(0)]]],
      refuse: [
        [[limit.call(1_400_001)]], [[price.call(100_001)]], [[limit.call(1), limit.call(1)]], [[limit.call(1)], account],
        [["#{limit.call(1)}\0"]], [["#{price.call(1)}\0"]], [[[4, 1].pack("CQ<")]]
      ]
    ) { |arguments| prepare_swap(budget.call(*arguments)) }
  end

  def test_the_accounts_that_a_source_swap_opens
    of_order, of_swapper = swap_answer.fetch("setupInstructions")
    of_another = of_swapper.merge("accounts" => of_swapper["accounts"].map(&:dup))
    of_another["accounts"][2]["pubkey"] = SOLANA_ADDRESS
    of_another["accounts"][1]["pubkey"] = LOCAL.associated_token_address(SOLANA_ADDRESS, of_swapper["accounts"][3]["pubkey"], false)
    assert_limits(
      PLAN_INVALID,
      pass: [[of_order], [of_swapper, of_order], [instruction(of_order, "\x01")]],
      refuse: [[], [of_swapper], [of_order, of_order], [of_order, of_another], [instruction(of_order, "\x02")]]
    ) { |instructions| prepare_swap("setupInstructions" => instructions) }
  end

  def test_the_amounts_of_a_source_swap
    swap = swap_answer.fetch("swapInstruction")
    amount = order(SWAP).fetch("quote").fetch("amountIn").to_i
    minimum = prepare_swap({}).fetch("minimumIntermediateAmount").to_i
    last = Base64.strict_decode64(swap["data"]).bytesize - 1
    assert_limits(
      PLAN_INVALID,
      pass: { "the least output" => [16, [minimum].pack("Q<")], "the most slippage" => [24, [10_000].pack("v")] },
      refuse: {
        "another method" => [0, "\0"], "more input" => [8, [amount + 1].pack("Q<")], "less input" => [8, [amount - 1].pack("Q<")],
        "too little output" => [16, [minimum - 1].pack("Q<")], "too much slippage" => [24, [10_001].pack("v")],
        "a fee of the platform" => [26, [1].pack("v")], "another step" => [last, "\0"]
      }
    ) { |(offset, bytes)| prepare_swap("swapInstruction" => instruction(swap, replaced(Base64.strict_decode64(swap["data"]), offset, bytes))) }
  end

  def test_the_fee_that_a_quote_suggests
    id = "prepare-usdc-solana-to-ethereum"
    quote = order(id).fetch("quote")
    assert_limits(PLAN_INVALID, pass: [0, 100_000], refuse: [100_001, 0.5, -1]) do |fee|
      signed = JSON.parse(quote.fetch("rawSignedQuoteJson")).merge("suggestedPriorityFee" => fee)
      client(id).prepare_source_swap(order(id).merge("quote" => quote.merge("rawSignedQuoteJson" => JSON.generate(signed))))
    end
  end

  def test_the_lookup_tables
    table = Base64.strict_decode64(tables.dig("result", "value", 0, "data", 0))
    head, address = table[0, 56], table[56, 32]
    without_authority = replaced(head, 21, "\0" * 33)
    assert_limits(
      RPC_INVALID,
      pass: { "no authority" => without_authority + table[56..], "256 addresses" => head + table[56..] + address * (256 - (table.bytesize - 56) / 32) },
      refuse: {
        "half an address" => "#{table}\0", "an authority that is not there" => replaced(table, 21, "\0"), "padding" => replaced(table, 54, "\0\1"),
        "257 addresses" => head + table[56..] + address * (257 - (table.bytesize - 56) / 32)
      }
    ) { |data| build("getMultipleAccounts" => with(tables, ["result", "value", 0, "data", 0], Base64.strict_encode64(data))) }

    slot = ->(number) { build("getMultipleAccounts" => with(tables, %w[result context slot], number)) }
    assert_limits(RPC_INVALID, pass: [2**53 - 1], refuse: [2**53], &slot)
  end

  # The table of the bridge itself is the ninth.
  def test_the_number_of_lookup_tables
    id = "build-eurc-solana-to-ethereum"
    assert_limits(RPC_INVALID, pass: [7], refuse: [8]) do |number|
      addresses = Array.new(number) { |index| LOCAL.base58_encode([index + 1].pack("C") * 32) }
      plan = prepare_swap("addressLookupTableAddresses" => addresses)
      answer = answers(id).fetch("getMultipleAccounts")
      own, provided = answer.fetch("result").fetch("value")
      answer = with(answer, %w[result value], [own] + [provided] * number)
      client(id, "getMultipleAccounts" => answer).build_local_unsigned(order(id).merge("sourceSwapPlan" => plan))
    end
  end

  def test_the_http_answers_of_the_source_chain
    answer = answers(BUILD).fetch("getGenesisHash")
    respond = lambda do |(status, headers)|
      build("getGenesisHash" => ERPC::HttpResponse.new(status: status, headers: headers, body: JSON.generate(answer)))
    end
    size = ->(bytes) { [200, { "Content-Length" => bytes.to_s }] }
    assert_limits("BRIDGE_SOURCE_RPC_TRANSPORT", pass: [[200], [299]], refuse: [[199], [300], [500]], &respond)
    assert_limits(RPC_INVALID, pass: [size.call(1024 * 1024)], refuse: [size.call(1024 * 1024 + 1)], &respond)
  end

  # An address that was made from others has no key, so that its owner cannot sign.
  def test_an_address_without_a_key_cannot_pay
    swapper = LOCAL.find_program_address(["payer"], SOLANA_ADDRESS).first
    request = order("prepare-usdc-solana-to-ethereum").merge("swapperAddress" => swapper)
    plan = client("prepare-usdc-solana-to-ethereum").prepare_source_swap(request)
    assert_code("BRIDGE_LOCAL_BUILD_INVALID") { client(BUILD).build_local_unsigned(request.merge("sourceSwapPlan" => plan)) }
  end

  private

  # The block gets each value. A Hash gives the values names, for the message of a failure.
  def assert_limits(code, pass:, refuse:, &call)
    named = ->(values) { values.is_a?(Hash) ? values : values.to_h { |value| [value.inspect, value] } }
    named.call(pass).each { |name, value| assert call.call(value), name }
    named.call(refuse).each { |name, value| assert_code(code, name) { call.call(value) } }
  end

  def swap_answer
    answers(SWAP).fetch(:swap)
  end

  def prepare_swap(change)
    client(SWAP, swap: swap_answer.merge(change)).prepare_source_swap(order(SWAP))
  end

  def build(given)
    client(BUILD, given).build_local_unsigned(order(BUILD).merge("sourceSwapPlan" => plan(BUILD)))
  end

  def tables
    answers(BUILD).fetch("getMultipleAccounts")
  end

  def instruction(original, data)
    original.merge("data" => Base64.strict_encode64(data))
  end

  def replaced(bytes, offset, other)
    bytes.dup.tap { |copy| copy[offset, other.bytesize] = other.b }
  end
end
