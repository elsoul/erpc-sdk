# frozen_string_literal: true

require_relative "documented_rpc"

module ERPC
  class SoneiumRpc < DocumentedRpc
    include DocumentedRpcMethods::Soneium
  end

  SONEIUM_RPC_METHODS = SoneiumRpc::METHOD_RESULTS.keys.freeze

  class SoneiumClient
    attr_reader :rpc

    def initialize(transport)
      @rpc = SoneiumRpc.new(transport)
      freeze
    end
  end

  module Soneium
    module_function

    def create_client(transport)
      SoneiumClient.new(transport)
    end
  end
end
