# frozen_string_literal: true

require_relative "test_helper"

# `request` and `batch` take a method by its wire name or by the name of the Ruby method.
class MethodNamesTest < Minitest::Test
  # Keeps what is sent, and answers every call with null.
  class Adapter
    attr_reader :sent

    def initialize = @sent = []

    def request(body:, **)
      @sent << calls = JSON.parse(body)
      answer = ->(call) { { "jsonrpc" => "2.0", "id" => call.fetch("id"), "result" => nil } }
      ERPC::HttpResponse.new(status: 200, body: JSON.generate(calls.is_a?(Array) ? calls.map(&answer) : answer.call(calls)))
    end

    # The way of Bitcoin.
    def request_stream(**request)
      yield 200, [request(**request).body]
    end
  end

  def setup
    @adapter = Adapter.new
    @erpc = ERPC::Client.new(api_key: "key", http_adapter: @adapter)
  end

  def teardown
    @erpc.close
  end

  def snake(name) = name.gsub(/(?<=[a-z0-9])(?=[A-Z])/, "_").downcase

  # Yields each namespace with JSON-RPC, and the wire name behind each of its Ruby names.
  def each_namespace
    { "SOLANA_RPC" => @erpc.solana.rpc, "SOLANA_DAS" => @erpc.solana.das, "SOLANA_HISTORY" => @erpc.solana.history,
      "SOLANA_LEADER" => @erpc.solana.leaders, "SOLANA_ANALYTICS" => @erpc.solana.analytics,
      "ETHEREUM_EXTRA_RPC" => @erpc.ethereum.rpc, "AVALANCHE_EXTRA_RPC" => @erpc.avalanche.rpc,
      "AVALANCHE_AVAX" => @erpc.avalanche.avax, "AVALANCHE_X_CHAIN" => @erpc.avalanche.x_chain,
      "AVALANCHE_P_CHAIN" => @erpc.avalanche.p_chain, "AVALANCHE_PROPOSER_VM" => @erpc.avalanche.proposer_vm,
      "AVALANCHE_INFO" => @erpc.avalanche.info, "AVALANCHE_INDEX" => @erpc.avalanche.index.x_chain_blocks }.each do |name, rpc|
      yield rpc, ERPC.const_get("#{name}_METHODS").to_h { |wire| [snake(wire.split(".").last), wire] }
    end
    %i[ethereum avalanche].each { |chain| yield @erpc.public_send(chain).rpc, ERPC::ETHEREUM_RPC_METHODS.to_h { |wire| [snake(wire), wire] } }
    %i[base arbitrum polygon bsc optimism kaia soneium monad hyperliquid arc robinhood tron near].each do |chain|
      yield @erpc.public_send(chain).rpc, ERPC.const_get("#{chain.upcase}_RPC_METHODS").to_h { |wire| [snake(wire), wire] }
    end
    # Bitcoin writes its names without breaks, so only the methods of the client have them.
    methods = @erpc.bitcoin.rpc.public_methods - @erpc.near.rpc.public_methods
    yield @erpc.bitcoin.rpc, methods.to_h { |name| [name.to_s, name.to_s.delete("_")] }
  end

  def sent_by(request)
    begin
      request.send
    rescue ERPC::InvalidResponseError
      # Not every method may answer null.
    end
    [@adapter.sent.pop].flatten.map { |call| call.values_at("method", "params") }
  end

  def test_request_takes_the_name_of_each_ruby_method
    each_namespace do |rpc, names|
      refute_empty names
      names.each do |name, wire|
        [name, name.to_sym, wire.split(".").last].each do |given|
          assert_equal [[wire, [7]]], sent_by(rpc.request(given, [7])), given
        end
      end
    end
  end

  def test_a_batch_takes_the_name_of_each_ruby_method
    each_namespace do |rpc, names|
      names.each do |name, wire|
        calls = [{ method: name, params: [7] }.freeze, { "method" => name, "params" => [7] }.freeze].freeze
        assert_equal [[wire, [7]]] * 2, sent_by(rpc.batch(calls)), name
      rescue ERPC::BatchPolicyError
        break assert_nil @adapter.sent.pop
      end
    end
    mixed = [{ method: "get_slot" }, { method: "get_program_accounts" }]
    assert_raises(ERPC::BatchPolicyError) { @erpc.solana.rpc.batch(mixed) }
  end

  def test_the_result_is_checked_for_either_name
    %w[eth_chainId eth_chain_id].each do |name|
      assert_raises(ERPC::InvalidResponseError) { @erpc.base.rpc.request(name).send }
    end
  end

  def test_an_unknown_name_is_refused_but_sent_in_a_batch
    [@erpc.solana.rpc, @erpc.base.rpc, @erpc.bitcoin.rpc].each do |rpc|
      ["new_method", "", nil, :new_method].each do |name|
        assert_match(/ is not in this namespace; /, assert_raises(ERPC::ConfigError) { rpc.request(name) }.message)
      end
      assert_equal [["new_method", [7]]], sent_by(rpc.batch([{ method: "new_method", params: [7] }]))
      assert_equal "batch calls require a method", assert_raises(ERPC::ConfigError) { rpc.batch([{ params: [] }]).send }.message
    end
    # The caller leaves out a prefix, so an unknown name is not one of the wire.
    prefixed = ERPC::RpcNamespace.new(Object.new, %w[x.getA], parameter_mode: :named, method_prefix: "x")
    assert_raises(ERPC::ConfigError) { prefixed.batch([{ method: "getB" }]) }
  end
end
