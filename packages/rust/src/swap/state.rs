//! Reads the pool state at one block and checks that it is fresh.

use std::time::{SystemTime, UNIX_EPOCH};

use num_bigint::BigUint;
use serde_json::json;

use super::{
    abi::{
        FACTORY_GET_PAIR_SELECTOR, PAIR_FACTORY_SELECTOR, PAIR_GET_RESERVES_SELECTOR,
        PAIR_TOKEN0_SELECTOR, PAIR_TOKEN1_SELECTOR, abi_call, encode_address_argument,
        parse_address_word, parse_block_header, parse_hex_bytes, parse_hex_quantity,
        parse_reserves, rpc_request, rpc_selector,
    },
    client::SwapClient,
    errors::{SwapQuoteError, SwapQuoteErrorCode, SwapResult, domain_error},
    request::chain_id,
    types::{BlockHeader, EvmState, NormalizedFreshness, NormalizedRequest},
};
use crate::{HttpJsonRpcTransport, RequestOptions, token_catalog::get_token_deployment};

#[allow(clippy::too_many_lines)]
pub(super) async fn read_evm_state(
    transport: &HttpJsonRpcTransport,
    normalized: &NormalizedRequest,
    options: &RequestOptions,
    client: &SwapClient,
) -> SwapResult<EvmState> {
    let chain_value = rpc_request(transport, "eth_chainId", json!([]), options).await?;
    let network_chain_id = parse_hex_quantity(&chain_value, SwapQuoteErrorCode::ChainMismatch)?;
    let expected_chain = if normalized.pool.chain_id == chain_id("ethereum") {
        1_u32
    } else {
        43_114_u32
    };
    if network_chain_id != BigUint::from(expected_chain) {
        return domain_error(SwapQuoteErrorCode::ChainMismatch);
    }

    let initial_value = rpc_request(
        transport,
        "eth_getBlockByNumber",
        json!(["latest", false]),
        options,
    )
    .await?;
    let initial = parse_block_header(&initial_value)?;
    let selector = rpc_selector(&initial.hash);

    // Keep these seven responses opaque until both final headers and freshness
    // checks pass. This gives stale/reorg errors precedence over malformed ABI.
    let factory_code_raw = rpc_request(
        transport,
        "eth_getCode",
        json!([normalized.dex.program_address, selector.clone()]),
        options,
    )
    .await?;
    let pool_code_raw = rpc_request(
        transport,
        "eth_getCode",
        json!([normalized.pool.address, selector.clone()]),
        options,
    )
    .await?;
    let Some(token0) = get_token_deployment(normalized.pool.token0_deployment_id) else {
        return domain_error(SwapQuoteErrorCode::InvalidPoolState);
    };
    let Some(token1) = get_token_deployment(normalized.pool.token1_deployment_id) else {
        return domain_error(SwapQuoteErrorCode::InvalidPoolState);
    };
    let (Some(token0_address), Some(token1_address)) = (token0.address, token1.address) else {
        return domain_error(SwapQuoteErrorCode::InvalidPoolState);
    };
    let pair_data = format!(
        "{}{}{}",
        FACTORY_GET_PAIR_SELECTOR,
        encode_address_argument(token0_address)?,
        encode_address_argument(token1_address)?,
    );
    let factory_pair_raw = rpc_request(
        transport,
        "eth_call",
        json!([
            abi_call(normalized.dex.program_address, &pair_data),
            selector.clone()
        ]),
        options,
    )
    .await?;
    let pair_factory_raw = rpc_request(
        transport,
        "eth_call",
        json!([
            abi_call(normalized.pool.address, PAIR_FACTORY_SELECTOR),
            selector.clone()
        ]),
        options,
    )
    .await?;
    let pair_token0_raw = rpc_request(
        transport,
        "eth_call",
        json!([
            abi_call(normalized.pool.address, PAIR_TOKEN0_SELECTOR),
            selector.clone()
        ]),
        options,
    )
    .await?;
    let pair_token1_raw = rpc_request(
        transport,
        "eth_call",
        json!([
            abi_call(normalized.pool.address, PAIR_TOKEN1_SELECTOR),
            selector.clone()
        ]),
        options,
    )
    .await?;
    let reserves_raw = rpc_request(
        transport,
        "eth_call",
        json!([
            abi_call(normalized.pool.address, PAIR_GET_RESERVES_SELECTOR),
            selector
        ]),
        options,
    )
    .await?;

    let latest_after_reads_value = rpc_request(
        transport,
        "eth_getBlockByNumber",
        json!(["latest", false]),
        options,
    )
    .await?;
    let latest_after_reads = parse_block_header(&latest_after_reads_value)?;
    let block_number = format!("0x{}", initial.number.to_str_radix(16));
    let reread_value = rpc_request(
        transport,
        "eth_getBlockByNumber",
        json!([block_number, false]),
        options,
    )
    .await?;
    let reread = parse_block_header(&reread_value)?;
    if reread.number != initial.number
        || reread.hash != initial.hash
        || reread.timestamp != initial.timestamp
    {
        return domain_error(SwapQuoteErrorCode::StateStale);
    }

    // Freshness and reorg checks run while all seven state responses are still
    // opaque. This preserves deterministic stale precedence over malformed ABI.
    assert_freshness(&initial, &latest_after_reads, &normalized.freshness, client)?;

    // ABI decoding deliberately starts only after the final header checks.
    let factory_code = parse_hex_bytes(
        &factory_code_raw,
        None,
        SwapQuoteErrorCode::InvalidPoolState,
    )?;
    if factory_code.len() <= 2 {
        return domain_error(SwapQuoteErrorCode::ProgramMismatch);
    }
    let pool_code = parse_hex_bytes(&pool_code_raw, None, SwapQuoteErrorCode::InvalidPoolState)?;
    if pool_code.len() <= 2 {
        return domain_error(SwapQuoteErrorCode::InvalidPoolState);
    }
    let factory_pair = parse_address_word(&factory_pair_raw)?;
    if !factory_pair.eq_ignore_ascii_case(normalized.pool.address) {
        return domain_error(SwapQuoteErrorCode::ProgramMismatch);
    }
    let pair_factory = parse_address_word(&pair_factory_raw)?;
    if !pair_factory.eq_ignore_ascii_case(normalized.dex.program_address) {
        return domain_error(SwapQuoteErrorCode::ProgramMismatch);
    }
    let pair_token0 = parse_address_word(&pair_token0_raw)?;
    let pair_token1 = parse_address_word(&pair_token1_raw)?;
    if !pair_token0.eq_ignore_ascii_case(token0_address)
        || !pair_token1.eq_ignore_ascii_case(token1_address)
    {
        return domain_error(SwapQuoteErrorCode::PoolTokenMismatch);
    }
    let (reserve0, reserve1) = parse_reserves(&reserves_raw)?;
    Ok(EvmState {
        initial,
        latest_after_reads,
        reserve0,
        reserve1,
    })
}

