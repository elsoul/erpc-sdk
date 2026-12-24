# frozen_string_literal: true

require_relative "base"

module ERPC
  class ArcRpc < BaseRpc
    offer_only DocumentedRpcMethods::Arc
  end

  ARC_RPC_METHODS = ArcRpc::METHOD_RESULTS.keys.freeze

  class ArcClient
    include ChainClient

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
