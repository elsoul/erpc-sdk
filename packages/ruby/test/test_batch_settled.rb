# frozen_string_literal: true

require_relative "test_helper"

# A batch that keeps the result of each call. The cases are the same in all five languages.
class BatchSettledTest < Minitest::Test
  SHARED = JSON.parse(File.read(File.expand_path("../../../registry/fixtures/batch-settled-cases.json", __dir__))).freeze
  KINDS = { "json-rpc" => ERPC::JsonRpcError, "invalid-response" => ERPC::InvalidResponseError, "http" => ERPC::HttpError }.freeze
  CHAINS = %i[arbitrum arc avalanche base bitcoin bsc ethereum hyperliquid kaia monad near optimism polygon robinhood solana soneium tron].freeze

  Adapter = Struct.new(:answer, :sent) do
    def request(**request)
      sent << JSON.parse(request.fetch(:body))
      answer.call(sent.last)
    end

    # Bitcoin reads its answers as a stream.
    def request_stream(**request)
      response = self.request(**request)
      yield(response.status, [response.body])
    end
  end

  # Every transport: Solana and Ethereum share one, TRON has that of the other EVM
  # chains, and NEAR and Bitcoin have their own.
  %i[solana ethereum tron near bitcoin].each do |chain|
    define_method("test_the_shared_cases_on_#{chain}") do
      SHARED.fetch("cases").each { |shared| check_case(chain, shared) }
    end
  end

  def test_every_chain_that_has_batches
    erpc = client(api_key: "hosted-secret") do |calls|
      good, bad, = calls
      [{ "id" => bad["id"], "error" => { "code" => -32_000, "message" => "no hosted-secret", "data" => ["hosted-secret"] } }, { "id" => good["id"], "result" => 7 }]
    end
    CHAINS.each do |chain|
      rpc = erpc.public_send(chain).rpc
      value, refused, omitted = rpc.batch(%w[a b c].map { |method| { method: method } }).send_settled
      assert_equal 7, value, chain
      assert_instance_of ERPC::JsonRpcError, refused, chain
      refute_match(/secret/, "#{refused.full_message} #{refused.data}", chain)
      assert_instance_of ERPC::InvalidResponseError, omitted, chain
      assert_equal 1, @adapter.sent.length, chain

      assert_equal [], rpc.batch([]).send_settled, chain
      assert_raises(ERPC::InvalidResponseError, chain) { rpc.batch([{ method: "a" }] * 257).send_settled }
      assert_equal 1, @adapter.sent.length, chain
      @adapter.sent.clear
    end
  end

  def test_a_call_can_be_an_object_of_the_caller
    erpc = client(api_key: "key") { |calls| calls.map { |call| { "id" => call["id"], "result" => call["method"] } } }
    CHAINS.each do |chain|
      calls = [{ method: "getSlot", params: [] }, { "method" => "getHealth" }].map { |call| CallForwarder.new(call) }
      assert_equal %w[getSlot getHealth], erpc.public_send(chain).rpc.batch(calls).send, chain
    end
  end

  def test_a_client_without_an_endpoint_for_the_chain
    ethereum = ERPC::RpcEndpointConfig.new(http_url: "https://node.example")
    erpc = client(ethereum_rpc: ethereum) { flunk "sent" }
    %i[bitcoin near solana].each do |chain|
      assert_raises(ERPC::NotConfiguredError, chain) { erpc.public_send(chain).rpc.batch([{ method: "a" }]).send_settled }
    end
  end

  private

  def teardown
    @client&.close
  end

  def client(status: 200, **config, &answer)
    @client&.close
    @adapter = Adapter.new(->(calls) { ERPC::HttpResponse.new(status: status, body: JSON.generate(answer.call(calls))) }, [])
    @client = ERPC::Client.new(ERPC::ClientConfig.new(**config), http_adapter: @adapter)
  end

  def check_case(chain, shared)
    id = "#{shared.fetch('caseId')} on #{chain}"
    settled, failure = shared.values_at("settled", "failure")
    batch = chain_client(chain, shared).rpc.batch(SHARED.fetch("calls"))
    if settled
      results = batch.send_settled
      assert_equal settled.length, results.length, id
      settled.zip(results) { |expected, result| assert_result(expected, result, id) }
      failure = settled.map { |expected| expected["error"] }.compact.first
    else
      assert_error(failure, assert_raises(ERPC::Error, id) { batch.send_settled }, id)
    end
    if failure
      assert_error(failure, assert_raises(ERPC::Error, id) { batch.send }, id)
    else
      assert_equal settled.map { |expected| expected.fetch("value") }, batch.send, id
    end
    assert_equal [SHARED.fetch("calls")] * 2, @adapter.sent.map { |calls| calls.map { |call| call.slice("method", "params") } }, id
  end

  def chain_client(chain, shared)
    url = "https://node.example"
    key = shared["apiKey"]
    config = key ? { api_key: key, endpoint: url } : { "#{chain}_rpc": ERPC::RpcEndpointConfig.new(http_url: url) }
    client(status: shared.fetch("status", 200), **config) do |calls|
      shared.fetch("body") do
        shared.fetch("response").map do |item|
          { "jsonrpc" => "2.0", "id" => item.key?("call") ? calls.fetch(item["call"]).fetch("id") : item.fetch("id") }.merge(item.slice("result", "error"))
        end
      end
    end.public_send(chain)
  end

  def assert_result(expected, result, id)
    return assert_error(expected.fetch("error"), result, id) if expected.key?("error")

    expected["value"].nil? ? assert_nil(result, id) : assert_equal(expected.fetch("value"), result, id)
  end

  def assert_error(expected, error, id)
    assert_instance_of KINDS.fetch(expected.fetch("kind")), error, id
    expected.slice("code", "status", "message", "data").each { |name, value| assert_equal value, error.public_send(name), id }
    refute_includes "#{error.full_message} #{error.data}", expected["hidden"], id if expected["hidden"]
  end
end
