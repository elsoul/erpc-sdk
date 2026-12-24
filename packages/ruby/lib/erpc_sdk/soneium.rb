# frozen_string_literal: true

require_relative "base"

module ERPC
  class SoneiumRpc < BaseRpc
    offer_only DocumentedRpcMethods::Soneium
  end

  SONEIUM_RPC_METHODS = SoneiumRpc::METHOD_RESULTS.keys.freeze

  class SoneiumClient
    include ChainClient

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
