# frozen_string_literal: true

# The route of a quote, and its exact decimal amounts.

module ERPC
  module MayanSwiftV2BridgeLocal
    module_function

    def capability_records
      BridgeCapabilities.records
    end

    def route_for_quote(quote)
      local_invalid! unless quote.is_a?(Hash)
      source_chain = quote["sourceChainId"]
      destination_chain = quote["destinationChainId"]
      source_token = quote["sourceTokenDeploymentId"]
      destination_token = quote["destinationTokenDeploymentId"]
      local_invalid! unless [source_chain, destination_chain, source_token, destination_token].all? { |value| value.is_a?(String) }
      row = capability_records.find do |entry|
        entry.is_a?(Hash) && entry["sourceChainId"] == source_chain &&
          entry["destinationChainId"] == destination_chain &&
          entry["sourceTokenDeploymentId"] == source_token &&
          entry["destinationTokenDeploymentId"] == destination_token
      end
      local_invalid! unless row
      LocalCapability.new(row: row, is_usdc: row.fetch("bridgeCapabilityId").include?("-usdc-"))
    end

    def assert_catalog_token(deployment_id, chain_id, address, standard)
      token = TokenCatalog.get_token_deployment(deployment_id)
      local_invalid! unless token.is_a?(Hash) && token[:address].is_a?(String)
      address_matches = chain_id == MayanSwiftV2BridgeClient::ETHEREUM_CHAIN_ID ?
        token[:address].casecmp?(address) : token[:address] == address
      local_invalid! unless token[:deployment_id] == deployment_id && token[:chain_id] == chain_id &&
        address_matches && token[:standard] == standard && token[:decimals] == 6 && token[:status] == "active"
    end

    def local_quote_validation_copy(quote)
      copy = Nested.deep_dup(quote)
      raw = copy.fetch("rawSignedQuoteJson")
      local_invalid! unless raw.is_a?(String)
      # Local fixture snapshots retain the provider's trailing JSON whitespace.
      # The hosted parser keeps its exact framing contract, so validate only a
      # local copy with RFC JSON whitespace removed from the end.
      copy["rawSignedQuoteJson"] = raw.sub(/[ \t\r\n]+\z/, "")
      copy
    end

    def validate_local_route(quote, client)
      route = route_for_quote(quote)
      local_invalid! unless route.row["providerId"] == "mayan-swift-v2" && route.row["status"] == "active"
      assert_catalog_token(route.source_token_deployment_id, route.source_chain_id, route.source_token_address, route.source_token_standard)
      assert_catalog_token(route.destination_token_deployment_id, route.destination_chain_id, route.destination_token_address, route.destination_token_standard)
      assert_catalog_token(route.source_usdc_deployment_id, route.source_chain_id, route.source_usdc_address, route.source_usdc_standard)
      begin
        validation_quote = local_quote_validation_copy(quote)
        hosted_route, = client.__send__(:build_route_from_quote, validation_quote)
        client.__send__(:validate_raw_quote_for_build, validation_quote, hosted_route)
        local_invalid! unless hosted_route.facts.source_chain_id == route.source_chain_id &&
          hosted_route.facts.destination_chain_id == route.destination_chain_id &&
          hosted_route.facts.source_token_deployment_id == route.source_token_deployment_id &&
          hosted_route.facts.destination_token_deployment_id == route.destination_token_deployment_id
      rescue BridgeError => error
        raise error if error.code == BridgeErrorCode::QUOTE_EXPIRED
        local_invalid!
      end
      route
    end

    ExactDecimal = Struct.new(:source, :integer, :scale, keyword_init: true)

    def parse_plain_decimal(value)
      local_invalid! unless value.is_a?(String) && PLAIN_DECIMAL.match?(value)
      separator = value.index(".")
      integer_part = separator ? value[0...separator] : value
      fractional_part = separator ? value[(separator + 1)..] : ""
      integer = Integer(integer_part, 10)
      kept = fractional_part[0, 6].to_s.ljust(6, "0")
      result = integer * 1_000_000 + Integer(kept.empty? ? "0" : kept, 10)
      local_invalid! if result <= 0 || result > UINT64_MAX
      ExactDecimal.new(source: value, integer: result, scale: fractional_part.length)
    rescue ArgumentError
      local_invalid!
    end

    # Reproduce the pinned JS conversion without formatting through a locale or
    # a decimal float.  Ruby Float is IEEE754 binary64 on supported runtimes.
    def binary64_rounded_decimal_units(value)
      local_invalid! unless value.is_a?(String)
      number = Float(value)
      local_invalid! unless number.finite? && number.positive?
      bits = [number].pack("G").unpack1("Q>")
      exponent = (bits >> 52) & 0x7ff
      fraction = bits & ((1 << 52) - 1)
      mantissa = exponent.zero? ? fraction : (1 << 52) | fraction
      binary_exponent = exponent.zero? ? -1074 : exponent - 1023 - 52
      numerator = mantissa * 10_000_000
      denominator = 1
      if binary_exponent >= 0
        numerator <<= binary_exponent
      else
        denominator <<= -binary_exponent
      end
      rounded, remainder = numerator.divmod(denominator)
      rounded += 1 if remainder * 2 >= denominator
      result = rounded / 10
      local_invalid! if result <= 0 || result > UINT64_MAX
      result
    rescue ArgumentError, RangeError
      local_invalid!
    end

    def exact_intermediate_amount(raw, direct, amount_in)
      decimal = parse_plain_decimal(raw)
      exact = decimal.integer
      if direct
        local_invalid! unless exact == uint64(amount_in, positive: true)
        return exact.to_s
      end
      # The provider's own code rounds at the seventh decimal and then cuts it off, which gives one
      # unit more for 5 % of all numbers. The order asks for the lower of the two.
      local_invalid! unless [exact, exact + 1].include?(binary64_rounded_decimal_units(raw))
      exact.to_s
    end

    def validate_destination_minimum_compatibility(value, root = nil)
      units = uint64(value, positive: true)
      if root
        raw_lexeme = raw_number_lexeme(root, "minAmountOut")
        local_invalid! unless parse_plain_decimal(raw_lexeme).integer == units && binary64_rounded_decimal_units(raw_lexeme) == units
      else
        whole, remainder = units.divmod(1_000_000)
        decimal = "#{whole}.#{format('%06d', remainder)}"
        local_invalid! unless binary64_rounded_decimal_units(decimal) == units
      end
    end
  end
end
