# frozen_string_literal: true

require_relative "test_helper"

# A call without `.send` returns a request. When it is printed, it says how to send it.
class UnsentRequestTest < Minitest::Test
  VALUE = "a-value-of-the-caller"

  def test_a_request_says_how_to_send_it
    hosted = ERPC::Client.new(api_key: "the-api-key", endpoint: "https://gateway.example/a-path-of-the-caller")
    calls = %w[a b a c d].map { |name| { method: name, params: [VALUE] } }
    edge = "https://gateway.example/"
    base = "https://base.erpc.global/"
    near = "https://near.erpc.global/"
    final = ERPC::NearBlockReference.final
    [
      [hosted.solana.rpc.get_balance(VALUE), '"getBalance"', edge],
      [hosted.solana.rpc.raw("new", [VALUE]), '"new"', edge],
      [hosted.solana.rpc.batch(calls.first(3)), '"a", "b"', edge],
      [hosted.base.rpc.eth_get_code(VALUE, "latest"), '"eth_getCode"', base],
      [hosted.base.rpc.batch(calls.map { |call| call.transform_keys(&:to_s) }), '"a", "b", "c", ...', base],
      [hosted.base.rpc.batch([{}, { "params" => [VALUE] }]), "it", base],
      [hosted.bitcoin.rpc.get_block(VALUE), '"getblock"', edge],
      [hosted.bitcoin.rpc.decode_script(VALUE), '"decodescript"', edge],
      [hosted.near.rpc.view_account(VALUE, final), '"query"', near],
      [hosted.near.rpc.gas_price(VALUE), '"gas_price"', near],
      [hosted.tron.wallet.get_account(VALUE), '"/wallet/getaccount"', "https://tron.erpc.global/"],
      [hosted.sui.grpc.get_balance("0x2", VALUE), '"/sui.rpc.v2.StateService/GetBalance"', "https://sui.erpc.global/"],
      [hosted.sui.grpc.get_epoch({}), '"/sui.rpc.v2.LedgerService/GetEpoch"', "https://sui.erpc.global/"]
    ].each do |request, names, origin|
      text = "#<#{request.class}: call .send to send #{names} to #{origin.inspect}>"
      assert_equal [text, text], [request.inspect, request.to_s]
    end
  ensure
    hosted&.close
  end

  def test_a_batch_says_how_to_write_its_calls
    client = ERPC::Client.new(api_key: "key")
    rpc = client.solana.rpc
    [rpc.get_balance(VALUE), VALUE, :getSlot, [VALUE], nil].each do |call|
      error = assert_raises(ArgumentError) { rpc.batch([{ method: "getSlot" }, call]) }
      text = "write each call of a batch as { method: \"getSlot\", params: [] }, not as #{call.class}"
      assert_equal text, error.message
    end
    [rpc.get_balance(VALUE), VALUE, :getSlot, nil].product([rpc, client.solana.leaders]).each do |calls, namespace|
      error = assert_raises(ArgumentError) { namespace.batch(calls) }
      text = "write a batch as an array, as in [{ method: \"getSlot\", params: [] }], not as #{calls.class}"
      assert_equal text, error.message
    end
  ensure
    client&.close
  end

  def test_a_sui_request_checks_its_arguments_when_it_is_sent
    client = ERPC::Client.new(api_key: "key")
    request = client.sui.grpc.get_object("0x2", -1)
    assert_raises(ERPC::ConfigError) { request.send }
  ensure
    client&.close
  end

  # Without an endpoint: one that is not configured, and a transport of the caller.
  def test_a_request_without_an_endpoint
    node = ERPC::RpcEndpointConfig.new(http_url: "https://node.example")
    client = ERPC::Client.new(solana_rpc: node)
    [client.base.rpc.eth_chain_id, ERPC::PendingRpcRequest.new(Object.new, :eth_chainId, [], nil)].each do |request|
      assert_equal '#<ERPC::PendingRpcRequest: call .send to send "eth_chainId">', request.inspect
    end
  ensure
    client&.close
  end
end
