# frozen_string_literal: true

# Errors of the bridge adapter, and how they are raised.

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

  class BridgeError < Error
    attr_reader :code, :status

    def initialize(code, status = nil)
      @code = code.to_s.freeze
      @status = status
      super(BRIDGE_ERROR_MESSAGES.fetch(@code, "Bridge provider request failed"))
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
    raise BridgeError.new(code, status), cause: nil
  end

  class MayanSwiftV2BridgeClient
    private

    def fail_bridge(code, status = nil)
      raise BridgeError.new(code, status), cause: nil
    end
  end
end
