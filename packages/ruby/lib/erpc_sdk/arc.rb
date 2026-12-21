# frozen_string_literal: true

require_relative "documented_rpc"

module ERPC
  class ArcRpc < DocumentedRpc
    include DocumentedRpcMethods::Arc
  end

  ARC_RPC_METHODS = ArcRpc::METHOD_RESULTS.keys.freeze

  class ArcClient
    attr_reader :rpc

    def initialize(transport)
      @rpc = ArcRpc.new(transport)
      freeze
    end
  end

  module Arc
    module_function

    def create_client(transport)
      ArcClient.new(transport)
    end
  end
end
