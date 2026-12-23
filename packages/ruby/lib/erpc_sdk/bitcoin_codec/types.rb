# frozen_string_literal: true

# Limits of a Bitcoin answer, and the numbers found in it.

module ERPC
  # The resource and numeric limits are intentionally private to the new
  # Bitcoin decoder.  Existing JSON-RPC namespaces continue to use their
  # released parser and limits.
  BitcoinResponseLimits = Struct.new(
    :decoded_entity_bytes,
    :container_depth,
    :json_tokens,
    :numeric_lexeme_bytes,
    :coefficient_digits,
    :explicit_exponent_min,
    :explicit_exponent_max,
    :canonical_exponent_min,
    :canonical_exponent_max,
    keyword_init: true
  ) do
    def initialize(**values)
      super
      each_pair { |key, value| self[key] = Integer(value) }
      freeze
    end
  end

  BITCOIN_RESPONSE_LIMITS = BitcoinResponseLimits.new(
    decoded_entity_bytes: 67_108_864,
    container_depth: 64,
    json_tokens: 1_000_000,
    numeric_lexeme_bytes: 1_024,
    coefficient_digits: 1_000,
    explicit_exponent_min: -10_000,
    explicit_exponent_max: 10_000,
    canonical_exponent_min: -10_000,
    canonical_exponent_max: 10_000
  )

  BitcoinNumberTuple = Struct.new(:sign, :coefficient, :exponent10, keyword_init: true) do
    def initialize(sign:, coefficient:, exponent10:)
      super
      freeze
    end
  end

  # Scanner metadata is deliberately small: the parsed JSON object is still
  # constructed by Ruby's JSON parser, while this metadata lets the typed
  # block-count projection retain the selected original result token.
  BitcoinPreflightResult = Struct.new(
    :token_count,
    :numeric_token_count,
    :max_depth,
    :number_tokens,
    :root_result_token,
    keyword_init: true
  ) do
    def initialize(**values)
      values[:number_tokens] = values.fetch(:number_tokens).freeze
      super
      freeze
    end
  end

  BitcoinNumberToken = Struct.new(:raw, :integer, :tuple, keyword_init: true) do
    def initialize(raw:, integer:, tuple:)
      super
      freeze
    end
  end
end
