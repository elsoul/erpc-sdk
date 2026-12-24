# frozen_string_literal: true

require_relative "base"

module ERPC
  class RobinhoodRpc < BaseRpc
    offer_only DocumentedRpcMethods::Robinhood
  end

  ROBINHOOD_RPC_METHODS = RobinhoodRpc::METHOD_RESULTS.keys.freeze

  class RobinhoodClient
    include ChainClient

    attr_reader :rpc

    def initialize(transport)
      @rpc = RobinhoodRpc.new(transport)
      freeze
    end
  end

  module Robinhood
    module_function

    def create_client(transport)
      RobinhoodClient.new(transport)
    end
  end
end
