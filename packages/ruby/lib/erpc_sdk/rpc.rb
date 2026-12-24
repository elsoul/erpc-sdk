# frozen_string_literal: true

require_relative "internal/name_hints"
require_relative "rpc/requests"

module ERPC
  SOLANA_RPC_METHODS = [
    "getAccountInfo",
    "getBalance",
    "getBlock",
    "getBlockCommitment",
    "getBlockHeight",
    "getBlockProduction",
    "getBlockTime",
    "getBlocks",
    "getBlocksWithLimit",
    "getClusterNodes",
    "getEpochInfo",
    "getEpochSchedule",
    "getFeeForMessage",
    "getFirstAvailableBlock",
    "getGenesisHash",
    "getHealth",
    "getHighestSnapshotSlot",
    "getIdentity",
    "getInflationGovernor",
    "getInflationRate",
    "getInflationReward",
    "getLargestAccounts",
    "getLatestBlockhash",
    "getLeaderSchedule",
    "getMaxRetransmitSlot",
    "getMaxShredInsertSlot",
    "getMinimumBalanceForRentExemption",
    "getMultipleAccounts",
    "getParsedTransaction",
    "getPriorityFeeEstimate",
    "getProgramAccounts",
    "getProgramAccountsV2",
    "getRecentPerformanceSamples",
    "getRecentPrioritizationFees",
    "getSignatureStatuses",
    "getSignaturesForAddress",
    "getSlot",
    "getSlotLeader",
    "getSlotLeaders",
    "getStakeMinimumDelegation",
    "getSupply",
    "getTokenAccountBalance",
    "getTokenAccountsByDelegate",
    "getTokenAccountsByOwner",
    "getTokenLargestAccounts",
    "getTokenSupply",
    "getTransaction",
    "getTransactionCount",
    "getVersion",
    "getVoteAccounts",
    "isBlockhashValid",
    "minimumLedgerSlot",
    "requestAirdrop",
    "sendTransaction",
    "simulateTransaction"
  ].freeze

  SOLANA_DAS_METHODS = [
    "getAsset",
    "getAssetBatch",
    "getAssetProof",
    "getAssetProofBatch",
    "getAssetsByAuthority",
    "getAssetsByCreator",
    "getAssetsByGroup",
    "getAssetsByOwner",
    "getNftEditions",
    "getSignaturesForAsset",
    "getTokenAccounts",
    "getTokensByDelegate",
    "getTokensByOwner",
    "searchAssets"
  ].freeze

  SOLANA_HISTORY_METHODS = [
    "getTransactionsForAddress",
    "getTransfersByAddress"
  ].freeze

  SOLANA_LEADER_METHODS = [
    "getLeaderSlots",
    "getValidatorsInformation"
  ].freeze

  SOLANA_ANALYTICS_METHODS = [
    "jetEpochSummary",
    "jetProgramStats",
    "jetSlotStats",
    "jetTopPrograms",
    "jetTpsTimeseries"
  ].freeze

  SOLANA_ENHANCED_SUBSCRIPTION_METHODS = [
    "accountSubscribe",
    "accountUnsubscribe",
    "transactionSubscribe",
    "transactionUnsubscribe"
  ].freeze

  ETHEREUM_RPC_METHODS = [
    "eth_accounts",
    "eth_baseFee",
    "eth_blobBaseFee",
    "eth_blockNumber",
    "eth_call",
    "eth_callMany",
    "eth_capabilities",
    "eth_chainId",
    "eth_createAccessList",
    "eth_estimateGas",
    "eth_feeHistory",
    "eth_gasPrice",
    "eth_getAccount",
    "eth_getBalance",
    "eth_getBlockByHash",
    "eth_getBlockByNumber",
    "eth_getBlockReceipts",
    "eth_getBlockTransactionCountByHash",
    "eth_getBlockTransactionCountByNumber",
    "eth_getCode",
    "eth_getFilterChanges",
    "eth_getFilterLogs",
    "eth_getLogs",
    "eth_getProof",
    "eth_getRawTransactionByHash",
    "eth_getStorageAt",
    "eth_getTransactionByBlockHashAndIndex",
    "eth_getTransactionByBlockNumberAndIndex",
    "eth_getTransactionByHash",
    "eth_getTransactionBySenderAndNonce",
    "eth_getTransactionCount",
    "eth_getTransactionReceipt",
    "eth_getUncleCountByBlockHash",
    "eth_getUncleCountByBlockNumber",
    "eth_maxPriorityFeePerGas",
    "eth_newBlockFilter",
    "eth_newFilter",
    "eth_newPendingTransactionFilter",
    "eth_sendRawTransaction",
    "eth_signTransaction",
    "eth_simulateV1",
    "eth_submitWork",
    "eth_syncing",
    "eth_uninstallFilter",
    "net_listening",
    "net_peerCount",
    "net_version",
    "txpool_content",
    "txpool_contentFrom",
    "txpool_inspect",
    "txpool_status",
    "web3_clientVersion",
    "web3_sha3"
  ].freeze

  ETHEREUM_SUBSCRIPTION_METHODS = [
    "eth_subscribe",
    "eth_unsubscribe"
  ].freeze

  AVALANCHE_AVAX_METHODS = [
    "avax.getAtomicTx",
    "avax.getAtomicTxStatus",
    "avax.getUTXOs",
    "avax.issueTx"
  ].freeze

  AVALANCHE_X_CHAIN_METHODS = [
    "avm.buildGenesis",
    "avm.getAllBalances",
    "avm.getAssetDescription",
    "avm.getBalance",
    "avm.getBlockByHeight",
    "avm.getHeight",
    "avm.getTx",
    "avm.getTxFee",
    "avm.getTxStatus",
    "avm.getUTXOs",
    "avm.issueTx"
  ].freeze

  AVALANCHE_P_CHAIN_METHODS = [
    "platform.getAllValidatorsAt",
    "platform.getBalance",
    "platform.getBlockchainStatus",
    "platform.getBlockchains",
    "platform.getCurrentSupply",
    "platform.getCurrentValidators",
    "platform.getFeeConfig",
    "platform.getFeeState",
    "platform.getHeight",
    "platform.getMinStake",
    "platform.getRewardUTXOs",
    "platform.getStake",
    "platform.getStakingAssetID",
    "platform.getSubnets",
    "platform.getTimestamp",
    "platform.getTotalStake",
    "platform.getTx",
    "platform.getTxStatus",
    "platform.getUTXOs",
    "platform.getValidatorFeeConfig",
    "platform.getValidatorFeeState",
    "platform.getValidatorsAt",
    "platform.issueTx",
    "platform.sampleValidators",
    "platform.validatedBy",
    "platform.validates"
  ].freeze

  AVALANCHE_PROPOSER_VM_METHODS = [
    "proposervm.getCurrentEpoch",
    "proposervm.getProposedHeight"
  ].freeze

  AVALANCHE_INFO_METHODS = ["info.upgrades"].freeze

  AVALANCHE_INDEX_METHODS = [
    "index.getContainerByID",
    "index.getContainerByIndex",
    "index.getContainerRange",
    "index.getIndex",
    "index.getLastAccepted",
    "index.isAccepted"
  ].freeze

  HEAVY_SOLANA_METHODS = %w[
    getPriorityFeeEstimate
    getProgramAccounts
    getProgramAccountsV2
    getTokenLargestAccounts
  ].freeze
  private_constant :HEAVY_SOLANA_METHODS

  class RpcNamespace
    def initialize(transport, methods, parameter_mode:, batch_policy: :any, method_prefix: nil)
      @transport = transport
      prefix = method_prefix.nil? ? "" : "#{method_prefix}."
      @wire_methods = methods.to_h { |method| [method.delete_prefix(prefix), method] }.freeze
      @aliases = nil
      @parameter_mode = parameter_mode
      @batch_policy = batch_policy
    end

    def endpoint
      @transport.endpoint
    end

    # Without the table of the methods, and without the path of the endpoint, which may hold a secret.
    def inspect
      "#<#{self.class} endpoint=#{URLs.origin(endpoint).inspect}>"
    end

    # Calls a method of this namespace by its wire name or its Ruby name.
    def request(method, params = nil, decoder: nil)
      wire = wire_name(method) || raise(unknown_method(method))
      PendingRpcRequest.new(@transport, wire, params, decoder || ->(value) { value })
    end

    def raw(method, params = nil, decoder: nil)
      raise ConfigError, "method must not be empty" if method.to_s.empty?

      PendingRpcRequest.new(@transport, method, params, decoder || ->(value) { value })
    end

    def batch(calls)
      if calls in nil | String | Symbol | UnsentRequest
        raise ArgumentError, "write a batch as an array, as in [{ method: \"getSlot\", params: [] }], not as #{calls.class}"
      end
      if @batch_policy == :unsupported && !calls.empty?
        raise BatchPolicyError, "This RPC namespace does not support batching"
      end
      wire_calls = calls.map { |call| wire_call(call) }
      if @batch_policy == :solana_standard
        methods = wire_calls.map { |call| call[:method] || call["method"] }
        has_heavy = methods.any? { |method| HEAVY_SOLANA_METHODS.include?(method) }
        has_standard = methods.any? { |method| !HEAVY_SOLANA_METHODS.include?(method) }
        if has_heavy && has_standard
          raise BatchPolicyError, "Solana indexed and standard RPC methods cannot share a batch"
        end
      end

      PendingRpcBatchRequest.new(@transport, wire_calls)
    end

    def method_missing(name, *arguments, &block)
      return super if block

      string_name = name.to_s
      method = @wire_methods.key?(string_name) ? string_name : snake_case_names[string_name]
      unless method
        near = near_names(string_name)
        return super if near.empty?

        NameHints.no_method(self, name, arguments, near)
      end

      params = if @parameter_mode == :positional
                 arguments
               elsif arguments.empty?
                 nil
               elsif arguments.length == 1 && arguments.first.is_a?(Hash)
                 arguments.first
               else
                 raise ConfigError, "named RPC methods require one Hash argument"
               end
      request(method, params)
    end

    def respond_to_missing?(name, include_private = false)
      string_name = name.to_s
      @wire_methods.key?(string_name) || snake_case_names.key?(string_name) || super
    end

    private

    # A name that is not in this namespace is sent as it is, but not where the wire names have a
    # prefix that the caller leaves out.
    def wire_call(call)
      # Any other object may be a call, also one that does not answer `respond_to?`.
      if call in nil | String | Symbol | Array | UnsentRequest
        raise ArgumentError, "write each call of a batch as { method: \"getSlot\", params: [] }, not as #{call.class}"
      end
      return call unless call.is_a?(Hash)

      method = call[:method] || call["method"]
      wire = wire_name(method)
      raise unknown_method(method) if wire.nil? && @wire_methods.any? { |name, sent| name != sent }

      wire.nil? || wire == method ? call : call.merge(method: wire)
    end

    # "getSlot" for "getSlot" and for "get_slot". Bitcoin writes a name as one word:
    # "getblockcount" for "get_block_count".
    def wire_name(name)
      name = name.to_s
      @wire_methods[name] || @wire_methods[snake_case_names[name]] || @wire_methods[name.delete("_")]
    end

    def unknown_method(name)
      message = "#{name.inspect} is not in this namespace; use raw for forward-compatible methods"
      ConfigError.new(message + NameHints.text(near_names(name.to_s)))
    end

    # In the form of the wrong name: wire names for "getSlto" and Ruby names for "get_slto".
    def near_names(name)
      NameHints.near(name, name.match?(/[A-Z]/) ? @wire_methods.keys : snake_case_names.keys)
    end

    # A client has about 30 namespaces and a program calls a few of them, so each
    # makes this table when it is first needed.
    def snake_case_names
      return @aliases if @aliases

      names = @wire_methods.to_h { |method, _| [snake_case(method), method] }.freeze
      # A caller may have frozen this namespace.
      frozen? ? names : @aliases = names
    end

    def snake_case(value)
      value.gsub(/(?<=[a-z0-9])(?=[A-Z])/, "_").downcase
    end
  end
end
