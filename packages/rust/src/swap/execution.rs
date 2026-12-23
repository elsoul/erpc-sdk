//! Checks the router and builds the unsigned swap transaction.

use num_bigint::BigUint;
use serde_json::json;

use super::{
    abi::{
        ERC20_ALLOWANCE_SELECTOR, PAIR_FACTORY_SELECTOR, ROUTER_GET_AMOUNTS_OUT_SELECTOR, abi_call,
        encode_execution_address_argument, encode_uint256_word, ensure_uint256,
        execution_rpc_request, parse_execution_address_word, parse_execution_amounts,
        parse_execution_block_header, parse_execution_hex_bytes, rpc_selector,
    },
    capabilities::execution_capability_for,
    client::SwapClient,
    errors::{
        SwapExecutionError, SwapExecutionErrorCode, SwapExecutionResult, SwapQuoteErrorCode,
        execution_domain_error, execution_invalid_simulation,
    },
    quote::{calculate_quote, quote_result},
    request::{
        chain_id, normalize_execution_scalars, normalize_request, quote_request_from_execution,
    },
    state::{assert_freshness, now_seconds, read_evm_state},
    types::{
        EvmUnsignedTransaction, ExactInputSwapPreparation, NormalizedExecutionScalars,
        PrepareExactInputSwapRequest, PreparedExecution, SwapAllowance, SwapPathEntry,
    },
};
use crate::{
    RequestOptions,
    generated::swap_execution_capabilities::{
        SWAP_EXECUTION_CAPABILITIES_CONTENT_DIGEST, SWAP_EXECUTION_FUNCTION_SELECTOR,
    },
    token_catalog::TokenRepresentationKind,
};

