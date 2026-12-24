# frozen_string_literal: true

# What a call of a JSON-RPC namespace returns: a request that `send` sends.

require_relative "../internal/unsent_request"

module ERPC
  class PendingRpcRequest
    include UnsentRequest

    def initialize(transport, method, params, decoder)
      @transport = transport
      @method = method
      @params = params
      @decoder = decoder
    end

    def send
      @decoder.call(@transport.request(@method, @params))
    end
  end

  class PendingRpcBatchRequest
    include UnsentRequest

    def initialize(transport, calls)
      @transport = transport
      @calls = calls.map(&:dup).freeze
    end

    # Returns the result of each call, or raises the error of the first call that failed.
    def send
      @transport.batch(@calls)
    end

    # Sends the same batch and returns, for each call, its result or its ERPC::Error.
    # Raises only when the batch fails as a whole, for example with an HTTP error.
    def send_settled
      @transport.batch(@calls) { |error| error }
    end
  end
end
