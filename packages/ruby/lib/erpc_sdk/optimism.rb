# frozen_string_literal: true

require_relative "base"

module ERPC
  class OptimismRpc < BaseRpc
    offer_only DocumentedRpcMethods::Optimism
  end

  OPTIMISM_RPC_METHODS = OptimismRpc::METHOD_RESULTS.keys.freeze

  class OptimismClient
    include ChainClient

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
