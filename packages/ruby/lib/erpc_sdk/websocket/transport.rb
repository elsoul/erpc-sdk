# frozen_string_literal: true

# JSON-RPC requests and notifications over one WebSocket connection.

module ERPC
  class WebSocketJsonRpcTransport
    attr_reader :endpoint

    def initialize(connection_url, credential, timeout, connection_factory: nil, direct: false,
                   redactions: [], unavailable_namespace: nil, origin_only: false)
      @connection_url = connection_url
      @credential = credential
      @timeout = timeout
      @direct = direct
      @redactions = direct ? redactions : Redaction.hosted_variants(credential, {}, connection_url)
      @unavailable_namespace = unavailable_namespace
      @endpoint = origin_only ? URLs.origin(connection_url) : URLs.public_endpoint(connection_url)
      @connection_factory = connection_factory || ->(url, seconds) { WebSocketConnection.new(url, seconds) }
      @mutex = Mutex.new
      @connection = nil
      @reader = nil
      @pending = {}
      @listeners = {}
      @end_listeners = {}
      @next_id = 0
      @next_listener_id = 0
      @closed = false
    end

    def inspect
      "#<#{self.class} endpoint=#{URLs.origin(@connection_url).inspect}>"
    end

    # The block receives the result before any later message of the connection is read.
    def request(method, params = nil, &on_result)
      connection = ensure_connection
      request_id = @mutex.synchronize { @next_id += 1 }
      queue = Queue.new
      @mutex.synchronize { @pending[request_id] = [queue, on_result] }
      body = { "jsonrpc" => "2.0", "id" => request_id, "method" => method }
      body["params"] = params unless params.nil?
      connection.write_text(JSON.generate(body))
      response = Timeout.timeout(@timeout) { queue.pop }
      raise response if response.is_a?(Exception)

      unwrap(response, request_id)
    rescue ::Timeout::Error
      raise TimeoutError, @timeout, cause: nil
    ensure
      @mutex.synchronize { @pending.delete(request_id) } if request_id
    end

    def on_notification(listener = nil, &block)
      selected = listener || block
      raise ArgumentError, "listener is required" unless selected

      listener_id = @mutex.synchronize do
        @next_listener_id += 1
        @listeners[@next_listener_id] = selected
        @next_listener_id
      end
      -> { @mutex.synchronize { @listeners.delete(listener_id) } }
    end

    # Calls the block once when the connection ends, with true when it was lost.
    def on_end(&block)
      key = Object.new
      @mutex.synchronize { @end_listeners[key] = block }
      -> { @mutex.synchronize { @end_listeners.delete(key) } }
    end

    def close
      connection = @mutex.synchronize do
        return if @closed

        @closed = true
        current, @connection = @connection, nil
        current
      end
      connection&.close
      # A block of a subscription runs on the reader thread, and may close the client.
      @reader&.join(1) unless @reader.equal?(Thread.current)
      fail_pending(TransportError.new("WebSocket transport is closed"))
      ended = @mutex.synchronize do
        @listeners.clear
        take_end_listeners
      end
      ended.each { |listener| listener.call(false) }
      nil
    end

    private

    def ensure_connection
      ensure_configured
      @mutex.synchronize do
        raise TransportError, "WebSocket transport is closed" if @closed
        return @connection if @connection

        @connection = @connection_factory.call(@connection_url, @timeout)
        connection = @connection
        @reader = Thread.new { read_loop(connection) }
        @reader.report_on_exception = false
        connection
      end
    end

    def read_loop(connection)
      loop do
        value = JSON.parse(connection.read_message)
        next unless value.is_a?(Hash)

        id = value["id"]
        if id.is_a?(Integer) || id.is_a?(String)
          queue, on_result = @mutex.synchronize { @pending[id] }
          on_result&.call(value["result"])
          queue << value if queue
        elsif value["method"].is_a?(String) && value.key?("params")
          listeners = @mutex.synchronize { @listeners.values.dup }
          listeners.each do |listener|
            listener.call(value)
          rescue StandardError
            next
          end
        end
      rescue JSON::ParserError
        next
      end
    rescue StandardError => error
      # In one step, so that a subscription of the next connection is not among them.
      ended, lost = @mutex.synchronize do
        @connection = nil if @connection.equal?(connection)
        [take_end_listeners, !@closed]
      end
      fail_pending(TransportError.new(Redaction.text(error.message, @redactions)))
      ended.each { |listener| listener.call(lost) }
      connection.close
    end

    def take_end_listeners
      ended, @end_listeners = @end_listeners.values, {}
      ended
    end

    def fail_pending(error)
      queues = @mutex.synchronize { @pending.values.dup }
      queues.each { |queue, _on_result| queue << error }
    end

    def unwrap(response, expected_id)
      unless response.is_a?(Hash) && response["id"] == expected_id
        raise InvalidResponseError, "ERPC returned an invalid WebSocket response"
      end
      if response.key?("error")
        error = response["error"]
        unless error.is_a?(Hash) && error["code"].is_a?(Integer) && error["message"].is_a?(String)
          raise InvalidResponseError, "ERPC returned an invalid RPC error"
        end
        data = error.key?("data") ? Redaction.value(error["data"], @redactions) : nil
        raise JsonRpcError.new(error["code"], Redaction.text(error["message"], @redactions), data)
      end
      raise InvalidResponseError, "ERPC returned an invalid WebSocket response" unless response.key?("result")

      response["result"]
    end

    def ensure_configured
      return if @unavailable_namespace.nil?

      raise NotConfiguredError, @unavailable_namespace
    end
  end
end
