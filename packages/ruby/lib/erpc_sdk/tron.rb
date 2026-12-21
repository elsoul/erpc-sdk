# frozen_string_literal: true

require_relative "base"
require_relative "evm_transport"

module ERPC
  SealedEvmTransportFacts = Struct.new(
    :hosted_target,
    :method_names,
    :public_methods,
    keyword_init: true
  ) do
    def initialize(hosted_target:, method_names:, public_methods:)
      super(
        hosted_target: hosted_target.to_s.freeze,
        method_names: method_names.map { |name| name.to_s.dup.freeze }.freeze,
        public_methods: public_methods.to_h.each_with_object({}) do |(name, wire), result|
          result[name.to_s.dup.freeze] = wire.to_s.dup.freeze
        end.freeze
      )
      freeze
    end

    def wire_method(public_name)
      public_methods.fetch(public_name.to_s) do
        raise ConfigError, "sealed EVM public method is absent from the accepted contract", cause: nil
      end
    rescue KeyError
      raise ConfigError, "sealed EVM public method is absent from the accepted contract", cause: nil
    end
  end

  module SealedEvmContract
    module_function

    def facts_from_contract(contract, client_contract_id)
      clients = contract.fetch("clientContracts")
      method_sets = contract.fetch("methodSets")
      client = clients.find do |value|
        value.is_a?(Hash) && value["clientContractId"] == client_contract_id
      end
      raise ConfigError, "sealed EVM contract facts are unavailable", cause: nil unless client

      method_set_id = client.fetch("methodSetId")
      hosted = client.fetch("endpointModes").find { |value| value.is_a?(Hash) && value["mode"] == "hosted" }
      method_set = method_sets.find { |value| value.is_a?(Hash) && value["methodSetId"] == method_set_id }
      capabilities = method_set&.fetch("capabilities")
      target = hosted&.fetch("defaultTarget")
      unless target.is_a?(String) && capabilities.is_a?(Array) && !capabilities.empty?
        raise ConfigError, "sealed EVM contract facts are unavailable", cause: nil
      end

      public_methods = {}
      method_names = []
      capabilities.each do |capability|
        wire = capability.fetch("wireOperation")
        names = capability.fetch("publicNames")
        public_name = names.fetch("ruby")
        unless wire.is_a?(String) && public_name.is_a?(String) && !wire.empty? && !public_name.empty?
          raise ConfigError, "sealed EVM contract facts are unavailable", cause: nil
        end

        method_names << wire
        public_methods[public_name] = wire
      end
      SealedEvmTransportFacts.new(
        hosted_target: target,
        method_names: method_names,
        public_methods: public_methods
      )
    rescue KeyError, NoMethodError, TypeError
      raise ConfigError, "sealed EVM contract facts are unavailable", cause: nil
    end
  end

  TRON_TRANSPORT_FACTS = SealedEvmContract.facts_from_contract(RPC_NETWORK_CONTRACT, "client-tron-rpc")
  TRON_RPC_METHODS = TRON_TRANSPORT_FACTS.method_names
  private_constant :TRON_TRANSPORT_FACTS

  # Sends only the methods of the accepted contract and returns only string results.
  class SealedEvmHttpTransport < EvmHttpTransport
    undef_method :batch

    def initialize(facts:, endpoint: nil, **options)
      super(endpoint: endpoint || facts.hosted_target, **options)
      @facts = facts
    end

    def wire_method(public_name)
      @facts.wire_method(public_name)
    end

    def request(method, params = nil)
      unless @facts.method_names.include?(method.to_s)
        raise ConfigError, "sealed EVM method is not in the accepted named-read contract", cause: nil
      end

      result = super(method.to_s, params || [])
      raise InvalidResponseError, "ERPC returned an invalid response" unless result.is_a?(String)

      result
    end
  end

  class SealedEvmPendingRequest
    def initialize(&block)
      @block = block
    end

    def send
      @block.call
    end
  end

  # A `BaseRpc` object, as in earlier releases, that offers three reads only.
  class TronRpc < BaseRpc
    (BaseRpc.public_instance_methods - Object.public_instance_methods).each { |name| undef_method(name) }

    attr_reader :endpoint

    def initialize(transport)
      @transport = transport
      @endpoint = transport.endpoint
    end

    def inspect
      "#<#{self.class} endpoint=#{endpoint.inspect}>"
    end

    def eth_chain_id
      pending(@transport.wire_method("eth_chain_id"), [])
    end

    def eth_get_balance(address, block = nil)
      params = [address]
      params << block unless block.nil?
      pending(@transport.wire_method("eth_get_balance"), params)
    end

    def eth_call(transaction, block = nil, state_override = nil)
      params = [transaction]
      params << block unless block.nil?
      params << state_override unless state_override.nil?
      pending(@transport.wire_method("eth_call"), params)
    end

    private

    def pending(method, params)
      SealedEvmPendingRequest.new { @transport.request(method, params) }
    end
  end

  class TronClient
    attr_reader :rpc

    def initialize(transport)
      @rpc = TronRpc.new(transport)
      freeze
    end
  end

  module Tron
    module_function

    def create_client(transport)
      TronClient.new(transport)
    end
  end

  private_constant :SealedEvmTransportFacts, :SealedEvmContract, :SealedEvmHttpTransport,
                   :SealedEvmPendingRequest
end
