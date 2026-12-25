# frozen_string_literal: true

# One WebSocket connection: the upgrade, and reading and writing messages.

module ERPC
  class WebSocketConnection
    # A server can announce more than it sends, and every read takes the memory for its length first.
    READ_SIZE = 1024 * 1024
    private_constant :READ_SIZE

    # +redactions+ must not appear in the error of a connection that the server has closed. Without
    # them, the error has no reason.
    def initialize(url, timeout, redactions: nil)
      @uri = URI.parse(url)
      @timeout = timeout
      @redactions = redactions
      @write_mutex = Lock.new
      # What is left of the frames that something has cut off.
      @rest = "".b
      connect
    end

    def inspect
      "#<#{self.class} endpoint=#{URLs.origin(@uri).inspect}>"
    end

    def write_text(text)
      write_frame(0x1, text.b)
    end

    def read_message
      payload = +"".b
      started = false
      loop do
        final, opcode, chunk = read_frame
        case opcode
        when 0x0
          raise TransportError, "ERPC returned an invalid WebSocket frame" unless started
          payload << chunk
        when 0x1, 0x2
          raise TransportError, "ERPC returned an invalid WebSocket frame" if started
          started = true
          payload << chunk
        when 0x8
          raise Failure.closed(chunk, @redactions)
        when 0x9
          write_frame(0xA, chunk)
          next
        when 0xA
          next
        else
          raise TransportError, "ERPC returned an invalid WebSocket frame"
        end
        return payload.force_encoding(Encoding::UTF_8) if final
      end
    end

    def close
      announce_close
      # Without this, a thread that waits for the server does not notice the end.
      @socket.to_io.shutdown(Socket::SHUT_RD)
    rescue StandardError
      nil
    ensure
      @socket&.close
    end

    private

    # The server may have stopped reading, and nobody waits longer than a second for that.
    def announce_close
      TimeLimit.run([@timeout, 1].compact.min) { write_frame(0x8, "".b) }
    rescue ::Timeout::Error, Error
      nil
    end

    def connect
      unless %w[ws wss].include?(@uri.scheme) && @uri.host
        raise ConfigError, "WebSocket endpoint must be an absolute WS(S) URL"
      end

      tcp = nil
      # Set inside, because an interruption at the end of the block would lose its value.
      TimeLimit.run(@timeout) { tcp = TCPSocket.new(@uri.host, @uri.port) }
      send_at_once(tcp)
      @socket = if @uri.scheme == "wss"
                  context = OpenSSL::SSL::SSLContext.new
                  context.set_params
                  ssl = OpenSSL::SSL::SSLSocket.new(tcp, context)
                  ssl.hostname = @uri.host if ssl.respond_to?(:hostname=)
                  ssl.sync_close = true
                  TimeLimit.run(@timeout) { ssl.connect }
                  ssl
                else
                  tcp
                end
      handshake
      open = true
    rescue ::Timeout::Error
      raise TimeoutError, @timeout, cause: nil
    rescue IOError, SocketError, SystemCallError, OpenSSL::SSL::SSLError => error
      raise Failure.transport(error, "Unable to reach ERPC WebSocket"), cause: nil
    ensure
      # Also when the program interrupts this.
      tcp&.close unless open
    end

    # Otherwise the system keeps a small request back until the server has acknowledged the one before,
    # which takes about 40 milliseconds. The connection also works without this.
    def send_at_once(tcp)
      tcp.setsockopt(Socket::IPPROTO_TCP, Socket::TCP_NODELAY, 1)
    rescue SystemCallError
      nil
    end

    def handshake
      key = Base64.strict_encode64(SecureRandom.random_bytes(16))
      host = @uri.host
      default_port = (@uri.scheme == "wss" ? 443 : 80)
      host = "#{host}:#{@uri.port}" unless @uri.port == default_port
      request = [
        "GET #{@uri.request_uri} HTTP/1.1",
        "Host: #{host}",
        "Upgrade: websocket",
        "Connection: Upgrade",
        "Sec-WebSocket-Key: #{key}",
        "Sec-WebSocket-Version: 13",
        "\r\n"
      ].join("\r\n")
      TimeLimit.run(@timeout) { @socket.write(request) }
      headers = read_until("\r\n\r\n", 64 * 1024)
      status, *lines = headers.split("\r\n")
      code = status.to_s[%r{\AHTTP/1\.[01] (\d{3})\b}, 1]
      unless code == "101"
        # What came with the status may quote the request, so it is left out.
        message = ["ERPC rejected the WebSocket upgrade", ("HTTP #{code}" if code)].compact.join(": ")
        raise TransportError.new(message, http_status: code&.to_i)
      end

      response_headers = lines.filter_map do |line|
        name, separator, value = line.partition(":")
        [name.downcase, value.strip] unless separator.empty?
      end.to_h
      expected = Base64.strict_encode64(Digest::SHA1.digest("#{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
      unless response_headers["upgrade"]&.downcase == "websocket" &&
             response_headers["connection"]&.downcase&.split(/\s*,\s*/)&.include?("upgrade") &&
             secure_compare(response_headers["sec-websocket-accept"].to_s, expected)
        raise TransportError, "ERPC returned an invalid WebSocket upgrade"
      end
    rescue ::Timeout::Error
      raise TimeoutError, @timeout, cause: nil
    end

    def read_until(delimiter, limit)
      value = +"".b
      until value.end_with?(delimiter)
        value << read_exact(1)
        raise TransportError, "ERPC returned oversized WebSocket headers" if value.bytesize > limit
      end
      value
    end

    def read_frame
      header = read_exact(2, probe: true).bytes
      unless (header[0] & 0x70).zero?
        raise TransportError, "ERPC returned an invalid WebSocket frame"
      end
      final = (header[0] & 0x80) != 0
      opcode = header[0] & 0x0F
      masked = (header[1] & 0x80) != 0
      raise TransportError, "ERPC returned an invalid WebSocket frame" if masked

      length = header[1] & 0x7F
      length = read_exact(2).unpack1("n") if length == 126
      length = read_exact(8).unpack1("Q>") if length == 127
      if opcode >= 0x8 && (!final || length > 125)
        raise TransportError, "ERPC returned an invalid WebSocket control frame"
      end

      payload = read_exact(length)
      [final, opcode, payload]
    end

    def write_frame(opcode, payload)
      mask = SecureRandom.random_bytes(4)
      header = [0x80 | opcode]
      length = payload.bytesize
      if length < 126
        header << (0x80 | length)
        prefix = header.pack("C*")
      elsif length <= 65_535
        header << (0x80 | 126)
        prefix = header.pack("C*") + [length].pack("n")
      else
        header << (0x80 | 127)
        prefix = header.pack("C*") + [length].pack("Q>")
      end
      masked = payload.bytes.each_with_index.map { |byte, index| byte ^ mask.getbyte(index % 4) }.pack("C*")
      @write_mutex.synchronize { write_whole(prefix + mask + masked) }
    rescue ::Timeout::Error
      raise TimeoutError, @timeout, cause: nil
    rescue IOError, EOFError, SocketError, SystemCallError, OpenSSL::SSL::SSLError
      raise TransportError, "Unable to reach ERPC WebSocket", cause: nil
    end

    # The limit is for this message and what is left of those before it. It starts when no other thread
    # writes. Most messages are written at once, and need none.
    def write_whole(frame)
      obstacle = write_some(frame)
      return if @rest.empty?

      TimeLimit.run(@timeout) do
        until @rest.empty?
          # It is :wait_writable or :wait_readable. Unlike `IO.select`, both end when the socket is closed.
          @socket.to_io.public_send(obstacle) if obstacle
          obstacle = write_some
        end
      end
    end

    # In one step, so that nothing is lost or sent twice when something ends this early. The rest then goes
    # before the next frame. Otherwise the server would take that one for it.
    def write_some(frame = nil)
      Thread.handle_interrupt(TimeLimit::ALL_LATER) do
        # An empty text would also copy the whole rest, and TLS takes only 16 kilobytes at a time.
        @rest << frame if frame
        written = @socket.write_nonblock(@rest, exception: false)
        next written if written.is_a?(Symbol)

        @rest = @rest.byteslice(written..)
        nil
      end
    end

    # With +probe+, a quiet connection is closed only when it does not answer a ping either.
    def read_exact(length, probe: false)
      value = +"".b
      while value.bytesize < length
        # Read before waiting: OpenSSL may hold bytes that it has already taken from the socket.
        chunk = @socket.read_nonblock([length - value.bytesize, READ_SIZE].min, exception: false)
        raise EOFError if chunk.nil?

        if chunk.is_a?(String)
          value << chunk
          next
        end
        ready = chunk == :wait_writable ? IO.select(nil, [@socket], nil, @timeout) : IO.select([@socket], nil, nil, @timeout)
        next if ready
        raise TimeoutError, @timeout, cause: nil unless probe && value.empty?

        probe = false
        write_frame(0x9, "".b)
      end
      value
    rescue IOError, SocketError, SystemCallError, OpenSSL::SSL::SSLError => error
      raise TransportError.new("ERPC WebSocket connection closed", reason: Failure.transport(error).reason), cause: nil
    end

    def secure_compare(left, right)
      return false unless left.bytesize == right.bytesize

      left.bytes.zip(right.bytes).reduce(0) { |difference, (a, b)| difference | (a ^ b) }.zero?
    end
  end
end