#[cfg(test)]
pub(super) fn now_seconds(client: &SwapClient) -> SwapResult<u64> {
    if let Some(clock) = client.clock {
        return Ok(clock());
    }
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .map_err(|_| SwapQuoteError::Domain(SwapQuoteErrorCode::InvalidArgument))
}

#[cfg(not(test))]
pub(super) fn now_seconds(_client: &SwapClient) -> SwapResult<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .map_err(|_| SwapQuoteError::Domain(SwapQuoteErrorCode::InvalidArgument))
}

pub(super) fn assert_freshness(
    initial: &BlockHeader,
    latest_after_reads: &BlockHeader,
    freshness: &NormalizedFreshness,
    client: &SwapClient,
) -> SwapResult<()> {
    let now = BigUint::from(now_seconds(client)?);
    let skew = BigUint::from(freshness.clock_skew_seconds);
    let max_age = BigUint::from(freshness.block_age_seconds);
    for timestamp in [&initial.timestamp, &latest_after_reads.timestamp] {
        if *timestamp > now.clone() + skew.clone()
            || (now > *timestamp && now.clone() - timestamp > max_age)
        {
            return domain_error(SwapQuoteErrorCode::StateStale);
        }
    }
    let max_lag = BigUint::from(freshness.block_lag);
    if latest_after_reads.number < initial.number
        || latest_after_reads.number.clone() - &initial.number > max_lag
    {
        return domain_error(SwapQuoteErrorCode::StateStale);
    }
    if latest_after_reads.number == initial.number && latest_after_reads.hash != initial.hash {
        return domain_error(SwapQuoteErrorCode::StateStale);
    }
    if latest_after_reads.number > initial.number
        && latest_after_reads.timestamp < initial.timestamp
    {
        return domain_error(SwapQuoteErrorCode::StateStale);
    }
    if latest_after_reads.number == initial.number
        && latest_after_reads.hash == initial.hash
        && latest_after_reads.timestamp != initial.timestamp
    {
        return domain_error(SwapQuoteErrorCode::StateStale);
    }
    Ok(())
}
