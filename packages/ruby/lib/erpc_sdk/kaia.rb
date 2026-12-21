# frozen_string_literal: true

require_relative "documented_rpc"

module ERPC
  class KaiaRpc < DocumentedRpc
    include DocumentedRpcMethods::Kaia
  end

  KAIA_RPC_METHODS = KaiaRpc::METHOD_RESULTS.keys.freeze

  class KaiaClient
    attr_reader :rpc

    def initialize(transport)
      @rpc = KaiaRpc.new(transport)
      freeze
    end
  end

  module Kaia
    module_function

    def create_client(transport)
      KaiaClient.new(transport)
    end
  end
end
