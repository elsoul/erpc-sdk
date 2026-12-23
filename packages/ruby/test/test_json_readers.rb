# frozen_string_literal: true

require_relative "test_helper"
require "timeout"

# The readers that check a text before, or instead of, JSON.parse.
class JsonReadersTest < Minitest::Test
  VALID = [
    "1", " \r\n\t1 ", "[ ]", "{ }", '[1,"a",true,false,null]', '{"a":{"b":[{}]},"":0}',
    "[0,-0,-1.50,1e5,1E+5,1e-5]", '"\\"\\\\\\/\\b\\f\\n\\r\\t\\u00e9\\ud83d\\ude00"', "\"é\u007f\u2028\""
  ].freeze

  INVALID = [
    "", " ", "{", "[1", "[1,]", "[,1]", "[1 2]", "[1}", "1 2", "[1]]",
    '{"a":1,}', '{"a"}', '{"a" 1}', '{"a",1}', "{1:2}", '{"a":1 "b":2}', '[{"\\ud800":1}]',
    '"a', "\"a\nb\"", "\"\t\"", '"\\q"', '"\\u12g4"', '"\\', "'a'",
    "01", "-", "+1", "1.", ".5", "1e", "1e+", "0x1", "1_0", "NaN", "Infinity",
    "tru", "True", "nulll", "undefined", "/* c */1", "1// c", "\f1", "\u00a01", "\uFEFF1"
  ].freeze

  READERS = {
    bitcoin: ->(text) { ERPC.const_get(:BitcoinCodec, true).parse(text) },
    near: ->(text) { ERPC.const_get(:NearTokenScanner, true).known_integer_tokens!(text, "status") },
    bridge: ->(text) { ERPC::StrictJsonParser.new(text).parse }
  }.freeze

  def test_every_reader_accepts_what_rfc_8259_allows_and_nothing_else
    READERS.each do |name, reader|
      VALID.each { |text| reader.call(text) }
      INVALID.each do |text|
        error = assert_raises(ERPC::Error, "#{name}: #{text.inspect}") { reader.call(text) }
        assert_nil error.cause
      end
    end
  end

  def test_bitcoin_counts_names_and_values_and_stops_at_its_limit
    text = '{"a":[1,"b"],"c":null}'
    limits = ERPC.const_get(:BITCOIN_RESPONSE_LIMITS, true).dup
    codec = ERPC.const_get(:BitcoinCodec, true)
    limits.json_tokens = 7
    assert_equal 7, codec.preflight(text, limits: limits).token_count
    limits.json_tokens = 6
    assert_raises(ERPC::InvalidResponseError) { codec.preflight(text, limits: limits) }
  end

  def test_near_checks_the_number_that_counts_at_its_exact_path
    check = ->(text) { READERS.fetch(:near).call(text) }
    ['{"result":{"protocol_version":-1},"result":{}}', '{"result":{"protocol_version":[-1]}}', '{"result":[{"protocol_version":-1}]}',
     '{"protocol_version":-1}', '{"result":{"protocol_version":18446744073709551615}}'].each { |text| assert_nil check.call(text) }
    ['{"result":{},"result":{"protocol_version":-1}}', '{"result":{"protocol_version":18446744073709551616}}',
     '{"result":{"protocol_version":1.0}}', "\"\xff\""].each do |text|
      assert_raises(ERPC::InvalidResponseError, text) { check.call(text) }
    end
  end

  def test_the_bridge_keeps_integers_exact_and_limits_numbers_and_depth
    parse = ->(text) { ERPC::StrictJsonParser.new(text).parse.value }
    values = parse.call("[12345678901234567890,1.5,1e2]")
    assert_equal [[12_345_678_901_234_567_890, 1.5, 100.0], [Integer, Float, Float]], [values, values.map(&:class)]
    levels = ERPC::StrictJsonParser::MAX_DEPTH + 1
    parse.call("[" * levels + "]" * levels)
    ["1e999", "1#{"0" * 400}", "[" * (levels + 1) + "]" * (levels + 1)].each do |text|
      assert_raises(ERPC::BridgeError) { parse.call(text) }
    end
  end

  def test_the_bridge_reads_a_text_in_another_encoding
    parse = ->(text) { ERPC::StrictJsonParser.new(text).parse.value }
    assert_equal ["é"], parse.call('["é"]'.b)
    # The second byte of this character is a bracket when it stands alone.
    assert_raises(ERPC::BridgeError) { parse.call(" \x83[1]".b.force_encoding(Encoding::Shift_JIS)) }
  end

  def test_the_bridge_reads_long_non_ascii_text_in_linear_time_and_counts_characters
    source = JSON.generate("note" => "é" * 400_000, "route" => [1, true])
    root = Timeout.timeout(15) { ERPC::StrictJsonParser.new(source).parse }
    route = root.object_entries.fetch("route")

    assert_equal [0, source.length], [root.start, root.end]
    assert_equal "[1,true]", source[route.start...route.end]
  end

  def test_a_deeply_nested_near_answer_is_an_invalid_response
    nested = ->(levels) { "[" * levels + "]" * levels }
    adapter = FakeHttpAdapter.new do |request|
      id = JSON.parse(request.fetch(:body)).fetch("id")
      ERPC::HttpResponse.new(status: 200, body: %({"jsonrpc":"2.0","id":#{id},"result":#{nested.call(5_000)}}))
    end
    client = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key"), http_adapter: adapter)

    assert_raises(ERPC::InvalidResponseError) { client.near.rpc.status.send }
    assert_nil READERS.fetch(:near).call(nested.call(5_000))
    assert_raises(ERPC::InvalidResponseError) { READERS.fetch(:near).call(nested.call(100_000)) }
  end
end
