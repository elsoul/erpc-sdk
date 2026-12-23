# frozen_string_literal: true

# Configuration of the adapter, and the bounded HTTP request to the provider.

module ERPC
  # Configuration for a standalone Mayan Swift v2 client.
  #
  # The adapter is deliberately independent from ClientConfig.  In particular,
  # no eRPC key, header, cookie, or route is copied into provider requests.
  class MayanSwiftV2BridgeConfig
    DEFAULT_BUILDER_ENDPOINT = "https://tx-builder.mayan.finance"
    DEFAULT_EXPLORER_ENDPOINT = "https://explorer-api.mayan.finance/v3"
    DEFAULT_TIMEOUT = 30.0

    attr_reader :builder_endpoint, :explorer_endpoint, :builder_api_key,
                :allow_unauthenticated_build, :minimum_quote_validity_seconds,
                :timeout, :http_adapter, :local_build

    def initialize(builder_endpoint: DEFAULT_BUILDER_ENDPOINT,
                   explorer_endpoint: DEFAULT_EXPLORER_ENDPOINT,
                   builder_api_key: nil,
                   allow_unauthenticated_build: false,
                   minimum_quote_validity_seconds: 60,
                   timeout: DEFAULT_TIMEOUT,
                   http_adapter: nil,
                   local_build: nil,
                   **aliases)
      if aliases.key?(:builderEndpoint)
        builder_endpoint = aliases.delete(:builderEndpoint)
      end
      if aliases.key?(:explorerEndpoint)
        explorer_endpoint = aliases.delete(:explorerEndpoint)
      end
      if aliases.key?(:builderApiKey)
        builder_api_key = aliases.delete(:builderApiKey)
      end
      if aliases.key?(:allowUnauthenticatedBuild)
        allow_unauthenticated_build = aliases.delete(:allowUnauthenticatedBuild)
      end
      if aliases.key?(:minimumQuoteValiditySeconds)
        minimum_quote_validity_seconds = aliases.delete(:minimumQuoteValiditySeconds)
      end
      if aliases.key?(:timeoutSeconds)
        timeout = aliases.delete(:timeoutSeconds)
      end
      if aliases.key?(:timeout_seconds)
        timeout = aliases.delete(:timeout_seconds)
      end
      if aliases.key?(:timeout_ms)
        timeout = aliases.delete(:timeout_ms).to_f / 1000.0
      end
      if aliases.key?(:timeoutMs)
        timeout = aliases.delete(:timeoutMs).to_f / 1000.0
      end
      if aliases.key?(:httpAdapter)
        http_adapter = aliases.delete(:httpAdapter)
      end
      if aliases.key?(:localBuild)
        local_build = aliases.delete(:localBuild)
      end
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) unless aliases.empty?

      @builder_endpoint = normalize_endpoint(builder_endpoint)
      @explorer_endpoint = normalize_endpoint(explorer_endpoint)
      @builder_api_key = normalize_api_key(builder_api_key)
      unless allow_unauthenticated_build == true || allow_unauthenticated_build == false
        fail_bridge(BridgeErrorCode::INVALID_ARGUMENT)
      end
      unless minimum_quote_validity_seconds.is_a?(Integer) &&
             minimum_quote_validity_seconds >= 0 && minimum_quote_validity_seconds <= 300
        fail_bridge(BridgeErrorCode::INVALID_ARGUMENT)
      end
      unless timeout.is_a?(Numeric) && timeout.finite? && timeout.positive?
        fail_bridge(BridgeErrorCode::INVALID_ARGUMENT)
      end
      if !http_adapter.nil? && !http_adapter.respond_to?(:request)
        fail_bridge(BridgeErrorCode::INVALID_ARGUMENT)
      end
      if !local_build.nil?
        unless local_build.is_a?(Hash) && local_build.keys.all? { |key| key.is_a?(String) || key.is_a?(Symbol) }
          fail_bridge(BridgeErrorCode::INVALID_ARGUMENT)
        end
        allowed_local = %w[sourceSwapEndpoint source_swap_endpoint ethereumRpc ethereum_rpc solanaRpc solana_rpc]
        fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) unless local_build.keys.all? { |key| allowed_local.include?(key.to_s) }
        local_build = local_build.each_with_object({}) do |(key, value), copy|
          normalized_key = {
            "sourceSwapEndpoint" => :source_swap_endpoint,
            "source_swap_endpoint" => :source_swap_endpoint,
            "ethereumRpc" => :ethereum_rpc,
            "ethereum_rpc" => :ethereum_rpc,
            "solanaRpc" => :solana_rpc,
            "solana_rpc" => :solana_rpc
          }.fetch(key.to_s)
          fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) if copy.key?(normalized_key)
          copy[normalized_key] = value
        end
      end

      @allow_unauthenticated_build = allow_unauthenticated_build
      @minimum_quote_validity_seconds = minimum_quote_validity_seconds
      @timeout = timeout.to_f
      @http_adapter = http_adapter
      @local_build = local_build
      freeze
    end

    def inspect
      key = builder_api_key.nil? ? nil : "[REDACTED]"
      adapter = http_adapter.nil? ? nil : "[configured]"
      "#<#{self.class} builder_endpoint=#{URLs.origin(builder_endpoint).inspect} " \
        "explorer_endpoint=#{URLs.origin(explorer_endpoint).inspect} " \
        "builder_api_key=#{key.inspect} " \
        "allow_unauthenticated_build=#{allow_unauthenticated_build.inspect} " \
        "minimum_quote_validity_seconds=#{minimum_quote_validity_seconds.inspect} " \
        "timeout=#{timeout.inspect} http_adapter=#{adapter.inspect} " \
        "local_build=#{local_build.nil? ? nil : '[configured]'}>"
    end

    alias to_s inspect

    private

    def fail_bridge(code)
      raise BridgeError.new(code), cause: nil
    end

    def normalize_api_key(value)
      return nil if value.nil?
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) unless value.is_a?(String)
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) unless value.ascii_only?
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) if value.each_byte.any? { |byte| byte < 0x20 || byte == 0x7f }

      value.empty? ? nil : value.dup.freeze
    end

    def normalize_endpoint(value)
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) unless value.is_a?(String)
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) if value.empty? || value.strip != value
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) if value.each_byte.any? { |byte| byte < 0x20 || byte == 0x7f }
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) unless value.match?(%r{\A[a-z][a-z\d+.-]*://}i)
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) if value.include?("?") || value.include?("#")

      uri = URI.parse(value)
      scheme = uri.scheme.to_s.downcase
      hostname = uri.hostname.to_s.downcase
      authority = value.split("://", 2).fetch(1).to_s.split(/[\/?#]/, 2).first.to_s
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) if authority.empty? || authority.include?("@")
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) if uri.host.to_s.empty? || uri.user || uri.password
      valid_http = scheme == "https" || (scheme == "http" && %w[localhost 127.0.0.1 ::1].include?(hostname))
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) unless valid_http
      begin
        port = uri.port
        fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) if port && (port.negative? || port > 65_535)
      rescue URI::InvalidURIError, ArgumentError
        fail_bridge(BridgeErrorCode::INVALID_ARGUMENT)
      end
      path = uri.path.to_s.sub(%r{/+\z}, "")
      uri.scheme = scheme
      uri.path = path.empty? ? "/" : path
      uri.query = nil
      uri.fragment = nil
      uri.to_s.freeze
    rescue URI::InvalidURIError, ArgumentError
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT)
    end
  end

  class MayanBridgeBodyTooLarge < StandardError; end

  # The bridge owns this small adapter so the response limit is enforced while
  # Net::HTTP reads chunks.  It never follows redirects and keeps the timeout
  # active for connection, headers, and body reads.
  class MayanBridgeHttpAdapter
    def initialize(max_response_bytes)
      @max_response_bytes = max_response_bytes
    end

    def request(method:, url:, headers:, body: nil, timeout: MayanSwiftV2BridgeConfig::DEFAULT_TIMEOUT)
      uri = URI.parse(url)
      request = request_class(method).new(uri.request_uri, headers)
      request.body = body unless body.nil?
      response_body = String.new(encoding: Encoding::BINARY)
      response = Exchange.run(uri, request, timeout) do |chunk|
        response_body << chunk.b
        raise MayanBridgeBodyTooLarge if response_body.bytesize > @max_response_bytes
      end
      HttpResponse.new(status: response.code.to_i, body: response_body)
    rescue MayanBridgeBodyTooLarge
      raise
    rescue Net::OpenTimeout, Net::ReadTimeout, Net::WriteTimeout
      raise TimeoutError, timeout, cause: nil
    rescue *HTTP_LIBRARY_ERRORS, URI::InvalidURIError
      raise TransportError, "Unable to reach bridge provider", cause: nil
    end

    private

    def request_class(method)
      { get: Net::HTTP::Get, post: Net::HTTP::Post }.fetch(method.to_sym)
    end
  end

  class MayanSwiftV2BridgeClient
    private

    def normalize_config(value, injected_adapter)
      if value.nil?
        config = MayanSwiftV2BridgeConfig.new(http_adapter: injected_adapter)
      elsif value.is_a?(MayanSwiftV2BridgeConfig)
        if injected_adapter.nil?
          config = value
        else
          config = MayanSwiftV2BridgeConfig.new(
            builder_endpoint: value.builder_endpoint,
            explorer_endpoint: value.explorer_endpoint,
            builder_api_key: value.builder_api_key,
            allow_unauthenticated_build: value.allow_unauthenticated_build,
            minimum_quote_validity_seconds: value.minimum_quote_validity_seconds,
            timeout: value.timeout,
            http_adapter: injected_adapter,
            local_build: value.local_build
          )
        end
      elsif value.is_a?(Hash)
        source = value.dup
        aliases = {
          "builderEndpoint" => :builder_endpoint,
          "explorerEndpoint" => :explorer_endpoint,
          "builderApiKey" => :builder_api_key,
          "allowUnauthenticatedBuild" => :allow_unauthenticated_build,
          "minimumQuoteValiditySeconds" => :minimum_quote_validity_seconds,
          "timeoutMs" => :timeout_ms,
          "httpAdapter" => :http_adapter,
          "localBuild" => :local_build
        }
        normalized = {}
        source.each do |key, item|
          symbol = key.is_a?(String) ? aliases.fetch(key, key.to_sym) : key
          fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) unless symbol.is_a?(Symbol)
          fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) if normalized.key?(symbol)
          normalized[symbol] = item
        end
        if injected_adapter
          fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) if normalized.key?(:http_adapter)
          normalized[:http_adapter] = injected_adapter
        end
        config = MayanSwiftV2BridgeConfig.new(**normalized)
      else
        fail_bridge(BridgeErrorCode::INVALID_ARGUMENT)
      end
      config
    rescue ArgumentError, TypeError
      fail_bridge(BridgeErrorCode::INVALID_ARGUMENT)
    end

    def endpoint_with_path(base, path)
      uri = URI.parse(base)
      base_path = uri.path.to_s.sub(%r{/+\z}, "")
      uri.path = "#{base_path}/#{path.sub(%r{\A/+}, "")}"
      uri.query = nil
      uri.fragment = nil
      uri.to_s
    rescue URI::InvalidURIError, ArgumentError
      fail_bridge(BridgeErrorCode::PROVIDER_TRANSPORT)
    end

    def provider_request(url, method, body, include_builder_key:, operation:, options:)
      check_aborted(options)
      headers = { "accept" => "application/json" }
      headers["content-type"] = "application/json" unless body.nil?
      headers["x-api-key"] = @config.builder_api_key if include_builder_key && @config.builder_api_key
      begin
        response = @http_adapter.request(method: method, url: url, headers: headers, body: body, timeout: @config.timeout)
      rescue BridgeError => error
        ERPC.raise_safe_bridge_error(error)
      rescue MayanBridgeBodyTooLarge
        fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE)
      rescue TimeoutError, Timeout::Error
        fail_bridge(BridgeErrorCode::TIMEOUT)
      rescue StandardError
        check_aborted(options)
        fail_bridge(BridgeErrorCode::PROVIDER_TRANSPORT)
      end
      check_aborted(options)
      status = if response.respond_to?(:status)
                 response.status
               elsif response.is_a?(Hash)
                 response[:status] || response["status"]
               end
      fail_bridge(BridgeErrorCode::PROVIDER_TRANSPORT) unless status.is_a?(Integer)
      if operation == :status && status == 404
        fail_bridge(BridgeErrorCode::STATUS_NOT_FOUND)
      elsif status.between?(300, 399)
        fail_bridge(BridgeErrorCode::PROVIDER_TRANSPORT)
      elsif operation == :build && [401, 403].include?(status)
        fail_bridge(BridgeErrorCode::PROVIDER_AUTH_REQUIRED)
      elsif ![200, 201].include?(status)
        fail_bridge(BridgeErrorCode::PROVIDER_HTTP, status)
      end
      body_value = if response.respond_to?(:body)
                     response.body
                   elsif response.is_a?(Hash)
                     response[:body] || response["body"]
                   end
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless body_value.is_a?(String)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) if body_value.bytesize > MAX_RESPONSE_BYTES
      body_value = body_value.dup.force_encoding(Encoding::UTF_8)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless body_value.valid_encoding?
      body_value
    end

    def check_aborted(options)
      cancelled = if options.is_a?(Hash)
                    options[:cancelled] || options["cancelled"] || options[:aborted] || options["aborted"]
                  elsif options.respond_to?(:cancelled?)
                    options.cancelled?
                  elsif options.respond_to?(:aborted?)
                    options.aborted?
                  end
      fail_bridge(BridgeErrorCode::ABORTED) if cancelled
    end
  end
end
