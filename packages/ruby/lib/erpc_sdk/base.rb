# frozen_string_literal: true

require_relative "documented_rpc"

module ERPC
  class BaseRpc < DocumentedRpc
    include DocumentedRpcMethods::Base

    # Earlier releases derived most chain clients from this class, so they stay
    # `BaseRpc` objects. Each offers its own chain's methods and no other.
    def self.offer_only(methods)
      include methods
      (DocumentedRpcMethods::Base.instance_methods - methods.instance_methods).each { |name| undef_method(name) }
    end
    private_class_method :offer_only
  end

  BASE_RPC_METHODS = BaseRpc::METHOD_RESULTS.keys.freeze

  class BaseClient
    include ChainClient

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
