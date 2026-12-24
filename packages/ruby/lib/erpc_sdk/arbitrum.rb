# frozen_string_literal: true

require_relative "documented_rpc"

module ERPC
  class ArbitrumRpc < DocumentedRpc
    include DocumentedRpcMethods::Arbitrum
  end

  ARBITRUM_RPC_METHODS = ArbitrumRpc::METHOD_RESULTS.keys.freeze

  class ArbitrumClient
    include ChainClient

    attr_reader :rpc

    def initialize(transport)
      @rpc = ArbitrumRpc.new(transport)
      freeze
    end
  end

  ArbitrumRpcClient = ArbitrumRpc

  module Arbitrum
    module_function

    def create_client(transport)
      ArbitrumClient.new(transport)
    end
  end
end
