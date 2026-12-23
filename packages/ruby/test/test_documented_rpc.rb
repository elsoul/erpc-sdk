# frozen_string_literal: true

require_relative "test_helper"

class DocumentedRpcTest < Minitest::Test
  VECTORS = JSON.parse(File.read(File.expand_path("../../../registry/fixtures/documented-rpc-vectors.json", __dir__)))
  CLIENTS = VECTORS.fetch("clients")
  METHODS = VECTORS.fetch("methods").to_h { |method| [method.fetch("wireOperation"), method] }

  def setup
    @sent = []
    @paths = []
    @clients = []
  end

  def teardown
    @clients.each(&:close)
  end

  # Answers every call with the block's value and a batch in reverse order.
  def client(config = ERPC::ClientConfig.new(api_key: "documented-key"), &respond)
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      @sent << body
      @paths << URI.parse(request.fetch(:url)).path
      reply = ->(call) { { "jsonrpc" => "2.0", "id" => call.fetch("id"), **respond.call(call) } }
      answer = body.is_a?(Array) ? body.map(&reply).reverse : reply.call(body)
      ERPC::HttpResponse.new(status: 200, body: JSON.generate(answer))
    end
    ERPC::Client.new(config, http_adapter: adapter).tap { |erpc| @clients << erpc }
  end

  def each_chain(erpc)
    CLIENTS.each do |entry|
      chain = entry.fetch("namespace").delete_suffix(".rpc")
      yield erpc.public_send(chain).rpc, entry, chain
    end
  end

  def test_each_chain_offers_exactly_the_documented_methods_and_sends_each_once
    erpc = client { |call| { "result" => JSON.parse(METHODS.fetch(call.fetch("method")).fetch("resultJson")) } }
    each_chain(erpc) do |rpc, entry, chain|
      wire_operations = entry.fetch("wireOperations")
      methods = METHODS.values_at(*wire_operations)
      names = methods.map { |method| method.dig("publicNames", "ruby").to_sym }
      assert_equal wire_operations, ERPC.const_get("#{chain.upcase}_RPC_METHODS")
      assert_equal (names + %i[endpoint raw request batch]).sort, (rpc.public_methods - Object.new.public_methods).sort, chain
      methods.zip(names) do |method, name|
        [method.fetch("params"), method.fetch("params").first(method.fetch("requiredCount"))].each do |params|
          @sent.clear
          assert_equal JSON.parse(method.fetch("resultJson")), rpc.public_send(name, *params).send
          assert_equal [[method.fetch("wireOperation"), params]], @sent.map { |call| call.values_at("method", "params") }
        end
      end
    end
  end

  def test_ethereum_and_avalanche_send_their_other_methods_once_to_their_chain
    erpc = client { |call| { "result" => JSON.parse(METHODS.fetch(call.fetch("method")).fetch("resultJson")) } }
    paths = { "avalanche" => "/ava/ext/bc/C/rpc", "ethereum" => "/eth" }
    VECTORS.fetch("extras").each do |entry|
      chain = entry.fetch("namespace").delete_suffix(".rpc")
      wire_operations = entry.fetch("wireOperations")
      assert_equal wire_operations, ERPC.const_get("#{chain.upcase}_EXTRA_RPC_METHODS")
      METHODS.values_at(*wire_operations).each do |method|
        [method.fetch("params"), method.fetch("params").first(method.fetch("requiredCount"))].each do |params|
          @sent.clear
          rpc = erpc.public_send(chain).rpc
          assert_equal JSON.parse(method.fetch("resultJson")), rpc.public_send(method.dig("publicNames", "ruby"), *params).send
          assert_equal [[method.fetch("wireOperation"), params]], @sent.map { |call| call.values_at("method", "params") }
          assert_equal paths.fetch(chain), @paths.last
        end
      end
    end
    refute_respond_to erpc.avalanche.rpc, :trace_call
  end

  def test_avalanche_sends_a_native_raw_call_to_the_shared_path
    erpc = client { { "result" => "0x1" } }
    erpc.avalanche.rpc.batch([{ method: "eth_chainId" }, { method: "eth_accounts" }]).send
    erpc.avalanche.rpc.raw("platform.getHeight", {}).send
    erpc.avalanche.p_chain.get_height.send
    assert_equal ["/ava/ext/bc/C/rpc", "/ava", "/ava"], @paths
  end

  def test_the_clients_that_were_base_rpc_objects_still_are
    erpc = client
    others = %i[polygon bsc optimism kaia soneium monad hyperliquid arc robinhood tron]
    others.each { |chain| assert_kind_of ERPC::BaseRpc, erpc.public_send(chain).rpc, chain }
    refute_respond_to erpc.tron.rpc, :eth_send_raw_transaction
    refute_respond_to erpc.polygon.rpc, :eth_simulate_v1
  end

  def test_an_unknown_method_name_is_a_no_method_error
    erpc = client { { "result" => "0x" } }
    assert_raises(NoMethodError) { erpc.polygon.rpc.kaia_block_number }
    assert_raises(ERPC::ConfigError) { erpc.polygon.rpc.request("kaia_blockNumber", []) }
    assert_empty @sent
  end

  def test_a_frozen_namespace_still_knows_both_styles_of_name
    rpc = client { { "result" => 5 } }.solana.rpc.freeze
    assert_respond_to rpc, :get_slot
    assert_equal [5, 5], [rpc.getSlot.send, rpc.get_slot.send]
  end

  def test_a_frozen_transport_still_tells_its_endpoint
    hosted = client { { "result" => 5 } }
    own_node = ERPC::RpcEndpointConfig.new(http_url: "https://node.example/path")
    own = client(ERPC::ClientConfig.new(solana_rpc: own_node)) { { "result" => 5 } }
    {
      hosted.solana.rpc => "https://edge.erpc.global/", hosted.base.rpc => "https://base.erpc.global/",
      own.solana.rpc => "https://node.example/path", own.base.rpc => ""
    }.each do |rpc, endpoint|
      rpc.instance_variable_get(:@transport).freeze
      assert_equal endpoint, rpc.endpoint
    end
  end

  def test_batch_keeps_call_order_and_refuses_one_above_the_limit
    erpc = client { |call| { "result" => "#{call.fetch("method")}-#{call.fetch("id")}" } }
    each_chain(erpc) do |rpc, entry, chain|
      @sent.clear
      limit = entry.fetch("batchLimit")
      calls = Array.new(limit) { |index| { method: index.even? ? "eth_chainId" : "custom_method", params: [index] } }
      expected = calls.each_with_index.map { |call, index| "#{call.fetch(:method)}-#{index + 1}" }
      assert_equal expected, rpc.batch(calls).send, chain
      assert_raises(ERPC::InvalidResponseError) { rpc.batch(calls + calls.first(1)).send }
      assert_equal [], rpc.batch([]).send
      assert_equal 1, @sent.length, chain
    end
  end

  def test_a_skipped_middle_argument_is_sent_as_null
    erpc = client { { "result" => "0x" } }
    override = { "0xabc" => { "balance" => "0x1" } }
    erpc.polygon.rpc.eth_call({ "to" => "0xabc" }, nil, override).send
    assert_equal [{ "to" => "0xabc" }, nil, override], @sent.first.fetch("params")
  end

  def test_a_result_of_the_wrong_json_type_is_rejected_but_returned_by_raw
    wrong = { "hex" => 1, "nullable-hex" => 1, "string" => 1, "boolean" => "0x1", "address-list" => ["0x1", 1] }
    result = nil
    erpc = client { { "result" => result } }
    [erpc.kaia.rpc, erpc.base.rpc].each do |rpc|
      METHODS.each_value do |method|
        name = method.dig("publicNames", "ruby")
        next unless wrong.key?(method.fetch("result")) && rpc.respond_to?(name)

        result = wrong.fetch(method.fetch("result"))
        params = method.fetch("params")
        assert_raises(ERPC::InvalidResponseError, name) { rpc.public_send(name, *params).send }
        assert_equal result, rpc.raw(method.fetch("wireOperation"), params).send
      end
    end
  end

  def test_request_and_raw_follow_the_ethereum_client
    erpc = client { { "result" => "0x10" } }
    [erpc.ethereum.rpc, erpc.monad.rpc].each do |rpc|
      @sent.clear
      assert_equal 16, rpc.request("eth_chainId", [], decoder: ->(value) { Integer(value) }).send
      assert_equal 16, rpc.raw("custom_method", decoder: ->(value) { Integer(value) }).send
      assert_equal [], @sent.first.fetch("params")
      refute @sent.last.key?("params")
      assert_raises(ERPC::ConfigError) { rpc.raw("") }
    end
  end

  def test_fractional_results_match_the_ethereum_client
    erpc = client { { "result" => { "gasUsedRatio" => [0.25], "height" => 9_007_199_254_740_993 } } }
    params = ["0x1", "latest", []]
    expected = erpc.ethereum.rpc.eth_fee_history(*params).send
    result = erpc.soneium.rpc.eth_fee_history(*params).send
    assert_equal expected, result
    assert_instance_of Float, result.fetch("gasUsedRatio").first
  end

  def test_raw_and_batch_errors_carry_no_credential
    endpoint = ERPC::RpcEndpointConfig.new(
      http_url: "https://node.example/path-secret?token=query-secret",
      headers: { "authorization" => "Bearer header-secret" }
    )
    echo = "path-secret query-secret header-secret hosted-secret"
    [ERPC::ClientConfig.new(arc_rpc: endpoint), ERPC::ClientConfig.new(api_key: "hosted-secret")].each do |config|
      message = config.api_key || echo
      rpc = client(config) { { "error" => { "code" => -32_000, "message" => message, "data" => [message] } } }.arc.rpc
      [rpc.raw("custom_method"), rpc.batch([{ method: "eth_chainId" }]), rpc.eth_send_raw_transaction("0x01")].each do |pending|
        error = assert_raises(ERPC::JsonRpcError) { pending.send }
        leaked = config.api_key ? /hosted-secret/ : /(?:path|query|header)-secret/
        refute_match leaked, "#{error.message} #{error.data} #{error.full_message} #{pending.inspect}"
      end
    end
    assert_equal 6, @sent.length
  end

  def test_only_base_accepts_a_websocket_url
    endpoint = ERPC::RpcEndpointConfig.new(http_url: "https://node.example", websocket_url: "wss://node.example")
    chains = CLIENTS.map { |entry| entry.fetch("namespace").delete_suffix(".rpc") } + %w[bitcoin near]
    accepted = chains.select do |chain|
      ERPC::ClientConfig.new("#{chain}_rpc": endpoint)
    rescue ERPC::ConfigError
      false
    end
    assert_equal ["base"], accepted
  end
end
