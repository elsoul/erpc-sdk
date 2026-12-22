# frozen_string_literal: true

require_relative "test_helper"
require "base64"

class ClientTest < Minitest::Test
  def test_keyless_direct_rpc_preserves_the_exact_target_and_scoped_headers
    direct_url = "https://customer.example/customer/path?token=a%2Fb&region=eu"
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate("jsonrpc" => "2.0", "id" => body.fetch("id"), "result" => "ok")
      )
    end
    erpc = ERPC::Client.new(
      ERPC::ClientConfig.new(
        ethereum_rpc: ERPC::RpcEndpointConfig.new(
          http_url: direct_url,
          headers: {
            "authorization" => "Bearer direct-secret",
            "x-node-scope" => "ethereum-only",
            "Accept" => "text/plain"
          }
        ),
        headers: {
          "authorization" => "Bearer global-secret",
          "x-global" => "must-not-be-forwarded"
        }
      ),
      http_adapter: adapter
    )

    assert_equal "ok", erpc.ethereum.rpc.eth_chain_id.send
    request = adapter.requests.fetch(0)
    assert_equal direct_url, request.fetch(:url)
    assert_equal "Bearer direct-secret", request.fetch(:headers).fetch("authorization")
    assert_equal "ethereum-only", request.fetch(:headers).fetch("x-node-scope")
    assert_equal "application/json", request.fetch(:headers).fetch("accept")
    assert_equal "application/json", request.fetch(:headers).fetch("content-type")
    refute request.fetch(:headers).key?("x-global")
    assert_equal "https://customer.example/customer/path", erpc.ethereum.rpc.endpoint
    refute_includes request.fetch(:url), "api-key"
  ensure
    erpc&.close
  end

  def test_keyless_config_requires_a_valid_direct_override
    assert_raises(ERPC::ConfigError) { ERPC::ClientConfig.new }
    %w[
      https:customer.example/rpc
      https://customer.example/rpc#
      https://user:password@customer.example/rpc
      https://@customer.example/rpc
      http://:123/rpc
    ].each do |url|
      error = assert_raises(ERPC::ConfigError) do
        ERPC::RpcEndpointConfig.new(http_url: url)
      end
      refute_includes error.message, url
    end
  end

  def test_keyless_unconfigured_namespaces_fail_without_http_io
    calls = 0
    adapter = FakeHttpAdapter.new do
      calls += 1
      raise "unconfigured namespace should not use HTTP"
    end
    erpc = ERPC::Client.new(
      ERPC::ClientConfig.new(
        solana_rpc: ERPC::RpcEndpointConfig.new(http_url: "https://customer.example/solana")
      ),
      http_adapter: adapter,
      websocket_factory: ->(*) { raise "unconfigured namespace should not use WebSocket" }
    )

    error = assert_raises(ERPC::NotConfiguredError) { erpc.ethereum.rpc.eth_chain_id.send }
    assert_equal "ethereum.rpc", error.namespace
    assert_raises(ERPC::NotConfiguredError) { erpc.avalanche.x_chain.get_height.send }
    assert_raises(ERPC::NotConfiguredError) { erpc.account.get_token_balance }
    assert_equal 0, calls
  ensure
    erpc&.close
  end

  def test_direct_avalanche_c_rpc_is_separate_from_native_and_index_transports
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate("jsonrpc" => "2.0", "id" => body.fetch("id"), "result" => body.fetch("method"))
      )
    end
    endpoint = ERPC::RpcEndpointConfig.new(
      http_url: "https://customer.example/c?token=c",
      headers: { "x-c-chain" => "direct-only" }
    )
    erpc = ERPC::Client.new(
      ERPC::ClientConfig.new(api_key: "shared-key", avalanche_c_rpc: endpoint),
      http_adapter: adapter
    )

    assert_equal "eth_chainId", erpc.avalanche.rpc.eth_chain_id.send
    assert_equal "platform.getHeight", erpc.avalanche.p_chain.get_height.send
    assert_equal "index.getContainerByID",
                 erpc.avalanche.index.x_chain_transactions.get_container_by_id(id: "tx-id").send
    assert_equal "https://customer.example/c?token=c", adapter.requests.fetch(0).fetch(:url)
    assert_equal "https://ava-rpc.erpc.global/ava?api-key=shared-key", adapter.requests.fetch(1).fetch(:url)
    assert_equal "https://ava-rpc.erpc.global/ava/ext/index/X/tx?api-key=shared-key",
                 adapter.requests.fetch(2).fetch(:url)
    assert_equal "direct-only", adapter.requests.fetch(0).fetch(:headers).fetch("x-c-chain")
    refute adapter.requests.fetch(1).fetch(:headers).key?("x-c-chain")
  ensure
    erpc&.close
  end

  def test_mixed_direct_rpc_and_legacy_rest_headers_are_isolated
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body)) if request[:body]
      if request[:method] == :post
        result = "ok"
        ERPC::HttpResponse.new(
          status: 200,
          body: JSON.generate("jsonrpc" => "2.0", "id" => body.fetch("id"), "result" => result)
        )
      else
        ERPC::HttpResponse.new(
          status: 200,
          body: JSON.generate(
            "plan" => "developer", "max_tokens" => 100, "remaining_tokens" => 80, "next_refill_at" => nil
          )
        )
      end
    end
    erpc = ERPC::Client.new(
      ERPC::ClientConfig.new(
        api_key: "shared-key",
        ethereum_rpc: ERPC::RpcEndpointConfig.new(
          http_url: "https://customer.example/eth?token=direct",
          headers: { "x-direct" => "eth-only" }
        ),
        headers: { "x-global" => "legacy-only" }
      ),
      http_adapter: adapter
    )

    assert_equal "ok", erpc.ethereum.rpc.eth_chain_id.send
    erpc.solana.rpc.get_slot.send
    erpc.account.get_token_balance
    direct, legacy, rest = adapter.requests
    assert_equal "eth-only", direct.fetch(:headers).fetch("x-direct")
    refute direct.fetch(:headers).key?("x-global")
    refute URI.parse(direct.fetch(:url)).query.to_s.include?("api-key")
    assert_equal "legacy-only", legacy.fetch(:headers).fetch("x-global")
    assert_equal "shared-key", URI.decode_www_form(URI.parse(legacy.fetch(:url)).query).to_h.fetch("api-key")
    assert_equal "legacy-only", rest.fetch(:headers).fetch("x-global")
    assert_equal "Bearer shared-key", rest.fetch(:headers).fetch("authorization")
    refute rest.fetch(:headers).key?("x-direct")
  ensure
    erpc&.close
  end

  def test_direct_malformed_json_drops_the_native_parser_cause
    provider_secret = "provider-secret"
    adapter = FakeHttpAdapter.new do |_request|
      ERPC::HttpResponse.new(status: 200, body: "{\"error\":\"#{provider_secret}")
    end
    erpc = ERPC::Client.new(
      ERPC::ClientConfig.new(
        ethereum_rpc: ERPC::RpcEndpointConfig.new(
          http_url: "https://customer.example/rpc?token=#{provider_secret}"
        )
      ),
      http_adapter: adapter
    )

    error = assert_raises(ERPC::InvalidResponseError) { erpc.ethereum.rpc.eth_chain_id.send }
    assert_nil error.cause
    refute_includes error.message, provider_secret
  ensure
    erpc&.close
  end

  def test_direct_redaction_handles_mixed_case_percent_escapes_without_folding_plaintext
    query_secret = "MiXeD/Secret"
    header_secret = "HeaderMiXeD/Secret"
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate(
          "jsonrpc" => "2.0",
          "id" => body.fetch("id"),
          "error" => {
            "code" => -32_000,
            "message" => [
              query_secret,
              "MiXeD%2FSecret",
              "MiXeD%2fSecret",
              "MiXeD%2fSecret",
              header_secret,
              "HeaderMiXeD%2fSecret",
              "mixed/secret"
            ].join(" "),
            "data" => {
              "MiXeD%2FSecret" => "MiXeD/Secret",
              "MiXeD%2fSecret" => "HeaderMiXeD%2fSecret",
              "mixed/secret" => "mixed/secret"
            }
          }
        )
      )
    end
    endpoint = ERPC::RpcEndpointConfig.new(
      http_url: "https://customer.example/rpc?token=MiXeD%2FSecret",
      headers: { "authorization" => "Bearer #{header_secret}" }
    )
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(ethereum_rpc: endpoint), http_adapter: adapter)

    error = assert_raises(ERPC::JsonRpcError) { erpc.ethereum.rpc.eth_chain_id.send }
    assert_equal "mixed/secret", error.data.fetch("mixed/secret")
    refute_includes error.message, query_secret
    refute_includes error.message, "MiXeD%2FSecret"
    refute_includes error.message, "MiXeD%2fSecret"
    refute_includes error.message, "MiXeD%2FsEcReT"
    refute_includes error.message, header_secret
    refute_includes error.message, "HeaderMiXeD%2fSecret"
    assert_includes error.message, "mixed/secret"
    refute error.data.key?("MiXeD%2FSecret")
    refute error.data.key?("MiXeD%2fSecret")
    assert_equal "[REDACTED]", error.data.fetch("[REDACTED]")
  ensure
    erpc&.close
  end

  def test_direct_http_target_does_not_follow_redirects
    source_server = TCPServer.new("127.0.0.1", 0)
    destination_server = TCPServer.new("127.0.0.1", 0)
    source_port = source_server.local_address.ip_port
    destination_port = destination_server.local_address.ip_port
    source_requests = Queue.new
    destination_requests = Queue.new
    source_thread = Thread.new do
      socket = source_server.accept
      request_line = socket.gets("\r\n")
      headers = {}
      while (line = socket.gets("\r\n"))
        break if line == "\r\n"

        name, value = line.split(":", 2)
        headers[name.downcase] = value.to_s.strip
      end
      content_length = headers.fetch("content-length", "0").to_i
      socket.read(content_length) if content_length.positive?
      source_requests << { path: request_line.to_s.split.fetch(1), headers: headers }
      socket.write(
        "HTTP/1.1 307 Temporary Redirect\r\n" \
        "Location: http://127.0.0.1:#{destination_port}/final\r\n" \
        "Content-Length: 0\r\n" \
        "Connection: close\r\n\r\n"
      )
    ensure
      socket&.close
    end
    destination_thread = Thread.new do
      ready = IO.select([destination_server], nil, nil, 0.5)
      if ready
        socket = destination_server.accept
        destination_requests << socket.gets("\r\n").to_s
      else
        destination_requests << nil
      end
    ensure
      socket&.close
    end
    source_thread.report_on_exception = false
    destination_thread.report_on_exception = false
    erpc = ERPC::Client.new(
      ERPC::ClientConfig.new(
        timeout: 1.0,
        ethereum_rpc: ERPC::RpcEndpointConfig.new(
          http_url: "http://127.0.0.1:#{source_port}/redirect?token=direct",
          headers: { "x-direct-scope" => "direct-only" }
        )
      )
    )

    assert_raises(ERPC::HttpError) { erpc.ethereum.rpc.eth_chain_id.send }
    source_request = Timeout.timeout(1.0) { source_requests.pop }
    assert_equal "/redirect?token=direct", source_request.fetch(:path)
    assert_equal "direct-only", source_request.fetch(:headers).fetch("x-direct-scope")
    assert_nil Timeout.timeout(1.0) { destination_requests.pop }
  ensure
    erpc&.close
    [source_thread, destination_thread].each do |thread|
      thread&.join(1)
      thread&.kill if thread&.alive?
    end
    source_server&.close
    destination_server&.close
  end

  def test_config_normalizes_endpoints_and_redacts_credential
    config = ERPC::ClientConfig.new(
      api_key: " secret ",
      endpoint: "https://example.test/rpc/?discard=yes#fragment",
      avalanche_endpoint: "https://ava.example.test/c-chain/?discard=yes#fragment"
    )

    assert_equal "secret", config.api_key
    assert_equal "https://example.test/rpc", config.endpoint
    assert_equal "https://ava.example.test/c-chain", config.avalanche_endpoint
    assert_equal "wss://ava.example.test/c-chain/ava-ws?api-key=socket+key",
                 ERPC::URLs.websocket(config.avalanche_endpoint, "socket key", "/ava-ws")
    refute_includes config.inspect, "secret"
    assert_includes config.inspect, "[REDACTED]"
  end

  def test_printed_configurations_and_clients_show_origins_only
    url = "https://gateway.example/url-secret"
    hosted = ERPC::ClientConfig.new(api_key: "key-secret", headers: { "x-global" => "header-secret" }, endpoint: url,
                                    avalanche_endpoint: url, account_endpoint: url, user_endpoint: url)
    node = ERPC::RpcEndpointConfig.new(http_url: "https://node.example/url-secret",
                                       websocket_url: "wss://node.example/url-secret")
    direct = ERPC::ClientConfig.new(solana_rpc: node, ethereum_rpc: node, avalanche_c_rpc: node)
    cloud = ERPC::CloudClientConfig.new(access_token: "key-secret", endpoint: url.sub("//", "//user:url-secret@"))
    clients = [ERPC::Client.new(hosted), ERPC::Client.new(direct), ERPC::CloudClient.new(cloud)]
    [hosted, direct, cloud, *clients, clients.first.solana.rpc.get_health].each do |value|
      refute_includes value.inspect, "-secret"
      assert_match(%r{"(https|wss)://(gateway|node)\.example/"}, value.inspect)
    end
  ensure
    clients&.each(&:close)
  end

  def test_hosted_calls_do_not_follow_redirects
    server = TCPServer.new("127.0.0.1", 0)
    target = TCPServer.new("127.0.0.1", 0)
    thread = Thread.new do
      loop do
        socket = server.accept
        length = 0
        while (line = socket.gets) && line != "\r\n"
          length = line.split(":").last.to_i if line.downcase.start_with?("content-length:")
        end
        socket.read(length)
        socket.write("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:#{target.addr[1]}/\r\n" \
                     "Content-Length: 0\r\nConnection: close\r\n\r\n")
        socket.close
      end
    end
    url = "http://127.0.0.1:#{server.addr[1]}"
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key", endpoint: url, avalanche_endpoint: url,
                                                   account_endpoint: url, user_endpoint: url))
    cloud = ERPC::CloudClient.new(ERPC::CloudClientConfig.new(access_token: "token", endpoint: url))
    [
      -> { erpc.solana.rpc.get_health.send },
      -> { erpc.ethereum.rpc.eth_chain_id.send },
      -> { erpc.avalanche.rpc.eth_chain_id.send },
      -> { erpc.account.get_token_balance },
      -> { erpc.usage.get_monthly_api_key_usage },
      -> { cloud.catalog.list }
    ].each do |call|
      assert_equal 302, assert_raises(ERPC::HttpError, &call).status
    end
    assert_equal :wait_readable, target.accept_nonblock(exception: false)
  ensure
    erpc&.close
    cloud&.close
    thread&.kill
    server&.close
    target&.close
  end

  def test_a_header_value_the_http_client_refuses_is_not_quoted
    config = { headers: { "x-tenant" => "first\nheader-secret" }, endpoint: "http://127.0.0.1:9" }
    hosted = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key", sui_endpoint: "http://127.0.0.1:9", **config))
    [hosted.solana.rpc.get_slot, hosted.sui.grpc.get_service_info].each do |call|
      error = assert_raises(ERPC::ConfigError) { call.send }
      refute_includes error.full_message(highlight: false), "header-secret"
      assert_nil error.cause
    end
  end

  def test_an_answer_the_http_client_cannot_read_is_not_quoted
    server = TCPServer.new("127.0.0.1", 0)
    thread = Thread.new do
      loop do
        socket = server.accept
        socket.readpartial(65_536)
        socket.write("key-secret\r\n\r\n")
        socket.close
      end
    end
    url = "http://127.0.0.1:#{server.addr[1]}"
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key-secret", endpoint: url, sui_endpoint: url,
                                                   account_endpoint: url,
                                                   ethereum_rpc: ERPC::RpcEndpointConfig.new(http_url: url)))
    cloud = ERPC::CloudClient.new(ERPC::CloudClientConfig.new(access_token: "key-secret", endpoint: url))
    [
      -> { erpc.solana.rpc.get_health.send },
      -> { erpc.ethereum.rpc.eth_chain_id.send },
      -> { erpc.bitcoin.rpc.get_block_count.send },
      -> { erpc.sui.grpc.get_service_info.send },
      -> { erpc.account.get_token_balance },
      -> { cloud.catalog.list }
    ].each do |call|
      error = assert_raises(ERPC::TransportError, &call)
      refute_includes error.full_message(highlight: false), "key-secret"
      assert_nil error.cause
    end
  ensure
    erpc&.close
    cloud&.close
    thread&.kill
    server&.close
  end

  def test_hosted_rpc_errors_redact_global_header_values_and_the_endpoint_path
    adapter = FakeHttpAdapter.new do |request|
      error = { "code" => -32_000, "message" => "bad header-secret", "data" => ["path-secret"] }
      body = { "jsonrpc" => "2.0", "id" => JSON.parse(request.fetch(:body)).fetch("id"), "error" => error }
      ERPC::HttpResponse.new(status: 200, body: JSON.generate(body))
    end
    error = { "code" => -32_000, "message" => "bad header-secret", "data" => ["path-secret"] }
    adapter.stream_chunks = [JSON.generate("jsonrpc" => "2.0", "id" => 1, "result" => nil, "error" => error)]
    url = "https://gateway.example/path-secret"
    erpc = ERPC::Client.new(
      ERPC::ClientConfig.new(api_key: "key", headers: { "x-global" => "header-secret" },
                             endpoint: url, base_endpoint: url, near_endpoint: url),
      http_adapter: adapter
    )
    [
      erpc.solana.rpc.get_health, erpc.base.rpc.eth_chain_id, erpc.near.rpc.status, erpc.bitcoin.rpc.get_block_count
    ].each do |call|
      error = assert_raises(ERPC::JsonRpcError) { call.send }
      assert_equal ["bad [REDACTED]", ["[REDACTED]"]], [error.message, error.data]
    end
  ensure
    erpc&.close
  end

  def test_avalanche_uses_the_c_chain_endpoint
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      assert_equal "eth_chainId", body["method"]
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate("jsonrpc" => "2.0", "id" => body["id"], "result" => "0xa86a")
      )
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "api key"), http_adapter: adapter)

    assert_equal "0xa86a", erpc.avalanche.rpc.eth_chain_id.send
    request_url = URI.parse(adapter.requests.first.fetch(:url))
    assert_equal "ava-rpc.erpc.global", request_url.host
    assert_equal "/ava/ext/bc/C/rpc", request_url.path
    assert_equal "api key", URI.decode_www_form(request_url.query).to_h["api-key"]
    refute_includes erpc.avalanche.rpc.endpoint, "api-key"
  ensure
    erpc&.close
  end

  def test_avalanche_native_and_index_namespaces_preserve_wire_routes
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate("jsonrpc" => "2.0", "id" => body["id"], "result" => body["method"])
      )
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key"), http_adapter: adapter)

    assert_equal "platform.getHeight", erpc.avalanche.p_chain.get_height.send
    assert_equal "index.getContainerByID",
                 erpc.avalanche.index.x_chain_transactions.get_container_by_id(id: "tx-id").send
    assert_equal "/ava", URI.parse(adapter.requests[0].fetch(:url)).path
    assert_equal "/ava/ext/index/X/tx", URI.parse(adapter.requests[1].fetch(:url)).path
    assert_raises(ERPC::BatchPolicyError) do
      erpc.avalanche.x_chain.batch([{ method: "getHeight" }])
    end
  ensure
    erpc&.close
  end

  def test_avalanche_method_catalogs_cover_native_apis
    assert_equal 4, ERPC::AVALANCHE_AVAX_METHODS.length
    assert_equal 11, ERPC::AVALANCHE_X_CHAIN_METHODS.length
    assert_equal 26, ERPC::AVALANCHE_P_CHAIN_METHODS.length
    assert_equal 2, ERPC::AVALANCHE_PROPOSER_VM_METHODS.length
    assert_equal 1, ERPC::AVALANCHE_INFO_METHODS.length
    assert_equal 6, ERPC::AVALANCHE_INDEX_METHODS.length
  end

  def test_request_is_inert_and_uses_exact_wire_method
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      assert_equal "getBalance", body["method"]
      assert_equal ["address", { "commitment" => "finalized" }], body["params"]
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate("jsonrpc" => "2.0", "id" => body["id"], "result" => { "value" => 42 })
      )
    end
    erpc = ERPC::Client.new(
      ERPC::ClientConfig.new(api_key: "api key", endpoint: "https://example.test"),
      http_adapter: adapter
    )

    pending = erpc.solana.rpc.get_balance("address", { "commitment" => "finalized" })
    assert_empty adapter.requests
    assert_equal({ "value" => 42 }, pending.send)
    assert_equal "api key", URI.decode_www_form(URI.parse(adapter.requests.first[:url]).query).to_h["api-key"]
    refute_includes erpc.solana.rpc.endpoint, "api-key"
  ensure
    erpc&.close
  end

  def test_batch_is_intact_and_restores_caller_order
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      assert_instance_of Array, body
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate([
          { "jsonrpc" => "2.0", "id" => body[1]["id"], "result" => 200 },
          { "jsonrpc" => "2.0", "id" => body[0]["id"], "result" => 100 }
        ])
      )
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key"), http_adapter: adapter)

    result = erpc.solana.rpc.batch([
      { method: "getSlot", params: [] },
      { method: "getBlockHeight", params: [] }
    ]).send
    assert_equal [100, 200], result
    assert_equal 1, adapter.requests.length
  ensure
    erpc&.close
  end

  def test_raw_supports_forward_compatible_method_and_decoder
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      assert_equal "futureMethod", body["method"]
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate("jsonrpc" => "2.0", "id" => body["id"], "result" => "ok")
      )
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key"), http_adapter: adapter)

    result = erpc.solana.rpc.raw("futureMethod", {}, decoder: ->(value) { value.upcase }).send
    assert_equal "OK", result
  ensure
    erpc&.close
  end

  def test_batch_policies_are_rejected_before_network_io
    adapter = FakeHttpAdapter.new { raise "network should not be reached" }
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key"), http_adapter: adapter)

    assert_raises(ERPC::BatchPolicyError) do
      erpc.solana.rpc.batch([
        { method: "getSlot", params: [] },
        { method: "getProgramAccounts", params: ["address"] }
      ])
    end
    assert_raises(ERPC::BatchPolicyError) do
      erpc.solana.leaders.batch([{ method: "getLeaderSlots", params: [] }])
    end
    assert_empty adapter.requests
  ensure
    erpc&.close
  end

  def test_batch_limit_is_enforced_without_splitting
    adapter = FakeHttpAdapter.new { raise "network should not be reached" }
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key"), http_adapter: adapter)

    error = assert_raises(ERPC::InvalidResponseError) do
      erpc.ethereum.rpc.batch(Array.new(257) { { method: "eth_chainId" } }).send
    end
    assert_match(/at most 256/, error.message)
    assert_empty adapter.requests
  ensure
    erpc&.close
  end

  def test_rpc_error_redacts_raw_and_encoded_credentials
    credential = "s e/c"
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate(
          "jsonrpc" => "2.0",
          "id" => body["id"],
          "error" => {
            "code" => -32_000,
            "message" => "failed for #{credential} and s+e%2Fc",
            "data" => { "url" => "https://example.test?api-key=s%20e%2Fc" }
          }
        )
      )
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: credential), http_adapter: adapter)

    error = assert_raises(ERPC::JsonRpcError) { erpc.ethereum.rpc.eth_chain_id.send }
    rendered = "#{error.message} #{error.data}"
    refute_includes rendered, credential
    refute_includes rendered, "s+e%2Fc"
    refute_includes rendered, "s%20e%2Fc"
    assert_equal 3, rendered.scan("[REDACTED]").length
  ensure
    erpc&.close
  end

  def test_duplicate_batch_ids_are_invalid
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate([
          { "jsonrpc" => "2.0", "id" => body[0]["id"], "result" => 1 },
          { "jsonrpc" => "2.0", "id" => body[0]["id"], "result" => 2 }
        ])
      )
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key"), http_adapter: adapter)

    error = assert_raises(ERPC::InvalidResponseError) do
      erpc.ethereum.rpc.batch([{ method: "eth_chainId" }, { method: "eth_blockNumber" }]).send
    end
    assert_match(/duplicate/, error.message)
  ensure
    erpc&.close
  end

  def test_state_changing_request_is_not_retried
    attempts = 0
    adapter = FakeHttpAdapter.new do
      attempts += 1
      raise ERPC::TransportError, "Unable to reach ERPC"
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key"), http_adapter: adapter)

    assert_raises(ERPC::TransportError) do
      erpc.solana.rpc.send_transaction("signed-transaction").send
    end
    assert_equal 1, attempts
  ensure
    erpc&.close
  end

  def test_solana_v1_options_are_forwarded_and_zero_or_omitted_options_stay_unchanged
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate("jsonrpc" => "2.0", "id" => body["id"], "result" => body["params"])
      )
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key"), http_adapter: adapter)
    transaction_options = {
      "commitment" => "finalized",
      "encoding" => "jsonParsed",
      "maxSupportedTransactionVersion" => 1
    }
    block_options = {
      "commitment" => "confirmed",
      "encoding" => "jsonParsed",
      "maxSupportedTransactionVersion" => 1,
      "rewards" => true,
      "transactionDetails" => "full"
    }

    assert_equal ["signature-v1", transaction_options],
                 erpc.solana.rpc.get_transaction("signature-v1", transaction_options).send
    assert_equal [1035, block_options], erpc.solana.rpc.get_block(1035, block_options).send
    assert_equal ["signature-v0", { "maxSupportedTransactionVersion" => 0 }],
                 erpc.solana.rpc.get_transaction("signature-v0", { "maxSupportedTransactionVersion" => 0 }).send
    assert_equal [1034, { "maxSupportedTransactionVersion" => 0 }],
                 erpc.solana.rpc.get_block(1034, { "maxSupportedTransactionVersion" => 0 }).send
    assert_equal ["signature-legacy"], erpc.solana.rpc.get_transaction("signature-legacy").send
    assert_equal [1033], erpc.solana.rpc.get_block(1033).send

    assert_equal [
      { "method" => "getTransaction", "params" => ["signature-v1", transaction_options] },
      { "method" => "getBlock", "params" => [1035, block_options] },
      { "method" => "getTransaction", "params" => ["signature-v0", { "maxSupportedTransactionVersion" => 0 }] },
      { "method" => "getBlock", "params" => [1034, { "maxSupportedTransactionVersion" => 0 }] },
      { "method" => "getTransaction", "params" => ["signature-legacy"] },
      { "method" => "getBlock", "params" => [1033] }
    ], adapter.requests.map { |request|
      body = JSON.parse(request.fetch(:body))
      { "method" => body.fetch("method"), "params" => body.fetch("params") }
    }
  ensure
    erpc&.close
  end

  def test_solana_v1_responses_preserve_opaque_fields_and_versioned_config
    transaction_v1 = {
      "slot" => 123_456,
      "blockTime" => 1_700_000_001,
      "meta" => {
        "err" => nil,
        "fee" => 5_000,
        "computeUnitsConsumed" => 80_000,
        "unrelatedMetaField" => { "preserve" => [true, 7] }
      },
      "transaction" => {
        "signatures" => ["synthetic-signature"],
        "message" => {
          "accountKeys" => ["synthetic-account"],
          "instructions" => [],
          "recentBlockhash" => "synthetic-blockhash",
          "transactionConfig" => {
            "computeUnitLimit" => 1_400_000,
            "loadedAccountsDataSizeLimit" => 64_000,
            "heapSize" => nil,
            "priorityFee" => nil,
            "unrelatedConfigField" => "preserve"
          },
          "unrelatedMessageField" => { "keep" => "opaque" }
        },
        "unrelatedTransactionField" => ["preserve", 9]
      },
      "version" => 1,
      "unrelatedTopLevelField" => { "keep" => "opaque" }
    }
    transaction_v1_in_block = JSON.parse(JSON.generate(transaction_v1))
    transaction_v1_in_block.fetch("transaction").fetch("message").fetch("transactionConfig")["priorityFee"] = 5_000
    legacy = {
      "slot" => 123_457,
      "transaction" => {
        "signatures" => [],
        "message" => {
          "accountKeys" => [],
          "instructions" => [],
          "recentBlockhash" => "legacy-blockhash"
        }
      },
      "version" => "legacy",
      "unrelatedField" => "preserve"
    }
    v0 = {
      "slot" => 123_458,
      "transaction" => {
        "signatures" => [],
        "message" => {
          "accountKeys" => [],
          "addressTableLookups" => [],
          "instructions" => [],
          "recentBlockhash" => "v0-blockhash"
        }
      },
      "version" => 0,
      "unrelatedField" => { "preserve" => true }
    }
    block_v1 = {
      "blockhash" => "synthetic-blockhash",
      "blockTime" => 1_700_000_001,
      "blockHeight" => 98_765,
      "parentSlot" => 123_455,
      "previousBlockhash" => "synthetic-previous-blockhash",
      "rewards" => [],
      "signatures" => ["synthetic-signature"],
      "transactions" => [transaction_v1_in_block, legacy, v0],
      "unrelatedTopLevelField" => { "keep" => "opaque" }
    }
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      result = body["method"] == "getTransaction" ? transaction_v1 : block_v1
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate("jsonrpc" => "2.0", "id" => body["id"], "result" => result)
      )
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key"), http_adapter: adapter)

    transaction = erpc.solana.rpc.get_transaction("signature-v1", { "maxSupportedTransactionVersion" => 1 }).send
    block = erpc.solana.rpc.get_block(123_456, { "maxSupportedTransactionVersion" => 1 }).send

    assert_equal transaction_v1, transaction
    assert_equal block_v1, block
    assert_equal({
      "computeUnitLimit" => 1_400_000,
      "loadedAccountsDataSizeLimit" => 64_000,
      "heapSize" => nil,
      "priorityFee" => nil,
      "unrelatedConfigField" => "preserve"
    }, transaction.fetch("transaction").fetch("message").fetch("transactionConfig"))
    assert_equal 5_000,
                 block.fetch("transactions").first.fetch("transaction").fetch("message").fetch("transactionConfig").fetch("priorityFee")
    block.fetch("transactions").values_at(1, 2).each do |entry|
      refute entry.fetch("transaction").fetch("message").key?("transactionConfig")
    end
  ensure
    erpc&.close
  end

  def test_solana_transaction_submission_forwards_one_exact_large_base64_fixture
    # Synthetic opaque fixture: NOT a valid signed transaction and NOT proof of chain acceptance.
    transaction = "A" * 5462 + "=="
    options = { "encoding" => "base64" }
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      result = body["method"] == "sendTransaction" ? "synthetic-signature" : { "value" => ["synthetic"], "err" => nil }
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate("jsonrpc" => "2.0", "id" => body["id"], "result" => result)
      )
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key"), http_adapter: adapter)

    assert_equal transaction, Base64.strict_encode64("\0" * 4096)
    assert_equal 4096, Base64.strict_decode64(transaction).bytesize
    assert_equal "synthetic-signature", erpc.solana.rpc.send_transaction(transaction, options).send
    assert_equal({ "value" => ["synthetic"], "err" => nil }, erpc.solana.rpc.simulate_transaction(transaction, options).send)
    assert_equal 2, adapter.requests.length
    assert_equal [
      { "method" => "sendTransaction", "params" => [transaction, options] },
      { "method" => "simulateTransaction", "params" => [transaction, options] }
    ], adapter.requests.map { |request|
      body = JSON.parse(request.fetch(:body))
      { "method" => body.fetch("method"), "params" => body.fetch("params") }
    }
  ensure
    erpc&.close
  end

  def test_solana_transaction_version_rpc_error_surfaces_once_without_retry_or_fallback
    error_data = {
      "maxSupportedTransactionVersion" => 1,
      "transactionVersion" => 1,
      "detail" => "decoder capability is too old"
    }
    attempts = 0
    adapter = FakeHttpAdapter.new do |request|
      attempts += 1
      body = JSON.parse(request.fetch(:body))
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate(
          "jsonrpc" => "2.0",
          "id" => body["id"],
          "error" => {
            "code" => -32_015,
            "message" => "transaction version is not supported",
            "data" => error_data
          }
        )
      )
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key"), http_adapter: adapter)

    error = assert_raises(ERPC::JsonRpcError) do
      erpc.solana.rpc.get_transaction("unsupported-signature", { "maxSupportedTransactionVersion" => 0 }).send
    end

    assert_equal(-32_015, error.code)
    assert_equal error_data, error.data
    assert_equal 1, attempts
    assert_equal 1, adapter.requests.length
    assert_equal "getTransaction", JSON.parse(adapter.requests.first.fetch(:body)).fetch("method")
  ensure
    erpc&.close
  end

  def test_integrates_generated_bitcoin_base_and_arbitrum_facades
    adapter = FakeHttpAdapter.new do |request|
      body = JSON.parse(request.fetch(:body))
      ERPC::HttpResponse.new(
        status: 200,
        body: JSON.generate("jsonrpc" => "2.0", "id" => body.fetch("id"), "result" => "0x2105")
      )
    end
    adapter.stream_chunks = [
      JSON.generate("jsonrpc" => "2.0", "id" => 1, "result" => 7)
    ]
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "integration-key"), http_adapter: adapter)

    assert_equal "https://edge.erpc.global/", erpc.bitcoin.rpc.endpoint
    assert_equal "https://base.erpc.global/", erpc.base.rpc.endpoint
    assert_equal "https://arbitrum.erpc.global/", erpc.arbitrum.rpc.endpoint
    pending = erpc.bitcoin.rpc.get_block_count
    assert_equal 0, adapter.requests.length
    assert_equal 7, pending.send
    assert_equal "0x2105", erpc.base.rpc.eth_chain_id.send
    assert_equal "0x2105", erpc.arbitrum.rpc.eth_chain_id.send

    bitcoin_request, base_request, arbitrum_request = adapter.requests
    assert_equal "https://edge.erpc.global/bitcoin", bitcoin_request.fetch(:url)
    assert_equal "Bearer integration-key", bitcoin_request.fetch(:headers).fetch("authorization")
    refute bitcoin_request.fetch(:url).include?("api-key")
    assert_equal "https://base.erpc.global/?api-key=integration-key", base_request.fetch(:url)
    assert_equal "https://arbitrum.erpc.global/?api-key=integration-key", arbitrum_request.fetch(:url)
  ensure
    erpc&.close
  end
end
