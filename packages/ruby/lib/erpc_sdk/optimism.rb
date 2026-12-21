# frozen_string_literal: true

require_relative "documented_rpc"

module ERPC
  class OptimismRpc < DocumentedRpc
    include DocumentedRpcMethods::Optimism
  end

  OPTIMISM_RPC_METHODS = OptimismRpc::METHOD_RESULTS.keys.freeze

  class OptimismClient
    attr_reader :rpc

    def initialize(transport)
      @rpc = OptimismRpc.new(transport)
      freeze
    end
  end

  module Optimism
    module_function

    def create_client(transport)
      OptimismClient.new(transport)
    end
  end
end
