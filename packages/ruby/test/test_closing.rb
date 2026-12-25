# frozen_string_literal: true

require_relative "test_helper"
require_relative "keep_alive_server"

# Threads that wait for one WebSocket, when the program closes the client, and when it does not open.
class ClosingTest < Minitest::Test
  # In seconds. The client may wait longer than the test does.
  LIMIT = 60
  PATIENCE = 15

  def setup
    @threads = []
  end

  def teardown
    @threads.each(&:kill).each(&:join)
  end

  def client(url, **options)
    endpoint = ERPC::RpcEndpointConfig.new(http_url: "http://127.0.0.1/", websocket_url: url)
    ERPC::Client.new(solana_rpc: endpoint, timeout: LIMIT, **options)
  end

  # Runs the block in a thread, whose value is the error that ends it.
  def error_of(&call)
    thread = Thread.new do
      call.call && nil
    rescue StandardError => error
      error
    end
    @threads << thread
    thread
  end

  def value_of(thread)
    assert thread.join(PATIENCE), "it still waits"
    thread.value && [thread.value.class, thread.value.message]
  end

  # One thread connects, and the others wait for it. A thread also stops at a lock on the way there, and
  # one that comes after the attempt makes its own.
  def wait_until_one_connects(connecting, threads)
    here = ->(thread) { thread.backtrace&.any? { |line| line.include?("open_connection") } && thread.stop? }
    Timeout.timeout(PATIENCE) { Thread.pass until connecting.size == 1 && threads.all?(&here) }
  end

  # Two threads subscribe. One connects, and the other one waits for it.
  def test_close_does_not_wait_for_a_connection_and_leaves_none
    connecting, go_on, closed = Array.new(3) { Queue.new }
    connection = Object.new
    connection.define_singleton_method(:close) { closed << true }
    connection.define_singleton_method(:read_message) { sleep }
    factory = lambda do |*|
      connecting << true
      go_on.pop
      connection
    end
    client = client("ws://node.example/", websocket_factory: factory)
    waiting = Array.new(2) { error_of { client.solana.subscriptions.slot_subscribe } }
    wait_until_one_connects(connecting, waiting)
    assert_nil value_of(error_of { client.close })
    go_on << true
    error = [ERPC::TransportError, "WebSocket transport is closed"]
    assert_equal [error, error], waiting.map { |thread| value_of(thread) }
    assert_equal [1, 1], [connecting.size, closed.size]
  end

  # Three threads subscribe. One after the other, they could wait three times as long as the limit.
  def test_an_attempt_that_fails_ends_each_call_that_waits_for_it
    connecting, failures = Array.new(2) { Queue.new }
    factory = lambda do |*|
      connecting << true
      raise failures.pop
    end
    own = client("ws://node.example/", websocket_factory: factory)
    hosted = ERPC::Client.new(api_key: "test-key", timeout: LIMIT, websocket_factory: factory)
    [
      [own, ERPC::TimeoutError.new(LIMIT), "ERPC request timed out after 60 seconds"],
      [hosted, ERPC::TransportError.new("refused: HTTP 401"), "refused: HTTP 401; check the RPC key"]
    ].each do |client, failure, message|
      connecting.clear
      subscribe = -> { error_of { client.solana.subscriptions.slot_subscribe } }
      waiting = Array.new(3) { subscribe.call }
      wait_until_one_connects(connecting, waiting)
      failures << failure
      assert_equal [[failure.class, message]] * 3, waiting.map { |thread| value_of(thread) }
      # Each thread may add to its own error, so they do not share one.
      assert_equal 3, waiting.map(&:value).uniq(&:object_id).size
      failures << ERPC::TransportError.new("again")
      assert_equal [ERPC::TransportError, "again"], value_of(subscribe.call)
      assert_equal 2, connecting.size
    end
  end

  # Ruby lets a thread that runs take a Mutex again before the ones that wait for it.
  def test_a_thread_that_tries_again_at_once_does_not_keep_the_others_waiting
    connecting, failures = Array.new(2) { Queue.new }
    factory = lambda do |*|
      connecting << true
      raise failures.pop
    end
    client = client("ws://node.example/", websocket_factory: factory)
    subscribe = -> { client.solana.subscriptions.slot_subscribe }
    error_of do
      subscribe.call
    rescue ERPC::TransportError
      retry
    end
    wait_until_one_connects(connecting, [])
    waiting = Array.new(2) { error_of(&subscribe) }
    wait_until_one_connects(connecting, waiting)
    failures << ERPC::TransportError.new("refused")
    assert_equal [[ERPC::TransportError, "refused"]] * 2, waiting.map { |thread| value_of(thread) }
  end

  # Nor does it keep them waiting when it tries again at once.
  def test_a_call_that_the_program_interrupts_does_not_end_the_others
    connecting = Queue.new
    factory = lambda do |*|
      connecting << Thread.current
      sleep
    end
    client = client("ws://node.example/", websocket_factory: factory)
    calls = Array.new(3) do
      error_of do
        client.solana.subscriptions.slot_subscribe
      rescue Interrupt
        retry
      end
    end
    wait_until_one_connects(connecting, calls)
    connected = Array.new(6) do
      Timeout.timeout(PATIENCE) { connecting.pop }.tap { |thread| thread.raise(Interrupt) }
    end
    assert_empty calls - connected
  end

  def test_the_next_call_goes_on_waiting_when_the_one_before_it_is_interrupted
    connecting, failures = Array.new(2) { Queue.new }
    factory = lambda do |*|
      connecting << true
      raise failures.pop
    end
    client = client("ws://node.example/", websocket_factory: factory)
    first, second, third = Array.new(3) do
      call = error_of { client.solana.subscriptions.slot_subscribe }
      wait_until_one_connects(connecting, [call])
      call
    end
    second.raise("stop")
    assert_equal [RuntimeError, "stop"], value_of(second)
    sleep 0.05 # Time for the third one to connect, which it must not do now.
    failures << ERPC::TransportError.new("refused")
    assert_equal [[ERPC::TransportError, "refused"]] * 2, [first, third].map { |thread| value_of(thread) }
    assert_equal 1, connecting.size
  end

  # The program closes the client while a request is written. Otherwise each of the two threads would wait
  # as long as a call may.
  def test_close_does_not_wait_for_a_server_that_does_not_read
    [nil, KeepAliveServer.tls].each do |tls|
      while_a_request_is_written(tls) do |client, reader|
        assert_nil value_of(error_of { client.close })
        refute_predicate reader, :alive?
      end
    end
  end

  def test_an_interrupted_close_ends_the_thread_that_reads
    while_a_request_is_written do |client, reader|
      closing = error_of { client.close }
      Thread.pass until closing.stop?
      closing.raise("stop")
      assert_equal [RuntimeError, "stop"], value_of(closing)
      assert reader.join(PATIENCE), "it still reads"
    end
  end

  # Yields when the server reads no more, and there is no room for the rest of the request.
  def while_a_request_is_written(tls = nil)
    tcp = TCPServer.new("127.0.0.1", 0)
    tcp.setsockopt(Socket::SOL_SOCKET, Socket::SO_RCVBUF, 4096)
    server = tls ? OpenSSL::SSL::SSLServer.new(tcp, tls) : tcp
    client = client("#{tls ? "wss" : "ws"}://127.0.0.1:#{tcp.addr[1]}/")
    subscriptions = client.solana.subscriptions
    subscribing = Thread.new { subscriptions.slot_subscribe }
    accept_one_subscription(peer = server.accept)
    assert_equal 7, subscribing.value.id
    transport = subscriptions.instance_variable_get(:@transport)
    connection, reader = %i[@connection @reader].map { |name| transport.instance_variable_get(name) }
    connection.instance_variable_get(:@socket).setsockopt(Socket::SOL_SOCKET, Socket::SO_SNDBUF, 4096)
    writing = error_of { subscriptions.raw("getSlot", ["a" * 1_000_000]) }
    Thread.pass until connection.instance_variable_get(:@write_mutex).locked?
    yield client, reader
    assert_equal ERPC::TransportError, value_of(writing).first
  ensure
    # Without a use down here, Ruby may close the first one early.
    [peer, tcp].each { |socket| socket&.close }
  end

  def test_close_ends_the_thread_that_reads_from_a_silent_server
    server = TCPServer.new("127.0.0.1", 0)
    client = client("ws://127.0.0.1:#{server.addr[1]}/")
    started = Queue.new
    subscription = error_of { client.solana.subscriptions.slot_subscribe.tap { started << true }.next }
    accept_one_subscription(server.accept)
    Timeout.timeout(PATIENCE) { started.pop }
    reader = client.solana.subscriptions.instance_variable_get(:@transport).instance_variable_get(:@reader)
    assert_nil value_of(error_of { client.close })
    assert_equal StopIteration, value_of(subscription).first
    assert reader.join(PATIENCE), "it still reads"
  ensure
    server&.close
  end

  def accept_one_subscription(socket)
    key = socket.gets("\r\n\r\n")[/Sec-WebSocket-Key: (\S+)/, 1]
    accept = Digest::SHA1.base64digest("#{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: #{accept}\r\n\r\n")
    socket.readpartial(4096)
    text = JSON.generate("jsonrpc" => "2.0", "id" => 1, "result" => 7)
    socket.write([0x81, text.bytesize].pack("CC") + text)
  end
end
