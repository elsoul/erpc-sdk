# frozen_string_literal: true

require_relative "test_helper"

# What an error says about a failed request.
class FailureTest < Minitest::Test
  KEY = "erpc-test-credential"

  # Answers every request the same way, in one piece or as a stream.
  class Adapter
    def initialize(status, headers, *chunks, &before)
      @status = status
      @headers = headers
      @chunks = chunks
      @before = before
    end

    def request(**)
      @before&.call
      ERPC::HttpResponse.new(status: @status, body: @chunks.join, headers: @headers)
    end

    def request_stream(**)
      yield(@status, @chunks.each, @headers)
    end
  end

  # An adapter of a caller, which returns a stream and does not take a block.
  class ReturningAdapter < Adapter
    def request_stream(**)
      ERPC::HttpStreamResponse.new(status: @status, body: @chunks.each)
    end
  end

  CALLS = {
    solana: ->(client) { client.solana.rpc.get_slot.send },
    ethereum: ->(client) { client.ethereum.rpc.eth_block_number.send },
    arbitrum: ->(client) { client.arbitrum.rpc.eth_block_number.send },
    bitcoin: ->(client) { client.bitcoin.rpc.get_block_count.send },
    near: ->(client) { client.near.rpc.status.send },
    tron: ->(client) { client.tron.wallet.get_now_block.send },
    sui: ->(client) { client.sui.grpc.get_service_info.send },
    rest: ->(client) { client.usage.get_monthly_api_key_usage }
  }.freeze

  def failure(call, adapter, type = ERPC::HttpError, timeout: 30)
    client = ERPC::Client.new(ERPC::ClientConfig.new(api_key: KEY, timeout: timeout), http_adapter: adapter)
    error = assert_raises(type) { call.call(client) }
    assert_nil error.cause
    error
  end

  def test_an_http_refusal_gives_its_reason_and_the_time_to_wait
    body = JSON.generate("message" => "\u26A0\uFE0F Unauthorized API KEY #{KEY}")
    CALLS.each do |name, call|
      error = failure(call, Adapter.new(429, { "retry-after" => ["3"] }, body))
      assert_equal [429, 3, "Unauthorized API KEY [REDACTED]"], [error.status, error.retry_after, error.reason], name
      assert_equal "ERPC returned HTTP status 429: Unauthorized API KEY [REDACTED]", error.message, name
    end
  end

  def test_http_401_says_to_check_an_rpc_key_of_erpc
    refusal = Adapter.new(401, nil, '{"error":"Unauthorized."}')
    node = ERPC::RpcEndpointConfig.new(http_url: "https://node.example")
    own = ERPC::Client.new(
      ERPC::ClientConfig.new(solana_rpc: node, ethereum_rpc: node, arbitrum_rpc: node, bitcoin_rpc: node, near_rpc: node,
                             tron_http: node, sui_grpc_web: ERPC::SuiGrpcWebEndpointConfig.new(base_url: "https://node.example")),
      http_adapter: refusal
    )
    same = "ERPC returned HTTP status 401: Unauthorized."
    CALLS.each do |name, call|
      error = failure(call, refusal)
      assert_equal [401, "Unauthorized."], [error.status, error.reason], name
      # The REST API takes an account key, and a caller's own node has its own credentials.
      next assert_equal(same, error.message) if name == :rest

      assert_equal "ERPC returned HTTP status 401: Unauthorized; check the RPC key", error.message, name
      assert_equal same, assert_raises(ERPC::HttpError) { call.call(own) }.message, name
    end
    returned = failure(CALLS.fetch(:bitcoin), ReturningAdapter.new(401, nil))
    assert_equal "ERPC returned HTTP status 401; check the RPC key", returned.message
    assert_equal "ERPC returned HTTP status 403", failure(CALLS.fetch(:solana), Adapter.new(403, nil)).message
  end

  def test_the_reason_is_read_from_the_forms_the_endpoints_use
    {
      '{"error":"Unauthorized"}' => "Unauthorized",
      '{"error":{"code":-32000,"message":"Upstream\\nfailed"}}' => "Upstream failed",
      JSON.generate("message" => "x" * 400) => "x" * 300,
      "<html>Bad gateway</html>" => nil,
      '{"error":{"code":1}}' => nil,
      JSON.generate("message" => "late", "padding" => "x" * 70_000) => nil,
      "null" => nil,
      "\xFF" => nil
    }.each do |body, reason|
      [:solana, :bitcoin].each do |name|
        error = failure(CALLS.fetch(name), Adapter.new(502, nil, body))
        reason.nil? ? assert_nil(error.reason, body[0, 40]) : assert_equal(reason, error.reason)
        assert_nil error.retry_after
      end
    end
  end

  def test_the_text_of_a_refusal_that_never_ends_is_not_awaited
    adapter = Adapter.new(503, nil)
    adapter.define_singleton_method(:request_stream) do |**, &block|
      block.call(503, Enumerator.new { |_| sleep }, nil)
    end
    assert_equal "ERPC returned HTTP status 503", failure(CALLS.fetch(:bitcoin), adapter).message
    # The status is kept when the time of the request ends with the text.
    [:bitcoin, :sui].each { |name| failure(CALLS.fetch(name), adapter, timeout: 0.2) }
  end

  def test_a_connection_that_is_cut_inside_an_answer_is_closed
    cut = Adapter.new(200, { "content-length" => ["100"] }, "{")
    assert_equal "closed", failure(CALLS.fetch(:bitcoin), cut, ERPC::TransportError).reason
    # The second is what a TLS connection raises.
    [EOFError.new, OpenSSL::SSL::SSLError.new("SSL_read: unexpected eof while reading")].each do |cause|
      cut = Adapter.new(200, nil)
      cut.define_singleton_method(:request_stream) do |**, &block|
        block.call(200, Enumerator.new { |_| raise cause }, { "content-type" => ["application/grpc-web+proto"] })
      end
      assert_equal "closed", failure(CALLS.fetch(:sui), cut, ERPC::TransportError).reason
    end
  end

  # Answers every request with the same head and the first bytes of a body.
  def with_cut_answers(status, headers = [], body = "{")
    server = TCPServer.new("127.0.0.1", 0)
    requests = Queue.new
    peer = Thread.new do
      loop do
        connection = server.accept
        head = connection.gets("\r\n\r\n")
        connection.read(head[/content-length: *(\d+)/i, 1].to_i)
        requests << head
        type = head.include?("grpc-web") ? "application/grpc-web+proto" : "application/json"
        lines = ["HTTP/1.1 #{status}", "Content-Type: #{type}", "Content-Length: 100", *headers]
        connection.write("#{lines.join("\r\n")}\r\n\r\n#{body}")
        connection.close
      end
    end
    url = "http://127.0.0.1:#{server.addr[1]}"
    config = ERPC::ClientConfig.new(api_key: KEY, endpoint: url, arbitrum_endpoint: url, near_endpoint: url,
                                    tron_endpoint: url, sui_endpoint: url, user_endpoint: url)
    yield(ERPC::Client.new(config), requests, url)
  ensure
    peer&.kill
    server&.close
  end

  def test_a_call_is_sent_once_and_an_answer_that_is_cut_is_not_malformed
    with_cut_answers("200 OK") do |client, requests, url|
      CALLS.each do |name, call|
        assert_equal "closed", assert_raises(ERPC::TransportError, name.to_s) { call.call(client) }.reason, name
        assert_equal 1, requests.size, name
        requests.clear
      end
      assert_raises(ERPC::TransportError) { bridge_answer(url) }
      assert_equal 1, requests.size
    end
    # Ruby 3.1.0 to 3.1.2 do not report a compressed answer that is cut.
    return unless Net::HTTP.method_defined?(:ignore_eof=)

    with_cut_answers("200 OK", ["Content-Encoding: gzip"], Zlib.gzip("{}")[0, 12]) do |client|
      assert_equal "closed", assert_raises(ERPC::TransportError) { CALLS.fetch(:solana).call(client) }.reason
    end
  end

  def test_a_refusal_whose_text_is_cut_keeps_its_status
    with_cut_answers("429 Too Many Requests", ["Retry-After: 3"]) do |client, _requests, url|
      CALLS.each do |name, call|
        error = assert_raises(ERPC::HttpError, name.to_s) { call.call(client) }
        assert_equal [429, 3], [error.status, error.retry_after], name
      end
      assert_equal 429, bridge_answer(url).status
    end
  end

  def bridge_answer(url)
    ERPC::MayanBridgeHttpAdapter.new(1000).request(method: :get, url: url, headers: {})
  end

  # Subscribes with a server that writes one answer, or closes the connection at once.
  def websocket_failure(answer, own: false, scheme: "http")
    server = TCPServer.new("127.0.0.1", 0)
    peer = Thread.new do
      connection = server.accept
      connection.readpartial(4096) && connection.write(answer) && connection.read if answer
    rescue Errno::ECONNRESET # closed before the whole answer was read
    ensure
      connection&.close
    end
    url = "#{scheme}://127.0.0.1:#{server.addr[1]}"
    node = ERPC::RpcEndpointConfig.new(http_url: url, websocket_url: url.sub("http", "ws"))
    client = ERPC::Client.new(own ? ERPC::ClientConfig.new(solana_rpc: node) : ERPC::ClientConfig.new(api_key: KEY, endpoint: url))
    @websocket_error = error = assert_raises(ERPC::TransportError) { client.solana.subscriptions.account_subscribe("address") }
    assert peer.join(5), "the connection is still open"
    assert_nil error.cause
    [error.message, error.reason]
  ensure
    peer&.kill
    server&.close
  end

  def test_a_refused_websocket_gives_its_status_and_not_the_text_of_the_endpoint
    refused = "ERPC rejected the WebSocket upgrade"
    unauthorized = "HTTP/1.1 401 #{KEY}\r\nX-Key: #{KEY}\r\n\r\n{\"error\":\"#{KEY}\"}"
    assert_equal ["#{refused}: HTTP 401; check the RPC key", nil], websocket_failure(unauthorized)
    assert_equal ["#{refused}: HTTP 401", nil], websocket_failure(unauthorized, own: true)
    assert_equal ["#{refused}: HTTP 403", nil], websocket_failure("HTTP/1.1 403 Forbidden\r\n\r\n")
    assert_equal [refused, nil], websocket_failure("SSH-2.0-#{KEY} 401\r\n\r\n")
  end

  def test_the_status_of_a_refused_websocket_is_a_number
    { "HTTP/1.1 401 No\r\n\r\n" => 401, "HTTP/1.1 302 Found\r\n\r\n" => 302, "SSH-2.0 401\r\n\r\n" => nil, nil => nil }.each do |answer, status|
      [false, true].each do |own|
        websocket_failure(answer, own: own)
        assert_equal [answer, status], [answer, @websocket_error.http_status]
      end
    end
    assert_nil ERPC::TimeoutError.new(1).http_status
  end

  def test_a_websocket_without_an_answer_gives_the_reason
    assert_equal ["ERPC WebSocket connection closed", "closed"], websocket_failure(nil)
    not_tls = ["Unable to reach ERPC WebSocket: the TLS connection failed", "tls"]
    assert_equal not_tls, websocket_failure("HTTP/1.1 400 Bad Request\r\n\r\n", scheme: "https")
    port = TCPServer.open("127.0.0.1", 0) { |server| server.addr[1] }
    error = assert_raises(ERPC::TransportError) { ERPC::WebSocketConnection.new("ws://127.0.0.1:#{port}/", 5) }
    assert_equal ["Unable to reach ERPC WebSocket: the connection was refused", "refused"], [error.message, error.reason]
  end

  def test_a_failed_connection_is_named_without_the_text_of_its_cause
    lookup = Adapter.new(200, nil) { raise SocketError, KEY }
    error = failure(->(client) { client.arbitrum.rpc.eth_chain_id.send }, lookup, ERPC::TransportError)
    assert_equal ["dns", "Unable to reach ERPC: the host name was not found"], [error.reason, error.message]

    server = TCPServer.new("127.0.0.1", 0)
    port = server.addr[1]
    call = lambda do |scheme|
      endpoint = ERPC::RpcEndpointConfig.new(http_url: "#{scheme}://127.0.0.1:#{port}/path-secret")
      client = ERPC::Client.new(ERPC::ClientConfig.new(ethereum_rpc: endpoint))
      assert_raises(ERPC::TransportError) { client.ethereum.rpc.eth_block_number.send }
    end
    peer = Thread.new do
      server.accept.close
      connection = server.accept
      connection.write("HTTP/1.1 400 Bad Request\r\n\r\n")
      connection.readpartial(1024)
      connection.close
    end
    assert_equal "closed", call.call("http").reason
    assert_equal "tls", call.call("https").reason
    peer.join
    server.close
    error = call.call("http")
    assert_equal ["refused", "Unable to reach ERPC: the connection was refused"], [error.reason, error.message]
  end
end
