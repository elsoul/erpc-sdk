# frozen_string_literal: true

# Errors of the bridge adapter, and how they are raised.

require_relative "../errors"

module ERPC
  # Stable machine-readable errors for the optional, standalone Mayan adapter.
  module BridgeErrorCode
    INVALID_ARGUMENT = "BRIDGE_INVALID_ARGUMENT"
    UNSUPPORTED_ROUTE = "BRIDGE_UNSUPPORTED_ROUTE"
    PROVIDER_AUTH_REQUIRED = "BRIDGE_PROVIDER_AUTH_REQUIRED"
    PROVIDER_TRANSPORT = "BRIDGE_PROVIDER_TRANSPORT"
    PROVIDER_HTTP = "BRIDGE_PROVIDER_HTTP"
    PROVIDER_INVALID_RESPONSE = "BRIDGE_PROVIDER_INVALID_RESPONSE"
    QUOTE_UNAVAILABLE = "BRIDGE_QUOTE_UNAVAILABLE"
    QUOTE_EXPIRED = "BRIDGE_QUOTE_EXPIRED"
    QUOTE_MISMATCH = "BRIDGE_QUOTE_MISMATCH"
    BUILD_INVALID = "BRIDGE_BUILD_INVALID"
    STATUS_NOT_FOUND = "BRIDGE_STATUS_NOT_FOUND"
    TIMEOUT = "BRIDGE_TIMEOUT"
    ABORTED = "BRIDGE_ABORTED"
    LOCAL_RPC_REQUIRED = "BRIDGE_LOCAL_RPC_REQUIRED"
    SOURCE_RPC_TRANSPORT = "BRIDGE_SOURCE_RPC_TRANSPORT"
    SOURCE_RPC_INVALID_RESPONSE = "BRIDGE_SOURCE_RPC_INVALID_RESPONSE"
    LOCAL_PLAN_INVALID = "BRIDGE_LOCAL_PLAN_INVALID"
    LOCAL_BUILD_INVALID = "BRIDGE_LOCAL_BUILD_INVALID"

    BRIDGE_INVALID_ARGUMENT = INVALID_ARGUMENT
    BRIDGE_UNSUPPORTED_ROUTE = UNSUPPORTED_ROUTE
    BRIDGE_PROVIDER_AUTH_REQUIRED = PROVIDER_AUTH_REQUIRED
    BRIDGE_PROVIDER_TRANSPORT = PROVIDER_TRANSPORT
    BRIDGE_PROVIDER_HTTP = PROVIDER_HTTP
    BRIDGE_PROVIDER_INVALID_RESPONSE = PROVIDER_INVALID_RESPONSE
    BRIDGE_QUOTE_UNAVAILABLE = QUOTE_UNAVAILABLE
    BRIDGE_QUOTE_EXPIRED = QUOTE_EXPIRED
    BRIDGE_QUOTE_MISMATCH = QUOTE_MISMATCH
    BRIDGE_BUILD_INVALID = BUILD_INVALID
    BRIDGE_STATUS_NOT_FOUND = STATUS_NOT_FOUND
    BRIDGE_TIMEOUT = TIMEOUT
    BRIDGE_ABORTED = ABORTED
    BRIDGE_LOCAL_RPC_REQUIRED = LOCAL_RPC_REQUIRED
    BRIDGE_SOURCE_RPC_TRANSPORT = SOURCE_RPC_TRANSPORT
    BRIDGE_SOURCE_RPC_INVALID_RESPONSE = SOURCE_RPC_INVALID_RESPONSE
    BRIDGE_LOCAL_PLAN_INVALID = LOCAL_PLAN_INVALID
    BRIDGE_LOCAL_BUILD_INVALID = LOCAL_BUILD_INVALID

    ALL = [
      INVALID_ARGUMENT,
      UNSUPPORTED_ROUTE,
      PROVIDER_AUTH_REQUIRED,
      PROVIDER_TRANSPORT,
      PROVIDER_HTTP,
      PROVIDER_INVALID_RESPONSE,
      QUOTE_UNAVAILABLE,
      QUOTE_EXPIRED,
      QUOTE_MISMATCH,
      BUILD_INVALID,
      STATUS_NOT_FOUND,
      TIMEOUT,
      ABORTED,
      LOCAL_RPC_REQUIRED,
      SOURCE_RPC_TRANSPORT,
      SOURCE_RPC_INVALID_RESPONSE,
      LOCAL_PLAN_INVALID,
      LOCAL_BUILD_INVALID
    ].freeze
  end

  BRIDGE_ERROR_MESSAGES = {
    BridgeErrorCode::INVALID_ARGUMENT => "Bridge request is invalid",
    BridgeErrorCode::UNSUPPORTED_ROUTE => "Bridge route is unsupported",
    BridgeErrorCode::PROVIDER_AUTH_REQUIRED => "Bridge provider authentication is required",
    BridgeErrorCode::PROVIDER_TRANSPORT => "Bridge provider transport failed",
    BridgeErrorCode::PROVIDER_HTTP => "Bridge provider HTTP request failed",
    BridgeErrorCode::PROVIDER_INVALID_RESPONSE => "Bridge provider response is invalid",
    BridgeErrorCode::QUOTE_UNAVAILABLE => "Bridge quote is unavailable",
    BridgeErrorCode::QUOTE_EXPIRED => "Bridge quote is expired",
    BridgeErrorCode::QUOTE_MISMATCH => "Bridge quote does not match the request",
    BridgeErrorCode::BUILD_INVALID => "Bridge provider build is invalid",
    BridgeErrorCode::STATUS_NOT_FOUND => "Bridge status was not found",
    BridgeErrorCode::TIMEOUT => "Bridge provider request timed out",
    BridgeErrorCode::ABORTED => "Bridge provider request was aborted",
    BridgeErrorCode::LOCAL_RPC_REQUIRED => "Bridge local source RPC is required",
    BridgeErrorCode::SOURCE_RPC_TRANSPORT => "Bridge source RPC transport failed",
    BridgeErrorCode::SOURCE_RPC_INVALID_RESPONSE => "Bridge source RPC response is invalid",
    BridgeErrorCode::LOCAL_PLAN_INVALID => "Bridge local source-swap plan is invalid",
    BridgeErrorCode::LOCAL_BUILD_INVALID => "Bridge local unsigned build is invalid"
  }.freeze

  # Why a local build was refused, when the caller can do something about it.
  BRIDGE_ERROR_REASONS = [
    "refund-fees-too-high", # A refund takes too much out of the order. Ask for another quote.
    "deadline-too-far", # The quote may lock the tokens for more than a day. Ask for another quote.
    "minimum-too-low", # The swap of the EURC may give too little USDC. Ask for another quote.
    "route-not-supported", # The swap uses a program, or an account of the wallet, that the SDK does not allow. Prepare again.
    "insufficient-balance", # The wallet holds less EURC than the order takes, or no SOL at all.
    "wallet-not-supported", # The wallet is no plain account, or its EURC or USDC account is frozen, or has a delegate or a close authority.
    "price-unavailable", # There is no fresh price. Pass `minimumSourceUsdcAmount`, or try again later.
    "transaction-too-large" # The swap uses more accounts than a transaction can name. Prepare again, or ask for a smaller amount.
  ].freeze
  private_constant :BRIDGE_ERROR_REASONS

  # `reason` says why a local build was refused, such as "price-unavailable", when the caller can
  # do something about it, and is otherwise nil. The message then ends with it.
  class BridgeError < Error
    attr_reader :code, :status, :reason

    def initialize(code, status = nil, reason = nil)
      @code = code.to_s.freeze
      @status = status
      @reason = reason&.to_s&.freeze
      super([BRIDGE_ERROR_MESSAGES.fetch(@code, "Bridge provider request failed"), @reason].compact.join(": ").freeze)
    end
  end

  # Rebuild an error received at a public/provider boundary. An adapter can
  # hand us a BridgeError that already carries an unsafe cause or mutable
  # metadata, so re-raising that object is not sufficient.
  def self.raise_safe_bridge_error(error)
    code = begin
      candidate = error.code
      if candidate.is_a?(String) && BridgeErrorCode::ALL.include?(candidate)
        candidate.dup
      else
        BridgeErrorCode::PROVIDER_TRANSPORT
      end
    rescue StandardError
      BridgeErrorCode::PROVIDER_TRANSPORT
    end
    status = begin
      candidate = error.status
      candidate.is_a?(Integer) && candidate.between?(100, 599) ? candidate : nil
    rescue StandardError
      nil
    end
    reason = begin
      candidate = error.reason
      local = [BridgeErrorCode::LOCAL_PLAN_INVALID, BridgeErrorCode::LOCAL_BUILD_INVALID].include?(code)
      BRIDGE_ERROR_REASONS.find { |known| known == candidate } if local
    rescue StandardError
      nil
    end
    raise BridgeError.new(code, status, reason), cause: nil
  end
end
