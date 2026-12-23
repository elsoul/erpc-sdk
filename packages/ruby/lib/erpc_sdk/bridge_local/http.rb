# frozen_string_literal: true

# The settings for local building, and one bounded request: its deadline, its
# cancellation, the limit on the size of the response, and the disposal of a
# response that is not used. The source swap and the chain RPC both go through it.

module ERPC
  module MayanSwiftV2BridgeLocal
    module_function

    def config_value(config, *names)
      return :__bridge_missing__ unless config.is_a?(Hash)
      names.each do |name|
        return config[name] if config.key?(name)
        symbol = name.to_sym
        return config[symbol] if config.key?(symbol)
      end
      :__bridge_missing__
    end

    def check_aborted(client, options)
      client.__send__(:check_aborted, options)
    rescue BridgeError => error
      ERPC.raise_safe_bridge_error(error)
    end

    def local_build_config(client)
      value = client.config.local_build
      return {} if value.nil?
      local_invalid! unless value.is_a?(Hash)
      value
    end

    def local_monotonic_now
      Process.clock_gettime(Process::CLOCK_MONOTONIC)
    end

    def local_deadline(timeout)
      local_monotonic_now + timeout.to_f
    end

    def local_remaining(deadline)
      remaining = deadline - local_monotonic_now
      raise Timeout::Error if remaining <= 0

      remaining
    end

    def local_with_deadline(deadline)
      Timeout.timeout(local_remaining(deadline), Timeout::Error) { yield }
    end

    def dispose_queued_local_responses(queue)
      loop do
        event, value = queue.pop(true)
        dispose_local_response(value) if event == :response
      rescue ThreadError
        break
      end
    end

    def perform_local_adapter_request(client, options, deadline, request)
      queue = Queue.new
      worker = Thread.new do
        begin
          queue << [:response, client.instance_variable_get(:@http_adapter).request(**request)]
        rescue Exception => error # rubocop:disable Lint/RescueException
          queue << [:error, error]
        end
      end
      completed = false
      begin
        loop do
          check_aborted(client, options)
          local_remaining(deadline)
          event, value = begin
            queue.pop(true)
          rescue ThreadError
            sleep(0.001)
            next
          end
          completed = true
          if event == :response
            return value
          end
          ERPC.raise_safe_bridge_error(value) if value.is_a?(BridgeError)
          raise value
        end
      ensure
        unless completed
          worker.kill
          worker.join(RESPONSE_DISPOSAL_TIMEOUT)
          dispose_queued_local_responses(queue)
        else
          worker.join(RESPONSE_DISPOSAL_TIMEOUT)
        end
      end
    end

    def dispose_local_response(response)
      return if response.nil?

      targets = [response]
      unless response.respond_to?(:read_body)
        begin
          body = if response.is_a?(Hash)
                   response[:body] || response["body"]
                 elsif response.respond_to?(:body)
                   response.body
                 end
          targets << body unless body.nil? || body.equal?(response)
        rescue StandardError
          # Disposal is best effort and must not replace a sanitized public error.
        end
      end
      targets.uniq.each do |target|
        %i[cancel close finish].each do |method|
          next unless target.respond_to?(method)

          begin
            Timeout.timeout(RESPONSE_DISPOSAL_TIMEOUT, Timeout::Error) { target.public_send(method) }
            break
          rescue StandardError
            # Try the next best-effort disposal method within the fixed bound.
          end
        end
      end
    end

    def response_status(response)
      if response.respond_to?(:status)
        response.status
      elsif response.is_a?(Hash)
        response[:status] || response["status"]
      end
    end

    def response_declared_size(response)
      headers = if response.is_a?(Hash)
                  response[:headers] || response["headers"]
                elsif response.respond_to?(:headers)
                  response.headers
                end
      return nil unless headers

      value = if headers.respond_to?(:each_pair)
                headers.each_pair.find { |name, _| name.to_s.downcase == "content-length" }&.last
              elsif headers.respond_to?(:[])
                headers["content-length"] || headers["Content-Length"]
              end
      return nil unless value.is_a?(String) || value.is_a?(Integer)

      text = value.to_s
      return nil unless text.match?(/\A[0-9]+\z/)

      Integer(text, 10)
    rescue ArgumentError, TypeError
      nil
    end

    def response_body_source(response)
      if response.is_a?(Hash)
        response[:body] || response["body"]
      elsif response.respond_to?(:body)
        response.body
      end
    end

    def read_response_chunks(response, queue)
      produced_bytes = 0
      enqueue = lambda do |chunk|
        raise LocalResponseInvalidEncoding unless chunk.is_a?(String)

        produced_bytes += chunk.bytesize
        raise LocalResponseTooLarge if produced_bytes > MAX_RESPONSE_BYTES

        queue.push([:chunk, chunk])
      end
      if response.respond_to?(:read_body)
        response.read_body { |chunk| enqueue.call(chunk) }
      else
        body = response_body_source(response)
        if body.respond_to?(:read) && !body.is_a?(String)
          loop do
            chunk = body.read(16_384)
            break if chunk.nil? || chunk.empty?

            enqueue.call(chunk)
          end
        elsif body.respond_to?(:each) && !body.is_a?(String)
          body.each { |chunk| enqueue.call(chunk) }
        else
          enqueue.call(body)
        end
      end
      queue << [:done, nil]
    rescue Exception => error # rubocop:disable Lint/RescueException
      queue << [:error, error]
    end

    def read_local_response_body(response, client, options, deadline = nil)
      chunks = []
      total = 0
      append = lambda do |chunk|
        check_aborted(client, options)
        local_remaining(deadline) unless deadline.nil?
        raise LocalResponseInvalidEncoding unless chunk.is_a?(String)

        total += chunk.bytesize
        raise LocalResponseTooLarge if total > MAX_RESPONSE_BYTES

        chunks << chunk.b
      end
      streaming = response.respond_to?(:read_body)
      source = streaming ? response : response_body_source(response)
      if streaming || (source.respond_to?(:read) && !source.is_a?(String)) || (source.respond_to?(:each) && !source.is_a?(String))
        queue = SizedQueue.new(STREAM_QUEUE_CAPACITY)
        reader = Thread.new { read_response_chunks(response, queue) }
        completed = false
        begin
          loop do
            check_aborted(client, options)
            local_remaining(deadline) unless deadline.nil?
            event, value = begin
              queue.pop(true)
            rescue ThreadError
              sleep(0.001)
              next
            end
            case event
            when :chunk
              append.call(value)
            when :done
              completed = true
              break
            when :error
              if value.is_a?(BridgeError)
                ERPC.raise_safe_bridge_error(value)
              end
              raise value
            end
          end
        ensure
          unless completed
            reader.kill
            reader.join(RESPONSE_DISPOSAL_TIMEOUT)
          else
            reader.join(RESPONSE_DISPOSAL_TIMEOUT)
          end
        end
      else
        append.call(source)
      end
      check_aborted(client, options)
      local_remaining(deadline) unless deadline.nil?
      text = chunks.join.b.force_encoding(Encoding::UTF_8)
      raise LocalResponseInvalidEncoding unless text.valid_encoding?

      text
    end
  end
end
