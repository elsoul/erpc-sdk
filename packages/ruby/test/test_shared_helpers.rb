# frozen_string_literal: true

require_relative "test_helper"
require "erpc_sdk/internal/base58" # only the bridge loads it

# The private helpers that several parts of the library share, at the edges of what they accept.
class SharedHelpersTest < Minitest::Test
  def shared(name)
    ERPC.const_get(name, true)
  end

  def test_base58_keeps_leading_zeros_and_knows_its_alphabet
    base58 = shared(:Base58)
    { "" => "", "1" => "\0", "11" => "\0\0", "2" => "\x01", "1z" => "\0\x39", "21" => "\x3a",
      "StV1DL6CwTryKyV" => "hello world", "zzzzzzzzzz" => ["05fa8624c7fba3ff"].pack("H*"), "21111111111" => ["05fa8624c7fba400"].pack("H*"),
      "211111111111111111111" => ["23be67b5f0f2889aaf505301100000"].pack("H*") }.each do |text, bytes|
      assert_equal bytes.b, base58.decode(text)
      assert_equal Encoding::BINARY, base58.decode(text).encoding
      assert_equal text, base58.encode(bytes.b)
      assert_equal Encoding::UTF_8, base58.encode(bytes.b).encoding
      assert base58.text?(text)
    end
    ["0", "O", "I", "l", "a b", "a\n", "é", "\xff", "a".encode("UTF-16LE")].each { |text| refute base58.text?(text), text.inspect }
    assert_equal Encoding::BINARY, ERPC::MayanSwiftV2BridgeLocal.base58_decode("1").encoding
  end

  def test_a_point_is_on_the_curve_whatever_its_sign_and_form
    bridge = ERPC::MayanSwiftV2BridgeLocal
    prime = bridge::ED25519_P
    base_point = 4 * 5.pow(prime - 2, prime) % prime
    sign = 1 << 255
    point = ->(y) { [y.to_s(16).rjust(64, "0")].pack("H*").reverse }
    [0, 1, 3, 4, 5, 6, 9, 10, prime - 1, prime, prime + 1, base_point, sign - 1].each do |y|
      assert bridge.is_on_curve_zip215(point.call(y)) && bridge.is_on_curve_zip215(point.call(y + sign)), y.to_s
    end
    [2, 7, 8, 11, 12, prime - 2, prime + 2].each do |y|
      refute bridge.is_on_curve_zip215(point.call(y)) || bridge.is_on_curve_zip215(point.call(y + sign)), y.to_s
    end
    assert bridge.is_on_curve_zip215("éé#{"a" * 28}"), "a text is read byte by byte"
    [nil, 1, "", "\0" * 31, "\0" * 33].each { |value| refute bridge.is_on_curve_zip215(value), value.inspect }
  end

  def test_a_swap_reads_hex_and_decimal_texts_strictly
    client = ERPC::SwapClient.allocate
    word = "0x#{"0" * 24}#{"Ab" * 20}"
    {
      [:hex_bytes, "0xAB", nil] => "0xab", [:hex_bytes, "0x", nil] => "0x", [:hex_bytes, "0xAB", 1] => "0xab",
      [:hex_bytes, "0xab", 2] => nil, [:hex_bytes, "0xabc", nil] => nil, [:hex_bytes, "0Xab", nil] => nil,
      [:hex_bytes, "ab", nil] => nil, [:hex_bytes, "0xag", nil] => nil, [:hex_bytes, "0xa\n", nil] => nil, [:hex_bytes, nil, nil] => nil,
      [:address_of_word, word] => "0x#{"Ab" * 20}", [:address_of_word, word.sub("0x0", "0x1")] => nil, [:address_of_word, word.sub("0A", "1A")] => nil,
      [:canonical_decimal, "0"] => 0, [:canonical_decimal, "10"] => 10, [:canonical_decimal, (2**256 - 1).to_s] => 2**256 - 1,
      [:canonical_decimal, (2**256).to_s] => nil, [:canonical_decimal, "01"] => nil, [:canonical_decimal, ""] => nil,
      [:canonical_decimal, "-1"] => nil, [:canonical_decimal, "+1"] => nil, [:canonical_decimal, "1\n"] => nil,
      [:canonical_decimal, "1_0"] => nil, [:canonical_decimal, "1.0"] => nil, [:canonical_decimal, 1] => nil
    }.each do |(name, *arguments), expected|
      result = client.send(name, *arguments)
      expected.nil? ? assert_nil(result, "#{name} #{arguments}") : assert_equal(expected, result, "#{name} #{arguments}")
    end
  end

  def test_a_refused_text_is_an_error_of_its_own_caller
    client = ERPC::SwapClient.allocate
    quote, execution = ERPC::SwapQuoteError, ERPC::SwapExecutionError
    bad_word = "0x1#{"0" * 63}"
    {
      [:parse_hex_bytes, "zz", { expected_bytes: 32, code: "SWAP_STATE_STALE" }] => [quote, "SWAP_STATE_STALE"],
      [:parse_address_word, "zz", {}] => [quote, "SWAP_INVALID_POOL_STATE"], [:parse_address_word, bad_word, {}] => [quote, "SWAP_INVALID_POOL_STATE"],
      [:parse_canonical_decimal, "01", { positive: false, code: "SWAP_INVALID_ARGUMENT" }] => [quote, "SWAP_INVALID_ARGUMENT"],
      [:parse_canonical_decimal, "\xff", { positive: false, code: "SWAP_INVALID_ARGUMENT" }] => [quote, "SWAP_INVALID_ARGUMENT"],
      [:parse_execution_hex_bytes, "zz", {}] => [execution, "SWAP_INVALID_SIMULATION"],
      [:parse_execution_address_word, "zz", {}] => [execution, "SWAP_INVALID_SIMULATION"], [:parse_execution_address_word, bad_word, {}] => [execution, "SWAP_INVALID_SIMULATION"],
      [:parse_execution_deadline, "01", {}] => [execution, "SWAP_EXECUTION_INVALID_ARGUMENT"], [:parse_execution_deadline, "\xff", {}] => [execution, "SWAP_EXECUTION_INVALID_ARGUMENT"]
    }.each do |(name, value, options), (type, code)|
      error = assert_raises(ERPC::Error, "#{name} #{value.inspect}") { client.send(name, value, **options) }
      assert_equal [type, code], [error.class, error.code], "#{name} #{value.inspect}"
    end
  end

  def test_every_way_to_cancel_is_seen
    asks = ->(name, answer) { Class.new { define_method(name) { answer } }.new }
    [{ cancelled: true }, { "cancelled" => true }, { aborted: true }, { "aborted" => true },
     asks.call(:cancelled?, true), asks.call(:aborted?, true)].each do |options|
      assert shared(:Cancellation).requested?(options), options.inspect
    end
    [nil, {}, { cancelled: false, aborted: nil }, asks.call(:cancelled?, false), asks.call(:aborted?, false), Object.new].each do |options|
      refute shared(:Cancellation).requested?(options), options.inspect
    end
  end

  def test_a_nested_copy_shares_nothing_and_freezing_reaches_every_value
    source = { "a" => [+"b", { c: +"d" }], ["k"] => 1 }
    copy = shared(:Nested).deep_dup(source)
    refute_same source.keys.last, copy.keys.last
    refute_same source.keys.last.first, copy.keys.last.first
    copy["a"][0] << "x"
    copy["a"][1][:c] << "x"
    assert_equal({ "a" => ["b", { c: "d" }], ["k"] => 1 }, source)

    frozen = shared(:Nested).deep_freeze(source)
    parts = [frozen, frozen["a"], *frozen["a"], frozen["a"][1][:c], *frozen.keys, frozen.keys.last.first]
    assert(parts.all?(&:frozen?))
  end

  def test_namespaces_that_share_a_transport_ask_the_endpoint_of_the_client
    adapter = FakeHttpAdapter.new { |request| ERPC::HttpResponse.new(status: 200, body: JSON.generate("jsonrpc" => "2.0", "id" => JSON.parse(request[:body])["id"], "result" => true)) }
    own_node = { solana_rpc: ERPC::RpcEndpointConfig.new(http_url: "https://node.example/solana") }
    solana = %i[rpc das history leaders analytics]
    [
      [own_node, :solana, solana, "https://node.example/solana"],
      [{ api_key: "key" }, :solana, solana, "https://edge.erpc.global/?api-key=key"],
      [{ api_key: "key" }, :avalanche, %i[avax x_chain p_chain proposer_vm info], "https://ava-rpc.erpc.global/ava?api-key=key"]
    ].each do |settings, network, names, url|
      client = ERPC::Client.new(ERPC::ClientConfig.new(**settings), http_adapter: adapter)
      names.each do |name|
        assert client.public_send(network).public_send(name).raw("any").send, name
        assert_equal url, adapter.requests.pop.fetch(:url).to_s, "#{network}.#{name}"
      end
    end
  end

  def test_a_namespace_without_an_endpoint_says_its_own_name
    node = ERPC::RpcEndpointConfig.new(http_url: "https://node.example")
    client = ERPC::Client.new(ERPC::ClientConfig.new(base_rpc: node), http_adapter: Object.new)
    calls = %w[
      solana.rpc solana.das solana.history solana.leaders solana.analytics ethereum.rpc avalanche.rpc
      avalanche.avax avalanche.x_chain avalanche.p_chain avalanche.proposer_vm avalanche.info
    ].to_h { |name| [name, -> { name.split(".").inject(client) { |object, part| object.public_send(part) }.raw("any").send }] }
    calls["account"] = -> { client.account.get_token_balance }
    calls["usage"] = -> { client.usage.get_monthly_api_key_usage }
    calls.each { |name, call| assert_equal name, assert_raises(ERPC::NotConfiguredError, &call).namespace }
  end
end
