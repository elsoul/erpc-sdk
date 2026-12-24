# frozen_string_literal: true

require_relative "test_helper"

class FakeSocketConnection
  attr_reader :sent

  def initialize
    @incoming = Queue.new
    @sent = []
  end

  def write_text(text)
    request = JSON.parse(text)
    @sent << request
    result = request["method"] == "eth_subscribe" ? "socket-sub" : true
    @incoming << JSON.generate("jsonrpc" => "2.0", "id" => request["id"], "result" => result)
  end

  def notify(subscription_id, result)
    @incoming << JSON.generate(
      "jsonrpc" => "2.0",
      "method" => "eth_subscription",
      "params" => { "subscription" => subscription_id, "result" => result }
    )
  end

  def read_message
    value = @incoming.pop
    raise value if value.is_a?(Exception)

    value
  end

  def close
    @incoming << ERPC::TransportError.new("closed")
  end
end

class SubscriptionsTest < Minitest::Test
  def subscription_transport(connection)
    ERPC::WebSocketJsonRpcTransport.new("wss://node.example/", nil, 1, connection_factory: ->(*) { connection })
  end

  # Answers one subscribe call on a local TLS server, then gives the block the socket.
  def with_tls_subscription(timeout:, notifications:)
    key = OpenSSL::PKey::RSA.new(2048)
    certificate = OpenSSL::X509::Certificate.new
    certificate.version = 2
    certificate.serial = SecureRandom.random_number(1 << 64)
    certificate.subject = certificate.issuer = OpenSSL::X509::Name.parse("/CN=test-#{SecureRandom.hex(8)}")
    certificate.public_key = key.public_key
    certificate.not_before = Time.now - 60
    certificate.not_after = Time.now + 600
    extensions = OpenSSL::X509::ExtensionFactory.new(certificate, certificate)
    certificate.add_extension(extensions.create_extension("basicConstraints", "CA:TRUE", true))
    certificate.add_extension(extensions.create_extension("subjectAltName", "DNS:localhost"))
    certificate.sign(key, "SHA256")
    OpenSSL::SSL::SSLContext::DEFAULT_CERT_STORE.add_cert(certificate)
    context = OpenSSL::SSL::SSLContext.new
    context.key = key
    context.cert = certificate
    tcp = TCPServer.new("127.0.0.1", 0)
    server = Thread.new do
      socket = OpenSSL::SSL::SSLServer.new(tcp, context).accept
      nonce = socket.gets("\r\n\r\n")[/^Sec-WebSocket-Key: (\S+)/, 1]
      accept = Digest::SHA1.base64digest("#{nonce}258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: #{accept}\r\n\r\n")
      id = JSON.parse(read_client_frame(socket)).fetch("id")
      answer = { "jsonrpc" => "2.0", "id" => id, "result" => "sub" }
      socket.write([answer, *notifications.map { |result| head(result) }].map { |message| text_frame(message) }.join)
      yield socket if block_given?
      sleep
    end
    server.report_on_exception = false
    transport = ERPC::WebSocketJsonRpcTransport.new("wss://localhost:#{tcp.local_address.ip_port}/", nil, timeout, direct: true)
    [ERPC::EthereumSubscriptions.new(transport).subscribe("newHeads"), server, tcp]
  end

  def head(result)
    { "jsonrpc" => "2.0", "method" => "eth_subscription", "params" => { "subscription" => "sub", "result" => result } }
  end

  def text_frame(message)
    text = JSON.generate(message)
    [0x81, text.bytesize].pack("CC") + text
  end

  def test_notifications_that_follow_the_subscribe_answer_are_delivered
    connection = FakeSocketConnection.new
    connection.define_singleton_method(:write_text) do |text|
      super(text)
      notify("socket-sub", 1)
      notify("other", 2)
      notify("socket-sub", 3)
    end
    received = []
    transport = subscription_transport(connection)
    subscription = ERPC::EthereumSubscriptions.new(transport).subscribe("newHeads") { |head| received << head }

    assert_equal [1, 3], [subscription.next(timeout: 5), subscription.next(timeout: 5)]
    transport.close
    assert_equal [1, 3], received
  end

  def test_a_lost_connection_ends_its_subscriptions_and_not_the_next_ones
    connections = []
    factory = lambda do |*|
      connections << FakeSocketConnection.new
      connections.last
    end
    transport = ERPC::WebSocketJsonRpcTransport.new("wss://node.example/", nil, 5, connection_factory: factory)
    subscriptions = ERPC::EthereumSubscriptions.new(transport)
    first = subscriptions.subscribe("newHeads")
    connections[0].close
    2.times { assert_raises(ERPC::TransportError) { first.next(timeout: 5) } }

    second = subscriptions.subscribe("newHeads")
    connections[1].notify("socket-sub", "head")
    assert_equal "head", second.next(timeout: 5)
    assert_raises(ERPC::TransportError) { first.next(timeout: 5) }
    assert first.unsubscribe
    assert_equal ["eth_subscribe"], connections[1].sent.map { |request| request["method"] }
    transport.close
    assert_empty second.to_a
  end

  def test_an_unsubscribed_subscription_ends_once_when_the_connection_ends_at_the_same_time
    connection = FakeSocketConnection.new
    connection.define_singleton_method(:write_text) do |text|
      super(text)
      close if text.include?("eth_unsubscribe")
    end
    subscription = ERPC::EthereumSubscriptions.new(subscription_transport(connection)).subscribe("newHeads")

    assert subscription.unsubscribe
    3.times { assert_raises(StopIteration) { subscription.next(timeout: 5) } }
  end

  def test_a_subscription_of_your_own_ends_after_unsubscribe
    subscription = ERPC::RpcSubscription.new("own", Queue.new, -> { true })
    assert subscription.unsubscribe
    assert_raises(StopIteration) { subscription.next(timeout: 5) }
  end

  def test_a_block_may_close_the_client
    connection = FakeSocketConnection.new
    transport = subscription_transport(connection)
    errors = Queue.new
    subscription = ERPC::EthereumSubscriptions.new(transport).subscribe("newHeads") do
      transport.close
      errors << nil
    rescue StandardError, ThreadError => error
      errors << error
    end
    connection.notify("socket-sub", 1)

    assert_nil Timeout.timeout(5) { errors.pop }
    assert_equal [1], subscription.to_a
  end

  def test_an_interrupted_subscribe_keeps_no_listener
    connection = FakeSocketConnection.new
    connection.define_singleton_method(:write_text) { |_text| nil }
    transport = subscription_transport(connection)

    assert_raises(Timeout::Error) { Timeout.timeout(0.05) { ERPC::EthereumSubscriptions.new(transport).subscribe("newHeads") } }
    assert_empty transport.instance_variable_get(:@routes).instance_variable_get(:@waiting)
  ensure
    transport&.close
  end

  def test_a_tls_subscription_reads_every_message_of_one_write
    subscription, server, tcp = with_tls_subscription(timeout: 5, notifications: [1, 2])

    assert_equal [1, 2], [subscription.next(timeout: 5), subscription.next(timeout: 5)]
  ensure
    server&.kill
    tcp&.close
  end

  def test_a_quiet_subscription_stays_open_while_the_server_answers_pings
    subscription, server, tcp = with_tls_subscription(timeout: 1, notifications: []) do |socket|
      2.times do
        read_client_frame(socket, 0x9)
        socket.write([0x8A, 0].pack("CC"))
      end
      socket.write(text_frame(head("late")))
    end

    assert_equal "late", subscription.next(timeout: 10)
  ensure
    server&.kill
    tcp&.close
  end

  def test_direct_subscription_without_websocket_url_fails_locally_even_with_key
    calls = 0
    factory = lambda do |*|
      calls += 1
      raise "direct subscription should not derive a shared socket"
    end
    erpc = ERPC::Client.new(
      ERPC::ClientConfig.new(
        api_key: "shared-key",
        ethereum_rpc: ERPC::RpcEndpointConfig.new(http_url: "https://customer.example/rpc")
      ),
      websocket_factory: factory
    )

    error = assert_raises(ERPC::NotConfiguredError) do
      erpc.ethereum.subscriptions.subscribe("newHeads")
    end
    assert_equal "ethereum.subscriptions", error.namespace
    assert_equal 0, calls
  ensure
    erpc&.close
  end

  def test_direct_subscription_uses_the_explicit_websocket_target_without_api_key
    connection = FakeSocketConnection.new
    captured_url = nil
    factory = lambda do |url, _timeout|
      captured_url = url
      connection
    end
    erpc = ERPC::Client.new(
      ERPC::ClientConfig.new(
        api_key: "shared-key",
        ethereum_rpc: ERPC::RpcEndpointConfig.new(
          http_url: "https://customer.example/rpc",
          websocket_url: "wss://ws.customer.example/socket?token=a%2Fb",
          headers: {
            "authorization" => "Bearer http-only-secret",
            "x-http-only" => "http-only"
          }
        )
      ),
      websocket_factory: factory
    )

    subscription = erpc.ethereum.subscriptions.subscribe("newHeads")
    assert_equal "wss://ws.customer.example/socket?token=a%2Fb", captured_url
    refute_includes captured_url, "api-key"
    subscription.unsubscribe
  ensure
    erpc&.close
  end

  def test_base_subscribes_on_the_hosted_root_and_on_a_direct_url
    connections = {}
    factory = ->(url, _timeout) { connections[url] = FakeSocketConnection.new }
    http_url = "https://node.example/rpc"
    clients = [
      ERPC::ClientConfig.new(api_key: "base-key"),
      ERPC::ClientConfig.new(
        base_rpc: ERPC::RpcEndpointConfig.new(http_url: http_url, websocket_url: "wss://node.example/socket")
      ),
      ERPC::ClientConfig.new(api_key: "base-key", base_rpc: ERPC::RpcEndpointConfig.new(http_url: http_url))
    ].map { |config| ERPC::Client.new(config, websocket_factory: factory) }
    hosted, direct, http_only = clients

    heads = hosted.base.subscriptions.subscribe("newHeads")
    direct.base.subscriptions.subscribe("newHeads")
    assert_equal ["wss://base.erpc.global/?api-key=base-key", "wss://node.example/socket"], connections.keys
    connections.values.first.notify("socket-sub", { "number" => "0x1" })
    assert_equal({ "number" => "0x1" }, heads.next(timeout: 0.5))

    error = assert_raises(ERPC::NotConfiguredError) { http_only.base.subscriptions.subscribe("newHeads") }
    assert_equal "base.subscriptions", error.namespace

    hosted.close
    error = assert_raises(ERPC::TransportError) { hosted.base.subscriptions.subscribe("newHeads") }
    assert_equal "WebSocket transport is closed", error.message
  ensure
    clients&.each(&:close)
  end

  def test_the_path_of_a_direct_base_websocket_url_stays_out_of_the_endpoint_and_errors
    refusing = Class.new(FakeSocketConnection) do
      def write_text(text)
        error = { "code" => -32_000, "message" => "no path-secret" }
        @incoming << JSON.generate("jsonrpc" => "2.0", "id" => JSON.parse(text).fetch("id"), "error" => error)
      end
    end
    endpoint = ERPC::RpcEndpointConfig.new(http_url: "https://node.example", websocket_url: "wss://node.example/path-secret")
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(base_rpc: endpoint), websocket_factory: ->(_url, _timeout) { refusing.new })
    assert_equal "wss://node.example/", erpc.base.subscriptions.endpoint
    error = assert_raises(ERPC::JsonRpcError) { erpc.base.subscriptions.subscribe("newHeads") }
    assert_equal "no [REDACTED]", error.message
  ensure
    erpc&.close
  end

  def test_solana_routes_notifications_and_unsubscribes_once
    transport = FakeWebSocketTransport.new(7)
    subscriptions = ERPC::SolanaSubscriptions.new(transport)
    received = []
    subscription = subscriptions.account_subscribe(
      "address",
      { "commitment" => "processed" },
      listener: ->(value) { received << value }
    )

    transport.notify(8, "wrong")
    transport.notify(7, { "slot" => 12 })
    assert_equal({ "slot" => 12 }, subscription.next(timeout: 0.1))
    assert_equal [{ "slot" => 12 }], received
    assert subscription.unsubscribe
    assert subscription.unsubscribe
    assert_equal [
      ["accountSubscribe", ["address", { "commitment" => "processed" }]],
      ["accountUnsubscribe", [7]]
    ], transport.calls
    assert_empty transport.listeners
  end

  def test_ethereum_subscription_requires_string_id
    transport = FakeWebSocketTransport.new("sub-id")
    subscriptions = ERPC::EthereumSubscriptions.new(transport)
    subscription = subscriptions.subscribe("newHeads", { "include" => "full" })

    transport.notify("sub-id", { "number" => "0x1" })
    assert_equal({ "number" => "0x1" }, subscription.next(timeout: 0.1))
    assert subscription.unsubscribe
    assert_equal [
      ["eth_subscribe", ["newHeads", { "include" => "full" }]],
      ["eth_unsubscribe", ["sub-id"]]
    ], transport.calls
  end

  def test_transport_close_is_idempotent
    transport = FakeWebSocketTransport.new(1)
    subscriptions = ERPC::SolanaSubscriptions.new(transport)

    subscriptions.close
    subscriptions.close
    assert transport.closed?
  end

  def test_websocket_json_rpc_transport_routes_real_request_and_notification
    connection = FakeSocketConnection.new
    captured_url = nil
    factory = lambda do |url, _timeout|
      captured_url = url
      connection
    end
    transport = ERPC::WebSocketJsonRpcTransport.new(
      "wss://example.test/eth?api-key=secret",
      "secret",
      0.5,
      connection_factory: factory
    )
    subscriptions = ERPC::EthereumSubscriptions.new(transport)
    subscription = subscriptions.subscribe("newHeads")

    connection.notify("socket-sub", { "number" => "0x2" })
    assert_equal({ "number" => "0x2" }, subscription.next(timeout: 0.5))
    assert subscription.unsubscribe
    assert_equal "eth_subscribe", connection.sent.first["method"]
    assert_equal "wss://example.test/eth?api-key=secret", captured_url
  ensure
    transport&.close
  end

  def test_native_websocket_handshake_and_masked_client_frame
    server = TCPServer.new("127.0.0.1", 0)
    request_queue = Queue.new
    server_thread = Thread.new do
      socket = server.accept
      request_line = socket.gets("\r\n")
      headers = {}
      while (line = socket.gets("\r\n"))
        break if line == "\r\n"

        name, value = line.split(":", 2)
        headers[name.downcase] = value.strip
      end
      accept = Base64.strict_encode64(
        Digest::SHA1.digest("#{headers.fetch("sec-websocket-key")}258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      )
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" \
        "Upgrade: websocket\r\n" \
        "Connection: Upgrade\r\n" \
        "Sec-WebSocket-Accept: #{accept}\r\n\r\n"
      )

      request = JSON.parse(read_client_frame(socket))
      request_queue << [request_line, request]
      response = JSON.generate("jsonrpc" => "2.0", "id" => request["id"], "result" => "0x1")
      socket.write([0x81, response.bytesize].pack("CC") + response)
      sleep 0.05
      socket.close
    end
    server_thread.report_on_exception = false

    url = "ws://127.0.0.1:#{server.local_address.ip_port}/eth?api-key=secret"
    transport = ERPC::WebSocketJsonRpcTransport.new(url, "secret", 1)
    assert_equal "0x1", transport.request("eth_chainId", [])
    request_line, request = request_queue.pop
    assert_equal "GET /eth?api-key=secret HTTP/1.1\r\n", request_line
    assert_equal "eth_chainId", request["method"]
    assert_equal [], request["params"]
    server_thread.value
  ensure
    transport&.close
    server&.close
    server_thread&.kill if server_thread&.alive?
  end

  private

  def read_client_frame(socket, opcode = 0x1)
    first, second = read_exact(socket, 2).bytes
    raise "expected a final frame of type #{opcode}" unless first == 0x80 | opcode && (second & 0x80) != 0

    length = second & 0x7F
    length = read_exact(socket, 2).unpack1("n") if length == 126
    mask = read_exact(socket, 4).bytes
    payload = read_exact(socket, length).bytes
    payload.each_with_index.map { |byte, index| byte ^ mask[index % 4] }.pack("C*")
  end

  def read_exact(socket, length)
    value = +"".b
    value << socket.readpartial(length - value.bytesize) while value.bytesize < length
    value
  end
end
