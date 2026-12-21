# frozen_string_literal: true

require_relative "documented_rpc"

module ERPC
  class HyperliquidRpc < DocumentedRpc
    include DocumentedRpcMethods::Hyperliquid
  end

  HYPERLIQUID_RPC_METHODS = HyperliquidRpc::METHOD_RESULTS.keys.freeze

  class HyperliquidClient
    attr_reader :rpc

    def initialize(transport)
      @rpc = HyperliquidRpc.new(transport)
      freeze
    end
  end

  module Hyperliquid
    module_function

    def create_client(transport)
      HyperliquidClient.new(transport)
    end
  end
end
