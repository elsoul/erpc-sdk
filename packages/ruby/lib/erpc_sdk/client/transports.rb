# frozen_string_literal: true

# Chooses and makes the transports of a client from its configuration.

module ERPC
  # A namespace gets the hosted endpoint with the API key, the caller's own node,
  # or a transport that names the namespace as not configured.
  class ClientTransports
    attr_reader :solana, :solana_das, :solana_history, :solana_leaders, :solana_analytics,
                :ethereum, :avalanche, :avalanche_avax, :avalanche_x_chain, :avalanche_p_chain,
                :avalanche_proposer_vm, :avalanche_info,
                :solana_ws, :ethereum_ws, :base_ws, :avalanche_ws

    def initialize(config, adapter, websocket_factory)
      @config = config
      @adapter = adapter
      @websocket_factory = websocket_factory
      choose_http
      choose_websockets
    end

    def evm_transport(namespace, endpoint, direct_endpoint, max_batch_size, transport_class = EvmHttpTransport)
      transport_class.new(
        namespace: namespace,
        endpoint: endpoint,
        api_key: config.api_key,
        direct_endpoint: direct_endpoint,
        headers: config.headers,
        timeout: config.timeout,
        adapter: adapter,
        max_batch_size: max_batch_size
      )
    end

    def avalanche_index_transport(path, namespace)
      legacy_http(URLs.with_path(config.avalanche_endpoint, path), namespace)
    end

    private

    attr_reader :config, :adapter, :websocket_factory

    def choose_http
      @solana = selected_http(config.solana_rpc, config.endpoint, "solana.rpc")
      @solana_das = if config.solana_rpc || config.api_key
                      solana
                    else
                      unavailable_http("solana.das")
                    end
      @solana_history = if config.solana_rpc || config.api_key
                          solana
                        else
                          unavailable_http("solana.history")
                        end
      @solana_leaders = if config.solana_rpc || config.api_key
                          solana
                        else
                          unavailable_http("solana.leaders")
                        end
      @solana_analytics = if config.solana_rpc || config.api_key
                            solana
                          else
                            unavailable_http("solana.analytics")
                          end
      @ethereum = selected_http(
        config.ethereum_rpc,
        URLs.with_path(config.endpoint, "/eth"),
        "ethereum.rpc"
      )
      @avalanche = selected_http(
        config.avalanche_c_rpc,
        URLs.with_path(config.avalanche_endpoint, "/ava"),
        "avalanche.rpc",
        "/ext/bc/C/rpc"
      )
      @avalanche_avax = legacy_http(
        URLs.with_path(config.avalanche_endpoint, "/ava"),
        "avalanche.avax"
      )
      @avalanche_x_chain = if config.api_key
                             avalanche_avax
                           else
                             unavailable_http("avalanche.x_chain")
                           end
      @avalanche_p_chain = if config.api_key
                             avalanche_avax
                           else
                             unavailable_http("avalanche.p_chain")
                           end
      @avalanche_proposer_vm = if config.api_key
                                 avalanche_avax
                               else
                                 unavailable_http("avalanche.proposer_vm")
                               end
      @avalanche_info = if config.api_key
                          avalanche_avax
                        else
                          unavailable_http("avalanche.info")
                        end
    end

    def choose_websockets
      @solana_ws = selected_websocket(
        config.solana_rpc,
        config.api_key.nil? ? URLs.unavailable_endpoint("solana.subscriptions") : URLs.websocket(config.endpoint, config.api_key, ""),
        "solana.subscriptions"
      )
      @ethereum_ws = selected_websocket(
        config.ethereum_rpc,
        config.api_key.nil? ? URLs.unavailable_endpoint("ethereum.subscriptions") : URLs.websocket(config.endpoint, config.api_key, "/eth"),
        "ethereum.subscriptions"
      )
      @base_ws = if config.base_rpc
                   direct_websocket(config.base_rpc, "base.subscriptions", origin_only: true)
                 elsif config.api_key
                   legacy_websocket(URLs.websocket(config.base_endpoint, config.api_key, ""), "base.subscriptions")
                 else
                   unavailable_websocket("base.subscriptions")
                 end
      @avalanche_ws = selected_websocket(
        config.avalanche_c_rpc,
        config.api_key.nil? ? URLs.unavailable_endpoint("avalanche.subscriptions") : URLs.websocket(config.avalanche_endpoint, config.api_key, "/ava-ws"),
        "avalanche.subscriptions"
      )
    end

    def unavailable_http(namespace)
      HttpJsonRpcTransport.new(
        endpoint: URLs.unavailable_endpoint(namespace),
        headers: {},
        timeout: config.timeout,
        adapter: adapter,
        unavailable_namespace: namespace
      )
    end

    def legacy_http(endpoint, namespace, evm_path = "")
      if config.api_key.nil?
        unavailable_http(namespace)
      else
        HttpJsonRpcTransport.new(
          api_key: config.api_key,
          endpoint: endpoint,
          headers: config.headers,
          timeout: config.timeout,
          adapter: adapter,
          evm_path: evm_path
        )
      end
    end

    def direct_http(override)
      HttpJsonRpcTransport.new(
        endpoint: override.http_url,
        headers: override.headers,
        timeout: config.timeout,
        adapter: adapter,
        direct: true,
        redactions: Redaction.direct_variants(
          http_url: override.http_url,
          websocket_url: override.websocket_url,
          headers: override.headers
        )
      )
    end

    def selected_http(override, endpoint, namespace, evm_path = "")
      override.nil? ? legacy_http(endpoint, namespace, evm_path) : direct_http(override)
    end

    def unavailable_websocket(namespace)
      WebSocketJsonRpcTransport.new(
        URLs.unavailable_endpoint(namespace),
        nil,
        config.timeout,
        connection_factory: websocket_factory,
        unavailable_namespace: namespace
      )
    end

    def legacy_websocket(endpoint, namespace)
      if config.api_key.nil?
        unavailable_websocket(namespace)
      else
        WebSocketJsonRpcTransport.new(
          endpoint,
          config.api_key,
          config.timeout,
          connection_factory: websocket_factory
        )
      end
    end

    # origin_only leaves the path out of the endpoint, because it may hold a key.
    def direct_websocket(override, namespace, origin_only: false)
      if override.websocket_url.nil?
        unavailable_websocket(namespace)
      else
        WebSocketJsonRpcTransport.new(
          override.websocket_url,
          nil,
          config.timeout,
          connection_factory: websocket_factory,
          direct: true,
          origin_only: origin_only,
          redactions: Redaction.direct_variants(
            http_url: override.http_url,
            websocket_url: override.websocket_url,
            headers: override.headers
          )
        )
      end
    end

    def selected_websocket(override, endpoint, namespace)
      override.nil? ? legacy_websocket(endpoint, namespace) : direct_websocket(override, namespace)
    end
  end

  private_constant :ClientTransports
end
