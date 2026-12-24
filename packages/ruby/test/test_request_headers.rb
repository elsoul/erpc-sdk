# frozen_string_literal: true

require_relative "test_helper"

# The case of a header name does not matter in HTTP. So a request has one header of each name:
# the SDK's own, else the last of the caller.
class RequestHeadersTest < Minitest::Test
  OWN = {
    "Accept" => "text/html", "ACCEPT" => "text/xml", "Content-Type" => "text/plain", "X-Grpc-Web" => "0",
    "authorization" => "Basic first", "Authorization" => "Basic own", "X-Note" => "1", "x-note" => "2"
  }.freeze
  URL = "http://127.0.0.1:9"
  NODE = ERPC::RpcEndpointConfig.new(http_url: URL, headers: OWN)
  RPC_CALLS = {
    solana: ->(client) { client.solana.rpc.get_slot }, base: ->(client) { client.base.rpc.eth_chain_id },
    bitcoin: ->(client) { client.bitcoin.rpc.get_block_count }, near: ->(client) { client.near.rpc.status },
    tron: ->(client) { client.tron.rpc.raw("eth_chainId") }, sui: ->(client) { client.sui.grpc.get_service_info }
  }.freeze

  def setup
    @adapter = FakeHttpAdapter.new { ERPC::HttpResponse.new(status: 500, body: "") }
    @adapter.stream_status = 500
  end

  # The headers of the one request that the block sends.
  def sent(type = ERPC::HttpError, &block)
    assert_raises(type, &block)
    assert_equal 1, @adapter.requests.length
    headers = @adapter.requests.pop.fetch(:headers)
    assert_equal headers.keys.map(&:downcase).uniq.length, headers.length, headers.keys
    assert_equal "2", headers.fetch("x-note")
    headers.transform_keys(&:downcase)
  end

  def test_a_hosted_request_has_one_header_of_each_name
    client = ERPC::Client.new(api_key: "k3y", headers: OWN, http_adapter: @adapter)
    config = ERPC::CloudClientConfig.new(access_token: "k3y", headers: OWN)
    cloud = ERPC::CloudClient.new(config, http_adapter: @adapter)
    RPC_CALLS.each do |name, call|
      headers = sent { call.call(client).send }
      # Bitcoin and Sui take the key in this header, and the others in the URL.
      assert_equal %i[bitcoin sui].include?(name) ? "Bearer k3y" : "Basic own", headers.fetch("authorization"), name
      assert_protocol name, headers
    end
    [client.account.method(:get_token_balance), *[client, cloud].map { |c| c.usage.method(:get_monthly_api_key_usage) }].each do |call|
      headers = sent { call.call }
      assert_equal ["Bearer k3y", "application/json"], headers.values_at("authorization", "accept")
    end
  end

  def test_a_request_to_an_endpoint_of_the_caller_has_one_header_of_each_name
    sui = ERPC::SuiGrpcWebEndpointConfig.new(base_url: URL, headers: OWN)
    client = ERPC::Client.new(solana_rpc: NODE, base_rpc: NODE, bitcoin_rpc: NODE, near_rpc: NODE, tron_rpc: NODE,
                              sui_grpc_web: sui, http_adapter: @adapter)
    RPC_CALLS.each do |name, call|
      headers = sent { call.call(client).send }
      assert_equal "Basic own", headers.fetch("authorization"), name
      assert_protocol name, headers
    end
  end

  def test_a_local_bridge_build_sends_one_header_of_each_name_to_the_source_rpc
    config = ERPC::MayanSwiftV2BridgeConfig.new(http_adapter: @adapter, local_build: { ethereum_rpc: NODE })
    bridge = ERPC::MayanSwiftV2BridgeClient.new(config)
    headers = sent(ERPC::BridgeError) do
      ERPC::MayanSwiftV2BridgeLocal.rpc_request(bridge, NODE, "eth_chainId", [], {})
    end
    assert_equal "Basic own", headers.fetch("authorization")
    assert_protocol :bridge, headers
  end

  def assert_protocol(name, headers)
    type = name == :sui ? "application/grpc-web+proto" : "application/json"
    assert_equal [type, type], headers.values_at("accept", "content-type"), name
    assert_equal name == :sui ? "1" : "0", headers.fetch("x-grpc-web"), name
  end
end
