# frozen_string_literal: true

require_relative "base"

module ERPC
  class MonadRpc < BaseRpc
    offer_only DocumentedRpcMethods::Monad
  end

  MONAD_RPC_METHODS = MonadRpc::METHOD_RESULTS.keys.freeze

  class MonadClient
    include ChainClient

    attr_reader :rpc

    def initialize(transport)
      @rpc = MonadRpc.new(transport)
      freeze
    end
  end

  module Monad
    module_function

    def create_client(transport)
      MonadClient.new(transport)
    end
  end
end
