# frozen_string_literal: true

require_relative "test_helper"
require "json"

class ArbitrumTest < Minitest::Test
  def test_arbitrum_reads_leave_out_omitted_params
    requests = []
    adapter = Object.new
    adapter.define_singleton_method(:request) do |**request|
      requests << request
      body = JSON.parse(request.fetch(:body))
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate("jsonrpc" => "2.0", "id" => body.fetch("id"), "result" => "0xa4b1")
      )
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key"), http_adapter: adapter)
    rpc = erpc.arbitrum.rpc
    assert_equal "0xa4b1", rpc.eth_chain_id.send
    assert_equal "0xa4b1", rpc.eth_get_balance("0xabc").send
    assert_equal "0xa4b1", rpc.eth_call({ "to" => "0xabc" }).send
    assert_equal [], JSON.parse(requests[0].fetch(:body)).fetch("params")
    assert_equal ["0xabc"], JSON.parse(requests[1].fetch(:body)).fetch("params")
    assert_equal [{ "to" => "0xabc" }], JSON.parse(requests[2].fetch(:body)).fetch("params")
  ensure
    erpc&.close
  end
end
