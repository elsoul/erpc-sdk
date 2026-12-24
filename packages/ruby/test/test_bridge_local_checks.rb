# frozen_string_literal: true

require_relative "bridge_changes"

# Every check of an order that is built locally: the order, its signed quote, the source
# swap, the plan and the answers of the source chain.
class BridgeLocalChecksTest < Minitest::Test
  include BridgeLocalCases

  def test_an_order
    {
      "prepare-eurc-ethereum-to-solana" => { "swapperAddress" => %i[other upper], "destinationAddress" => %i[other short] },
      "prepare-usdc-solana-to-ethereum" => { "swapperAddress" => %i[other short], "destinationAddress" => %i[other upper] }
    }.each do |id, addresses|
      assert_refuses_changes(
        order(id), "BRIDGE_LOCAL_PLAN_INVALID", passing: addresses.merge("orderNonce" => [:other], "quote.rawSignedQuoteJson" => [:space])
      ) { |changed| client(id).prepare_source_swap(changed) }
    end
  end

  def test_the_signed_quote_of_an_order
    unread = %w[
      meta maxUserGasDrop sendTransactionCost rentCost swiftVerifiedInputAddress effectiveAmountIn expectedAmountOut price priceImpact minReceived route relayer
      swapRelayerFee swapRelayerFee64 redeemRelayerFee redeemRelayerFee64 solanaRelayerFee solanaRelayerFee64 refundRelayerFee clientRelayerFeeSuccess clientRelayerFeeRefund
      toTokenPrice mintDecimals eta etaSeconds clientEta bridgeFee priceStat protocolFeeUsd referrerFeeUsd sourceSwapExpense
    ] + %w[fromToken toToken].product(%w[hasAuction symbol verified logoURI coingeckoId pythUsdPriceId supportsPermit peggedAsset]).map { |place| place.join(".") }
    passing = {
      "root" => [:more], "swiftWrapAndLock" => [:missing], "refundRelayerFee64" => %i[next zero one], "cancelRelayerFee64" => %i[next zero one], "submitRelayerFee64" => %i[next one],
      "fromToken" => [:more], "toToken" => [:more], "gasDrop" => [:text], "referrerBps" => [:text], "protocolBps" => [:text], "suggestedPriorityFee" => %i[next missing]
    }
    {
      "prepare-eurc-ethereum-to-solana" => { "swiftMayanContract" => [:upper], "swiftInputContract" => [:upper], "evmSwapRouterAddress" => [:upper], "evmSwapRouterCalldata" => %i[null other long short missing], "fromToken.contract" => [:upper], "fromToken.realOriginContractAddress" => [:upper] },
      "prepare-usdc-solana-to-ethereum" => { "toToken.contract" => [:upper], "toToken.realOriginContractAddress" => [:upper] }
    }.each do |id, addresses|
      quote = order(id).fetch("quote")
      assert_refuses_changes(
        JSON.parse(quote.fetch("rawSignedQuoteJson")), "BRIDGE_LOCAL_PLAN_INVALID", unread: unread, passing: passing.merge(addresses), codes: { "BRIDGE_QUOTE_EXPIRED" => ["deadline64 one"] }
      ) { |signed| client(id).prepare_source_swap(order(id).merge("quote" => quote.merge("rawSignedQuoteJson" => JSON.generate(signed)))) }
    end
  end

  # The provider may sign these too, but the order that is built here cannot do what they ask for.
  def test_a_signed_quote_that_asks_for_more_than_an_order
    extras = %w[customPayload referrer referrerAddress swiftRefundAddress permit approval approvalBatch separateSwapTx jito extraInstructions]
    {
      "prepare-eurc-ethereum-to-solana" => [
        [{}, { "minAmountOut" => 99.0868064 }, { "evmSwapRouterCalldata" => "0x#{"00" * 16_384}" }] + extras.product([nil, false, ""]).map { |extra| [extra].to_h },
        extras.product([true, "text", 0]).map { |extra| [extra].to_h } + [
          { "memoHex" => nil }, { "swiftAuctionMode" => 1 }, { "swiftAuctionMode" => 3 }, { "evmSwapRouterCalldata" => "0x#{"00" * 16_385}" },
          { "minMiddleAmount" => 114.99999999 }, { "minAmountOut" => 99.086807 }, { "minAmountOut" => 99.08680699 }
        ]
      ],
      "prepare-usdc-ethereum-to-solana" => [
        [{}], [{ "swiftAuctionMode" => 2 }, { "minMiddleAmount" => 100.5 }, { "expectedAmountOutBaseUnits" => "99622415" }, { "minReceivedBaseUnits" => "99622413" }]
      ]
    }.each do |id, (passing, refused)|
      prepare = ->(changes) { client(id).prepare_source_swap(order_with(id, changes)) }
      passing.each { |changes| assert_equal id.include?("eurc") ? "evm-router" : "none", prepare.call(changes).fetch("sourceSwap").fetch("kind") }
      refused.each { |changes| assert_code("BRIDGE_LOCAL_PLAN_INVALID", changes.inspect[0, 80]) { prepare.call(changes) } }
    end
  end

  def test_a_source_swap_on_ethereum
    id = "prepare-eurc-ethereum-to-solana"
    assert_refuses_changes(
      answers(id).fetch(:swap), "BRIDGE_LOCAL_PLAN_INVALID",
      passing: { "swapRouterAddress" => [:upper], "swapRouterCalldata" => %i[other long short] }, codes: { "BRIDGE_PROVIDER_INVALID_RESPONSE" => ["root null", "root text", "root list"] }
    ) { |answer| client(id, swap: answer).prepare_source_swap(order(id)) }
  end

  def test_a_source_swap_on_solana
    id = "prepare-eurc-solana-to-ethereum"
    unread = %w[
      prioritizationType simulationSlot dynamicSlippageReport addressesByLookupTableAddress blockhashWithMetadata timeTaken createAtaTimeTaken
      quoteResponse.inAmount quoteResponse.outAmount quoteResponse.otherAmountThreshold quoteResponse.priceImpactPct quoteResponse.quoteService
      quoteResponse.raw.inAmount quoteResponse.raw.outAmount quoteResponse.raw.otherAmountThreshold quoteResponse.raw.swapMode quoteResponse.raw.slippageBps
      quoteResponse.raw.platformFee quoteResponse.raw.priceImpactPct quoteResponse.raw.contextSlot quoteResponse.raw.timeTaken quoteResponse.raw.swapUsdValue
      quoteResponse.raw.mostReliableAmmsQuoteReport quoteResponse.raw.longtailMarketQuoteReport quoteResponse.raw.useIncurredSlippageForQuoting
      quoteResponse.raw.useRewards quoteResponse.raw.otherRoutePlans quoteResponse.raw.loadedLongtailToken quoteResponse.raw.instructionVersion
      quoteResponse.raw.routePlan.0.percent quoteResponse.raw.routePlan.0.bps quoteResponse.raw.routePlan.0.swapInfo.updateContextSlot
    ]
    passing = {
      "root" => [:more], "tokenLedgerInstruction" => [:missing], "cleanupInstruction" => [:missing], "simulationError" => [:missing], "computeBudgetInstructions.0" => [:missing],
      "addressLookupTableAddresses" => [:more], "addressLookupTableAddresses.0" => %i[other short missing], "prioritizationFeeLamports" => %i[next missing], "computeUnitLimit" => [:missing],
      "quoteResponse" => [:more], "quoteResponse.raw" => [:more], "quoteResponse.raw.routePlan.0" => [:more], "quoteResponse.raw.routePlan.0.swapInfo" => [:more], "quoteResponse.raw.routePlan.0.swapInfo.outAmount" => [:next]
    }
    assert_refuses_changes(
      answers(id).fetch(:swap), "BRIDGE_LOCAL_PLAN_INVALID", unread: unread, passing: passing, codes: { "BRIDGE_PROVIDER_INVALID_RESPONSE" => ["root"] }
    ) { |answer| client(id, swap: answer).prepare_source_swap(order(id)) }
  end

  def test_a_plan
    %w[build-eurc-ethereum-to-solana build-eurc-solana-to-ethereum build-usdc-solana-to-ethereum].each do |id|
      assert_refuses_changes(plan(id), "BRIDGE_LOCAL_BUILD_INVALID") { |changed| client(id).build_local_unsigned(order(id).merge("sourceSwapPlan" => changed)) }
    end
  end

  def test_the_answers_of_the_source_chain
    {
      ["build-eurc-ethereum-to-solana", "eth_chainId"] => [[], {}],
      ["build-eurc-ethereum-to-solana", "eth_getCode"] => [[], { "result" => %i[other long short] }],
      ["build-usdc-solana-to-ethereum", "getGenesisHash"] => [[], {}],
      ["build-usdc-solana-to-ethereum", "getLatestBlockhash"] => [
        ["result.context.apiVersion"], { "result" => [:more], "result.context" => [:more], "result.value" => [:more], "result.value.blockhash" => %i[other short], "result.value.lastValidBlockHeight" => [:next] }
      ],
      ["build-usdc-solana-to-ethereum", "getMultipleAccounts"] => [
        %w[result.context.apiVersion result.value.0.lamports result.value.0.rentEpoch result.value.0.space], { "result" => [:more], "result.context" => [:more], "result.context.slot" => [:next], "result.value.0" => [:more] }
      ]
    }.each do |(id, method), (unread, passing)|
      request = order(id).merge("sourceSwapPlan" => plan(id))
      assert_refuses_changes(
        answers(id).fetch(method), "BRIDGE_SOURCE_RPC_INVALID_RESPONSE", unread: unread, passing: passing.merge("root" => [:more])
      ) { |answer| client(id, method => answer).build_local_unsigned(request) }
    end
  end

  def test_the_settings
    id = "build-usdc-ethereum-to-solana"
    request = order(id).merge("sourceSwapPlan" => plan(id))
    url = "https://node.example"
    [{ "httpUrl" => url }, { http_url: url, headers: { "x-node" => "1" } }, ERPC::RpcEndpointConfig.new(http_url: url)].each do |node|
      assert_equal "eip155:1", client(id, {}, "localBuild" => { "ethereumRpc" => node }).build_local_unsigned(request).fetch("sourceChainId")
    end
    ["text", { 7 => url }, { "httpUrl" => url, "more" => 1 }, {}, { "httpUrl" => 7 }, { "httpUrl" => "node.example" }, { "httpUrl" => url, "headers" => "text" }].each do |node|
      assert_code("BRIDGE_SOURCE_RPC_INVALID_RESPONSE", node.inspect) { client(id, {}, "localBuild" => { "ethereumRpc" => node }).build_local_unsigned(request) }
    end
    assert_code("BRIDGE_LOCAL_RPC_REQUIRED") { client(id, {}, "localBuild" => { "ethereumRpc" => nil }).build_local_unsigned(request) }

    id = "prepare-eurc-ethereum-to-solana"
    prepare = ->(endpoint) { client(id, {}, "localBuild" => { "sourceSwapEndpoint" => endpoint }).prepare_source_swap(order(id)).fetch("sourceSwap").fetch("kind") }
    ["https://swap.example/v1/", "http://localhost:9", nil].each { |endpoint| assert_equal "evm-router", prepare.call(endpoint) }
    [7, "", " https://swap.example", "swap.example", "http://swap.example", "https://name:word@swap.example", "https://swap.example?a=1", "https://swap.example#a", "https:///v1"].each do |endpoint|
      assert_code("BRIDGE_LOCAL_PLAN_INVALID", endpoint.inspect) { prepare.call(endpoint) }
    end
  end

  private

  # The order with the quote that a client gets when the provider signs other values.
  def order_with(id, changes)
    quote = order(id).fetch("quote")
    signed = JSON.parse(quote.fetch("rawSignedQuoteJson")).merge(changes)
    request = quote.slice("sourceChainId", "destinationChainId", "sourceTokenDeploymentId", "destinationTokenDeploymentId", "amountIn", "slippageBps")
    order(id).merge("quote" => client(id, quote: { "success" => true, "quotes" => [signed] }).quote_exact_input(request).first)
  end
end
