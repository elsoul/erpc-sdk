# frozen_string_literal: true

require "bigdecimal"
require "json"
require "timeout"
require "uri"

require_relative "config"
require_relative "errors"
require_relative "transport"

module ERPC
  # JSON-RPC over HTTP for the EVM chains that have an endpoint of their own.
  class EvmHttpTransport < HttpJsonRpcTransport
    def initialize(namespace:, endpoint: nil, api_key: nil, direct_endpoint: nil, headers: {}, **options)
      if direct_endpoint
        target = direct_endpoint.http_url
        headers = direct_endpoint.headers
        redactions = Redaction.direct_variants(http_url: target, headers: headers)
      elsif api_key
        target = hosted_target(endpoint, api_key)
        redactions = Redaction.hosted_variants(api_key, headers.to_h, target)
      else
        target = URLs.unavailable_endpoint(namespace)
        redactions = []
        unavailable_namespace = namespace
      end
      super(endpoint: target, headers: headers, direct: true, redactions: redactions,
            unavailable_namespace: unavailable_namespace, **options)
    end

    private

    # The path of a caller's own endpoint may carry a credential.
    def public_form(endpoint)
      @unavailable_namespace ? "" : URLs.origin(endpoint)
    end

    def hosted_target(endpoint, api_key)
      uri = URI.parse(endpoint)
      query = URI.decode_www_form(uri.query.to_s).reject { |name, _| name.casecmp?("api-key") }
      uri.query = URI.encode_www_form(query << ["api-key", api_key])
      uri.to_s
    end

    def post(body, path = "")
      Timeout.timeout(@timeout) { super }
    rescue ::Timeout::Error
      raise TimeoutError, @timeout, cause: nil
    rescue JSON::JSONError, TypeError, ArgumentError
      raise InvalidResponseError, "ERPC returned an invalid response", cause: nil
    rescue IOError, SocketError, SystemCallError => error
      raise Failure.transport(error), cause: nil
    end

    # Error data keeps its decimals exact; results use the numbers every other RPC client returns.
    def decode(text)
      decoded = JSON.parse(text)
      items = decoded.is_a?(Array) ? decoded : [decoded]
      return decoded unless items.any? { |item| item.is_a?(Hash) && item["error"] }

      JSON.parse(text, decimal_class: BigDecimal)
    rescue JSON::ParserError
      raise InvalidResponseError, "ERPC returned an invalid response", cause: nil
    end

    # A null error beside a result is a success.
    def unwrap(response, expected_id)
      response = response.except("error") if response.is_a?(Hash) && response["error"].nil?
      super
    end
  end

  private_constant :EvmHttpTransport
end
