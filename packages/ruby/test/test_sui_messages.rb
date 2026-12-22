# frozen_string_literal: true

require_relative "test_helper"
require "base64"

class SuiMessagesTest < Minitest::Test
  VECTORS = JSON.parse(File.read(File.expand_path("../../../registry/fixtures/sui-rpc-v2-vectors.json", __dir__)))
  GRPC_WEB = { "content-type" => ["application/grpc-web+proto"] }.freeze
  STATUS_MESSAGE = "no%20object for sui-key, tenant-secret%20or%20%E2%9C%93"
  STATUS_TRAILER = "grpc-status: 5\r\ngrpc-message: #{STATUS_MESSAGE}\r\n"

  def codec
    ERPC.const_get(:SuiCodec, true)
  end

  def decode(message, hex)
    codec.decode_message(message, [hex].pack("H*"))
  end

  # The vector's JSON form of a message as this package returns it.
  def native(name, value)
    fields = ERPC.const_get(:SuiRpcV2, true)::MESSAGES.fetch(name).values
    value.to_h do |key, item|
      _key, type, ref, kind = fields.find { |field| field.first == key }
      one = lambda do |entry|
        case type
        when :message then native(ref, entry)
        when :bytes then Base64.strict_decode64(entry)
        when :uint64, :int64 then Integer(entry)
        else entry
        end
      end
      [key, kind == :map ? item.transform_values(&one) : kind == :repeated ? item.map(&one) : one.call(item)]
    end
  end

  def symbolized(value)
    case value
    when Hash then value.to_h { |key, item| [key.to_sym, symbolized(item)] }
    when Array then value.map { |item| symbolized(item) }
    else value
    end
  end

  def frame(flag, payload)
    [flag, payload.bytesize].pack("CN") + payload.b
  end

  def answer(*body, status: 200, headers: {})
    @requests = requests = []
    adapter = Object.new
    adapter.define_singleton_method(:request_stream) do |**request, &block|
      requests << request
      block.call(status, body, GRPC_WEB.merge(headers))
    end
    config = ERPC::ClientConfig.new(api_key: "sui-key", headers: { "x-tenant" => " tenant-secret " })
    ERPC::Client.new(config, http_adapter: adapter).sui.grpc
  end

  def snake(name)
    name.gsub(/[A-Z]/) { |letter| "_#{letter.downcase}" }
  end

  def test_every_vector_decodes_to_its_value_and_encodes_to_its_bytes
    VECTORS.fetch("cases").each_with_index do |item, index|
      message, hex = item.fetch_values("message", "hex")
      value = native(message, item.fetch("value"))
      decoded = decode(message, hex)
      assert_equal value, decoded, "#{message} #{index}"
      assert_equal hex, codec.encode_message(message, decoded).unpack1("H*"), "#{message} #{index}"
      assert_equal hex, codec.encode_message(message, symbolized(value)).unpack1("H*"), "#{message} #{index} with Symbol keys"
    end
  end

  def test_strings_are_utf8_and_bytes_are_binary
    assert_equal ["é", Encoding::UTF_8], decode("FieldMask", "0a02c3a9").fetch("paths").first.then { |text| [text, text.encoding] }
    assert_equal Encoding::BINARY, decode("CleverError", "3201ff").fetch("raw").encoding
  end

  def test_wire_rules_the_vectors_do_not_cover
    [
      ["an unknown field", "FieldMask", "0a01612801", { "paths" => ["a"] }],
      ["an unknown group", "FieldMask", "2b08012c0a0161", { "paths" => ["a"] }],
      ["the last member of a oneof", "CleverError", "2a01613201ff", { "raw" => "\xff".b }],
      ["unpacked numbers", "AllowedProposers", "10011002", { "proposers" => [1, 2] }],
      ["packed numbers", "AllowedProposers", "12020102", { "proposers" => [1, 2] }],
      ["a message in two parts", "GetTransactionRequest", "12030a016112030a0162", { "read_mask" => { "paths" => %w[a b] } }],
      ["an unknown enum number", "UserSignature", "10e707", { "scheme" => 999 }],
      ["fields without presence", "Timestamp", "", { "seconds" => 0, "nanos" => 0 }]
    ].each { |title, message, hex, value| assert_equal value, decode(message, hex), title }
  end

  def test_malformed_bytes_are_an_invalid_response
    {
      "a truncated length" => ["FieldMask", "0aff"],
      "a wrong wire type" => ["FieldMask", "0801"],
      "a wrong wire type in a map entry" => ["Struct", "0a021001"],
      "more than 1,048,576 messages" => ["ListValue", "0a00" * (1 << 20)],
      "more than 1,048,576 bytes values" => ["Publish", "0a00" * (1 << 20)],
      "bytes that are not UTF-8" => ["FieldMask", "0a01ff"],
      "an open group" => ["FieldMask", "2b0801"],
      "a field that leaves its message" => ["GetTransactionRequest", "12020a016100"],
      "a number that leaves its packed list" => ["AllowedProposers", "12018001"]
    }.each { |title, (message, hex)| assert_raises(ERPC::InvalidResponseError, title) { decode(message, hex) } }
  end

  def test_nesting_is_limited_to_100
    # Value.list_value holds a ListValue, whose values are Value messages.
    nested = lambda do |depth|
      (1..depth).inject("".b) do |payload, level|
        field = (depth - level).even? ? 6 : 1
        [field << 3 | 2].pack("C") + ERPC.const_get(:SuiProto, true).encode_varint(payload.bytesize) + payload
      end
    end
    assert_kind_of Hash, codec.decode_message("Value", nested.call(100))
    assert_raises(ERPC::InvalidResponseError) { codec.decode_message("Value", nested.call(101)) }
  end

  def test_every_method_posts_its_message_once_and_returns_the_whole_response
    VECTORS.fetch("methods").each do |method|
      path = method.fetch("wireOperation")
      request, response = %w[request response].map do |side|
        VECTORS.fetch("cases").find { |item| item.fetch_values("wireOperation", "side") == [path, side] }
      end
      grpc = answer(frame(0, [response.fetch("hex")].pack("H*")), frame(0x80, "grpc-status: 0\r\n"))
      message = native(request.fetch("message"), request.fetch("value"))
      result = grpc.public_send(snake(method.fetch("publicOperation")), message).send
      assert_equal native(response.fetch("message"), response.fetch("value")), result, path
      assert_equal [["https://sui.erpc.global#{path}", frame(0, [request.fetch("hex")].pack("H*"))]],
                   @requests.map { |sent| [sent.fetch(:url), sent.fetch(:body)] }
    end
  end

  def test_the_19_documented_paths_are_listed_once_each
    paths = ERPC::SUI_GRPC_WEB_METHODS
    assert_equal %w[GetServiceInfo GetObject GetBalance], paths.first(3).map { |path| path.split("/").last }
    assert_equal VECTORS.fetch("methods").map { |method| method.fetch("wireOperation") } - paths.first(3), paths.drop(3)
    assert_equal 19, paths.uniq.length
  end

  def test_a_request_that_does_not_fit_its_message_is_refused_before_sending
    grpc = answer
    [
      [:get_transaction, { "digests" => "a" }, "GetTransactionRequest"],
      [:get_transaction, { "digest" => "a", digest: "a" }, "GetTransactionRequest"],
      [:get_transaction, { "digest" => 1 }, "GetTransactionRequest.digest"],
      [:get_transaction, { "digest" => nil }, "GetTransactionRequest.digest"],
      [:get_transaction, { "digest" => "\xff" }, "GetTransactionRequest.digest"],
      [:get_transaction, { "read_mask" => { "paths" => "a" } }, "GetTransactionRequest.read_mask.paths"],
      [:get_checkpoint, { "sequence_number" => 1, "digest" => "a" }, "GetCheckpointRequest"],
      [:get_checkpoint, { "sequence_number" => 1 << 64 }, "GetCheckpointRequest.sequence_number"],
      [:get_checkpoint, { "sequence_number" => 1.0 }, "GetCheckpointRequest.sequence_number"],
      [:execute_transaction, { "signatures" => [{ "scheme" => "NO_SUCH_SCHEME" }] }, "ExecuteTransactionRequest.signatures[0].scheme"],
      [:execute_transaction, { "transaction" => { "bcs" => { "value" => "AAEC" } } }, "ExecuteTransactionRequest.transaction.bcs.value"],
      [:execute_transaction, nil, "ExecuteTransactionRequest"]
    ].each do |name, message, path|
      error = assert_raises(ERPC::ConfigError, message.inspect) { grpc.public_send(name, message) }
      assert_includes error.message, "Sui #{path} must be"
      assert_nil error.cause
    end
    loop = {}
    loop["list_value"] = { "values" => [loop] }
    error = assert_raises(ERPC::ConfigError) { ERPC.const_get(:SuiCodec).encode_message("Value", loop) }
    assert_match(/must be nested at most 100 deep\z/, error.message)
    error = assert_raises(ERPC::ConfigError) { grpc.get_transaction({ digest: "a" * 1_048_576 }) }
    assert_includes error.message, "1 MiB"
    assert_empty @requests
  end

  def test_a_grpc_status_is_the_server_error_without_a_credential
    {
      "the trailer after a message" => [[frame(0, ""), frame(0x80, STATUS_TRAILER)], {}],
      "a trailer alone" => [[frame(0x80, STATUS_TRAILER)], {}],
      "the HTTP headers" => [[], { "grpc-status" => ["5"], "grpc-message" => [STATUS_MESSAGE] }]
    }.each do |title, (body, headers)|
      grpc = answer(*body, headers: headers)
      error = assert_raises(ERPC::JsonRpcError, title) { grpc.get_transaction({ digest: "a" }).send }
      assert_equal [5, "no object for [REDACTED], [REDACTED] or ✓"], [error.code, error.message], title
      assert_equal 1, @requests.length
    end
  end

  def test_a_server_error_over_8_kib_in_the_http_headers_is_refused
    headers = { "grpc-status" => ["5"], "grpc-message" => ["a" * 8193] }
    assert_raises(ERPC::InvalidResponseError) { answer(headers: headers).get_transaction({ digest: "a" }).send }
  end

  def test_a_malformed_status_message_is_returned_as_sent
    grpc = answer(frame(0x80, "grpc-status: 13\r\ngrpc-message: 100% of%20it\r\n"))
    error = assert_raises(ERPC::JsonRpcError) { grpc.get_transaction({ digest: "a" }).send }
    assert_equal "100% of%20it", error.message
  end

  def test_an_answer_without_a_message_or_a_valid_status_is_an_invalid_response
    [
      [frame(0x80, "grpc-status: 0\r\n")], [frame(0x80, "grpc-status: five\r\n")], [frame(0, "")], []
    ].each do |body|
      assert_raises(ERPC::InvalidResponseError) { answer(*body).get_transaction({ digest: "a" }).send }
    end
  end

  def test_the_three_released_methods_keep_the_invalid_response_error
    [[frame(0, ""), frame(0x80, STATUS_TRAILER)], [frame(0x80, STATUS_TRAILER)]].each do |body|
      assert_raises(ERPC::InvalidResponseError) { answer(*body).get_object("0x5").send }
    end
    assert_raises(ERPC::InvalidResponseError) { answer(headers: { "grpc-status" => ["5"] }).get_object("0x5").send }
  end

  def test_a_transaction_is_sent_once_when_the_endpoint_answers_502
    grpc = answer(status: 502)
    call = grpc.execute_transaction({ transaction: { bcs: { value: "\x01".b } } })
    assert_empty @requests
    assert_equal 502, assert_raises(ERPC::HttpError) { call.send }.status
    assert_equal 1, @requests.length
  end
end
