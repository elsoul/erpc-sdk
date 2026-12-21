# frozen_string_literal: true

require_relative "documented_rpc"

module ERPC
  class BscRpc < DocumentedRpc
    include DocumentedRpcMethods::Bsc
  end

  BSC_RPC_METHODS = BscRpc::METHOD_RESULTS.keys.freeze

  class BscClient
    attr_reader :rpc

    def initialize(transport)
      @rpc = BscRpc.new(transport)
      freeze
    end
  end

  module Bsc
    module_function

    def create_client(transport)
      BscClient.new(transport)
    end
  end
end