impl SwapClient {
    #[allow(clippy::too_many_lines)]
    pub(super) async fn prepare_internal(
        &self,
        request: PrepareExactInputSwapRequest,
        options: &RequestOptions,
    ) -> SwapExecutionResult<PreparedExecution> {
        let scalars = normalize_execution_scalars(&request, self)?;
        let quote_request = quote_request_from_execution(&request);
        let normalized = normalize_request(&quote_request).map_err(SwapExecutionError::from)?;
        let Some(capability) = execution_capability_for(&normalized) else {
            return execution_domain_error(SwapExecutionErrorCode::UnsupportedExecution);
        };
        let transport = if normalized.pool.chain_id == chain_id("ethereum") {
            &self.ethereum
        } else if normalized.pool.chain_id == chain_id("avalancheC") {
            &self.avalanche
        } else {
            return execution_domain_error(SwapExecutionErrorCode::UnsupportedExecution);
        };

        // This is intentionally the existing quote sequence and decoder. A
        // preparation owns a new quote rather than trusting caller data.
        let state = read_evm_state(transport, &normalized, options, self)
            .await
            .map_err(SwapExecutionError::from)?;
        assert_freshness(
            &state.initial,
            &state.latest_after_reads,
            &normalized.freshness,
            self,
        )
        .map_err(SwapExecutionError::from)?;
        let calculated = calculate_quote(&normalized, &state).map_err(SwapExecutionError::from)?;
        let quote = quote_result(&normalized, &state, &calculated);

        // Deadline comparisons need the quote timestamp and the current
        // completion clock, so they happen after the quote's 11 reads but
        // before any router-specific read.
        ensure_deadline(&scalars, &state.initial.timestamp, self)?;
        let minimum_amount_out = minimum_amount_out(&quote.amount_out, scalars.slippage_bps)?;
        let input_address = normalized
            .input
            .address
            .ok_or(SwapExecutionError::Domain(
                SwapExecutionErrorCode::InvalidSimulation,
            ))?
            .to_ascii_lowercase();
        let output_address = normalized
            .output
            .address
            .ok_or(SwapExecutionError::Domain(
                SwapExecutionErrorCode::InvalidSimulation,
            ))?
            .to_ascii_lowercase();
        let selector = rpc_selector(&state.initial.hash);

        // Router reads are all pinned to the quote block. They deliberately
        // remain separate calls so the RPC trace proves the required order.
        let router_code_raw = execution_rpc_request(
            transport,
            "eth_getCode",
            json!([capability.router_address, selector.clone()]),
            options,
        )
        .await?;
        let router_code = parse_execution_hex_bytes(&router_code_raw)?;
        if router_code.len() <= 2 {
            return execution_invalid_simulation();
        }

        let router_factory_raw = execution_rpc_request(
            transport,
            "eth_call",
            json!([
                abi_call(&capability.router_address, PAIR_FACTORY_SELECTOR),
                selector.clone()
            ]),
            options,
        )
        .await?;
        let router_factory = parse_execution_address_word(&router_factory_raw)?;
        if !router_factory.eq_ignore_ascii_case(&capability.factory_address) {
            return execution_domain_error(SwapExecutionErrorCode::ProgramMismatch);
        }

        let router_wrapped_raw = execution_rpc_request(
            transport,
            "eth_call",
            json!([
                abi_call(
                    &capability.router_address,
                    &capability.wrapped_native_function_selector
                ),
                selector.clone()
            ]),
            options,
        )
        .await?;
        let router_wrapped = parse_execution_address_word(&router_wrapped_raw)?;
        if !router_wrapped.eq_ignore_ascii_case(&capability.wrapped_native_token_address) {
            return execution_domain_error(SwapExecutionErrorCode::ProgramMismatch);
        }

        let amounts_out_data =
            encode_get_amounts_out(&normalized.amount_in, &input_address, &output_address)?;
        let router_amounts_raw = execution_rpc_request(
            transport,
            "eth_call",
            json!([
                abi_call(&capability.router_address, &amounts_out_data),
                selector.clone()
            ]),
            options,
        )
        .await?;
        let (router_amount_in, router_amount_out) = parse_execution_amounts(&router_amounts_raw)?;
        if router_amount_in != normalized.amount_in
            || router_amount_out
                != BigUint::parse_bytes(quote.amount_out.as_bytes(), 10)
                    .expect("quote amount is canonical")
        {
            return execution_invalid_simulation();
        }

        let latest_after_router_raw = execution_rpc_request(
            transport,
            "eth_getBlockByNumber",
            json!(["latest", false]),
            options,
        )
        .await?;
        let latest_after_router = parse_execution_block_header(&latest_after_router_raw)?;
        assert_freshness(
            &state.initial,
            &latest_after_router,
            &normalized.freshness,
            self,
        )
        .map_err(SwapExecutionError::from)?;
        ensure_deadline(&scalars, &state.initial.timestamp, self)?;

        let data = encode_swap_exact_tokens_for_tokens(
            &normalized.amount_in,
            &minimum_amount_out,
            &input_address,
            &output_address,
            &scalars.recipient,
            &scalars.deadline_value,
        )?;
        let preparation = ExactInputSwapPreparation {
            preparation_kind: "evm-router-v2-exact-input".to_owned(),
            execution_capability_id: capability.swap_execution_capability_id,
            execution_capability_digest: SWAP_EXECUTION_CAPABILITIES_CONTENT_DIGEST.to_owned(),
            quote,
            minimum_amount_out: minimum_amount_out.to_str_radix(10),
            slippage_bps: scalars.slippage_bps,
            deadline: scalars.deadline,
            recipient: scalars.recipient.clone(),
            path: vec![
                SwapPathEntry {
                    token_deployment_id: normalized.input.deployment_id.to_owned(),
                    address: input_address.clone(),
                    standard: "erc20".to_owned(),
                    representation_kind: representation_kind_text(
                        normalized.input.representation_kind,
                    )
                    .to_owned(),
                },
                SwapPathEntry {
                    token_deployment_id: normalized.output.deployment_id.to_owned(),
                    address: output_address,
                    standard: "erc20".to_owned(),
                    representation_kind: representation_kind_text(
                        normalized.output.representation_kind,
                    )
                    .to_owned(),
                },
            ],
            transaction: EvmUnsignedTransaction {
                kind: "evm-unsigned-transaction".to_owned(),
                chain_id: normalized.request.chain_id,
                from: scalars.sender.clone(),
                to: capability.router_address.clone(),
                data,
                value: "0".to_owned(),
            },
            allowance: SwapAllowance {
                token_deployment_id: normalized.input.deployment_id.to_owned(),
                token_address: input_address,
                owner: scalars.sender,
                spender: capability.router_address,
                required_amount: normalized.amount_in.to_str_radix(10),
            },
        };
        Ok(PreparedExecution {
            preparation,
            initial: state.initial,
            freshness: normalized.freshness,
        })
    }
}

