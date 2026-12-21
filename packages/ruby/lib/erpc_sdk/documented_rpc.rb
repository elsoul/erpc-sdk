# frozen_string_literal: true

require_relative "errors"
require_relative "evm_transport"
require_relative "generated/documented_rpc_methods"
require_relative "rpc"

module ERPC
  RPC_RESULT_CHECKS = {
    hex: ->(result) { result.is_a?(String) },
    nullable_hex: ->(result) { result.nil? || result.is_a?(String) },
    string: ->(result) { result.is_a?(String) },
    boolean: ->(result) { [true, false].include?(result) },
    integer: ->(result) { result.is_a?(Integer) },
    address_list: ->(result) { result.is_a?(Array) && result.all?(String) },
    json: ->(_result) { true },
    nullable_json: ->(_result) { true }
  }.freeze

  # The calls by wire name that every documented RPC client offers.
  class GenericRpc
    attr_reader :endpoint

    def initialize(transport, methods)
      @namespace = RpcNamespace.new(transport, methods, parameter_mode: :positional)
      @endpoint = @namespace.endpoint
    end

    def inspect
      "#<#{self.class} endpoint=#{endpoint.inspect}>"
    end

    # Calls a documented method by its wire name.
    def request(method, params = nil, decoder: nil)
      @namespace.request(method, params, decoder: decoder)
    end

    # Calls any method and returns the result as the endpoint sent it.
    def raw(method, params = nil, decoder: nil)
      @namespace.raw(method, params, decoder: decoder)
    end

    # Sends the calls in one HTTP request and returns their results in call order.
    def batch(calls)
      @namespace.batch(calls)
    end
  end

  # The RPC client of one EVM chain. A subclass includes the chain's generated methods.
  class DocumentedRpc < GenericRpc
    def initialize(transport)
      super(transport, self.class::METHOD_RESULTS.keys)
    end

    # Calls a documented method by its wire name and rejects a result of the wrong JSON type.
    def request(method, params = nil, decoder: nil)
      valid = RPC_RESULT_CHECKS[self.class::METHOD_RESULTS[method]]
      checked = lambda do |result|
        raise InvalidResponseError, "ERPC returned an invalid response" unless valid.call(result)

        decoder ? decoder.call(result) : result
      end
      super(method, params, decoder: checked)
    end

    private

    # Drops omitted trailing arguments; one skipped in the middle stays and is sent as null.
    def optional(*arguments)
      arguments.pop while !arguments.empty? && arguments.last.nil?
      arguments
    end
  end

  private_constant :RPC_RESULT_CHECKS, :GenericRpc, :DocumentedRpc
end
