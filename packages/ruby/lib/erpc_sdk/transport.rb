# frozen_string_literal: true

require "json"
require "net/http"
require "openssl"
require "socket"
require "thread"
require "uri"
require "zlib"

require_relative "http_connections"
require_relative "internal/lock"
require_relative "internal/request_headers"
require_relative "internal/time_limit"

module ERPC
  # `headers` is optional: without it an HttpError has no `retry_after`.
  HttpResponse = Struct.new(:status, :body, :headers, keyword_init: true)
  HttpStreamResponse = Struct.new(:status, :body, :close, keyword_init: true)

  # What Net::HTTP raises when a request fails. The text may quote the answer of
  # the server, so an SDK error replaces it.
  HTTP_LIBRARY_ERRORS = [
    IOError, SocketError, SystemCallError, OpenSSL::SSL::SSLError, Zlib::Error,
    Net::ProtocolError, Net::HTTPBadResponse, Net::HTTPHeaderSyntaxError
  ].freeze
  private_constant :HTTP_LIBRARY_ERRORS

  # Sends one request with Net::HTTP.
  module Exchange
    module_function

    # Without the last two options Net::HTTP sends a GET that failed a second
    # time, and returns an answer that is cut as if it were complete.
    def start(uri, timeout, &block)
      TimeLimit.run(nil) do
        Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == "https", open_timeout: timeout,
                        read_timeout: timeout, write_timeout: timeout, max_retries: 0, ignore_eof: false, &block)
      end
    end

    # Yields the pieces of the body and returns the answer. The connection comes from
    # `connections.start`. Without it, a new one serves this request alone.
    def run(uri, request, timeout, connections = self, &block)
      answer = nil
      connections.start(uri, timeout) do |http|
        http.request(request) { |received| read(answer = received, &block) }
        true
      end
      answer
    rescue *HTTP_LIBRARY_ERRORS
      # A refusal is reported by its status, even if its text is cut.
      raise if answer.nil? || answer.is_a?(Net::HTTPSuccess)

      answer
    end

    # Ruby 3.1.0 to 3.1.2 have no `ignore_eof`, so the size is checked here too.
    def read(answer)
      # The size of a chunked or an encoded body is not its Content-Length, and a
      # 304 has a length without a body.
      sized = answer.class.body_permitted? && !answer.chunked? && !answer["content-encoding"]
      length = answer.content_length if sized
      size = 0
      answer.read_body do |piece|
        size += piece.bytesize
        yield piece
      end
      raise EOFError if length && size < length
    end
  end
  private_constant :Exchange

  # Opens a connection for each call. Only those to the scheme, host and port of a URL in
  # `keep_open` stay open for later calls. A client names the hosts of ERPC there. Name your
  # own node only if it keeps idle connections for more than 30 seconds: when it closes one in
  # the moment of a call, the call fails with the reason `closed`, and is not sent again.
  class NetHttpAdapter
    def initialize(keep_open: [])
      @erpc_connections = HttpConnections.new(keep_open)
    end

    # Closes the idle connections. Later calls still work, and keep none.
    def close
      @erpc_connections&.close
      nil
    end

    def request(method:, url:, headers:, body: nil, timeout: DEFAULT_TIMEOUT)
      uri = URI.parse(url)
      request = build_request(method, uri, headers, body)
      text = String.new(encoding: Encoding::BINARY)
      answer = Exchange.run(uri, request, timeout, erpc_connections) { |piece| text << piece }
      HttpResponse.new(status: answer.code.to_i, body: text, headers: answer.to_hash)
    rescue Net::OpenTimeout, Net::ReadTimeout, Net::WriteTimeout
      raise TimeoutError, timeout, cause: nil
    rescue *HTTP_LIBRARY_ERRORS => error
      raise Failure.transport(error), cause: nil
    end

    # Execute a POST and yield the HTTP status plus an incremental body
    # enumerator while Net::HTTP still owns the open response. Consumers must
    # drain the enumerator inside the block; returning from the block closes
    # the response, and the connection too unless it is kept and the body was
    # read to its end. This capability is intentionally additive;
    # request retains its released behavior.
    def request_stream(method:, url:, headers:, body:, timeout: DEFAULT_TIMEOUT)
      raise ArgumentError, "request_stream requires a block" unless block_given?

      uri = URI.parse(url)
      request = build_request(method, uri, headers, body)
      result = refusal = nil
      erpc_connections.start(uri, timeout) do |http|
        complete = false
        http.request(request) do |response|
          chunks = Enumerator.new do |yielder|
            Exchange.read(response) { |chunk| yielder << chunk }
            complete = true
          end
          result = yield(response.code.to_i, chunks, response.to_hash)
        rescue StandardError => refusal
          # Net::HTTP closes the connection when an error leaves this block.
          raise unless complete
        end
        complete
      end
      raise refusal if refusal

      result
    rescue Net::OpenTimeout, Net::ReadTimeout, Net::WriteTimeout
      raise TimeoutError, timeout, cause: nil
    rescue *HTTP_LIBRARY_ERRORS => error
      raise Failure.transport(error), cause: nil
    end

    private

    # A subclass may have an `initialize` that does not call this one, and `connections` of its own.
    def erpc_connections
      @erpc_connections || Exchange
    end

    # Net::HTTP quotes a header value it refuses in its error message.
    def build_request(method, uri, headers, body)
      request = { get: Net::HTTP::Get, post: Net::HTTP::Post }.fetch(method.to_sym).new(uri.request_uri, headers)
      request.body = body unless body.nil?
      request
    rescue ArgumentError
      raise ConfigError, "HTTP headers are invalid", cause: nil
    end
  end

  # JSON-RPC batches for a transport that has `max_batch_size` and the private
  # methods `ensure_configured`, `rpc_call`, `post`, `unwrap` and `raise_rpc`.
  module JsonRpcBatch
    # The error of one call is raised, or given to the block, whose value then
    # takes the place of the result of that call.
    def batch(calls)
      return [] if calls.empty?
      if calls.length > max_batch_size
        raise InvalidResponseError, "A batch may contain at most #{max_batch_size} calls"
      end
      ensure_configured

      requests = calls.map do |call|
        method = call.fetch(:method) { call.fetch("method") }
        if call.key?(:params) || call.key?("params")
          rpc_call(method, "params" => call.key?(:params) ? call[:params] : call["params"])
        else
          rpc_call(method)
        end
      rescue KeyError
        raise ConfigError, "batch calls require a method"
      end

      response = post(requests)
      unless response.is_a?(Array)
        raise_rpc(response["error"]) if response.is_a?(Hash) && response["error"].is_a?(Hash)
        raise InvalidResponseError, "ERPC returned a non-array batch response"
      end

      by_id = {}
      response.each do |item|
        unless item.is_a?(Hash) && valid_id?(item["id"])
          raise InvalidResponseError, "ERPC returned an invalid batch item"
        end
        raise InvalidResponseError, "ERPC returned a duplicate batch id" if by_id.key?(item["id"])

        by_id[item["id"]] = item
      end

      results = requests.map do |request|
        item = by_id.delete(request["id"])
        raise InvalidResponseError, "ERPC omitted a batch response" unless item

        unwrap(item, request["id"])
      rescue Error => error
        raise unless block_given?

        yield error
      end
      raise InvalidResponseError, "ERPC returned an unexpected batch response id" unless by_id.empty?

      results
    end

    private

    def valid_id?(value)
      value.is_a?(Integer) || value.is_a?(String)
    end
  end
  private_constant :JsonRpcBatch

  class HttpJsonRpcTransport
    include JsonRpcBatch

    attr_reader :max_batch_size

    def initialize(api_key: nil, endpoint:, headers: {}, timeout:, adapter:, max_batch_size: 256,
                   direct: false, redactions: [], unavailable_namespace: nil, evm_path: "")
      @api_key = api_key
      @endpoint = endpoint
      # Avalanche: the C-Chain path below `endpoint`. A native method, which has
      # a dot in its name, is sent to `endpoint` itself.
      @evm_path = evm_path
      @headers = headers.to_h.dup.freeze
      @timeout = timeout
      @adapter = adapter
      @max_batch_size = max_batch_size
      @direct = direct
      @redactions = direct ? redactions : Redaction.hosted_variants(api_key, headers.to_h, endpoint)
      @unavailable_namespace = unavailable_namespace
      @public_endpoint = public_form(endpoint)
      @next_id = 0
      @id_mutex = Lock.new
    end

    def endpoint
      @public_endpoint
    end

    def inspect
      "#<#{self.class} endpoint=#{URLs.origin(@endpoint).inspect} max_batch_size=#{max_batch_size.inspect}>"
    end

    # A block, if given, receives the text of the answer before it is decoded.
    def request(method, params = nil, &inspect_text)
      ensure_configured
      body = params.nil? ? rpc_call(method) : rpc_call(method, "params" => params)
      unwrap(post(body, method.include?(".") ? "" : @evm_path, &inspect_text), body.fetch("id"))
    end

    private

    # What a program may read of the endpoint.
    def public_form(endpoint)
      URLs.public_endpoint(endpoint)
    end

    def ensure_configured
      return if @unavailable_namespace.nil?

      raise NotConfiguredError, @unavailable_namespace
    end

    # Whether a request has an RPC key of ERPC.
    def rpc_key?
      !@direct
    end

    def next_id
      @id_mutex.synchronize { @next_id += 1 }
    end

    def rpc_call(method, params = {})
      { "jsonrpc" => "2.0", "id" => next_id, "method" => method }.merge(params)
    end

    # `path` is added to the path of the endpoint.
    def post(body, path = @evm_path)
      ensure_configured
      uri = URI.parse(@endpoint)
      uri.path = "#{uri.path.sub(%r{/+\z}, "")}#{path}" unless path.empty?
      unless @direct
        query = URI.decode_www_form(uri.query.to_s)
        query << ["api-key", @api_key]
        uri.query = URI.encode_www_form(query)
      end
      response = @adapter.request(
        method: :post,
        url: uri.to_s,
        headers: protocol_headers,
        body: JSON.generate(body),
        timeout: @timeout
      )
      raise Failure.answer(response, @redactions, rpc_key: rpc_key?) unless response.status.between?(200, 299)

      yield response.body if block_given?
      decode(response.body)
    end

    def decode(text)
      JSON.parse(text)
    rescue JSON::ParserError
      raise InvalidResponseError, "ERPC returned malformed JSON", cause: nil
    end

    def unwrap(response, expected_id)
      unless response.is_a?(Hash) && response["id"] == expected_id
        raise InvalidResponseError, "ERPC returned an unexpected response id"
      end
      # Some nodes write a null error beside a result.
      raise_rpc(response["error"]) unless response["error"].nil?
      raise InvalidResponseError, "ERPC returned an invalid response" unless response.key?("result")

      response["result"]
    end

    def raise_rpc(error)
      unless error.is_a?(Hash) && error["code"].is_a?(Integer) && error["message"].is_a?(String)
        raise InvalidResponseError, "ERPC returned an invalid RPC error"
      end

      data = error.key?("data") ? Redaction.value(error["data"], @redactions) : nil
      raise JsonRpcError.new(error["code"], Redaction.text(error["message"], @redactions), data)
    end

    def protocol_headers
      RequestHeaders.merge(@headers, "accept" => "application/json", "content-type" => "application/json")
    end
  end

  class RestTransport
    def initialize(credential: nil, endpoint:, headers: {}, timeout:, adapter:, unavailable_namespace: nil)
      @credential = credential
      @endpoint = endpoint
      @public_endpoint = URLs.public_endpoint(endpoint)
      @headers = headers.to_h.dup.freeze
      @timeout = timeout
      @adapter = adapter
      @unavailable_namespace = unavailable_namespace
    end

    def endpoint
      @public_endpoint
    end

    def inspect
      "#<#{self.class} endpoint=#{URLs.origin(@endpoint).inspect}>"
    end

    def get(path, query = nil)
      ensure_configured
      response = @adapter.request(
        method: :get,
        url: url(path, query),
        headers: RequestHeaders.merge(
          @headers, "authorization" => "Bearer #{@credential}", "accept" => "application/json"
        ),
        timeout: @timeout
      )
      unless response.status.between?(200, 299)
        raise Failure.answer(response, Redaction.hosted_variants(@credential, @headers, @endpoint))
      end

      JSON.parse(response.body)
    rescue JSON::ParserError
      raise InvalidResponseError, "ERPC returned malformed JSON", cause: nil
    end

    private

    def ensure_configured
      return if @unavailable_namespace.nil?

      raise NotConfiguredError, @unavailable_namespace
    end

    def url(path, query)
      uri = URI.parse(URLs.with_path(endpoint, path))
      pairs = []
      (query || {}).each do |key, value|
        next if value.nil?

        if value.is_a?(Array)
          value.each { |item| pairs << [key.to_s, item.to_s] }
        else
          rendered = value == true ? "true" : value == false ? "false" : value.to_s
          pairs << [key.to_s, rendered]
        end
      end
      uri.query = URI.encode_www_form(pairs) unless pairs.empty?
      uri.to_s
    end
  end
end