fn ensure_deadline(
    scalars: &NormalizedExecutionScalars,
    quote_timestamp: &BigUint,
    client: &SwapClient,
) -> SwapExecutionResult<()> {
    if scalars.deadline_value <= *quote_timestamp {
        return execution_domain_error(SwapExecutionErrorCode::InvalidArgument);
    }
    let now = BigUint::from(now_seconds(client).map_err(SwapExecutionError::from)?);
    if scalars.deadline_value <= now {
        return execution_domain_error(SwapExecutionErrorCode::InvalidArgument);
    }
    Ok(())
}

fn minimum_amount_out(quote_amount_out: &str, slippage_bps: u64) -> SwapExecutionResult<BigUint> {
    let amount_out = BigUint::parse_bytes(quote_amount_out.as_bytes(), 10).ok_or(
        SwapExecutionError::Domain(SwapExecutionErrorCode::InvalidSimulation),
    )?;
    let product = ensure_uint256(
        amount_out * BigUint::from(10_000_u64 - slippage_bps),
        SwapQuoteErrorCode::Arithmetic,
    )
    .map_err(SwapExecutionError::from)?;
    let minimum = product / BigUint::from(10_000_u64);
    if minimum == BigUint::default() {
        return execution_domain_error(SwapExecutionErrorCode::InvalidArgument);
    }
    Ok(minimum)
}

fn encode_get_amounts_out(
    amount_in: &BigUint,
    input_address: &str,
    output_address: &str,
) -> SwapExecutionResult<String> {
    Ok(format!(
        "{}{}{}{}{}{}",
        ROUTER_GET_AMOUNTS_OUT_SELECTOR,
        encode_uint256_word(amount_in)?,
        encode_uint256_word(&BigUint::from(64_u8))?,
        encode_uint256_word(&BigUint::from(2_u8))?,
        encode_execution_address_argument(input_address)?,
        encode_execution_address_argument(output_address)?,
    ))
}

fn encode_swap_exact_tokens_for_tokens(
    amount_in: &BigUint,
    minimum_amount_out: &BigUint,
    input_address: &str,
    output_address: &str,
    recipient: &str,
    deadline: &BigUint,
) -> SwapExecutionResult<String> {
    Ok(format!(
        "{}{}{}{}{}{}{}{}{}",
        SWAP_EXECUTION_FUNCTION_SELECTOR,
        encode_uint256_word(amount_in)?,
        encode_uint256_word(minimum_amount_out)?,
        encode_uint256_word(&BigUint::from(160_u16))?,
        encode_execution_address_argument(recipient)?,
        encode_uint256_word(deadline)?,
        encode_uint256_word(&BigUint::from(2_u8))?,
        encode_execution_address_argument(input_address)?,
        encode_execution_address_argument(output_address)?,
    ))
}

pub(super) fn encode_allowance(owner: &str, spender: &str) -> SwapExecutionResult<String> {
    Ok(format!(
        "{}{}{}",
        ERC20_ALLOWANCE_SELECTOR,
        encode_execution_address_argument(owner)?,
        encode_execution_address_argument(spender)?,
    ))
}

fn representation_kind_text(kind: TokenRepresentationKind) -> &'static str {
    match kind {
        TokenRepresentationKind::Native => "native",
        TokenRepresentationKind::Issued => "issued",
        TokenRepresentationKind::Wrapped => "wrapped",
        TokenRepresentationKind::Bridged => "bridged",
        TokenRepresentationKind::Unclassified => "unclassified",
    }
}
