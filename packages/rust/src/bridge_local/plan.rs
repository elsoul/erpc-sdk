//! Prepares a source-swap plan and checks one that comes back from the caller.

use tokio_util::sync::CancellationToken;

use super::{
    address::{
        associated_token_address, canonical_solana_address, find_program_address, local_uint64,
    },
    encoding::{hex_to_bytes, local_error, sha256_hex, write_u16_le},
    order::{hash_order, parse_local_quote, plan_hash, quote_binding_hash},
    route::{local_destination_minimum_compatibility, local_route, validate_local_raw_quote},
    source_swap::{build_source_swap_url, fetch_source_swap},
    source_swap_check::validate_source_swap,
    types::{
        ETHEREUM_CHAIN_ID, MayanSwiftV2LocalBuildRequest, MayanSwiftV2LocalContext,
        MayanSwiftV2LocalSourceSwapPlan, MayanSwiftV2SourceSwapPlan, ParsedLocalQuote,
        SOLANA_CHAIN_ID, SOLANA_SWIFT_PROGRAM,
    },
};
use crate::bridge::{
    BridgeAsset, BridgeErrorCode, BridgeResult, DirectionFacts, MayanSwiftV2BridgeClient,
    MayanSwiftV2Quote, normalize_evm_address, parse_provider_response,
};

pub(super) fn local_quote_deadline_check(
    client: &MayanSwiftV2BridgeClient,
    quote: &MayanSwiftV2Quote,
) -> BridgeResult<()> {
    let deadline = local_uint64(&quote.deadline, true, BridgeErrorCode::QuoteExpired)?;
    let now = client
        .now_seconds()
        .map_err(|_| local_error(BridgeErrorCode::QuoteExpired))?;
    let minimum = now
        .checked_add(client.local_minimum_quote_validity_seconds())
        .ok_or_else(|| local_error(BridgeErrorCode::QuoteExpired))?;
    if deadline < minimum {
        return Err(local_error(BridgeErrorCode::QuoteExpired));
    }
    Ok(())
}

pub(super) fn local_normalized_addresses(
    facts: &DirectionFacts,
    swapper_address: &str,
    destination_address: &str,
) -> BridgeResult<(String, String)> {
    let swapper_address = if facts.source_chain_id == ETHEREUM_CHAIN_ID {
        normalize_evm_address(swapper_address, BridgeErrorCode::LocalPlanInvalid)?
    } else {
        canonical_solana_address(swapper_address, BridgeErrorCode::LocalPlanInvalid)?
    };
    let destination_address = if facts.destination_chain_id == ETHEREUM_CHAIN_ID {
        normalize_evm_address(destination_address, BridgeErrorCode::LocalPlanInvalid)?
    } else {
        canonical_solana_address(destination_address, BridgeErrorCode::LocalPlanInvalid)?
    };
    Ok((swapper_address, destination_address))
}

