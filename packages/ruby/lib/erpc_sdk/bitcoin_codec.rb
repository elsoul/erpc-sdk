# frozen_string_literal: true

# Exact reading of Bitcoin JSON-RPC answers, without rounding a number.

require "bigdecimal"
require "json"

require_relative "errors"
require_relative "internal/json_preflight"

require_relative "bitcoin_codec/types"
require_relative "bitcoin_codec/codec"

module ERPC
  BITCOIN_POLICY_ID = "bitcoin-exact-json-v1".freeze
  BITCOIN_CODEC = BitcoinCodec

  private_constant :BitcoinResponseLimits, :BITCOIN_RESPONSE_LIMITS, :BitcoinNumberTuple,
                   :BitcoinPreflightResult, :BitcoinNumberToken, :BitcoinCodec, :BITCOIN_CODEC
end
