# frozen_string_literal: true

require_relative "test_helper"

# The documented Bitcoin and NEAR methods and the TRON HTTP API.
class ServiceRpcTest < Minitest::Test
  VECTORS = JSON.parse(File.read(File.expand_path("../../../registry/fixtures/documented-rpc-vectors.json", __dir__)))
  SERVICES = VECTORS.fetch("services")
  # The methods of earlier releases, which have tests of their own.
  RELEASED = {
    "bitcoin-extended" => %i[
      estimate_smart_fee get_best_block_hash get_block get_blockchain_info get_block_count get_block_hash
      get_block_header get_mempool_info get_network_info get_raw_mempool get_raw_transaction get_tx_out
    ],
    "near-extended" => %i[status block view_account]
  }.freeze
  ACCESS_KEY_MEMBERS = { "accountId" => :account_id, "publicKey" => :public_key }.freeze
  NEAR_ARGUMENTS = {
    "near-access-keys" => lambda do |keys|
      keys.map { |key| ERPC::NearAccessKeyReference.new(**key.transform_keys(ACCESS_KEY_MEMBERS)) }
    end,
    "near-block" => lambda do |reference|
      ERPC::NearBlockReference.new(reference.key?("finality") ? :finality : :block_id, reference.values.first)
    end,
    "near-chunk" => lambda do |chunk|
      chunk.key?("chunkId") ? ERPC::NearChunkReference.from_hash(chunk["chunkId"]) : ERPC::NearChunkReference.in_block(*chunk.values)
    end,
    "near-epoch" => lambda do |epoch|
      epoch.key?("epochId") ? ERPC::NearEpochReference.from_id(epoch["epochId"]) : ERPC::NearEpochReference.at_block(epoch["blockId"])
    end,
    "near-transaction" => lambda do |transaction|
      if transaction.key?("hash")
        ERPC::NearTransactionReference.from_hash(*transaction.values)
      else
        ERPC::NearTransactionReference.signed(transaction["signedTxBase64"])
      end
    end
  }.freeze

  # Bitcoin reads its answers as a stream.
  class Adapter < FakeHttpAdapter
    def request_stream(**request)
      response = self.request(**request)
      yield(response.status, [response.body])
    end
  end

  def setup
    @clients = []
  end

  def teardown
    @clients.each(&:close)
  end

  # Answers every call with the JSON text of the block, and a batch in reverse order.
  def client(config = ERPC::ClientConfig.new(api_key: "service-key"), status: 200)
    @adapter = Adapter.new do |request|
      call = JSON.parse(request.fetch(:body))
      text = call.is_a?(Array) ? "[#{call.map { |item| yield item }.reverse.join(",")}]" : yield(call)
      ERPC::HttpResponse.new(status: status, body: text)
    end
    ERPC::Client.new(config, http_adapter: @adapter).tap { |erpc| @clients << erpc }
  end

  # A JSON-RPC answer, or the bare result where the call has no envelope.
  def envelope(call, result)
    call.key?("jsonrpc") ? %({"jsonrpc":"2.0","id":#{call.fetch("id")},"result":#{result}}) : result
  end

  def surface(erpc, service)
    {
      "bitcoin-extended" => erpc.bitcoin.rpc, "near-extended" => erpc.near.rpc,
      "tron-wallet" => erpc.tron.wallet, "tron-wallet-solidity" => erpc.tron.wallet_solidity
    }.fetch(service.fetch("methodSetId"))
  end

  def arguments(method)
    method.fetch("arguments").zip(method.fetch("parameterTypes")).map do |value, type|
      NEAR_ARGUMENTS.fetch(type, :itself.to_proc).call(value)
    end
  end

  def last_body
    JSON.parse(@adapter.requests.last.fetch(:body))
  end

  def test_each_service_offers_exactly_the_documented_methods
    erpc = client { "{}" }
    SERVICES.each do |service|
      names = service.fetch("methods").map { |method| method.dig("publicNames", "ruby").to_sym }
      names += RELEASED.fetch(service.fetch("methodSetId"), [])
      names += service.fetch("batchLimit") ? %i[endpoint raw request batch] : %i[endpoint]
      assert_equal names.sort, (surface(erpc, service).public_methods - Object.new.public_methods).sort
    end
  end

  def test_each_method_is_sent_once_with_its_documented_parameters
    result = nil
    erpc = client { |call| envelope(call, result) }
    SERVICES.each do |service|
      service.fetch("methods").each do |method|
        name = method.dig("publicNames", "ruby")
        result = method.fetch("resultJson")
        given = arguments(method)
        [[given, "params"], [given.first(method.fetch("requiredCount")), "requiredParams"]].each do |values, params|
          @adapter.requests.clear
          assert_equal JSON.parse(result), surface(erpc, service).public_send(name, *values).send, name
          assert_equal 1, @adapter.requests.length, name
          if service.fetch("batchLimit")
            assert_equal [method.fetch("wireOperation"), method.fetch(params)], last_body.values_at("method", "params"), name
          else
            url = "https://tron.erpc.global#{method.fetch("wireOperation")}?api-key=service-key"
            assert_equal [url, method.fetch(params)], [@adapter.requests.last.fetch(:url), last_body], name
          end
        end
      end
    end
  end

  def test_a_typed_result_of_the_wrong_json_type_is_rejected
    result = nil
    erpc = client { |call| envelope(call, result) }
    SERVICES.each do |service|
      service.fetch("methods").reject { |method| method.fetch("result") == "json" }.each do |method|
        name = method.dig("publicNames", "ruby")
        ['{"unexpected":1}', "[1]", "1.0"].each do |wrong|
          result = wrong
          assert_raises(ERPC::InvalidResponseError, name) { surface(erpc, service).public_send(name, *arguments(method)).send }
        end
      end
    end
  end

  def test_generic_calls_keep_every_digit_and_request_refuses_an_unknown_name
    erpc = client { |call| envelope(call, '{"height":18446744073709551616,"rate":0.10000000000000000001}') }
    expected = { "height" => 18_446_744_073_709_551_616, "rate" => BigDecimal("0.10000000000000000001") }
    { erpc.bitcoin.rpc => "getblock", erpc.near.rpc => "status" }.each do |rpc, documented|
      [rpc.request(documented), rpc.raw("custom_method")].each { |pending| assert_equal expected, pending.send }
      assert_equal ["custom_method", []], last_body.values_at("method", "params")
      assert_equal [expected], rpc.batch([{ method: documented }]).send
      assert_raises(ERPC::ConfigError) { rpc.request("custom_method") }
    end
  end

  def test_batch_keeps_call_order_and_refuses_one_above_the_limit
    erpc = client { |call| envelope(call, %("#{call.fetch("method")}-#{call.fetch("params")}")) }
    [erpc.bitcoin.rpc, erpc.near.rpc].each do |rpc|
      @adapter.requests.clear
      calls = Array.new(100) { |index| { method: "call#{index}", params: [index] } }
      assert_equal Array.new(100) { |index| "call#{index}-[#{index}]" }, rpc.batch(calls).send
      assert_raises(ERPC::InvalidResponseError) { rpc.batch(calls + calls.first(1)).send }
      assert_equal [], rpc.batch([]).send
      assert_equal 1, @adapter.requests.length
    end
  end

  def test_a_batch_answer_must_hold_every_id_once
    answers = {
      '[{"jsonrpc":"2.0","id":1,"result":"x"},{"jsonrpc":"2.0","id":1,"result":"x"}]' => ERPC::InvalidResponseError,
      '[{"jsonrpc":"2.0","id":1,"result":"x"}]' => ERPC::InvalidResponseError,
      '[{"jsonrpc":"2.0","id":1,"result":"x"},{"jsonrpc":"2.0","id":2,"result":"x"},{"jsonrpc":"2.0","id":3,"result":"x"}]' =>
        ERPC::InvalidResponseError,
      '{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"batch refused"}}' => ERPC::JsonRpcError
    }
    answers.each do |text, error|
      adapter = Adapter.new { ERPC::HttpResponse.new(status: 200, body: text) }
      erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "service-key"), http_adapter: adapter)
      @clients << erpc
      [erpc.bitcoin.rpc, erpc.near.rpc].each do |rpc|
        assert_raises(error) { rpc.batch([{ method: "a" }, { method: "b" }]).send }
      end
    end
  end

  def test_errors_of_single_and_batch_calls_carry_no_credential
    endpoint = ERPC::RpcEndpointConfig.new(
      http_url: "https://node.example/path-secret?token=query-secret",
      headers: { "authorization" => "Bearer header-secret" }
    )
    [ERPC::ClientConfig.new(bitcoin_rpc: endpoint, near_rpc: endpoint), ERPC::ClientConfig.new(api_key: "hosted-secret")].each do |config|
      echo = config.api_key || "path-secret query-secret header-secret"
      erpc = client(config) do |call|
        %({"jsonrpc":"2.0","id":#{call.fetch("id")},"error":{"code":-32000,"message":"#{echo}","data":["#{echo}"]}})
      end
      { erpc.bitcoin.rpc => :get_difficulty, erpc.near.rpc => :network_info }.each do |rpc, name|
        [rpc.public_send(name), rpc.batch([{ method: "a" }])].each do |pending|
          error = assert_raises(ERPC::JsonRpcError) { pending.send }
          refute_match(/-secret/, "#{error.full_message} #{error.data}")
        end
      end
    end
  end

  def test_errors_carry_no_spelling_of_a_direct_endpoint_credential
    endpoint = ERPC::RpcEndpointConfig.new(
      http_url: "https://node.example/evm/1/%FF/alpha+one%2Ftwo?bravo%2Fthree&key=charlie%2Ffour&tag=fox6",
      headers: { "Authorization" => "Token delta-five", "X-Node-Key" => "Bearer echo-six" }
    )
    echoes = %w[
      alpha+one%2Ftwo alpha+one/two alpha%2Bone%2ftwo bravo%2Fthree bravo/three charlie%2Ffour charlie/four delta-five echo-six
      fox6 %3Dfox6 %2Ffox6 \\u0026fox6 \\nfox6
    ]
    revert = "0x08c379a0#{"1".rjust(64, "0")}"
    failure = { "jsonrpc" => "2.0", "error" => { "code" => -32_000, "message" => echoes.join(" "), "data" => [revert, *echoes] } }
    whole_batch = false
    adapter = Adapter.new do |request|
      call = JSON.parse(request.fetch(:body))
      answer = if call.is_a?(Array) && !whole_batch
                 call.map { |item| failure.merge("id" => item["id"]) }
               else
                 failure.merge("id" => call.is_a?(Hash) ? call["id"] : nil)
               end
      ERPC::HttpResponse.new(status: 200, body: JSON.generate(answer))
    end
    chains = %i[avalanche bitcoin ethereum near polygon solana tron]
    config = ERPC::ClientConfig.new(
      **chains.to_h { |chain| [chain == :avalanche ? :avalanche_c_rpc : :"#{chain}_rpc", endpoint] }
    )
    @clients << (erpc = ERPC::Client.new(config, http_adapter: adapter))
    [false, true].each do |whole|
      whole_batch = whole
      chains.each do |chain|
        rpc = erpc.public_send(chain).rpc
        [rpc.raw("a"), rpc.batch([{ method: "a" }])].each do |pending|
          error = assert_raises(ERPC::JsonRpcError) { pending.send }
          assert_equal revert, error.data.first, chain
          refute_match(/alpha|bravo|charlie|delta|echo|fox6/, "#{error.full_message} #{error.data}", chain)
        end
      end
    end
  end

  def test_an_invalid_utf8_message_still_raises_a_json_rpc_error
    adapter = Adapter.new do
      ERPC::HttpResponse.new(status: 200, body: "{\"jsonrpc\":\"2.0\",\"id\":1,\"error\":{\"code\":-32000,\"message\":\"bad \xFF byte\"}}")
    end
    @clients << (erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "documented-key"), http_adapter: adapter))
    %i[ethereum polygon solana].each do |chain|
      error = assert_raises(ERPC::JsonRpcError, chain.to_s) { erpc.public_send(chain).rpc.raw("a").send }
      assert_equal "bad \uFFFD byte", error.message, chain
    end
  end

  def test_every_form_of_a_near_reference_has_its_wire_form
    erpc = client { |call| envelope(call, "{}") }
    rpc = erpc.near.rpc
    callers = {
      "near-access-keys" => ->(keys) { rpc.experimental_single_access_key_changes(keys, ERPC::NearBlockReference.final) },
      "near-block" => ->(block) { rpc.view_code("alice.near", block) },
      "near-block-id" => ->(block_id) { rpc.experimental_validators_ordered(block_id) },
      "near-chunk" => ->(chunk) { rpc.chunk(chunk) },
      "near-epoch" => ->(epoch) { rpc.validators(epoch) },
      "near-transaction" => ->(transaction) { rpc.tx(transaction) },
      "near-wait-until" => ->(status) { rpc.send_tx("c2lnbmVk", status) }
    }
    VECTORS.fetch("nearSelectors").each do |type, forms|
      forms.each do |form|
        callers.fetch(type).call(NEAR_ARGUMENTS.fetch(type, :itself.to_proc).call(form.fetch("argument"))).send
        assert_operator last_body.fetch("params"), :>=, form.fetch("params")
      end
    end
  end

  def test_a_near_argument_of_no_form_or_two_is_refused_before_sending
    rpc = client { "{}" }.near.rpc
    final = ERPC::NearBlockReference.final
    [
      -> { ERPC::NearChunkReference.new(chunk_id: "a", block_id: "b", shard_id: 0) },
      -> { ERPC::NearChunkReference.new(block_id: "b") },
      -> { ERPC::NearChunkReference.in_block(1, -1) },
      -> { ERPC::NearEpochReference.new },
      -> { ERPC::NearEpochReference.from_id("") },
      -> { ERPC::NearTransactionReference.new(hash: "a") },
      -> { ERPC::NearAccessKeyReference.new(account_id: "alice.near", public_key: nil) },
      -> { rpc.chunk({ "chunk_id" => "a" }) },
      -> { rpc.tx(ERPC::NearChunkReference.from_hash("a")) },
      -> { rpc.experimental_single_access_key_changes([{ "account_id" => "a" }], final) },
      -> { rpc.send_tx("c2lnbmVk", "SOON") },
      -> { rpc.gas_price(-1) },
      -> { rpc.view_state("alice.near", "", final, 18_446_744_073_709_551_616) }
    ].each_with_index { |call, index| assert_raises(ERPC::ConfigError, index.to_s, &call) }
    assert_empty @adapter.requests
  end

  def test_an_omitted_argument_before_a_given_one_is_null_by_position_and_left_out_by_name
    erpc = client { |call| envelope(call, "{}") }
    erpc.bitcoin.rpc.get_chain_tx_stats(nil, "hash").send
    assert_equal [nil, "hash"], last_body.fetch("params")
    erpc.near.rpc.view_access_key_list("alice.near", ERPC::NearBlockReference.final, nil, "after").send
    refute last_body.fetch("params").key?("limit")
  end

  def test_tron_http_keeps_every_digit_in_both_directions
    erpc = client { '{"balance":9223372036854775807,"ratio":0.12345678901234567890123}' }
    result = erpc.tron.wallet.trigger_constant_contract({ call_value: 9_223_372_036_854_775_807 }).send
    assert_equal({ "balance" => 9_223_372_036_854_775_807, "ratio" => BigDecimal("0.12345678901234567890123") }, result)
    assert_equal '{"call_value":9223372036854775807}', @adapter.requests.last.fetch(:body)
    assert_raises(ERPC::ConfigError) { erpc.tron.wallet.broadcast_transaction("0a02") }
  end

  def test_tron_http_direct_endpoint_keeps_its_query_and_sends_only_its_headers
    config = ERPC::ClientConfig.new(
      tron_http: ERPC::RpcEndpointConfig.new(
        http_url: "https://node.example/v1/path-secret?token=a%2Fb", headers: { "x-node" => "header-secret" }
      ),
      headers: { "x-global" => "1" }
    )
    erpc = client(config) { "{}" }
    erpc.tron.wallet_solidity.get_now_block.send
    request = @adapter.requests.fetch(0)
    assert_equal "https://node.example/v1/path-secret/walletsolidity/getnowblock?token=a%2Fb", request.fetch(:url)
    assert_equal %w[accept content-type x-node], request.fetch(:headers).keys.sort
    assert_equal "https://node.example/", erpc.tron.wallet.endpoint
    refute_match(/secret|a%2Fb/, "#{erpc.tron.wallet.inspect} #{erpc.tron.wallet.get_now_block.inspect}")
    websocket = ERPC::RpcEndpointConfig.new(http_url: "https://node.example", websocket_url: "wss://node.example")
    assert_raises(ERPC::ConfigError) { ERPC::ClientConfig.new(tron_http: websocket) }
  end

  def test_tron_http_stays_unconfigured_without_an_endpoint_of_its_own
    node = ERPC::RpcEndpointConfig.new(http_url: "https://node.example/jsonrpc")
    [ERPC::ClientConfig.new(api_key: "service-key", tron_rpc: node), ERPC::ClientConfig.new(near_rpc: node)].each do |config|
      tron = client(config) { "{}" }.tron
      [tron.wallet, tron.wallet_solidity].each do |wallet|
        error = assert_raises(ERPC::NotConfiguredError) { wallet.get_now_block.send }
        assert_equal ["tron.wallet", ""], [error.namespace, wallet.endpoint]
      end
      assert_empty @adapter.requests
    end
    released_form = ERPC::TronClient.new(Struct.new(:endpoint).new("https://node.example/"))
    assert_raises(ERPC::NotConfiguredError) { released_form.wallet.get_now_block.send }
  end

  def test_tron_http_reports_a_failure_once_and_returns_an_answer_that_names_an_error
    error = assert_raises(ERPC::HttpError) { client(status: 502) { "service-key" }.tron.wallet.broadcast_hex("00").send }
    assert_equal 502, error.status
    refute_includes error.full_message, "service-key"
    assert_equal 1, @adapter.requests.length
    erpc = client { '{"Error":"bad address"}' }
    assert_equal({ "Error" => "bad address" }, erpc.tron.wallet.get_account("41").send)
  end
end
