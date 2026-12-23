# frozen_string_literal: true

require "json"

require_relative "evm_transport"
require_relative "exact_json"
require_relative "internal/json_preflight"

module ERPC
  # The typed views read these members as unsigned 64-bit integers. The decoded
  # answer no longer tells how a number was written, so the text is checked first.
  module NearTokenScanner
    module_function

    INTEGER_PATHS = {
      "status" => [%w[result latest_protocol_version], %w[result protocol_version], %w[result sync_info latest_block_height]],
      "block" => [%w[result header height], %w[result header timestamp]],
      "query" => [%w[result storage_usage], %w[result block_height], %w[result storage_paid_at], %w[result bootstrap_nonce]]
    }.freeze

    # JSON.parse refuses more than 100 levels afterwards. This limit only keeps a
    # text of nothing but brackets from using memory for each of them.
    DEPTH_LIMIT = 10_000

    def known_integer_tokens!(text, method)
      raise ArgumentError, "invalid encoding" unless text.valid_encoding?

      JsonPreflight.new(text, INTEGER_PATHS.fetch(method, []), depth_limit: DEPTH_LIMIT).run.numbers.each_value do |raw|
        unless raw.match?(/\A(?:0|[1-9][0-9]*)\z/) && raw.to_i <= 18_446_744_073_709_551_615
          raise ArgumentError, "not an unsigned 64-bit integer"
        end
      end
      nil
    rescue StandardError
      raise InvalidResponseError.new("ERPC returned an invalid NEAR response"), cause: nil
    end
  end

  # A hosted endpoint takes the key as a query, as the EVM chains do. Results keep every digit.
  class NearHttpTransport < EvmHttpTransport
    private

    def rpc_call(method, params = {})
      super(method, "params" => params["params"] || [])
    end

    def decode(text)
      ExactJson.parse(text)
    end
  end

  private_constant :NearTokenScanner, :NearHttpTransport
end
