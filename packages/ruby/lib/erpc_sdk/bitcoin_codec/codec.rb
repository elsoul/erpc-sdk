# frozen_string_literal: true

# Decodes an answer, and checks that no number changed on the way.

module ERPC
  module BitcoinCodec
    module_function

    INTEGER_TOKEN = /\A-?(?:0|[1-9][0-9]*)\z/.freeze
    UNSIGNED_INTEGER_TOKEN = /\A(?:0|[1-9][0-9]*)\z/.freeze
    NUMBER_TOKEN = /\A(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?\z/.freeze

    # Canonicalize one original JSON number lexeme without converting it to a
    # floating point value or expanding an exponent.
    def canonicalize_number(raw, limits: BITCOIN_RESPONSE_LIMITS)
      unless raw.is_a?(String) && raw.ascii_only? && raw.bytesize <= limits.numeric_lexeme_bytes
        invalid_response!
      end

      match = NUMBER_TOKEN.match(raw)
      invalid_response! unless match

      sign_token, integer_part, fraction_part, exponent_part = match.captures
      fraction_part ||= ""
      explicit_exponent = exponent_part ? checked_exponent(exponent_part, limits: limits) : 0
      raw_coefficient = integer_part + fraction_part
      invalid_response! if raw_coefficient.length > limits.coefficient_digits

      without_leading_zeroes = raw_coefficient.sub(/\A0+/, "")
      return BitcoinNumberTuple.new(sign: 0, coefficient: "0", exponent10: "0") if without_leading_zeroes.empty?

      coefficient = without_leading_zeroes.sub(/0+\z/, "")
      trailing_zeroes = without_leading_zeroes.length - coefficient.length
      exponent10 = explicit_exponent - fraction_part.length + trailing_zeroes
      unless exponent10.between?(limits.canonical_exponent_min, limits.canonical_exponent_max)
        invalid_response!
      end

      BitcoinNumberTuple.new(
        sign: sign_token == "-" ? -1 : 1,
        coefficient: coefficient,
        exponent10: exponent10.to_s
      )
    end

    alias canonicalize_bitcoin_number canonicalize_number
    module_function :canonicalize_bitcoin_number

    def preflight(text, limits: BITCOIN_RESPONSE_LIMITS)
      invalid_response! unless text.is_a?(String)
      invalid_response! unless text.encoding == Encoding::UTF_8 && text.valid_encoding?

      number_tokens = []
      checked = JsonPreflight.new(text, [["result"]], depth_limit: limits.container_depth,
                                  token_limit: limits.json_tokens, number_bytes_limit: limits.numeric_lexeme_bytes) do |raw|
        tuple = canonicalize_number(raw, limits: limits)
        number_tokens << BitcoinNumberToken.new(raw: raw, integer: raw.match?(INTEGER_TOKEN), tuple: tuple)
        number_tokens.last
      end.run
      BitcoinPreflightResult.new(
        token_count: checked.token_count,
        numeric_token_count: number_tokens.length,
        max_depth: checked.max_depth,
        number_tokens: number_tokens,
        root_result_token: checked.numbers[["result"]]
      )
    rescue InvalidResponseError
      raise
    rescue StandardError
      invalid_response!
    end

    alias preflight_bitcoin_json preflight
    module_function :preflight_bitcoin_json

    def decode(text, expected_id, redactions: [], projector: nil, limits: BITCOIN_RESPONSE_LIMITS)
      metadata = preflight(text, limits: limits)
      result = unwrap(parse_document(text, metadata, limits: limits), expected_id, redactions: redactions)
      return result unless projector

      begin
        projector.call(result, metadata.root_result_token)
      rescue InvalidResponseError
        raise
      rescue StandardError
        invalid_response!
      end
    rescue InvalidResponseError
      raise
    rescue JSON::ParserError, JSON::NestingError, ArgumentError, EncodingError, SystemStackError
      invalid_response!
    end

    # The exact JSON value of an answer, whatever its shape.
    def parse(text, limits: BITCOIN_RESPONSE_LIMITS)
      parse_document(text, preflight(text, limits: limits), limits: limits)
    end

    # The result of one decoded JSON-RPC response.
    def unwrap(response, expected_id, redactions: [])
      invalid_response! unless response.is_a?(Hash)

      actual_id = response["id"]
      invalid_response! unless valid_response_id?(actual_id) && actual_id == expected_id
      raise_rpc_error(response["error"], redactions) if response.key?("error") && !response["error"].nil?
      invalid_response! unless response.key?("result")

      response["result"]
    end

    alias unwrap_bitcoin_rpc_response decode
    module_function :unwrap_bitcoin_rpc_response

    def as_string(value, _token = nil)
      invalid_response! unless value.is_a?(String)

      value
    end

    alias as_bitcoin_string as_string
    module_function :as_bitcoin_string

    def as_block_count(value, token = nil)
      raw = token.is_a?(BitcoinNumberToken) ? token.raw : nil
      invalid_response! unless raw&.match?(UNSIGNED_INTEGER_TOKEN)
      invalid_response! unless value.is_a?(Integer) && !value.is_a?(TrueClass) && value >= 0
      invalid_response! if value > 18_446_744_073_709_551_615
      value
    end

    alias as_bitcoin_block_count as_block_count
    module_function :as_bitcoin_block_count

    def as_nullable_object(value, _token = nil)
      return nil if value.nil?

      invalid_response! unless value.is_a?(Hash)

      value
    end

    alias as_bitcoin_nullable_object as_nullable_object
    module_function :as_bitcoin_nullable_object

    def invalid_response!
      raise InvalidResponseError.new("ERPC returned an invalid Bitcoin response"), cause: nil
    end
    private_class_method :invalid_response!

    def checked_exponent(raw, limits: BITCOIN_RESPONSE_LIMITS)
      sign = raw.start_with?("-") ? -1 : 1
      digits = raw.start_with?("+", "-") ? raw[1..] : raw
      invalid_response! if digits.nil? || digits.empty?

      normalized = digits.sub(/\A0+/, "")
      normalized = "0" if normalized.empty?
      value = 0
      normalized.each_byte do |byte|
        invalid_response! unless byte.between?(48, 57)

        value = (value * 10) + byte - 48
        invalid_response! if value > limits.explicit_exponent_max
      end
      result = sign * value
      invalid_response! unless result.between?(limits.explicit_exponent_min, limits.explicit_exponent_max)

      result
    end
    private_class_method :checked_exponent

    def parse_document(text, metadata, limits: BITCOIN_RESPONSE_LIMITS)
      decimal_tokens = metadata.number_tokens.reject(&:integer)
      decimal_index = 0
      adapter = Class.new do
        define_singleton_method(:new) do |raw|
          descriptor = decimal_tokens.fetch(decimal_index) do
            BitcoinCodec.send(:invalid_response!)
          end
          decimal_index += 1
          BitcoinCodec.send(:invalid_response!) unless raw == descriptor.raw

          value = BigDecimal(raw)
          tuple = BitcoinCodec.send(:big_decimal_tuple, value, limits: limits)
          if !value.finite? || (descriptor.tuple.sign != 0 && value.zero?) || tuple != descriptor.tuple
            BitcoinCodec.send(:invalid_response!)
          end
          value
        rescue InvalidResponseError
          raise
        rescue StandardError
          BitcoinCodec.send(:invalid_response!)
        end
      end

      JSON.parse(
        text,
        allow_nan: false,
        allow_duplicate_key: true,
        max_nesting: limits.container_depth,
        decimal_class: adapter
      )
    rescue InvalidResponseError
      raise
    rescue JSON::ParserError, JSON::NestingError, ArgumentError, TypeError, SystemStackError
      invalid_response!
    end
    private_class_method :parse_document

    def big_decimal_tuple(value, limits: BITCOIN_RESPONSE_LIMITS)
      invalid_response! unless value.is_a?(BigDecimal) && value.finite?
      return BitcoinNumberTuple.new(sign: 0, coefficient: "0", exponent10: "0") if value.zero?

      sign, digits, _base, exponent = value.split
      coefficient = digits.sub(/\A0+/, "")
      invalid_response! if coefficient.empty?
      coefficient = coefficient.sub(/0+\z/, "")
      trailing_zeroes = digits.length - coefficient.length
      exponent10 = exponent - digits.length + trailing_zeroes
      invalid_response! unless exponent10.between?(limits.canonical_exponent_min, limits.canonical_exponent_max)

      BitcoinNumberTuple.new(
        sign: sign.negative? ? -1 : 1,
        coefficient: coefficient,
        exponent10: exponent10.to_s
      )
    end
    private_class_method :big_decimal_tuple

    def valid_response_id?(value)
      (value.is_a?(Integer) && !value.is_a?(TrueClass) && !value.is_a?(FalseClass)) || value.is_a?(String)
    end
    private_class_method :valid_response_id?

    def raise_rpc_error(error, redactions)
      unless error.is_a?(Hash) && error["code"].is_a?(Integer) &&
             !error["code"].is_a?(TrueClass) && !error["code"].is_a?(FalseClass) &&
             error["message"].is_a?(String)
        invalid_response!
      end

      credentials = redactions.is_a?(Array) ? redactions : [redactions]
      data = error.key?("data") ? Redaction.value(error["data"], credentials) : nil
      message = Redaction.text(error["message"], credentials)
      raise JsonRpcError.new(error["code"], message, data), cause: nil
    end
  end
end
