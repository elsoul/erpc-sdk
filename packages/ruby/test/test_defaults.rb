# frozen_string_literal: true

require_relative "test_helper"

# What applies when a program leaves a value out. All languages share the table of these values.
class DefaultsTest < Minitest::Test
  FIXTURES = File.expand_path("../../../registry/fixtures", __dir__)
  DEFAULTS = JSON.parse(File.read(File.join(FIXTURES, "default-values.json")))
  TRANSACTION = { "sourceChainId" => "eip155:1", "sourceTransactionHash" => "0x#{"1" * 64}" }.freeze

  def test_each_service_is_asked_at_its_documented_address_and_for_the_documented_time
    adapter = FakeHttpAdapter.new { raise ERPC::TransportError, "recorded" }
    adapter.define_singleton_method(:request_stream) { |**request| self.request(**request) }
    calls = service_calls(adapter)
    asked = DEFAULTS.fetch("addresses").to_h do |name, _address|
      assert_raises(ERPC::BridgeError, ERPC::TransportError, name) { calls.fetch(name).call }
      request = adapter.requests.pop
      assert_in_delta DEFAULTS.fetch("timeoutSeconds"), request.fetch(:timeout), 1, name
      [name, request.fetch(:url)[/\A[^?]+/]]
    end
    assert_equal DEFAULTS.fetch("addresses"), asked
  end

  def test_a_batch_holds_the_documented_number_of_calls
    adapter = FakeHttpAdapter.new do |request|
      answers = JSON.parse(request.fetch(:body)).map do |call|
        { "jsonrpc" => "2.0", "id" => call.fetch("id"), "result" => 1 }
      end
      ERPC::HttpResponse.new(status: 200, body: JSON.generate(answers))
    end
    limit = DEFAULTS.fetch("batchLimit")
    calls = Array.new(limit + 1) { { method: "eth_chainId", params: [] } }
    hosted = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "test-secret"), http_adapter: adapter)
    node = ERPC::RpcEndpointConfig.new(http_url: "https://node.example.test")
    direct = ERPC::Client.new(ERPC::ClientConfig.new(ethereum_rpc: node), http_adapter: adapter)
    [hosted.ethereum, hosted.avalanche, direct.ethereum].each do |chain|
      assert_equal limit, chain.rpc.batch(calls.drop(1)).send.length
      assert_raises(ERPC::InvalidResponseError) { chain.rpc.batch(calls).send }
    end
  end

  private

  def service_calls(adapter)
    client = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "test-secret"), http_adapter: adapter)
    cloud = ERPC::CloudClient.new(ERPC::CloudClientConfig.new(access_token: "test-secret"), http_adapter: adapter)
    evm = DEFAULTS.fetch("addresses").keys.select { |name| ERPC::Client.method_defined?(name) }
    evm.to_h { |name| [name, -> { client.public_send(name).rpc.eth_chain_id.send }] }.merge(
      "solana" => -> { client.solana.rpc.get_slot.send },
      "bitcoin" => -> { client.bitcoin.rpc.get_block_count.send },
      "near" => -> { client.near.rpc.status.send },
      "sui" => -> { client.sui.grpc.get_service_info.send },
      "account" => -> { client.account.get_token_balance },
      "usage" => -> { client.usage.get_monthly_api_key_usage },
      "cloudUsage" => -> { cloud.usage.get_monthly_api_key_usage },
      **bridge_calls(adapter)
    )
  end

  # The local build starts from a quote that Mayan signed, 60 seconds before its deadline.
  def bridge_calls(adapter)
    fixture = JSON.parse(File.read(File.join(FIXTURES, "mayan-swift-v2-local-build-cases.json")))
    entry = fixture.fetch("cases").find { |item| item.fetch("caseId") == "prepare-eurc-ethereum-to-solana" }
    quote = fixture.fetch("quotes").find { |item| item.fetch("quoteId") == entry.fetch("quoteId") }.fetch("normalizedQuote")
    context = entry.fetch("context").except("quoteRef").merge("quote" => quote)
    request = quote.slice("sourceChainId", "destinationChainId", "sourceTokenDeploymentId",
                          "destinationTokenDeploymentId", "amountIn", "slippageBps")
    bridge = ERPC::MayanSwiftV2BridgeClient.new(http_adapter: adapter)
    bridge.instance_variable_set(:@clock, -> { quote.fetch("deadline").to_i - 60 })
    {
      "bridgeQuote" => -> { bridge.quote_exact_input(request) },
      "bridgeStatus" => -> { bridge.get_status(TRANSACTION) },
      "bridgeSourceSwap" => -> { bridge.prepare_source_swap(context) }
    }
  end
end
