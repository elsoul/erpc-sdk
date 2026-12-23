# frozen_string_literal: true

# One WebSocket connection: the upgrade, and reading and writing messages.

module ERPC
  class WebSocketConnection
    MAX_MESSAGE_SIZE = 16 * 1024 * 1024
    private_constant :MAX_MESSAGE_SIZE

    def initialize(url, timeout)
      @uri = URI.parse(url)
      @timeout = timeout
      @write_mutex = Mutex.new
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
          raise TransportError, "ERPC WebSocket connection closed"
        when 0x9
          write_frame(0xA, chunk)
          next
        when 0xA
          next
        else
          raise TransportError, "ERPC returned an invalid WebSocket frame"
        end
        raise TransportError, "ERPC WebSocket message is too large" if payload.bytesize > MAX_MESSAGE_SIZE
        return payload.force_encoding(Encoding::UTF_8) if final
      end
    end

    def close
      write_frame(0x8, "".b)
    rescue StandardError
      nil
    ensure
      @socket&.close
    end

    private

    def connect
      unless %w[ws wss].include?(@uri.scheme) && @uri.host
        raise ConfigError, "WebSocket endpoint must be an absolute WS(S) URL"
      end

      tcp = Timeout.timeout(@timeout) { TCPSocket.new(@uri.host, @uri.port) }
      @socket = if @uri.scheme == "wss"
                  context = OpenSSL::SSL::SSLContext.new
                  context.set_params
                  ssl = OpenSSL::SSL::SSLSocket.new(tcp, context)
                  ssl.hostname = @uri.host if ssl.respond_to?(:hostname=)
                  ssl.sync_close = true
                  Timeout.timeout(@timeout) { ssl.connect }
                  ssl
                else
                  tcp
                end
      handshake
    rescue ::Timeout::Error
      tcp&.close
      raise TimeoutError, @timeout, cause: nil
    rescue ConfigError, TimeoutError
      tcp&.close
      raise
    rescue IOError, EOFError, SocketError, SystemCallError, OpenSSL::SSL::SSLError
      tcp&.close
      raise TransportError, "Unable to reach ERPC WebSocket", cause: nil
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
      Timeout.timeout(@timeout) { @socket.write(request) }
      headers = read_until("\r\n\r\n", 64 * 1024)
      status, *lines = headers.split("\r\n")
      raise TransportError, "ERPC rejected the WebSocket upgrade" unless status&.match?(%r{\AHTTP/1\.[01] 101\b})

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
      raise TransportError, "ERPC WebSocket message is too large" if length > MAX_MESSAGE_SIZE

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
      @write_mutex.synchronize do
        Timeout.timeout(@timeout) { @socket.write(prefix + mask + masked) }
      end
    rescue ::Timeout::Error
      raise TimeoutError, @timeout, cause: nil
    rescue IOError, EOFError, SocketError, SystemCallError, OpenSSL::SSL::SSLError
      raise TransportError, "Unable to reach ERPC WebSocket", cause: nil
    end

    # With +probe+, a quiet connection is closed only when it does not answer a ping either.
    def read_exact(length, probe: false)
      value = +"".b
      while value.bytesize < length
        # Read before waiting: OpenSSL may hold bytes that it has already taken from the socket.
        chunk = @socket.read_nonblock(length - value.bytesize, exception: false)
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
    rescue EOFError, IOError, SocketError, SystemCallError, OpenSSL::SSL::SSLError
      raise TransportError, "ERPC WebSocket connection closed", cause: nil
    end

    def secure_compare(left, right)
      return false unless left.bytesize == right.bytesize

      left.bytes.zip(right.bytes).reduce(0) { |difference, (a, b)| difference | (a ^ b) }.zero?
    end
  end
end
