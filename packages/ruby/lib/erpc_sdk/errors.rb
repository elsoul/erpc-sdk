# frozen_string_literal: true

require "uri"
require "base64"

require_relative "internal/percent_encoding"

module ERPC
  class Error < StandardError; end

  class ConfigError < Error; end
  class NotConfiguredError < Error
    attr_reader :namespace

    def initialize(namespace)
      @namespace = namespace.to_s.freeze
      super("ERPC namespace #{@namespace.inspect} is not configured")
    end
  end
  class BatchPolicyError < Error; end
  class InvalidResponseError < Error; end
  # No answer arrived. `reason` is "dns", "refused", "unreachable", "closed",
  # "tls", or nil when it is not known. After "dns" and "refused" the request was
  # not sent. After "closed" the endpoint may have received it. `http_status` is a
  # number when an endpoint refused a WebSocket, such as 401, and otherwise nil.
  # `close_code` is the code with which the server closed a WebSocket, such as 1008
  # when it does not allow the connection any more, and otherwise nil. The message
  # has the reason that came with it.
  class TransportError < Error
    attr_reader :reason, :http_status, :close_code

    def initialize(message = nil, reason: nil, http_status: nil, close_code: nil)
      @reason = reason
      @http_status = http_status
      @close_code = close_code
      super(message)
    end
  end

  class TimeoutError < TransportError
    attr_reader :timeout

    def initialize(timeout)
      @timeout = timeout
      super("ERPC request timed out after #{timeout} seconds")
    end
  end

  # The endpoint answered with a status that is not a success. `reason` is what
  # the endpoint said, with credentials redacted. `retry_after` is how many
  # seconds it asks to wait before another request.
  class HttpError < Error
    attr_reader :status, :reason, :retry_after

    def initialize(status, reason: nil, retry_after: nil)
      @status = status
      @reason = reason
      @retry_after = retry_after
      super(["ERPC returned HTTP status #{status}", reason].compact.join(": "))
    end
  end

  class JsonRpcError < Error
    attr_reader :code, :data

    def initialize(code, message, data = nil)
      @code = code
      @data = data
      super(message)
    end
  end

  module Redaction
    module_function

    PERCENT_ESCAPE = /%[0-9A-Fa-f]{2}/.freeze

    # A value of this length or more is redacted inside a longer word too. A
    # shorter one is redacted only where it stands alone.
    UNBOUNDED_VARIANT_LENGTH = 8

    def text(value, credential)
      result = value.to_s.scrub
      # Escaped text such as `%3Dvalue` hides where a word starts.
      whole_words = !result.match?(/[%\\]/)
      variants(credential).each { |secret| result = result.gsub(variant_pattern(secret, whole_words), "[REDACTED]") }
      result
    end

    def value(value, credential, depth = 0)
      return "[REDACTED]" if depth >= 32

      case value
      when String
        text(value, credential)
      when Array
        value.map { |item| self.value(item, credential, depth + 1) }
      when Hash
        value.to_h do |key, item|
          [key.is_a?(String) ? text(key, credential) : key, self.value(item, credential, depth + 1)]
        end
      else
        value
      end
    end

    def variants(credential)
      values = credential.is_a?(Array) ? credential : [credential]
      encoded = values.flat_map do |value|
        next [] if value.nil? || value.to_s.empty?

        text = value.to_s.dup.force_encoding(Encoding::UTF_8)
        [text, URI.encode_www_form_component(text), PercentEncoding.encode(text)]
      end
      # Bytes that are not UTF-8 cannot appear in a JSON text as they are.
      encoded.select(&:valid_encoding?).uniq.sort_by { |value| [-value.length, value] }
    end
    private_class_method :variants

    # Folds only the hex digits in percent escapes. With `whole_words`, a value
    # under eight characters must stand alone: a chain ID in a path, for
    # example, also occurs inside revert data.
    def variant_pattern(value, whole_words)
      escaped = Regexp.escape(value)
      pattern = escaped.gsub(PERCENT_ESCAPE) do |escape|
        "%#{percent_character_class(escape[1])}#{percent_character_class(escape[2])}"
      end
      Regexp.new(whole_words && value.length < UNBOUNDED_VARIANT_LENGTH ? "(?<![A-Za-z0-9_])#{pattern}(?![A-Za-z0-9_])" : pattern)
    end
    private_class_method :variant_pattern

    def percent_character_class(value)
      "[#{[value.upcase, value.downcase].uniq.join}]"
    end
    private_class_method :percent_character_class

    # Every spelling of the path, query and header values of a caller-owned
    # endpoint, any of which may be a credential.
    def direct_variants(http_url:, websocket_url: nil, headers: {})
      variants(direct_values(http_url: http_url, websocket_url: websocket_url, headers: headers))
    end

    def direct_values(http_url:, websocket_url:, headers:)
      values = []
      [http_url, websocket_url].compact.each do |endpoint|
        uri = URI.parse(endpoint)
        uri.path.to_s.split("/").reject(&:empty?).each do |component|
          values << component << unescape(component)
        end
        uri.query.to_s.split("&").each do |component|
          next if component.empty?

          raw_value = component.include?("=") ? component.split("=", 2).last : component
          next if raw_value.empty?

          values << raw_value
          begin
            values << URI.decode_www_form_component(raw_value)
          rescue ArgumentError
            # The endpoint validator rejects invalid percent escapes. Keep
            # the raw value as a defensive fallback for caller-built objects.
          end
        end
      end

      headers.each do |name, value|
        next unless value.is_a?(String) && !value.empty?

        # The HTTP client sends the value without the spaces around it.
        values << value.strip
        parts = value.strip.split(/\s+/, 2)
        next unless parts.length == 2
        next unless %w[authorization proxy-authorization].include?(name.to_s.downcase) || %w[bearer basic].include?(parts.first.downcase)

        credential = parts.last
        values << credential
        next unless parts.first.casecmp?("basic")

        begin
          decoded = Base64.strict_decode64(credential).force_encoding(Encoding::UTF_8)
          values << decoded
          if decoded.include?(":")
            username, password = decoded.split(":", 2)
            values << username << password
          end
        rescue ArgumentError, EncodingError
          # Raw and encoded forms above still cover malformed Basic values.
        end
      end

      values
    end
    private_class_method :direct_values

    # Every spelling of the API key, of the caller's global header values and of
    # the login and the path of a caller's own endpoint. The shorter path segments
    # are the routes that the SDK adds, such as "bitcoin".
    def hosted_variants(api_key, headers, endpoint)
      path = direct_values(http_url: URLs.public_endpoint(endpoint), websocket_url: nil, headers: {})
      path.select! { |value| value.length >= UNBOUNDED_VARIANT_LENGTH }
      own = direct_values(http_url: nil, websocket_url: nil, headers: headers)
      variants([api_key, *own, *login_values(endpoint), *path])
    end

    # The user name and the password of a URL, and what an HTTP client writes of
    # both in a header.
    def login_values(endpoint)
      uri = URI.parse(endpoint.to_s)
      written = [uri.user, uri.password].compact
      return [] if written.empty?

      plain = written.map { |part| unescape(part) }
      [*written, *plain, Base64.strict_encode64("#{plain[0]}:#{plain[1]}")]
    end
    private_class_method :login_values

    def unescape(text)
      text.gsub(PERCENT_ESCAPE) { |escape| escape.delete("%").hex.chr }
    end
    private_class_method :unescape
  end
end
