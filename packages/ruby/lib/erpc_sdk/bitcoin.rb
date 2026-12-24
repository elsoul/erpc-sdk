# frozen_string_literal: true

require_relative "bitcoin_transport"
require_relative "service"

module ERPC
  if defined?(RPC_NETWORK_CONTRACT)
    BITCOIN_TRANSPORT_FACTS = BitcoinTransportContract.facts_from_contract(RPC_NETWORK_CONTRACT)
    private_constant :BITCOIN_TRANSPORT_FACTS
  end

  class BitcoinRpc < GenericRpc
    include ServiceMethods
    include DocumentedRpcMethods::BitcoinExtended

    def initialize(transport)
      super(transport, METHODS)
      @transport = transport
    end

    def estimate_smart_fee(conf_target = nil, estimate_mode = nil)
      if estimate_mode && conf_target.nil?
        raise ConfigError, "estimate_mode requires conf_target", cause: nil
      end
      params = conf_target.nil? ? [] : [conf_target]
      params << estimate_mode unless estimate_mode.nil?
      pending("estimatesmartfee", params)
    end

    def get_best_block_hash
      pending("getbestblockhash", [], projector: BitcoinCodec.method(:as_string))
    end

    def get_block(block_hash, verbosity = nil)
      params = [block_hash]
      params << verbosity unless verbosity.nil?
      pending("getblock", params)
    end

    def get_blockchain_info
      pending("getblockchaininfo", [])
    end

    def get_block_count
      pending("getblockcount", [], projector: BitcoinCodec.method(:as_block_count))
    end

    def get_block_hash(height)
      pending("getblockhash", [height], projector: BitcoinCodec.method(:as_string))
    end

    def get_block_header(block_hash, verbose = nil)
      params = [block_hash]
      params << verbose unless verbose.nil?
      pending("getblockheader", params)
    end

    def get_mempool_info
      pending("getmempoolinfo", [])
    end

    def get_network_info
      pending("getnetworkinfo", [])
    end

    def get_raw_mempool(verbose = nil)
      pending("getrawmempool", verbose.nil? ? [] : [verbose])
    end

    def get_raw_transaction(transaction_id, verbose = nil, block_hash = nil)
      params = [transaction_id]
      params << verbose unless verbose.nil?
      params << block_hash unless block_hash.nil?
      pending("getrawtransaction", params)
    end

    def get_tx_out(transaction_id, output_index, include_mempool = nil)
      params = [transaction_id, output_index]
      params << include_mempool unless include_mempool.nil?
      pending("gettxout", params, projector: BitcoinCodec.method(:as_nullable_object))
    end

    private

    def pending(method, params, projector: nil)
      PendingCall.new(@transport, method) { @transport.request(method, params, projector: projector) }
    end

    def send_call(call, params)
      projector = BitcoinCodec.method(:as_block_count) if call.fetch(:result) == :integer
      @transport.request(call.fetch(:wire), params, projector: projector)
    end
  end

  BITCOIN_RPC_METHODS = BitcoinRpc::METHODS

  class BitcoinClient
    include ChainClient

    attr_reader :rpc

    def initialize(transport)
      @rpc = BitcoinRpc.new(transport)
      freeze
    end
  end

  BitcoinRpcClient = BitcoinRpc

  module Bitcoin
    module_function

    def create_client(transport)
      BitcoinClient.new(transport)
    end
  end
end
