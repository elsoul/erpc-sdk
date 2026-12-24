//! What the error of a quote says to do next.

use erpc_sdk::{
    ErpcClient, ErpcClientConfig, ExactInputQuoteRequest, SwapFreshness, SwapQuoteErrorCode, pools,
    token_chain_ids, tokens,
};

#[tokio::test]
async fn a_quote_for_the_coin_of_a_chain_names_the_token_to_pass() {
    let client = ErpcClient::new(ErpcClientConfig::new("unused")).unwrap();
    let ethereum = (
        token_chain_ids::ETHEREUM_MAINNET,
        pools::ethereum::UNISWAP_V2_USDC_WETH,
        [tokens::ethereum::ETH, tokens::ethereum::USDC],
    );
    let avalanche = (
        token_chain_ids::AVALANCHE_C_MAINNET,
        pools::avalanche_c::LFJ_LEGACY_WAVAX_USDC,
        [tokens::avalanche_c::USDC, tokens::avalanche_c::AVAX],
    );
    for (chain, pool, [input, output]) in [ethereum, avalanche] {
        let request = ExactInputQuoteRequest {
            chain_id: chain.to_owned(),
            pool_definition_id: pool.to_owned(),
            input_token_deployment_id: input.to_owned(),
            output_token_deployment_id: output.to_owned(),
            amount_in: "1".to_owned(),
            freshness: None,
        };
        let error = client.swap.quote_exact_input(request).await.unwrap_err();
        let code = SwapQuoteErrorCode::UnsupportedTokenStandard;
        assert_eq!(error.code(), Some(code));
        assert_eq!(
            error.to_string(),
            "Swap token standard is unsupported; pass WETH for ETH, and WAVAX for AVAX"
        );
    }
}

/// The catalog has no pool of such a chain, so a caller has no identifier of a pool to pass.
#[tokio::test]
async fn a_quote_on_another_chain_names_the_chains_that_have_quotes() {
    let client = ErpcClient::new(ErpcClientConfig::new("unused")).unwrap();
    let request = ExactInputQuoteRequest {
        chain_id: token_chain_ids::BASE_MAINNET.to_owned(),
        pool_definition_id: String::new(),
        input_token_deployment_id: " ".to_owned(),
        output_token_deployment_id: "not an identifier".to_owned(),
        amount_in: "0.5".to_owned(),
        freshness: Some(SwapFreshness {
            max_block_lag: Some(u64::MAX),
            ..SwapFreshness::default()
        }),
    };
    let error = client.swap.quote_exact_input(&request).await.unwrap_err();
    assert_eq!(error.code(), Some(SwapQuoteErrorCode::UnsupportedChain));
    assert_eq!(
        error.to_string(),
        "Swap chain is unsupported; quotes work on Ethereum and Avalanche C-Chain"
    );

    for no_chain in ["", " eip155:1"] {
        let chain_id = no_chain.to_owned();
        let request = ExactInputQuoteRequest {
            chain_id,
            ..request.clone()
        };
        let error = client.swap.quote_exact_input(request).await.unwrap_err();
        assert_eq!(error.code(), Some(SwapQuoteErrorCode::InvalidArgument));
    }
}
