# frozen_string_literal: true

require "bigdecimal"
require "json"

require_relative "errors"

module ERPC
  # Reads JSON without rounding: integers stay integers and every other number is a BigDecimal.
  module ExactJson
    module Decimal
      ZERO = /\A-?0(?:\.0+)?(?:[eE][+-]?\d+)?\z/.freeze

      def self.new(raw)
        value = BigDecimal(raw)
        # BigDecimal turns an exponent beyond its range into zero or infinity.
        raise ArgumentError, "number out of range" unless value.finite? && (!value.zero? || raw.match?(ZERO))

        value
      end
    end
    private_constant :Decimal

    def self.parse(text)
      JSON.parse(text.to_s, allow_nan: false, allow_duplicate_key: true, decimal_class: Decimal)
    rescue JSON::ParserError, ArgumentError, TypeError, EncodingError, FloatDomainError, SystemStackError
      raise InvalidResponseError, "ERPC returned an invalid response", cause: nil
    end
  end

  private_constant :ExactJson
end
