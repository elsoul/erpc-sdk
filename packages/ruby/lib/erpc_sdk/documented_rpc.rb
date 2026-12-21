# frozen_string_literal: true

require_relative "errors"
require_relative "evm_transport"
require_relative "generated/documented_rpc_methods"
require_relative "rpc"

module ERPC
  # The RPC client of one EVM chain. A subclass includes the chain's generated methods.
  class DocumentedRpc
    RESULT_CHECKS = {
      hex: ->(result) { result.is_a?(String) },
      nullable_hex: ->(result) { result.nil? || result.is_a?(String) },
      string: ->(result) { result.is_a?(String) },
      boolean: ->(result) { [true, false].include?(result) },
      address_list: ->(result) { result.is_a?(Array) && result.all?(String) },
      json: ->(_result) { true },
      nullable_json: ->(_result) { true }
    }.freeze
    private_constant :RESULT_CHECKS

    attr_reader :endpoint

    def initialize(transport)
      @namespace = RpcNamespace.new(transport, self.class::METHOD_RESULTS.keys, parameter_mode: :positional)
      @endpoint = @namespace.endpoint
    end

    def inspect
      "#<#{self.class} endpoint=#{endpoint.inspect}>"
    end

    # Calls a documented method by its wire name and rejects a result of the wrong JSON type.
    def request(method, params = nil, decoder: nil)
      valid = RESULT_CHECKS[self.class::METHOD_RESULTS[method]]
      checked = lambda do |result|
        raise InvalidResponseError, "ERPC returned an invalid response" unless valid.call(result)

        decoder ? decoder.call(result) : result
      end
      @namespace.request(method, params, decoder: checked)
    end

    # Calls any method and returns the result as the endpoint sent it.
    def raw(method, params = nil, decoder: nil)
      @namespace.raw(method, params, decoder: decoder)
    end

    # Sends the calls in one HTTP request and returns their results in call order.
    def batch(calls)
      @namespace.batch(calls)
    end

    private

    # Drops omitted trailing arguments; one skipped in the middle stays and is sent as null.
    def optional(*arguments)
      arguments.pop while !arguments.empty? && arguments.last.nil?
      arguments
    end
  end

  private_constant :DocumentedRpc
end
