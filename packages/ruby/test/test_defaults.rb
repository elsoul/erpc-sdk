# frozen_string_literal: true

require_relative "test_helper"

# What applies when a program leaves a value out. All languages share the table of these values.
class DefaultsTest < Minitest::Test
  FIXTURES = File.expand_path("../../../registry/fixtures", __dir__)
  DEFAULTS = JSON.parse(File.read(File.join(FIXTURES, "default-values.json")))
  TRANSACTION = { "sourceChainId" => "eip155:1", "sourceTransactionHash" => "0x#{"1" * 64}" }.freeze

  def test_each_service_is_asked_at_its_documented_address_and_for_the_time_limit
    adapter = recording_adapter
    addresses = DEFAULTS.fetch("addresses").merge(
      "bridgeOwnNode" => "https://node.example.test", "tronWallet" => "https://tron.erpc.global/wallet/getnowblock"
    )
    { DEFAULTS.fetch("timeoutSeconds") => {}, 7 => { timeout: 7 } }.each do |limit, setting|
      calls = service_calls(adapter, **setting)
      asked = addresses.to_h do |name, _address|
        assert_raises(ERPC::BridgeError, ERPC::TransportError, name) { calls.fetch(name).call }
        request = adapter.requests.pop
        assert_in_delta limit, request.fetch(:timeout), 1, name
        [name, request.fetch(:url)[/\A[^?]+/]]
      end
      assert_equal addresses, asked
    end
  end

  def test_each_request_to_an_own_node_may_take_the_time_limit_of_the_client
    adapter = recording_adapter
    options = own_nodes("node.example.test")
    client = ERPC::Client.new(ERPC::ClientConfig.new(timeout: 7, **options), http_adapter: adapter)
    chain_calls(client).each do |name, call|
      assert_raises(ERPC::TransportError, name) { call.call }
      assert_in_delta 7, adapter.requests.pop.fetch(:timeout), 1, name
    end
  end

  def test_each_subscription_may_take_the_time_limit_of_the_client
    silent = TCPServer.new("127.0.0.1", 0)
    host = "127.0.0.1:#{silent.addr[1]}"
    hosted = %i[endpoint avalanche_endpoint base_endpoint].to_h { |name| [name, "http://#{host}"] }
    [{ api_key: "test-secret", **hosted }, own_nodes(host)].each do |options|
      client = ERPC::Client.new(ERPC::ClientConfig.new(timeout: 0.05, **options))
      evm = [client.ethereum, client.avalanche, client.base]
      [
        -> { client.solana.subscriptions.account_subscribe("address") },
        *evm.map { |chain| -> { chain.subscriptions.subscribe("newHeads") } }
      ].each do |subscribe|
        assert_in_delta 0.05, assert_raises(ERPC::TimeoutError, &subscribe).timeout
      end
    end
  ensure
    silent&.close
  end

  def test_a_subscription_without_an_answer_may_take_the_time_limit_of_the_client
    silent = Struct.new(:queue) do
      def write_text(_text) = nil
      def read_message = queue.pop
      def close = queue.close
    end.new(Queue.new)
    transport = ERPC::WebSocketJsonRpcTransport.new("wss://node.example/", nil, 0.05, connection_factory: ->(*) { silent })
    error = Timeout.timeout(5) do
      assert_raises(ERPC::TimeoutError) { ERPC::EthereumSubscriptions.new(transport).subscribe("newHeads") }
    end
    assert_in_delta 0.05, error.timeout
  ensure
    transport&.close
  end

  def test_each_websocket_is_opened_at_its_documented_address
    client = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "test-secret"))
    opened = DEFAULTS.fetch("webSockets").to_h { |name, _address| [name, client.public_send(name).subscriptions.endpoint] }
    assert_equal DEFAULTS.fetch("webSockets"), opened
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

  # A client that asks its own node for each chain.
  def own_nodes(host)
    settings = ERPC::ClientConfig.instance_method(:initialize).parameters.map(&:last)
    node = ERPC::RpcEndpointConfig.new(http_url: "http://#{host}")
    with_websocket = ERPC::RpcEndpointConfig.new(http_url: "http://#{host}", websocket_url: "ws://#{host}")
    {
      **settings.grep(/_(rpc|http)\z/).to_h { |name| [name, node] },
      **%i[solana_rpc ethereum_rpc avalanche_c_rpc base_rpc].to_h { |name| [name, with_websocket] },
      sui_grpc_web: ERPC::SuiGrpcWebEndpointConfig.new(base_url: "http://#{host}")
    }
  end

  def recording_adapter
    FakeHttpAdapter.new { raise ERPC::TransportError, "recorded" }.tap do |adapter|
      adapter.define_singleton_method(:request_stream) { |**request| self.request(**request) }
    end
  end

  def chain_calls(client)
    evm = DEFAULTS.fetch("addresses").keys.select { |name| ERPC::Client.method_defined?(name) } - %w[account usage]
    evm.to_h { |name| [name, -> { client.public_send(name).rpc.eth_chain_id.send }] }.merge(
      "solana" => -> { client.solana.rpc.get_slot.send },
      "bitcoin" => -> { client.bitcoin.rpc.get_block_count.send },
      "near" => -> { client.near.rpc.status.send },
      "sui" => -> { client.sui.grpc.get_service_info.send },
      "tronWallet" => -> { client.tron.wallet.get_now_block.send }
    )
  end

  def service_calls(adapter, **setting)
    client = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "test-secret", **setting), http_adapter: adapter)
    cloud = ERPC::CloudClient.new(ERPC::CloudClientConfig.new(access_token: "test-secret", **setting), http_adapter: adapter)
    index = client.avalanche.index
    chain_calls(client).merge(
      "avalancheCChainBlocks" => -> { index.c_chain_blocks.raw("index.getLastAccepted").send },
      "avalanchePChainBlocks" => -> { index.p_chain_blocks.raw("index.getLastAccepted").send },
      "avalancheXChainBlocks" => -> { index.x_chain_blocks.raw("index.getLastAccepted").send },
      "avalancheXChainTransactions" => -> { index.x_chain_transactions.raw("index.getLastAccepted").send },
      "account" => -> { client.account.get_token_balance },
      "usage" => -> { client.usage.get_monthly_api_key_usage },
      "cloudUsage" => -> { cloud.usage.get_monthly_api_key_usage },
      "cloudCatalog" => -> { cloud.catalog.list },
      "cloudCredit" => -> { cloud.credit.get },
      "cloudResources" => -> { cloud.resources.list },
      "cloudResource" => -> { cloud.resources.get("vps1") },
      "cloudResourceStatus" => -> { cloud.resources.get_status("vps1") },
      **bridge_calls(adapter, **setting)
    )
  end

  # What a local bridge build starts from, with a quote that Mayan signed.
  def bridge_input(case_id)
    fixture = JSON.parse(File.read(File.join(FIXTURES, "mayan-swift-v2-local-build-cases.json")))
    entry = fixture.fetch("cases").find { |item| item.fetch("caseId") == case_id }
    quote = fixture.fetch("quotes").find { |item| item.fetch("quoteId") == entry.fetch("quoteId") }
    entry.fetch("context").except("quoteRef").merge("quote" => quote.fetch("normalizedQuote"))
  end

  # One call to each service of the bridge, 60 seconds before the deadline of a quote.
  def bridge_calls(adapter, **setting)
    source_swap = bridge_input("prepare-eurc-ethereum-to-solana")
    transfer = bridge_input("prepare-usdc-solana-to-ethereum")
    request = source_swap.fetch("quote").slice("sourceChainId", "destinationChainId", "sourceTokenDeploymentId",
                                               "destinationTokenDeploymentId", "amountIn", "slippageBps")
    local_build = { solana_rpc: { http_url: "https://node.example.test" } }
    bridge = ERPC::MayanSwiftV2BridgeClient.new({ local_build: local_build, **setting }, http_adapter: adapter)
    bridge.instance_variable_set(:@clock, -> { transfer.dig("quote", "deadline").to_i - 60 })
    {
      "bridgeQuote" => -> { bridge.quote_exact_input(request) },
      "bridgeStatus" => -> { bridge.get_status(TRANSACTION) },
      "bridgeSourceSwap" => -> { bridge.prepare_source_swap(source_swap) },
      "bridgeOwnNode" => lambda do
        plan = bridge.prepare_source_swap(transfer) # This sends no request.
        bridge.build_local_unsigned(transfer.merge("sourceSwapPlan" => plan))
      end
    }
  end
end
