# frozen_string_literal: true

require_relative "test_helper"

class WebSocketConnectionTest < Minitest::Test
  KEY = "erpc-test-credential"

  def accept(server)
    server.accept.tap do |socket|
      key = socket.gets("\r\n\r\n")[/^Sec-WebSocket-Key: (\S+)/, 1]
      accept = Digest::SHA1.base64digest("#{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: #{accept}\r\n\r\n")
    end
  end

  # Accepts one connection, and yields what the client uses.
  def connect
    server = TCPServer.open("127.0.0.1", 0)
    accepting = Thread.new { accept(server) }
    connection = ERPC::WebSocketConnection.new("ws://127.0.0.1:#{server.addr[1]}/", 5)
    yield connection, accepting.value
  ensure
    connection&.close
    server.close
  end

  # Otherwise the second of two small requests waits until the server has acknowledged the first one.
  def test_a_small_request_is_sent_at_once
    connect do |connection, _server|
      socket = connection.instance_variable_get(:@socket)
      assert socket.getsockopt(Socket::IPPROTO_TCP, Socket::TCP_NODELAY).bool
    end
  end

  def test_the_connection_also_works_when_the_system_refuses_to_send_at_once
    refuse = lambda do |host, port|
      TCPSocket.open(host, port).tap { |socket| socket.define_singleton_method(:setsockopt) { |*| raise Errno::EINVAL } }
    end
    TCPSocket.stub(:new, refuse) do
      connect do |connection, server|
        server.write("\x81\x02ok")
        assert_equal "ok", connection.read_message
      end
    end
  end

  # Nothing else would end the wait of that thread.
  def test_close_ends_a_thread_that_reads_without_a_time_limit
    connect do |connection, _server|
      connection.instance_variable_set(:@timeout, nil)
      reading = Thread.new { assert_raises(ERPC::TransportError) { connection.read_message } }
      Thread.pass until reading.stop?
      connection.close
      assert reading.join(5), "it still reads"
    end
  end

  # The limit of a message starts when those before it are written.
  def test_a_message_may_wait_longer_than_its_limit_for_another_one
    connect do |connection, server|
      connection.instance_variable_set(:@timeout, 0.1)
      writing = nil
      connection.instance_variable_get(:@write_mutex).synchronize do
        writing = Thread.new { connection.write_text("ok") }
        sleep(0.3)
      end
      writing.value
      assert_equal 8, server.readpartial(100).bytesize
    end
  end

  # The server would take the next one for the rest of this one, and answer nothing any more.
  def test_the_rest_of_a_message_that_is_cut_off_goes_before_the_next_one
    connect_with_little_room do |connection, server|
      connection.instance_variable_set(:@timeout, 0.2)
      assert_raises(ERPC::TimeoutError) { connection.write_text(LARGE) }
      connection.instance_variable_set(:@timeout, 15)
      writing = Thread.new { connection.write_text("next") }
      assert_equal [LARGE, "next"], Array.new(2) { read_text(server) }
      writing.join
    end
  end

  # The program interrupts it before it knows how much has been written.
  def test_a_message_that_is_interrupted_when_it_is_written_arrives_once
    connect do |connection, server|
      socket = connection.instance_variable_get(:@socket)
      socket.define_singleton_method(:write_nonblock) { |*text, **options| super(*text, **options).tap { Thread.current.raise("stop") } }
      assert_equal "stop", assert_raises(RuntimeError) { connection.write_text("first") }.message
      socket.singleton_class.remove_method(:write_nonblock)
      connection.write_text("next")
      assert_equal %w[first next], Array.new(2) { read_text(server) }
    end
  end

  def test_close_ends_a_message_that_waits_for_room
    connect_with_little_room do |connection, _server|
      connection.instance_variable_set(:@timeout, 60)
      waiting = Thread.new { assert_raises(ERPC::TransportError) { connection.write_text(LARGE) } }
      Thread.pass until waiting.stop?
      connection.close
      assert waiting.join(15), "it still waits"
    end
  end

  # A message over 16 MiB ended the connection.
  def test_a_large_message_arrives_in_one_frame_or_in_several
    half = "a" * ((8 << 20) + 1)
    connect do |connection, server|
      [[half * 2], [half, half]].each do |frames|
        writing = Thread.new { frames.each_with_index { |text, index| write_large(server, text, index.zero?, index == frames.length - 1) } }
        assert_equal half * 2, connection.read_message
        writing.value
      end
    end
  end

  def test_a_frame_that_announces_more_than_it_has_takes_no_memory_for_that
    connect do |connection, server|
      server.write([0x81, 127, 1 << 40].pack("CCQ>"), "a")
      server.close
      error = assert_raises(ERPC::TransportError) { connection.read_message }
      assert_equal "ERPC WebSocket connection closed", error.message
    end
  end

  def write_large(server, text, first, last)
    server.write([(first ? 1 : 0) | (last ? 0x80 : 0), 127, text.bytesize].pack("CCQ>"), text)
  end

  def test_the_error_says_why_the_server_has_closed_the_connection
    reason = "Tokens used up:\n add some at https://erpc.example/?key=#{KEY}"
    {
      [1008].pack("n") + reason => [" with code 1008: Tokens used up: add some at https://erpc.example/?key=[REDACTED]", 1008],
      [1013].pack("n") => [" with code 1013", 1013],
      "" => ["", nil],
      nil => ["", nil]
    }.each do |frame, (text, code)|
      errors = errors_when do |socket|
        socket.write([0x88, frame.bytesize].pack("CC") + frame) if frame
        socket.close
      end
      errors.each do |error|
        assert_equal ["ERPC WebSocket connection closed#{text}", code], [error.message, error.close_code]
      end
    end
  end

  # A call has a time limit. A subscription has none, and ends when the server does not answer a ping either.
  def test_only_a_call_times_out_when_the_server_goes_quiet
    call, *ends = errors_when(0.2, &:read)
    assert_instance_of ERPC::TimeoutError, call
    assert_equal ["ERPC WebSocket connection closed"] * 2, ends.map(&:message)
  end

  # What a call and a subscription get when the server does this after the request of the call.
  def errors_when(limit = 15)
    server = TCPServer.open("127.0.0.1", 0)
    transport = ERPC::WebSocketJsonRpcTransport.new("ws://127.0.0.1:#{server.addr[1]}/?api-key=#{KEY}", KEY, limit)
    node = Thread.new do
      socket = accept(server)
      answer = JSON.generate({ "id" => JSON.parse(read_text(socket)).fetch("id"), "result" => 7 })
      socket.write([0x81, answer.bytesize].pack("CC") + answer)
      read_text(socket)
      yield socket
    end
    subscriptions = ERPC::SolanaSubscriptions.new(transport)
    open = subscriptions.slot_subscribe
    calls = [-> { subscriptions.raw("getSlot") }, -> { open.next(timeout: 15) }, -> { open.next(timeout: 15) }]
    calls.map { |call| assert_raises(ERPC::TransportError, &call) }
  ensure
    transport&.close
    node&.join
    server.close
  end

  # More than the network takes from this connection while the server does not read.
  LARGE = ("a" * 1_000_000).freeze

  def connect_with_little_room
    connect do |connection, server|
      connection.instance_variable_get(:@socket).setsockopt(Socket::SOL_SOCKET, Socket::SO_SNDBUF, 4096)
      yield connection, server
    end
  end

  # The next message of the client.
  def read_text(server)
    Timeout.timeout(15) do
      length = server.read(2).getbyte(1) & 0x7F
      length = server.read(8).unpack1("Q>") if length == 127
      mask = server.read(4).bytes
      server.read(length).bytes.each_with_index.map { |byte, index| byte ^ mask[index % 4] }.pack("C*")
    end
  end
end
