# frozen_string_literal: true

require_relative "documented_rpc"

module ERPC
  class BaseRpc < DocumentedRpc
    include DocumentedRpcMethods::Base
  end

  BASE_RPC_METHODS = BaseRpc::METHOD_RESULTS.keys.freeze

  class BaseClient
    attr_reader :rpc, :subscriptions

    def initialize(transport, subscriptions = nil)
      @rpc = BaseRpc.new(transport)
      @subscriptions = subscriptions
      freeze
    end
  end

  BaseRpcClient = BaseRpc

  module Base
    module_function

    def create_client(transport, subscriptions = nil)
      BaseClient.new(transport, subscriptions)
    end
  end
end
