# frozen_string_literal: true

# The NEAR namespace. Its references and typed views are in near/.

require "bigdecimal"

require_relative "near_transport"
require_relative "service"

require_relative "near/references"
require_relative "near/views"

module ERPC
  class NearRpc < GenericRpc
    include ServiceMethods
    include DocumentedRpcMethods::NearExtended

    REFERENCES = {
      near_access_keys: lambda do |keys|
        raise ConfigError, "NEAR access keys must be an Array", cause: nil unless keys.is_a?(Array)

        { "keys" => keys.map { |key| NearAccessKeyReference.selector(key) } }
      end,
      near_block: ->(reference) { NearBlockReference.selector(reference) },
      near_block_id: ->(block_id) { { "block_id" => NearArgument.block_id(block_id) } },
      near_chunk: ->(reference) { NearChunkReference.selector(reference) },
      near_epoch: ->(reference) { NearEpochReference.selector(reference) },
      near_transaction: ->(reference) { NearTransactionReference.selector(reference) },
      near_wait_until: ->(status) { { "wait_until" => NearArgument.wait_until(status) } }
    }.freeze
    private_constant :REFERENCES

    def initialize(transport)
      super(transport, METHODS)
      @transport = transport
    end

    def status
      typed(NearStatus, "status", [])
    end

    def block(reference)
      typed(NearBlockView, "block", NearBlockReference.selector(reference))
    end

    def view_account(account_id, reference)
      selector = NearBlockReference.selector(reference)
      raise ConfigError, "NEAR account_id must be a non-empty string", cause: nil unless account_id.is_a?(String) && !account_id.empty?
      typed(NearAccountView, "query", { "request_type" => "view_account", "account_id" => account_id }.merge(selector))
    end

    private

    def typed(view, method, params)
      PendingCall.new(@transport, method) do
        view.from(
          @transport.request(method, params) { |text| NearTokenScanner.known_integer_tokens!(text, method) }
        )
      end
    end

    def send_call(call, params)
      @transport.request(call.fetch(:wire), params)
    end

    def argument_params(type, wire_name, value)
      return { wire_name => NearArgument.u64(value) } if type == :integer

      REFERENCES.key?(type) ? REFERENCES.fetch(type).call(value) : super
    end
  end

  NEAR_RPC_METHODS = NearRpc::METHODS

  class NearClient
    include ChainClient

    attr_reader :rpc

    def initialize(transport)
      @rpc = NearRpc.new(transport); freeze
    end
  end

  module Near
    module_function

    def create_client(transport)
      NearClient.new(transport)
    end
  end

  private_constant :NearTypedValue, :NearArgument, :NearReference
end
