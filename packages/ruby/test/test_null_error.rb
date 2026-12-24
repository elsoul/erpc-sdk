# frozen_string_literal: true

require_relative "test_helper"

# Some nodes write `"error": null` beside a result. It says that there was no error.
class NullErrorTest < Minitest::Test
  # Answers every call over HTTP, also in the way of Bitcoin.
  class Adapter
    attr_accessor :result

    def request(body:, **)
      calls = JSON.parse(body)
      answers = [calls].flatten.map { |call| { "jsonrpc" => "2.0", "id" => call.fetch("id"), "error" => nil, **result } }
      ERPC::HttpResponse.new(status: 200, body: JSON.generate(calls.is_a?(Array) ? answers : answers.first))
    end

    def request_stream(**request)
      yield 200, [request(**request).body]
    end
  end

  # Answers every call on a WebSocket.
  class Connection
    def initialize = @answers = Queue.new
    def write_text(text) = @answers << JSON.generate("id" => JSON.parse(text).fetch("id"), "result" => 7, "error" => nil)
    def read_message = @answers.pop
    def close = @answers.close
  end

  def test_a_null_error_beside_a_result_is_no_error
    adapter = Adapter.new
    client = ERPC::Client.new(api_key: "key", http_adapter: adapter)
    %i[solana ethereum avalanche base bitcoin near].each do |chain|
      rpc = client.public_send(chain).rpc
      adapter.result = { "result" => 7 }
      assert_equal 7, rpc.raw("a_method").send, chain
      assert_equal [7], rpc.batch([{ method: "a_method" }]).send, chain
      adapter.result = {}
      assert_raises(ERPC::InvalidResponseError, chain) { rpc.raw("a_method").send }
    end
  ensure
    client&.close
  end

  def test_a_null_error_beside_a_result_is_no_error_on_a_websocket
    transport = ERPC::WebSocketJsonRpcTransport.new("wss://node.example/", nil, 5, connection_factory: ->(*) { Connection.new })
    assert_equal 7, transport.request("slotSubscribe")
  ensure
    transport&.close
  end
end
