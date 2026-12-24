# frozen_string_literal: true

require_relative "bridge_changes"
require "base64"

# Every check of a hosted quote, build and status.
class BridgeChecksTest < Minitest::Test
  include BridgeChanges

  CASES = JSON.parse(File.read(File.join(FIXTURES, "mayan-swift-v2-cases.json"))).fetch("cases").to_h { |entry| [entry.fetch("caseId"), entry] }.freeze
  QUOTE_ADDRESSES = {
    "quote-eth-sol-synthetic" => { "fromToken.contract" => [:upper], "fromToken.realOriginContractAddress" => [:upper], "swiftInputContract" => [:upper], "swiftMayanContract" => [:upper], "evmSwapRouterAddress" => [:upper] },
    "quote-sol-eth-synthetic" => { "toToken.contract" => [:upper], "toToken.realOriginContractAddress" => [:upper], "evmSwapRouterAddress" => [:missing] },
    "quote-usdc-sol-eth-synthetic" => { "toToken.contract" => [:upper], "toToken.realOriginContractAddress" => [:upper], "evmSwapRouterAddress" => [:missing] }
  }.freeze
  QUOTE_OBJECTS = { "root" => [:more], "fromToken" => [:more], "toToken" => [:more] }.freeze

  def test_a_quote_of_the_provider
    amounts = { "expectedAmountOutBaseUnits" => [:next], "minAmountOutBaseUnits" => [:next], "minReceivedBaseUnits" => [:one], "deadline64" => [:next], "minMiddleAmount" => [:next], "quoteId" => [:other], "signature" => [:other] }
    QUOTE_ADDRESSES.each do |id, addresses|
      passing = amounts.merge(QUOTE_OBJECTS, addresses).transform_keys { |key| "quotes.0.#{key}".delete_suffix(".root") }
      passing["quotes.0.evmSwapRouterAddress"] = %i[other upper] if id == "quote-eth-sol-synthetic"
      assert_refuses_changes(
        answer(id), "BRIDGE_PROVIDER_INVALID_RESPONSE", unread: %w[quotes.0.swiftAuctionMode quotes.0.unknownSignedField], passing: passing.merge("root" => [:more], "quotes" => [:more]),
        codes: { "BRIDGE_QUOTE_UNAVAILABLE" => %w[quotes.0 quotes.0.type quotes.0.gasless quotes.0.swiftVersion], "BRIDGE_QUOTE_EXPIRED" => ["quotes.0.deadline64 one"] }
      ) { |changed| client(id, changed).quote_exact_input(CASES.fetch(id).fetch("request")) }
    end
  end

  def test_a_quote_request
    id = "quote-eth-sol-synthetic"
    names = %w[sourceChainId destinationChainId sourceTokenDeploymentId destinationTokenDeploymentId]
    assert_refuses_changes(
      CASES.fetch(id).fetch("request"), "BRIDGE_INVALID_ARGUMENT",
      codes: { "BRIDGE_UNSUPPORTED_ROUTE" => names.product(%w[space other case]).map { |change| change.join(" ") }, "BRIDGE_PROVIDER_INVALID_RESPONSE" => ["amountIn next", "amountIn one", "slippageBps next"] }
    ) { |request| client(id, answer(id)).quote_exact_input(request) }
    { 500 => "BRIDGE_PROVIDER_INVALID_RESPONSE", 501 => "BRIDGE_INVALID_ARGUMENT" }.each do |slippage, code|
      assert_code(code) { client(id, answer(id)).quote_exact_input(CASES.fetch(id).fetch("request").merge("slippageBps" => slippage)) }
    end
  end

  def test_a_status_and_its_request
    texts = { "root" => [:more], "clientStatus" => %i[space other case], "status" => %i[null empty space other case missing] }
    { "status-eth-completed-synthetic" => :other, "status-sol-refunded-synthetic" => :next }.each do |id, other_hash|
      request = CASES.fetch(id).fetch("request")
      assert_refuses_changes(answer(id), "BRIDGE_PROVIDER_INVALID_RESPONSE", passing: texts) { |changed| client(id, changed).get_status(request) }
      assert_refuses_changes(
        request, "BRIDGE_INVALID_ARGUMENT", passing: { "sourceTransactionHash" => [other_hash] }, codes: { "BRIDGE_UNSUPPORTED_ROUTE" => ["sourceChainId space", "sourceChainId other", "sourceChainId case"] }
      ) { |changed| client(id, answer(id)).get_status(changed) }
    end
  end

  def test_a_build_request
    refused = ["root", "quote null", "quote text", "quote list", "quote missing"]
    swapper = %w[null number empty space short missing].map { |change| "swapperAddress #{change}" }
    from_solana = [{ "destinationAddress" => [:other] }, { "BRIDGE_INVALID_ARGUMENT" => refused + swapper + ["destinationAddress"], "BRIDGE_BUILD_INVALID" => ["swapperAddress other"] }]
    {
      "build-eth-sol-synthetic" => [{ "swapperAddress" => [:other], "destinationAddress" => [:other] }, { "BRIDGE_INVALID_ARGUMENT" => refused + %w[swapperAddress destinationAddress] }],
      "build-sol-eth-synthetic" => from_solana, "build-usdc-sol-eth-synthetic" => from_solana
    }.each do |id, (passing, codes)|
      build = ->(request) { client(id, answer(id), allow_unauthenticated_build: true).build_unsigned(request) }
      request = build_request(id)
      assert_refuses_changes(request, "BRIDGE_QUOTE_MISMATCH", passing: passing, codes: codes, &build)
      assert_code("BRIDGE_QUOTE_MISMATCH") { build.call(request.merge("swapperAddress" => request.fetch("destinationAddress"))) }

      quote = request.fetch("quote")
      assert_refuses_changes(
        JSON.parse(quote.fetch("rawSignedQuoteJson")), "BRIDGE_QUOTE_MISMATCH", unread: %w[swiftAuctionMode unknownSignedField],
        passing: QUOTE_OBJECTS.merge(QUOTE_ADDRESSES.fetch(CASES.fetch(id).fetch("quoteCaseId"))), codes: { "BRIDGE_QUOTE_EXPIRED" => ["deadline64 one"] }
      ) { |signed| build.call(request.merge("quote" => quote.merge("rawSignedQuoteJson" => JSON.generate(signed)))) }
    end
  end

  def test_an_unsigned_transaction_of_the_provider
    evm = { "root" => [:more], "transaction" => [:more], "transaction.transaction" => [:more], "transaction.transaction.to" => [:upper], "transaction.transaction.value" => [:integer], "transaction.transaction.data" => %i[other long] }
    solana = { "root" => [:more], "transaction" => [:more], "transaction.gasless" => [:missing], "transaction.signers" => %i[null missing], "transaction.swapMessageV0Params" => [:missing] }
    { "build-eth-sol-synthetic" => evm, "build-usdc-eth-sol-synthetic" => evm, "build-sol-eth-synthetic" => solana }.each do |id, passing|
      request = build_request(id)
      assert_refuses_changes(
        answer(id), "BRIDGE_BUILD_INVALID", passing: passing, codes: { "BRIDGE_PROVIDER_INVALID_RESPONSE" => ["transaction missing"] }
      ) { |changed| client(id, changed, allow_unauthenticated_build: true).build_unsigned(request) }
    end
  end

  def test_the_bytes_of_a_solana_transaction
    id = "build-sol-eth-synthetic"
    request = build_request(id)
    payer = ERPC::MayanSwiftV2BridgeLocal.base58_decode(request.fetch("swapperAddress"))
    key = "\x07" * 32
    parts = { signatures: "\x01", signature: "\0" * 64, version: "\x80", header: "\x01\0\x01", key_count: "\x02", payer: payer, key: key, blockhash: key, instructions: "\0", lookups: "\0" }
    bytes = ->(changed) { parts.merge(changed).values.map(&:b).join }
    build = lambda do |transaction|
      changed = with(answer(id), %w[transaction transaction], transaction)
      client(id, changed, allow_unauthenticated_build: true).build_unsigned(request).fetch("transaction").fetch("transactionBase64")
    end
    lookup = "\x01#{key}\x01\0\x01\x05" # one writable and one more account, so the next index is 4

    [
      {}, { header: "\x01\0\0" }, { instructions: "\x01\x01\x02\0\x01\x02ab" }, { instructions: "\x01\x01\0\x80\x01#{"x" * 128}" }, { instructions: "\x40#{"\x01\0\0" * 64}" },
      { instructions: "\x01\x01\x01\x03\0", lookups: lookup }, { lookups: "\x04#{"#{key}\x40#{"\0" * 64}\0" * 4}" }
    ].each do |changed|
      encoded = Base64.strict_encode64(bytes.call(changed))
      assert_equal encoded, build.call(encoded), changed.inspect
    end
    [
      { signatures: "\0" }, { signatures: "\x02" }, { signature: "\x01#{"\0" * 63}" }, { version: "\x81" }, { version: "\0" },
      { header: "\x02\0\0" }, { header: "\x01\x01\0" }, { header: "\x01\0\x02" }, { payer: key }, { key_count: "\0", payer: "", key: "", header: "\x01\0\0" },
      { instructions: "\x01\x02\0\0" }, { instructions: "\x01\x01\x01\x02\0" }, { instructions: "\x01\x01\x01\x04\0", lookups: lookup }, { instructions: "\x41#{"\x01\0\0" * 65}" },
      { instructions: "\x02#{"\x01\0\xd8\x04#{"x" * 600}" * 2}" }, { lookups: "" }, { lookups: "\0\0" }, { lookups: "\x80\0" }, { lookups: "\x80\x80\x80\x80\x01" }, { lookups: "\x05#{"#{key}\x40#{"\0" * 64}\0" * 5}" }
    ].each { |changed| assert_code("BRIDGE_BUILD_INVALID", changed.inspect) { build.call(Base64.strict_encode64(bytes.call(changed))) } }
    ["", "AQ", "AQ=", "A Q=", Base64.encode64(bytes.call({}))].each { |text| assert_code("BRIDGE_BUILD_INVALID", text) { build.call(text) } }
  end

  def test_the_limits_of_an_answer
    id = "quote-eth-sol-synthetic"
    quote = answer(id).fetch("quotes").first
    ask = ->(quotes) { client(id, answer(id).merge("quotes" => quotes)).quote_exact_input(CASES.fetch(id).fetch("request")).length }
    assert_equal 16, ask.call([quote] * 16)
    assert_code("BRIDGE_PROVIDER_INVALID_RESPONSE") { ask.call([quote] * 17) }
    assert_code("BRIDGE_PROVIDER_INVALID_RESPONSE") { ask.call([quote.merge("unknownSignedField" => "x" * (256 * 1024))]) }

    id = "status-eth-completed-synthetic"
    status = ->(changed) { client(id, answer(id).merge(changed)).get_status(CASES.fetch(id).fetch("request")).fetch("state") }
    assert_equal "unknown", status.call("clientStatus" => "x" * 128, "status" => "x" * 1024)
    [{ "clientStatus" => "x" * 129 }, { "status" => "x" * 1025 }].each { |changed| assert_code("BRIDGE_PROVIDER_INVALID_RESPONSE") { status.call(changed) } }

    id = "quote-sol-eth-synthetic"
    assert_code("BRIDGE_PROVIDER_INVALID_RESPONSE") { client(id, with(answer(id), %w[quotes 0 evmSwapRouterAddress], EVM_ADDRESS)).quote_exact_input(CASES.fetch(id).fetch("request")) }
  end

  def test_an_adapter_that_gives_no_response
    id = "quote-eth-sol-synthetic"
    body = CASES.fetch(id).fetch("providerBody")
    ask = lambda do |response|
      asking = ERPC::MayanSwiftV2BridgeClient.new(http_adapter: FakeHttpAdapter.new { response })
      asking.instance_variable_set(:@clock, -> { CASES.fetch(id).fetch("nowSeconds") })
      asking.quote_exact_input(CASES.fetch(id).fetch("request"))
    end
    assert_equal ask.call({ status: 200, body: body }), ask.call({ "status" => 201, "body" => body })
    {
      nil => "TRANSPORT", { body: body } => "TRANSPORT", { status: "200", body: body } => "TRANSPORT", { status: 204, body: body } => "HTTP", { status: 200 } => "INVALID_RESPONSE",
      { status: 200, body: [body] } => "INVALID_RESPONSE", { status: 200, body: body.sub("keep-me", "\xff") } => "INVALID_RESPONSE", { status: 200, body: body + " " * (1024 * 1024) } => "INVALID_RESPONSE"
    }.each { |response, code| assert_code("BRIDGE_PROVIDER_#{code}", response.inspect[0, 80]) { ask.call(response) } }
  end

  def test_the_settings
    endpoints = {
      true => %w[https://bridge.example HTTPS://bridge.example:8443/v3/ http://localhost:8080 http://127.0.0.1 http://[::1]:9000/],
      false => [nil, "", "bridge.example", "ftp://bridge.example", "http://bridge.example", "https://", "https:///v3", " https://bridge.example", "https://bridge.example/\u007f", "https://bridge.example/a b",
                "https://bridge.example?a=1", "https://bridge.example#a", "https://@bridge.example", "https://name:word@bridge.example", "https://bridge.example:70000"]
    }
    {
      builder_endpoint: endpoints, explorer_endpoint: endpoints,
      builder_api_key: { true => [nil, "", "key"], false => [7, "k\u00e9y", "key\n", "key\u007f"] },
      allow_unauthenticated_build: { true => [true, false], false => [nil, "true", 1] },
      minimum_quote_validity_seconds: { true => [0, 300], false => [nil, "60", 60.0, -1, 301] },
      timeout: { true => [0.5, 30], false => [nil, "30", 0, -1, Float::NAN, Float::INFINITY] },
      http_adapter: { true => [nil, FakeHttpAdapter.new], false => [Object.new] },
      local_build: { true => [nil, {}, { ethereum_rpc: nil }, { "solanaRpc" => nil }], false => ["text", [], { 7 => nil }, { "ethereumRPC" => nil }, { "ethereumRpc" => nil, ethereum_rpc: nil }] }
    }.each do |name, values|
      values.fetch(true).each { |value| assert_instance_of ERPC::MayanSwiftV2BridgeClient, ERPC::MayanSwiftV2BridgeClient.new({ name => value }) }
      values.fetch(false).each { |value| assert_code("BRIDGE_INVALID_ARGUMENT", "#{name} #{value.inspect}") { ERPC::MayanSwiftV2BridgeClient.new({ name => value }) } }
    end
    [7, { 7 => nil }, { "timeout" => 1, timeout: 1 }, { other: 1 }].each { |settings| assert_code("BRIDGE_INVALID_ARGUMENT", settings.inspect) { ERPC::MayanSwiftV2BridgeClient.new(settings) } }
    assert_code("BRIDGE_INVALID_ARGUMENT") { ERPC::MayanSwiftV2BridgeClient.new({}, timeout: 1) }
    assert_code("BRIDGE_INVALID_ARGUMENT") { ERPC::MayanSwiftV2BridgeClient.new({ http_adapter: FakeHttpAdapter.new }, http_adapter: FakeHttpAdapter.new) }
  end

  private

  def answer(id)
    JSON.parse(CASES.fetch(id).fetch("providerBody"))
  end

  # A client that gets the answer to every request, at the time of the shared case.
  def client(id, answer, **config)
    adapter = FakeHttpAdapter.new { ERPC::HttpResponse.new(status: 200, body: JSON.generate(answer)) }
    client = ERPC::MayanSwiftV2BridgeClient.new(**config, http_adapter: adapter)
    client.instance_variable_set(:@clock, -> { CASES.fetch(id).fetch("nowSeconds") })
    client
  end

  def build_request(id)
    quote_id = CASES.fetch(id).fetch("quoteCaseId")
    quote = client(id, answer(quote_id)).quote_exact_input(CASES.fetch(quote_id).fetch("request")).first
    addresses = ["0x#{"2" * 40}", "So11111111111111111111111111111111111111112"]
    addresses.reverse! unless quote.fetch("sourceChainId") == "eip155:1"
    { "quote" => quote, "swapperAddress" => addresses.first, "destinationAddress" => addresses.last }
  end
end
