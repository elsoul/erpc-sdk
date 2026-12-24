# frozen_string_literal: true

require_relative "test_helper"
require_relative "keep_alive_server"
require "minitest/mock"

# The connections of a whole client, over a real server.
class ClientConnectionsTest < Minitest::Test
  CALLS = {
    solana: ->(client) { client.solana.rpc.get_slot.send },
    ethereum: ->(client) { client.ethereum.rpc.eth_block_number.send },
    bitcoin: ->(client) { client.bitcoin.rpc.get_block_count.send },
    avalanche: ->(client) { client.avalanche.rpc.eth_chain_id.send },
    sui: ->(client) { client.sui.grpc.get_service_info.send },
    rest: ->(client) { client.usage.get_monthly_api_key_usage }
  }.freeze
  USAGE = { "apiKeys" => [], "chains" => [], "hasStrandedUsage" => false, "keyCount" => 0, "totalCount" => 0,
            "totalCredits" => 0, "updatedAt" => nil, "yearMonth" => "2026-08" }.freeze

  def teardown
    @server&.stop
  end

  def start(&answer)
    @server = KeepAliveServer.new(&answer || method(:answer))
  end

  def answer(request, _socket)
    return KeepAliveServer.answer(service_info, headers: ["Content-Type: application/grpc-web+proto"]) if request.path.include?("sui.rpc")

    body = request.body.empty? ? { "success" => true, "message" => USAGE } : { "jsonrpc" => "2.0", "id" => JSON.parse(request.body)["id"], "result" => 7 }
    KeepAliveServer.answer(JSON.generate(body))
  end

  def service_info
    codec = ERPC.const_get(:SuiProto, true)
    payload = codec.encode_string(1, "chain") + codec.encode_string(2, "mainnet") + codec.encode_u64(3, 1) +
              codec.encode_u64(4, 2) + codec.encode_key(5, 2) + codec.encode_varint(0) + codec.encode_u64(6, 0) + codec.encode_u64(7, 0)
    trailer = "grpc-status: 0\r\n"
    ["\x00".b, [payload.bytesize].pack("N"), payload, "\x80".b, [trailer.bytesize].pack("N"), trailer].join.b
  end

  def client(solana_rpc: nil, **options)
    url = @server.url
    ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key", endpoint: url, avalanche_endpoint: url, sui_endpoint: url,
                                            user_endpoint: url, solana_rpc: solana_rpc, timeout: 5), **options)
  end

  def test_every_chain_of_a_client_uses_the_same_connection
    start
    erpc = client
    2.times { CALLS.each_value { |call| call.call(erpc) } }
    assert_equal [1] * 12, @server.connections
  end

  def test_a_refusal_that_was_read_to_its_end_keeps_the_connection
    start { KeepAliveServer.answer('{"message":"slow down"}', status: "429 Too Many Requests", headers: ["Retry-After: 3"]) }
    erpc = client
    CALLS.each do |name, call|
      error = assert_raises(ERPC::HttpError, name.to_s) { call.call(erpc) }
      assert_equal [429, 3, "slow down", nil], [error.status, error.retry_after, error.reason, error.cause], name
    end
    assert_equal [1] * CALLS.size, @server.connections
  end

  # The origin of every HTTP URL that an object holds, at any depth.
  def origins_in(object, seen = {}.compare_by_identity)
    return [] if seen[object]

    seen[object] = true
    return object.match?(%r{\Ahttps?://}) ? [ERPC::URLs.origin(object)] : [] if object.is_a?(String)

    parts = object.is_a?(Enumerable) ? object.to_a : object.instance_variables.map { |name| object.instance_variable_get(name) }
    parts.flat_map { |part| origins_in(part, seen) }.uniq
  end

  # A new host of ERPC belongs to the defaults in config.rb and to the example in the README. The API
  # of another company does not.
  def test_a_client_keeps_the_connections_to_every_host_that_it_calls_by_default
    keep_open = []
    adapter = ->(**options) { keep_open.concat(options.fetch(:keep_open)) && Object.new }
    erpc = ERPC::NetHttpAdapter.stub(:new, adapter) { ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key")) }
    kept = keep_open.map { |url| ERPC::URLs.origin(url) }.uniq
    assert_equal origins_in(erpc).sort, kept.sort
    assert_empty kept.grep_v(%r{\Ahttps://[a-z-]+\.erpc\.global/\z})
    names = File.read(File.expand_path("../README.md", __dir__), encoding: "UTF-8")[/^hosts = %w\[(.+?)\]/m, 1].split
    assert_equal kept.sort, names.map { |name| "https://#{name}.erpc.global/" }.sort
  end

  # A node may close its connections without a word: right after an answer, or when the next
  # request arrives.
  def test_a_node_of_the_caller_that_closes_in_silence_never_fails_a_call
    [true, false].each do |at_once|
      answered = []
      node = KeepAliveServer.new do |request, socket|
        next socket.close if answered.include?(request.connection)

        answered << request.connection
        socket.write(answer(request, socket))
        socket.close if at_once
      end
      start
      erpc = client(solana_rpc: ERPC::RpcEndpointConfig.new(http_url: node.url))
      assert_equal [7] * 100, Array.new(100) { CALLS.fetch(:solana).call(erpc) }
      2.times { CALLS.fetch(:ethereum).call(erpc) }
      assert_equal [(1..100).to_a, [1, 1]], [node.connections, @server.connections]
      [node, @server].each(&:stop)
    end
  end

  # How to create each kind of client, and a call on it.
  def closable_clients
    cloud = ERPC::CloudClientConfig.new(access_token: "token", endpoint: @server.url)
    {
      client: [->(**options) { client(**options) }, CALLS.fetch(:solana)],
      cloud: [->(**options) { ERPC::CloudClient.new(cloud, **options) }, ->(erpc) { erpc.usage.get_monthly_api_key_usage }]
    }
  end

  def test_close_ends_the_idle_connections_and_later_calls_keep_none
    %i[client cloud].each do |name|
      start
      create, call = closable_clients.fetch(name)
      erpc = create.call
      2.times { call.call(erpc) }
      assert_empty @server.closed, name
      erpc.close
      assert_equal 1, @server.wait_closed, name
      call.call(erpc)
      assert_equal 2, @server.wait_closed, name
      assert_equal [1, 1, 2], @server.connections, name
      @server.stop
    end
  end

  def test_close_leaves_the_adapter_of_the_caller
    %i[client cloud].each do |name|
      start
      create, call = closable_clients.fetch(name)
      adapter = ERPC::NetHttpAdapter.new(keep_open: [@server.url])
      2.times { create.call(http_adapter: adapter).tap { |erpc| call.call(erpc) }.close }
      assert_equal [1, 1], @server.connections, name
      @server.stop
    end
  end

  def test_a_call_that_is_under_way_during_close_ends_its_connection
    started = Queue.new
    release = Queue.new
    start do |request, socket|
      started << true
      release.pop
      answer(request, socket)
    end
    erpc = client
    call = Thread.new { CALLS.fetch(:solana).call(erpc) }
    started.pop
    erpc.close
    release << true
    assert_equal 7, call.value
    assert_equal 1, @server.wait_closed
  end

  def test_the_bridge_opens_a_connection_for_every_call
    start { KeepAliveServer.answer("{}", status: "404 Not Found") }
    bridge = ERPC::MayanSwiftV2BridgeClient.new(builder_endpoint: @server.url, explorer_endpoint: @server.url, timeout: 5)
    request = { "sourceChainId" => ERPC::TokenChainIDs::ETHEREUM_MAINNET, "sourceTransactionHash" => "0x#{"b" * 64}" }
    2.times { assert_raises(ERPC::BridgeError) { bridge.get_status(request) } }
    assert_equal [1, 2], @server.connections
  end
end
