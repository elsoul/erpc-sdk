# frozen_string_literal: true

require_relative "test_helper"
require "json"

class BaseTest < Minitest::Test
  def new_transport(**options)
    ERPC.const_get(:EvmHttpTransport, true).new(namespace: "base.rpc", timeout: 1, **options)
  end

  def adapter
    @adapter ||= Class.new do
      attr_reader :requests

      def initialize
        @requests = []
      end

      def request(**request)
        @requests << request
        body = JSON.parse(request.fetch(:body))
        ERPC::HttpResponse.new(
          status: 200,
          body: JSON.generate("jsonrpc" => "2.0", "id" => body.fetch("id"), "result" => "0x2105")
        )
      end
    end.new
  end

  def test_direct_facade_preserves_exact_target_and_scoped_headers
    endpoint = ERPC::RpcEndpointConfig.new(
      http_url: "https://customer.example/base/path?token=a%2Fb&region=eu",
      headers: { "authorization" => "Bearer direct-secret", "x-chain-scope" => "base-only" }
    )
    transport = new_transport(direct_endpoint: endpoint, adapter: adapter)
    rpc = ERPC::BaseClient.new(transport).rpc

    assert_equal "0x2105", rpc.eth_chain_id.send
    assert_equal "0x2105", rpc.eth_get_balance("0xabc", "latest").send
    assert_equal "0x2105", rpc.eth_call({ "to" => "0xabc" }, "latest", { "0xabc" => {} }).send
    assert_equal "https://customer.example/", rpc.endpoint
    assert_equal "https://customer.example/base/path?token=a%2Fb&region=eu", adapter.requests.first.fetch(:url)
    assert_equal "Bearer direct-secret", adapter.requests.first.fetch(:headers).fetch("authorization")
    assert_equal "base-only", adapter.requests.first.fetch(:headers).fetch("x-chain-scope")
    assert_equal ["0xabc", "latest"], JSON.parse(adapter.requests[1].fetch(:body)).fetch("params")
  end

  def test_hosted_query_key_and_no_extra_suffix
    transport = new_transport(
      api_key: "shared-key",
      endpoint: "https://base.example/customer?api-key=stale&region=eu",
      adapter: adapter
    )
    assert_equal "0x2105", transport.request("eth_chainId", [])
    assert_equal "https://base.example/customer?region=eu&api-key=shared-key", adapter.requests.first.fetch(:url)
    assert_equal "https://base.example/", transport.endpoint
  end

  def test_direct_json_rpc_errors_redact_path_variants_without_rounding_numbers
    adapter_instance = adapter
    adapter_instance.define_singleton_method(:request) do |**request|
      body = JSON.parse(request.fetch(:body))
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate(
          "jsonrpc" => "2.0", "id" => body.fetch("id"),
          "error" => {
            "code" => -32000,
            "message" => "%66oo foo fixture-secret Bearer fixture-secret",
            "data" => { "encodedPath" => "%66oo", "decodedPath" => "foo", "count" => 7, "fraction" => 0.5 }
          }
        )
      )
    end
    endpoint = ERPC::RpcEndpointConfig.new(
      http_url: "https://redact.fixture.invalid/%66oo?key=fixture-secret",
      headers: { "authorization" => "Bearer fixture-secret" }
    )
    rpc = ERPC::BaseClient.new(new_transport(direct_endpoint: endpoint, adapter: adapter_instance)).rpc

    error = assert_raises(ERPC::JsonRpcError) { rpc.eth_chain_id.send }
    assert_equal(-32000, error.code)
    assert_equal "[REDACTED]", error.data.fetch("encodedPath")
    assert_equal "[REDACTED]", error.data.fetch("decodedPath")
    assert_equal 7, error.data.fetch("count")
    assert_instance_of BigDecimal, error.data.fetch("fraction")
    assert_equal BigDecimal("0.5"), error.data.fetch("fraction")
    refute_includes error.message, "fixture-secret"
    refute_includes error.message, "%66oo"
  end

  def test_inspect_shows_no_credential_and_transports_stay_private
    endpoint = ERPC::RpcEndpointConfig.new(
      http_url: "https://customer.example/path-secret?token=query-secret",
      websocket_url: "wss://ws.customer.example/path-secret?token=query-secret",
      headers: { "authorization" => "Bearer direct-secret" }
    )
    config = ERPC::ClientConfig.new(base_rpc: endpoint)
    rpc = ERPC::BaseClient.new(new_transport(direct_endpoint: endpoint, adapter: adapter)).rpc
    assert_equal '#<ERPC::BaseRpc endpoint="https://customer.example/">', rpc.inspect
    assert_includes config.inspect, 'websocket_url="wss://ws.customer.example/"'
    [rpc, rpc.raw("eth_chainId"), rpc.batch([]), endpoint, config].each do |value|
      refute_match(/(?:path|query|direct)-secret/, value.inspect)
    end
    assert_raises(NameError) { ERPC::EvmHttpTransport }
    assert_raises(NameError) { ERPC::SealedEvmHttpTransport }
  end

  def test_unconfigured_is_local
    transport = new_transport(adapter: adapter)
    error = assert_raises(ERPC::NotConfiguredError) { transport.request("eth_chainId", []) }
    assert_equal "base.rpc", error.namespace
    assert_empty adapter.requests
  end

  def test_public_method_values_are_frozen
    assert ERPC::BASE_RPC_METHODS.frozen?
    assert ERPC::BASE_RPC_METHODS.all?(&:frozen?)
    assert_raises(FrozenError) { ERPC::BASE_RPC_METHODS.first.replace("unexpected_method") }
  end
end
