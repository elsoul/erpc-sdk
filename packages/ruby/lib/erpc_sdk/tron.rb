# frozen_string_literal: true

require_relative "base"
require_relative "evm_transport"
require_relative "exact_json"
require_relative "service"

module ERPC
  class TronRpc < BaseRpc
    offer_only DocumentedRpcMethods::Tron
  end

  TRON_RPC_METHODS = TronRpc::METHOD_RESULTS.keys.freeze

  # The TRON HTTP API: each call posts one JSON object to a path under the endpoint,
  # and the answer is the result itself.
  class TronHttpTransport < EvmHttpTransport
    undef_method :request, :batch

    def call(path, body)
      post(body, path)
    end

    private

    def decode(text)
      ExactJson.parse(text)
    end
  end

  class TronHttpNamespace
    include ServiceMethods

    attr_reader :endpoint

    def initialize(transport)
      @transport = transport
      @endpoint = transport.endpoint
    end

    def inspect
      "#<#{self.class} endpoint=#{endpoint.inspect}>"
    end

    private

    def send_call(call, params)
      @transport.call(call.fetch(:wire), params)
    end
  end

  # The node's `/wallet` HTTP API: the latest state, and broadcasting.
  class TronWallet < TronHttpNamespace
    include DocumentedRpcMethods::TronWallet
  end

  # The node's `/walletsolidity` HTTP API: solidified state only.
  class TronWalletSolidity < TronHttpNamespace
    include DocumentedRpcMethods::TronWalletSolidity
  end

  class TronClient
    include ChainClient

    attr_reader :rpc, :wallet, :wallet_solidity

    def initialize(transport, http_transport = nil)
      http_transport ||= TronHttpTransport.new(namespace: "tron.wallet", timeout: DEFAULT_TIMEOUT, adapter: nil)
      @rpc = TronRpc.new(transport)
      @wallet = TronWallet.new(http_transport)
      @wallet_solidity = TronWalletSolidity.new(http_transport)
      freeze
    end
  end

  module Tron
    module_function

    def create_client(transport, http_transport = nil)
      TronClient.new(transport, http_transport)
    end
  end

  private_constant :TronHttpTransport, :TronHttpNamespace
end
