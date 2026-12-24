# frozen_string_literal: true

require_relative "base"

module ERPC
  class PolygonRpc < BaseRpc
    offer_only DocumentedRpcMethods::Polygon
  end

  POLYGON_RPC_METHODS = PolygonRpc::METHOD_RESULTS.keys.freeze

  class PolygonClient
    include ChainClient

    attr_reader :rpc

    def initialize(transport)
      @rpc = PolygonRpc.new(transport)
      freeze
    end
  end

  module Polygon
    module_function

    def create_client(transport)
      PolygonClient.new(transport)
    end
  end
end
