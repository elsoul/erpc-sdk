# frozen_string_literal: true

require_relative "test_helper"

class TronTest < Minitest::Test
  include ChainReadsTestSupport

  def test_sealed_tron_keeps_provider_root_without_suffix
    exercise_chain_reads(client_class: ERPC::TronClient, rpc_client_name: "tron")
  end

  def test_tron_offers_three_reads_and_accepts_only_string_results
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      ERPC::HttpResponse.new(status: 200, body: JSON.generate("id" => body.fetch("id"), "result" => 7))
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key"), http_adapter: adapter)
    rpc = erpc.tron.rpc
    assert_equal %i[endpoint eth_call eth_chain_id eth_get_balance], (rpc.public_methods - Object.new.public_methods).sort
    assert_raises(ERPC::InvalidResponseError) { rpc.eth_chain_id.send }
    assert_equal 1, adapter.requests.length
  ensure
    erpc&.close
  end
end
