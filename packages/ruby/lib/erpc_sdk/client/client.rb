# frozen_string_literal: true

# The client: every namespace with its transport. Also the client of the user API.

module ERPC
  SolanaClient = Struct.new(:rpc, :das, :history, :leaders, :analytics, :subscriptions, keyword_init: true)
  EthereumClient = Struct.new(:rpc, :subscriptions, keyword_init: true)
  AvalancheIndexClient = Struct.new(
    :c_chain_blocks,
    :p_chain_blocks,
    :x_chain_blocks,
    :x_chain_transactions,
    keyword_init: true
  )
  AvalancheClient = Struct.new(
    :rpc,
    :avax,
    :x_chain,
    :p_chain,
    :proposer_vm,
    :info,
    :index,
    :subscriptions,
    keyword_init: true
  )

  class Client
    attr_reader :solana, :ethereum, :avalanche, :account, :usage, :swap,
                :bitcoin, :base, :arbitrum, :polygon, :bsc, :optimism, :kaia,
                :soneium, :monad, :hyperliquid, :arc, :robinhood, :tron, :near, :sui

    def initialize(config, http_adapter: nil, websocket_factory: nil)
      adapter = http_adapter || NetHttpAdapter.new
      transports = ClientTransports.new(config, adapter, websocket_factory)

      @solana = SolanaClient.new(
        rpc: RpcNamespace.new(
          transports.solana,
          SOLANA_RPC_METHODS,
          parameter_mode: :positional,
          batch_policy: :solana_standard
        ),
        das: RpcNamespace.new(transports.solana_das, SOLANA_DAS_METHODS, parameter_mode: :named),
        history: RpcNamespace.new(transports.solana_history, SOLANA_HISTORY_METHODS, parameter_mode: :positional),
        leaders: RpcNamespace.new(
          transports.solana_leaders,
          SOLANA_LEADER_METHODS,
          parameter_mode: :positional,
          batch_policy: :unsupported
        ),
        analytics: RpcNamespace.new(
          transports.solana_analytics,
          SOLANA_ANALYTICS_METHODS,
          parameter_mode: :positional
        ),
        subscriptions: SolanaSubscriptions.new(transports.solana_ws)
      )
      @ethereum = EthereumClient.new(
        rpc: EthereumRpcNamespace.new(transports.ethereum),
        subscriptions: EthereumSubscriptions.new(transports.ethereum_ws)
      )
      @avalanche = AvalancheClient.new(
        rpc: AvalancheRpcNamespace.new(transports.avalanche),
        avax: avalanche_namespace(transports.avalanche_avax, AVALANCHE_AVAX_METHODS, "avax"),
        x_chain: avalanche_namespace(transports.avalanche_x_chain, AVALANCHE_X_CHAIN_METHODS, "avm"),
        p_chain: avalanche_namespace(transports.avalanche_p_chain, AVALANCHE_P_CHAIN_METHODS, "platform"),
        proposer_vm: avalanche_namespace(
          transports.avalanche_proposer_vm,
          AVALANCHE_PROPOSER_VM_METHODS,
          "proposervm"
        ),
        info: avalanche_namespace(transports.avalanche_info, AVALANCHE_INFO_METHODS, "info"),
        index: AvalancheIndexClient.new(
          c_chain_blocks: avalanche_namespace(
            transports.avalanche_index_transport("/ava/ext/index/C/block", "avalanche.index.c_chain_blocks"),
            AVALANCHE_INDEX_METHODS,
            "index"
          ),
          p_chain_blocks: avalanche_namespace(
            transports.avalanche_index_transport("/ava/ext/index/P/block", "avalanche.index.p_chain_blocks"),
            AVALANCHE_INDEX_METHODS,
            "index"
          ),
          x_chain_blocks: avalanche_namespace(
            transports.avalanche_index_transport("/ava/ext/index/X/block", "avalanche.index.x_chain_blocks"),
            AVALANCHE_INDEX_METHODS,
            "index"
          ),
          x_chain_transactions: avalanche_namespace(
            transports.avalanche_index_transport("/ava/ext/index/X/tx", "avalanche.index.x_chain_transactions"),
            AVALANCHE_INDEX_METHODS,
            "index"
          )
        ),
        subscriptions: EthereumSubscriptions.new(transports.avalanche_ws)
      )
      @swap = SwapClient.new(
        ethereum_transport: transports.ethereum,
        avalanche_transport: transports.avalanche
      )
      @account = AccountClient.new(
        if config.api_key.nil?
          RestTransport.new(
            endpoint: URLs.unavailable_endpoint("account"),
            timeout: config.timeout,
            adapter: adapter,
            unavailable_namespace: "account"
          )
        else
          RestTransport.new(
            credential: config.api_key,
            endpoint: config.account_endpoint,
            headers: config.headers,
            timeout: config.timeout,
            adapter: adapter
          )
        end
      )
      @usage = UsageClient.new(
        if config.api_key.nil?
          RestTransport.new(
            endpoint: URLs.unavailable_endpoint("usage"),
            timeout: config.timeout,
            adapter: adapter,
            unavailable_namespace: "usage"
          )
        else
          RestTransport.new(
            credential: config.api_key,
            endpoint: config.user_endpoint,
            headers: config.headers,
            timeout: config.timeout,
            adapter: adapter
          )
        end
      )
      if defined?(BITCOIN_TRANSPORT_FACTS)
        @bitcoin = BitcoinClient.new(
          BitcoinHttpTransport.new(
            facts: BITCOIN_TRANSPORT_FACTS,
            api_key: config.api_key,
            endpoint: config.endpoint,
            direct_endpoint: config.bitcoin_rpc,
            headers: config.headers,
            timeout: config.timeout,
            adapter: adapter,
            namespace: "bitcoin.rpc"
          )
        )
        @base = BaseClient.new(
          transports.evm_transport("base.rpc", config.base_endpoint, config.base_rpc, BaseRpc::BATCH_LIMIT),
          EthereumSubscriptions.new(transports.base_ws)
        )
        @arbitrum = ArbitrumClient.new(
          transports.evm_transport("arbitrum.rpc", config.arbitrum_endpoint, config.arbitrum_rpc, ArbitrumRpc::BATCH_LIMIT)
        )
        @polygon = PolygonClient.new(
          transports.evm_transport("polygon.rpc", config.polygon_endpoint, config.polygon_rpc, PolygonRpc::BATCH_LIMIT)
        )
        @bsc = BscClient.new(
          transports.evm_transport("bsc.rpc", config.bsc_endpoint, config.bsc_rpc, BscRpc::BATCH_LIMIT)
        )
        @optimism = OptimismClient.new(
          transports.evm_transport("optimism.rpc", config.optimism_endpoint, config.optimism_rpc, OptimismRpc::BATCH_LIMIT)
        )
        @kaia = KaiaClient.new(
          transports.evm_transport("kaia.rpc", config.kaia_endpoint, config.kaia_rpc, KaiaRpc::BATCH_LIMIT)
        )
        @soneium = SoneiumClient.new(
          transports.evm_transport("soneium.rpc", config.soneium_endpoint, config.soneium_rpc, SoneiumRpc::BATCH_LIMIT)
        )
        @monad = MonadClient.new(
          transports.evm_transport("monad.rpc", config.monad_endpoint, config.monad_rpc, MonadRpc::BATCH_LIMIT)
        )
        @hyperliquid = HyperliquidClient.new(
          transports.evm_transport("hyperliquid.rpc", config.hyperliquid_endpoint, config.hyperliquid_rpc, HyperliquidRpc::BATCH_LIMIT)
        )
        @arc = ArcClient.new(
          transports.evm_transport("arc.rpc", config.arc_endpoint, config.arc_rpc, ArcRpc::BATCH_LIMIT)
        )
        @robinhood = RobinhoodClient.new(
          transports.evm_transport("robinhood.rpc", config.robinhood_endpoint, config.robinhood_rpc, RobinhoodRpc::BATCH_LIMIT)
        )
        @tron = TronClient.new(
          transports.evm_transport("tron.rpc", config.tron_endpoint, config.tron_rpc, TronRpc::BATCH_LIMIT),
          TronHttpTransport.new(
            namespace: "tron.wallet",
            endpoint: config.tron_endpoint,
            # With only the JSON-RPC URL of a caller's node, the wallet calls stay unconfigured:
            # sending them to the hosted endpoint would change the target.
            api_key: config.tron_rpc ? nil : config.api_key,
            direct_endpoint: config.tron_http,
            headers: config.headers,
            timeout: config.timeout,
            adapter: adapter
          )
        )
        @near = NearClient.new(
          transports.evm_transport("near.rpc", config.near_endpoint, config.near_rpc, NearRpc::BATCH_LIMIT, NearHttpTransport)
        )
        @sui = SuiClient.new(
          SuiGrpcWebTransport.new(
            facts: SUI_TRANSPORT_FACTS,
            api_key: config.api_key,
            endpoint: config.sui_endpoint,
            direct_endpoint: config.sui_grpc_web,
            headers: config.headers,
            timeout: config.timeout,
            adapter: adapter,
            namespace: "sui.grpc"
          )
        )
      else
        # The bootstrap tree may run before the repaired generated projection
        # is present. The released namespaces remain fully constructible in
        # that phase; the new surfaces activate when their private projection
        # is loaded.
        @bitcoin = @base = @arbitrum = @polygon = @bsc = @optimism = @kaia = @soneium = @monad = nil
        @hyperliquid = @arc = @robinhood = @tron = nil
        @near = nil
        @sui = nil
      end
      @closed = false
    end

    def close
      return if @closed

      @closed = true
      solana.subscriptions.close
      ethereum.subscriptions.close
      avalanche.subscriptions.close
      base&.subscriptions&.close
      nil
    end

    private

    def avalanche_namespace(transport, methods, prefix)
      RpcNamespace.new(
        transport,
        methods,
        parameter_mode: :named,
        batch_policy: :unsupported,
        method_prefix: prefix
      )
    end
  end

  class CloudClient
    attr_reader :catalog, :credit, :resources, :usage

    def initialize(config, http_adapter: nil)
      transport = RestTransport.new(
        credential: config.access_token,
        endpoint: config.endpoint,
        headers: config.headers,
        timeout: config.timeout,
        adapter: http_adapter || NetHttpAdapter.new
      )
      @catalog = CloudCatalogClient.new(transport)
      @credit = CloudCreditClient.new(transport)
      @resources = CloudResourcesClient.new(transport)
      @usage = UsageClient.new(transport)
    end

    def close
      nil
    end
  end

  module_function

  def create_client(config, **options)
    Client.new(config, **options)
  end

  def create_cloud_client(config, **options)
    CloudClient.new(config, **options)
  end
end