/// Prepares a local source-swap plan without source-chain RPC access for direct
/// USDC, and with one anonymous Mayan source-swap request for EURC.
pub(crate) async fn prepare_source_swap(
    client: &MayanSwiftV2BridgeClient,
    context: MayanSwiftV2LocalContext,
    cancellation: Option<&CancellationToken>,
) -> BridgeResult<MayanSwiftV2SourceSwapPlan> {
    let result = async {
        let facts = local_route(&context.quote)?;
        validate_local_raw_quote(client, &context.quote, &facts)?;
        let parsed = parse_local_quote(&context.quote, &facts)?;
        let (swapper_address, destination_address) = local_normalized_addresses(
            &facts,
            &context.swapper_address,
            &context.destination_address,
        )?;
        if context.order_nonce.len() != 34
            || !context.order_nonce.starts_with("0x")
            || !context.order_nonce[2..]
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
        let nonce = hex_to_bytes(&context.order_nonce)
            .map_err(|_| local_error(BridgeErrorCode::LocalPlanInvalid))?;
        if nonce.len() != 16 {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
        local_destination_minimum_compatibility(&context.quote.minimum_amount_out)?;
        local_quote_deadline_check(client, &context.quote)?;
        let raw_quote_sha256 = sha256_hex(context.quote.raw_signed_quote_json.as_bytes());
        let order_hash = hash_order(
            &context.quote,
            &facts,
            &swapper_address,
            &destination_address,
            &context.order_nonce,
            parsed.cancel_fee,
            parsed.refund_fee,
            parsed.mode,
        )?;
        let binding = quote_binding_hash(
            &facts,
            &context.quote,
            &raw_quote_sha256,
            &context.order_nonce,
            &swapper_address,
            &destination_address,
        );
        let source_swap = if facts.asset == BridgeAsset::Usdc {
            MayanSwiftV2LocalSourceSwapPlan::None {}
        } else {
            let endpoint = build_source_swap_url(
                client.local_build_config(),
                &context.quote,
                &facts,
                &parsed,
                &swapper_address,
                &order_hash,
            )?;
            let (response_text, response_root) =
                fetch_source_swap(endpoint, client.local_timeout(), cancellation).await?;
            let (state_address, state_token_account) = if facts.source_chain_id == SOLANA_CHAIN_ID {
                let order_hash_bytes = hex_to_bytes(&order_hash)
                    .map_err(|_| local_error(BridgeErrorCode::LocalPlanInvalid))?;
                let state = find_program_address(
                    &[b"STATE_SOURCE", &order_hash_bytes, &write_u16_le(2)],
                    SOLANA_SWIFT_PROGRAM,
                    BridgeErrorCode::LocalPlanInvalid,
                )?;
                let state_token = associated_token_address(
                    &state,
                    facts.source_usdc_address,
                    true,
                    BridgeErrorCode::LocalPlanInvalid,
                )?;
                (Some(state), Some(state_token))
            } else {
                (None, None)
            };
            let mut source_swap = validate_source_swap(
                &context.quote,
                &facts,
                &response_root,
                state_address.as_deref(),
                state_token_account.as_deref(),
                &swapper_address,
                &parsed.minimum_intermediate_amount,
            )?;
            let response_sha256 = sha256_hex(response_text.as_bytes());
            match &mut source_swap {
                MayanSwiftV2LocalSourceSwapPlan::None {} => {
                    return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
                }
                MayanSwiftV2LocalSourceSwapPlan::EvmRouter {
                    raw_response_sha256,
                    raw_provider_source_swap_json,
                    ..
                }
                | MayanSwiftV2LocalSourceSwapPlan::SolanaJupiterV6 {
                    raw_response_sha256,
                    raw_provider_source_swap_json,
                    ..
                } => {
                    *raw_response_sha256 = response_sha256;
                    *raw_provider_source_swap_json = response_text;
                }
            }
            source_swap
        };
        Ok(MayanSwiftV2SourceSwapPlan {
            plan_kind: "mayan-swift-v2-local-source-swap".to_owned(),
            provider_id: "mayan-swift-v2".to_owned(),
            capability_id: facts.bridge_capability_id.to_owned(),
            source_chain_id: facts.source_chain_id.to_owned(),
            destination_chain_id: facts.destination_chain_id.to_owned(),
            source_token_deployment_id: facts.source_token_deployment_id.to_owned(),
            destination_token_deployment_id: facts.destination_token_deployment_id.to_owned(),
            quote_id: context.quote.quote_id.clone(),
            raw_quote_sha256,
            order_nonce: context.order_nonce.clone(),
            swapper_address,
            destination_address,
            order_hash,
            quote_binding_hash: binding.clone(),
            minimum_intermediate_amount: parsed.minimum_intermediate_amount,
            plan_hash: plan_hash(&binding, &source_swap)?,
            source_swap,
        })
    }
    .await;
    match result {
        Ok(plan) => Ok(plan),
        Err(error)
            if matches!(
                error.code(),
                BridgeErrorCode::ProviderHttp
                    | BridgeErrorCode::ProviderTransport
                    | BridgeErrorCode::ProviderInvalidResponse
                    | BridgeErrorCode::Timeout
                    | BridgeErrorCode::Aborted
                    | BridgeErrorCode::QuoteExpired
            ) =>
        {
            Err(error)
        }
        Err(_) => Err(local_error(BridgeErrorCode::LocalPlanInvalid)),
    }
}

pub(super) fn validate_plan(
    request: &MayanSwiftV2LocalBuildRequest,
    facts: &DirectionFacts,
    parsed_quote: &ParsedLocalQuote,
    plan: &MayanSwiftV2SourceSwapPlan,
    raw_quote_sha256: &str,
    order_hash: &str,
    binding: &str,
    swapper_address: &str,
    destination_address: &str,
) -> BridgeResult<()> {
    if plan.plan_kind != "mayan-swift-v2-local-source-swap"
        || plan.provider_id != "mayan-swift-v2"
        || plan.capability_id != facts.bridge_capability_id
        || plan.source_chain_id != facts.source_chain_id
        || plan.destination_chain_id != facts.destination_chain_id
        || plan.source_token_deployment_id != facts.source_token_deployment_id
        || plan.destination_token_deployment_id != facts.destination_token_deployment_id
        || plan.quote_id != request.quote.quote_id
        || plan.raw_quote_sha256 != raw_quote_sha256
        || plan.order_nonce != request.order_nonce
        || plan.swapper_address != swapper_address
        || plan.destination_address != destination_address
        || plan.order_hash != order_hash
        || plan.quote_binding_hash != binding
        || plan.minimum_intermediate_amount != parsed_quote.minimum_intermediate_amount
    {
        return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
    }
    let normalized_source_swap = if facts.asset == BridgeAsset::Usdc {
        if !matches!(plan.source_swap, MayanSwiftV2LocalSourceSwapPlan::None {}) {
            return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
        }
        MayanSwiftV2LocalSourceSwapPlan::None {}
    } else {
        let (state_address, state_token_account) = if facts.source_chain_id == SOLANA_CHAIN_ID {
            let order_hash_bytes = hex_to_bytes(order_hash)
                .map_err(|_| local_error(BridgeErrorCode::LocalBuildInvalid))?;
            let state = find_program_address(
                &[b"STATE_SOURCE", &order_hash_bytes, &write_u16_le(2)],
                SOLANA_SWIFT_PROGRAM,
                BridgeErrorCode::LocalBuildInvalid,
            )?;
            let state_token = associated_token_address(
                &state,
                facts.source_usdc_address,
                true,
                BridgeErrorCode::LocalBuildInvalid,
            )?;
            (Some(state), Some(state_token))
        } else {
            (None, None)
        };
        let (raw_response, source_swap_without_raw) = match &plan.source_swap {
            MayanSwiftV2LocalSourceSwapPlan::EvmRouter {
                raw_provider_source_swap_json,
                ..
            }
            | MayanSwiftV2LocalSourceSwapPlan::SolanaJupiterV6 {
                raw_provider_source_swap_json,
                ..
            } => (raw_provider_source_swap_json, &plan.source_swap),
            MayanSwiftV2LocalSourceSwapPlan::None {} => {
                return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
            }
        };
        let parsed = parse_provider_response(raw_response.clone())
            .map_err(|_| local_error(BridgeErrorCode::LocalBuildInvalid))?;
        let expected = validate_source_swap(
            &request.quote,
            facts,
            &parsed.root.value,
            state_address.as_deref(),
            state_token_account.as_deref(),
            swapper_address,
            &parsed_quote.minimum_intermediate_amount,
        )?;
        let expected = match expected {
            MayanSwiftV2LocalSourceSwapPlan::EvmRouter { .. }
            | MayanSwiftV2LocalSourceSwapPlan::SolanaJupiterV6 { .. } => expected,
            MayanSwiftV2LocalSourceSwapPlan::None {} => {
                return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
            }
        };
        if !source_swap_matches_without_raw(source_swap_without_raw, &expected)
            || match source_swap_without_raw {
                MayanSwiftV2LocalSourceSwapPlan::EvmRouter {
                    raw_response_sha256,
                    ..
                }
                | MayanSwiftV2LocalSourceSwapPlan::SolanaJupiterV6 {
                    raw_response_sha256,
                    ..
                } => raw_response_sha256 != &sha256_hex(raw_response.as_bytes()),
                MayanSwiftV2LocalSourceSwapPlan::None {} => true,
            }
        {
            return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
        }
        plan.source_swap.clone()
    };
    let calculated_plan_hash = plan_hash(binding, &normalized_source_swap)?;
    if plan.plan_hash != calculated_plan_hash {
        return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
    }
    Ok(())
}

fn source_swap_matches_without_raw(
    actual: &MayanSwiftV2LocalSourceSwapPlan,
    expected: &MayanSwiftV2LocalSourceSwapPlan,
) -> bool {
    match (actual, expected) {
        (
            MayanSwiftV2LocalSourceSwapPlan::EvmRouter {
                router_address: actual_router,
                calldata: actual_calldata,
                ..
            },
            MayanSwiftV2LocalSourceSwapPlan::EvmRouter {
                router_address: expected_router,
                calldata: expected_calldata,
                ..
            },
        ) => actual_router == expected_router && actual_calldata == expected_calldata,
        (
            MayanSwiftV2LocalSourceSwapPlan::SolanaJupiterV6 {
                instructions: actual_instructions,
                address_lookup_table_addresses: actual_alts,
                ..
            },
            MayanSwiftV2LocalSourceSwapPlan::SolanaJupiterV6 {
                instructions: expected_instructions,
                address_lookup_table_addresses: expected_alts,
                ..
            },
        ) => actual_instructions == expected_instructions && actual_alts == expected_alts,
        (MayanSwiftV2LocalSourceSwapPlan::None {}, MayanSwiftV2LocalSourceSwapPlan::None {}) => {
            true
        }
        _ => false,
    }
}
