# frozen_string_literal: true

require_relative "test_helper"

class WebSocketConnectionTest < Minitest::Test
  # Accepts one connection, and yields what the client uses.
  def connect
    server = TCPServer.open("127.0.0.1", 0)
    accepting = Thread.new do
      server.accept.tap do |socket|
        key = socket.gets("\r\n\r\n")[/^Sec-WebSocket-Key: (\S+)/, 1]
        accept = Digest::SHA1.base64digest("#{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
        socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: #{accept}\r\n\r\n")
      end
    end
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
