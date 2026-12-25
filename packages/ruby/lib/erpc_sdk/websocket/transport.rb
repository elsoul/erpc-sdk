# frozen_string_literal: true

# JSON-RPC requests and notifications over one WebSocket connection.

module ERPC
  class WebSocketJsonRpcTransport
    attr_reader :endpoint

    def initialize(connection_url, credential, timeout, connection_factory: nil, direct: false,
                   redactions: [], unavailable_namespace: nil, origin_only: false)
      @connection_url = connection_url
      @credential = credential
      # As for Timeout.timeout, nil and 0 are no limit.
      @timeout = timeout unless timeout.to_f.zero?
      @direct = direct
      @redactions = direct ? redactions : Redaction.hosted_variants(credential, {}, connection_url)
      @unavailable_namespace = unavailable_namespace
      @endpoint = origin_only ? URLs.origin(connection_url) : URLs.public_endpoint(connection_url)
      @connection_factory = connection_factory ||
                            ->(url, seconds) { WebSocketConnection.new(url, seconds, redactions: @redactions) }
      @mutex = Lock.new
      @connecting = Turns.new
      # Why the last attempt to connect has failed.
      @failure = nil
      @connection = nil
      @reader = nil
      @pending = {}
      @routes = NotificationRoutes.new
      # Of all objects that subscribe with this transport: the lock, and the open subscriptions.
      @subscriptions = [Lock.new, {}]
      @end_listeners = {}
      @next_id = 0
      @closed = false
    end

    def inspect
      "#<#{self.class} endpoint=#{URLs.origin(@connection_url).inspect}>"
    end

    # The block receives the result before any later message of the connection is read. A Proc
    # that it returns is called next, when the thread of the caller has the answer.
    def request(method, params = nil, &on_result)
      ensure_configured
      open_connection
      send_request(method, params, on_result) do
        raise TransportError, "WebSocket transport is closed" if @closed

        @connection || raise(Failure.closed)
      end
    end

    def on_notification(listener = nil, &block)
      selected = listener || block
      raise ArgumentError, "listener is required" unless selected

      @routes.listen(selected)
    end

    # Calls the block once when the connection ends, with true when it was lost.
    def on_end(&block)
      on_end_with_error { |error| block.call(!error.nil?) }
    end

    # Waits for a block that runs in another thread, at most a second, because that block may wait for
    # this one.
    def close
      closing = Thread.handle_interrupt(TimeLimit::ALL_LATER) do
        connection = @mutex.synchronize do
          @closed = true
          current, @connection = @connection, nil
          current
        end
        # A thread of its own also closes it when the program interrupts this one.
        TimeLimit.start_thread { connection.close } if connection
      end
      closing&.join
      # A block runs on the reader thread, and may close the client.
      @reader&.join(1) unless @reader.equal?(Thread.current)
      ended, waiting = @mutex.synchronize { [take(@end_listeners), take(@pending)] }
      announce_end(ended, waiting, false, TransportError.new("WebSocket transport is closed"))
      nil
    end

    private

    attr_reader :connection, :routes, :subscriptions, :timeout

    # Calls the block once when the connection ends, with the error of a subscription when it was lost.
    def on_end_with_error(&block)
      key = Object.new
      @mutex.synchronize { @end_listeners[key] = block }
      -> { @mutex.synchronize { @end_listeners.delete(key) } }
    end

    # A request that ends a subscription of +connection+. When that connection has ended, so has the
    # subscription. Then this returns true and sends nothing: on the next one the id may be another's.
    #
    # The block of a subscription runs on the thread that reads the answer. There this returns true
    # when the request is sent.
    def request_on(connection, method, params, &on_result)
      send_request(method, params, on_result, wait: !@reader.equal?(Thread.current)) do
        return true unless connection.equal?(@connection)

        connection
      end
    end

    # Ends a subscription that the program does not have, and does not wait for the answer. Returns false
    # when the server does not read.
    def end_on_server(connection, method, id)
      send_request(method, [id], nil, wait: false) { connection }
    rescue TimeoutError
      false
    rescue Error
      true # It has ended with its connection.
    end

    # The block gives the connection, and has the lock.
    def send_request(method, params, on_result, wait: true)
      request_id = @mutex.synchronize { @next_id += 1 }
      body = { "jsonrpc" => "2.0", "id" => request_id, "method" => method }
      body["params"] = params unless params.nil?
      text = JSON.generate(body)
      queue = Queue.new
      # In one step, so that the request hears of the end of its connection.
      choose = -> { @mutex.synchronize { yield.tap { @pending[request_id] = [queue, on_result] } } }
      subscribes = method.to_s.end_with?("Subscribe", "_subscribe")
      connection = subscribes ? @routes.connection_for(on_result, &choose) : choose.call
      connection.write_text(text)
      return true unless wait

      response = TimeLimit.pop(queue, @timeout)
      raise response if response.is_a?(Exception)

      unwrap(response, request_id)
    rescue ::Timeout::Error
      raise TimeoutError, @timeout, cause: nil
    ensure
      # The block also gets an answer that comes after the time limit.
      @mutex.synchronize { @pending.delete(request_id) } if request_id && !on_result
    end

    # One thread connects, and the others wait for it. When it fails, so do they: with one attempt
    # after the other, the last one could wait many times as long as the time limit. +@mutex+ stays
    # free, so that +close+ does not wait for that.
    def open_connection
      return if open_or_closed?

      before = @failure
      @connecting.synchronize do
        next if open_or_closed?

        failure = @failure
        # A copy, so that each thread has a backtrace of its own.
        raise failure.dup.tap { |copy| copy.set_backtrace(nil) } unless failure.equal?(before)

        use(connect)
      end
    end

    def open_or_closed?
      @mutex.synchronize { @closed || @connection }
    end

    # In one step, because on a connection that no thread reads, every later call would wait in vain.
    # With the lock, because a call that finds the connection also needs to know its reader.
    def use(connection)
      used = Thread.handle_interrupt(TimeLimit::ALL_LATER) do
        @mutex.synchronize do
          next if @closed

          @reader = TimeLimit.start_thread { read_loop(connection) }
          @connection = connection
        end
      end
      connection.close unless used
    end

    def connect
      @connection_factory.call(@connection_url, @timeout)
    rescue Error => error
      @failure = error
      raise if @direct || !error.message.end_with?("HTTP 401")

      @failure = Failure.advise_on_key(error)
      raise @failure, cause: nil
    end

    def read_loop(connection)
      loop do
        value = JSON.parse(connection.read_message)
        next unless value.is_a?(Hash)

        id = value["id"]
        if id.is_a?(Integer) || id.is_a?(String)
          queue, on_result = @mutex.synchronize { @pending.delete(id) }
          afterwards = on_result&.call(value["result"])
          queue << value if queue
          afterwards.call if afterwards.is_a?(Proc)
        elsif value["method"].is_a?(String) && value.key?("params")
          notify(connection, value)
        end
      rescue JSON::ParserError
        next
      end
    rescue StandardError => error
      # In one step, so that no subscription and no request of the next connection is among them.
      ended, waiting, lost = @mutex.synchronize do
        @connection = nil if @connection.equal?(connection)
        [take(@end_listeners), take(@pending), !@closed]
      end
      announce_end(ended, waiting, lost, end_of_calls(error, lost))
      connection.close
    end

    def end_of_calls(error, lost)
      code = error.close_code if error.is_a?(TransportError)
      # After +close+, the last frame of the server only answers that of the client.
      return Failure.closed if code && !lost

      TransportError.new(Redaction.text(error.message, @redactions), close_code: code)
    end

    # When a block closes the client, the next one does not start any more.
    def notify(connection, notification)
      @routes.blocks_for(connection, notification).each do |block|
        block.call(notification) unless @closed
      rescue StandardError
        next
      end
    end

    # Empties the table. The caller holds the lock.
    def take(table)
      table.values.tap { table.clear }
    end

    def announce_end(ended, waiting, lost, error)
      # First after a loss: a program that hears of it may connect again, and the rest waits for that.
      waiting.each { |queue, _on_result| queue << error } if lost
      # Without a code, this error may say that a request has timed out. A subscription has not.
      loss = error.close_code ? error : Failure.closed if lost
      ended.each { |listener| listener.call(loss) }
      # Last after +close+: a request to unsubscribe has succeeded when its subscription has ended.
      waiting.each { |queue, _on_result| queue << error } unless lost
    end

    def unwrap(response, expected_id)
      unless response.is_a?(Hash) && response["id"] == expected_id
        raise InvalidResponseError, "ERPC returned an invalid WebSocket response"
      end
      error = response["error"]
      unless error.nil?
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
