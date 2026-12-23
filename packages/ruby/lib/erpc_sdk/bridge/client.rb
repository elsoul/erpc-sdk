# frozen_string_literal: true

# The public methods of the bridge client.

module ERPC
  class MayanSwiftV2BridgeClient
    attr_reader :config

    def initialize(config = nil, http_adapter: nil, adapter: nil, **config_keywords)
      if !config_keywords.empty?
        fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) unless config.nil?
        config = config_keywords
      end
      @config = normalize_config(config, http_adapter || adapter)
      @http_adapter = @config.http_adapter || MayanBridgeHttpAdapter.new(MAX_RESPONSE_BYTES)
      @clock = -> { Time.now.to_i }
      @closed = false
    end

    def inspect
      "#<#{self.class} config=#{config.inspect}>"
    end

    def quote_exact_input(request, options = nil, **keyword_options)
      route = validate_route(deep_dup(request))
      check_aborted(options || keyword_options)
      body = quote_request_body(route)
      response_text = provider_request(
        endpoint_with_path(@config.builder_endpoint, "/quote"),
        :post,
        body,
        include_builder_key: false,
        operation: :quote,
        options: options || keyword_options
      )
      root = parse_provider_response(response_text)
      selected = quotes_from_response(root, response_text, route.request, route.facts)
      check_aborted(options || keyword_options)
      deep_freeze(selected)
    end

    alias quoteExactInput quote_exact_input

    def build_unsigned(request, options = nil, **keyword_options)
      snapshot = build_request_snapshot(request)
      route, quote = build_route_from_quote(snapshot.fetch("quote"))
      reject_address_from_other_chain(snapshot.fetch("swapperAddress"), route.facts.source_chain_id)
      source_address = normalize_chain_address(
        snapshot.fetch("swapperAddress"), route.facts.source_chain_id, BridgeErrorCode::INVALID_ARGUMENT
      )
      destination_address = normalize_destination_address(
        snapshot.fetch("destinationAddress"), route.facts.destination_chain_id
      )
      refund_address = if snapshot.key?("refundAddress")
                         normalize_chain_address(
                           snapshot["refundAddress"], route.facts.source_chain_id, BridgeErrorCode::INVALID_ARGUMENT
                         )
                       end
      check_aborted(options || keyword_options)
      if @config.builder_api_key.nil? && !@config.allow_unauthenticated_build
        fail_bridge(BridgeErrorCode::PROVIDER_AUTH_REQUIRED)
      end
      quote = validate_raw_quote_for_build(quote, route)
      params = { "swapperAddress" => source_address, "destinationAddress" => destination_address }
      params["signerChainId"] = 1 if route.facts.source_chain_id == ETHEREUM_CHAIN_ID
      params["swiftRefundAddress"] = refund_address unless refund_address.nil?
      body = %({"quote":#{quote.fetch("rawSignedQuoteJson")},"params":#{JSON.generate(params)}})
      response_text = provider_request(
        endpoint_with_path(@config.builder_endpoint, "/build"),
        :post,
        body,
        include_builder_key: true,
        operation: :build,
        options: options || keyword_options
      )
      root = parse_provider_response(response_text)
      ensure_quote_deadline(normalize_positive_uint64(quote.fetch("deadline"), BridgeErrorCode::QUOTE_EXPIRED).last)
      result = validate_build_response(root, response_text, quote, route.facts, source_address)
      check_aborted(options || keyword_options)
      deep_freeze(result)
    end

    alias buildUnsigned build_unsigned

    def get_status(request, options = nil, **keyword_options)
      normalized = normalize_status_request(request)
      check_aborted(options || keyword_options)
      encoded = URLs.escape_path(normalized.fetch("sourceTransactionHash"))
      response_text = provider_request(
        endpoint_with_path(@config.explorer_endpoint, "/swap/trx/#{encoded}"),
        :get,
        nil,
        include_builder_key: false,
        operation: :status,
        options: options || keyword_options
      )
      result = status_from_response(parse_provider_response(response_text), response_text, normalized)
      check_aborted(options || keyword_options)
      deep_freeze(result)
    end

    alias getStatus get_status

    def close
      return if @closed

      @closed = true
      # The default adapter has no persistent client owned by this object, and
      # externally supplied adapters must remain open for their owner.
      nil
    end

    private

    def strict_equal?(left, right)
      return false unless left.class == right.class
      case left
      when Hash
        left.keys.sort == right.keys.sort && left.all? { |key, value| strict_equal?(value, right[key]) }
      when Array
        left.length == right.length && left.each_index.all? { |index| strict_equal?(left[index], right[index]) }
      else
        left == right
      end
    end

    def deep_dup(value)
      case value
      when Hash
        value.each_with_object({}) { |(key, child), copy| copy[deep_dup(key)] = deep_dup(child) }
      when Array
        value.map { |child| deep_dup(child) }
      when String
        value.dup
      else
        value
      end
    end

    def deep_freeze(value)
      case value
      when Hash
        value.each { |key, child| deep_freeze(key); deep_freeze(child) }
      when Array
        value.each { |child| deep_freeze(child) }
      end
      value.freeze
    end
  end

  BridgeClient = MayanSwiftV2BridgeClient

  def self.create_mayan_swift_v2_bridge_client(config = nil, http_adapter: nil, adapter: nil, **config_keywords)
    MayanSwiftV2BridgeClient.new(config, http_adapter: http_adapter, adapter: adapter, **config_keywords)
  end
end
