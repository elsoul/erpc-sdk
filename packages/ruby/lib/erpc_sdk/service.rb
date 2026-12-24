# frozen_string_literal: true

require_relative "documented_rpc"

module ERPC
  class PendingCall
    include UnsentRequest

    def initialize(transport, method, &block)
      @transport = transport
      @method = method
      @block = block
    end

    def send
      @block.call
    end
  end

  # Builds the requests of the generated Bitcoin, NEAR and TRON HTTP methods. A class
  # includes this beside its generated module, sets `@transport` and defines
  # `send_call(call, params)`.
  module ServiceMethods
    # An omitted argument is left out, except where the node wants to be told
    # that the caller chose nothing.
    OMITTED = { near_block_id: { "block_id" => nil }, near_epoch: { "latest" => nil } }.freeze
    private_constant :OMITTED

    private

    def invoke(name, *arguments)
      call = self.class::CALLS.fetch(name)
      params = call_params(call, arguments)
      PendingCall.new(@transport, call.fetch(:wire)) do
        result = send_call(call, params)
        unless RPC_RESULT_CHECKS.fetch(call.fetch(:result)).call(result)
          raise InvalidResponseError, "ERPC returned an invalid response"
        end

        result
      end
    end

    def call_params(call, arguments)
      parameters = call.fetch(:parameters)
      return request_body(arguments.first) if parameters.first&.last == :body

      parts = parameters.zip(arguments).each_with_index.map do |((wire_name, type), value), index|
        omitted = value.nil? && index >= call.fetch(:required)
        omitted ? OMITTED[type] : argument_params(type, wire_name, value)
      end
      return call.fetch(:named).merge(*parts.compact) if call.fetch(:named)

      # An omitted argument before a given one stays and is sent as null.
      parts.pop while !parts.empty? && parts.last.nil?
      parts.flat_map { |part| part ? part.values : [nil] }
    end

    # The named parameters one argument stands for.
    def argument_params(_type, wire_name, value)
      { wire_name => value }
    end

    def request_body(value)
      raise ConfigError, "the request body must be a Hash", cause: nil unless value.is_a?(Hash)

      value
    end
  end

  private_constant :PendingCall, :ServiceMethods
end
