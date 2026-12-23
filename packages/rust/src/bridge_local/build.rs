//! Builds the unsigned transaction from a checked plan.

use tokio_util::sync::CancellationToken;

use super::{
    encoding::{hex_to_bytes, local_error, sha256_hex},
    evidence::fetch_source_rpc,
    evm_order::build_evm_order_call,
    order::{hash_order, parse_local_quote, quote_binding_hash},
    plan::{local_normalized_addresses, local_quote_deadline_check, validate_plan},
    route::{local_destination_minimum_compatibility, local_route, validate_local_raw_quote},
    solana_message::compile_solana_v0,
    solana_message_instructions::build_solana_instructions,
    types::{
        ETHEREUM_CHAIN_ID, ETHEREUM_FORWARDER, MAYAN_REFERENCE_COMMIT, MayanSwiftV2LocalBuild,
        MayanSwiftV2LocalBuildRequest, MayanSwiftV2LocalBuildValidation,
        MayanSwiftV2LocalConstruction, SOLANA_CHAIN_ID,
    },
};
use crate::bridge::{
    BridgeAsset, BridgeErrorCode, BridgeResult, DirectionFacts, MayanSwiftV2Allowance,
    MayanSwiftV2BridgeClient, MayanSwiftV2UnsignedTransaction,
};

fn local_build_dependencies(facts: &DirectionFacts) -> Vec<String> {
    let mut dependencies = match facts.asset {
        BridgeAsset::Eurc => {
            let mut values = vec![
                "mayan-hosted-quote-api",
                "mayan-hosted-source-swap-builder",
                "swift-auction-solvers",
                "relayers",
                "wormhole-guardian-messaging",
                "mayan-explorer-indexer",
            ];
            if facts.source_chain_id == SOLANA_CHAIN_ID {
                values.push("jupiter-v6-source-swap");
            }
            values
        }
        BridgeAsset::Usdc => vec![
            "mayan-hosted-quote-api",
            "swift-auction-solvers",
            "relayers",
            "wormhole-guardian-messaging",
            "mayan-explorer-indexer",
        ],
    }
    .into_iter()
    .map(str::to_owned)
    .collect::<Vec<_>>();
    dependencies.push(if facts.source_chain_id == ETHEREUM_CHAIN_ID {
        "configured-ethereum-rpc".to_owned()
    } else {
        "configured-solana-rpc".to_owned()
    });
    dependencies
}

fn local_plan_error_passthrough(code: BridgeErrorCode) -> bool {
    matches!(
        code,
        BridgeErrorCode::ProviderHttp
            | BridgeErrorCode::ProviderTransport
            | BridgeErrorCode::ProviderInvalidResponse
            | BridgeErrorCode::Timeout
            | BridgeErrorCode::Aborted
            | BridgeErrorCode::QuoteExpired
    )
}

/// Builds a local unsigned transaction using the supplied source-swap plan
/// and matching caller-configured source RPC.
pub(crate) async fn build_local_unsigned(
    client: &MayanSwiftV2BridgeClient,
    request: MayanSwiftV2LocalBuildRequest,
    cancellation: Option<&CancellationToken>,
) -> BridgeResult<MayanSwiftV2LocalBuild> {
    let result = async {
        let facts = local_route(&request.quote)?;
        validate_local_raw_quote(client, &request.quote, &facts)?;
        let parsed = parse_local_quote(&request.quote, &facts)?;
        let (swapper_address, destination_address) = local_normalized_addresses(
            &facts,
            &request.swapper_address,
            &request.destination_address,
        )?;
        if request.order_nonce.len() != 34
            || !request.order_nonce.starts_with("0x")
            || !request.order_nonce[2..]
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
            || hex_to_bytes(&request.order_nonce)
                .map_err(|_| local_error(BridgeErrorCode::LocalBuildInvalid))?
                .len()
                != 16
        {
            return Err(local_error(BridgeErrorCode::LocalBuildInvalid));
        }
        local_destination_minimum_compatibility(&request.quote.minimum_amount_out)
            .map_err(|_| local_error(BridgeErrorCode::LocalBuildInvalid))?;
        local_quote_deadline_check(client, &request.quote).map_err(|error| {
            if error.code() == BridgeErrorCode::QuoteExpired {
                error
            } else {
                local_error(BridgeErrorCode::LocalBuildInvalid)
            }
        })?;
        let raw_quote_sha256 = sha256_hex(request.quote.raw_signed_quote_json.as_bytes());
        let order_hash = hash_order(
            &request.quote,
            &facts,
            &swapper_address,
            &destination_address,
            &request.order_nonce,
            parsed.cancel_fee,
            parsed.refund_fee,
            parsed.mode,
        )?;
        let binding = quote_binding_hash(
            &facts,
            &request.quote,
            &raw_quote_sha256,
            &request.order_nonce,
            &swapper_address,
            &destination_address,
        );
        validate_plan(
            &request,
            &facts,
            &parsed,
            &request.source_swap_plan,
            &raw_quote_sha256,
            &order_hash,
            &binding,
            &swapper_address,
            &destination_address,
        )?;
        let rpc = fetch_source_rpc(
            client,
            &facts,
            &request.source_swap_plan.source_swap,
            cancellation,
        )
        .await?;
        let transaction = if facts.source_chain_id == ETHEREUM_CHAIN_ID {
            MayanSwiftV2UnsignedTransaction::Evm(crate::bridge::MayanEvmUnsignedTransaction {
                kind: "evm-unsigned-transaction".to_owned(),
                chain_id: ETHEREUM_CHAIN_ID.to_owned(),
                from: swapper_address.clone(),
                to: ETHEREUM_FORWARDER.to_owned(),
                data: build_evm_order_call(
                    &request.quote,
                    &facts,
                    &request.source_swap_plan.source_swap,
                    &swapper_address,
                    &destination_address,
                    &parsed.minimum_intermediate_amount,
                    parsed.cancel_fee,
                    parsed.refund_fee,
                    parsed.mode,
                    &request.order_nonce,
                )?,
                value: "0".to_owned(),
            })
        } else {
            let instructions = build_solana_instructions(
                &request.quote,
                &facts,
                &request.source_swap_plan.source_swap,
                &swapper_address,
                &destination_address,
                &parsed,
                &order_hash,
                &request.order_nonce,
            )?;
            let recent_blockhash = rpc
                .recent_blockhash
                .as_deref()
                .ok_or_else(|| local_error(BridgeErrorCode::LocalBuildInvalid))?;
            let transaction_base64 = compile_solana_v0(
                &swapper_address,
                recent_blockhash,
                &instructions,
                &rpc.lookup_tables,
            )?;
            MayanSwiftV2UnsignedTransaction::Solana(crate::bridge::MayanSolanaUnsignedTransaction {
                kind: "solana-v0-unsigned-transaction".to_owned(),
                chain_id: SOLANA_CHAIN_ID.to_owned(),
                fee_payer: swapper_address.clone(),
                transaction_base64,
            })
        };
        let allowance = if facts.source_chain_id == ETHEREUM_CHAIN_ID {
            Some(MayanSwiftV2Allowance {
                token_deployment_id: facts.source_token_deployment_id.to_owned(),
                token_address: facts.source_token_address.to_owned(),
                owner: swapper_address.clone(),
                spender: ETHEREUM_FORWARDER.to_owned(),
                required_amount: request.quote.amount_in.clone(),
            })
        } else {
            None
        };
        Ok(MayanSwiftV2LocalBuild {
            build_kind: "mayan-swift-v2-local-unsigned".to_owned(),
            provider_id: "mayan-swift-v2".to_owned(),
            capability_id: facts.bridge_capability_id.to_owned(),
            quote: request.quote.clone(),
            source_chain_id: facts.source_chain_id.to_owned(),
            destination_chain_id: facts.destination_chain_id.to_owned(),
            source_swap_plan: request.source_swap_plan.clone(),
            transaction,
            allowance,
            construction: MayanSwiftV2LocalConstruction {
                mode: "local".to_owned(),
                reference_commit: MAYAN_REFERENCE_COMMIT.to_owned(),
                order_nonce: request.order_nonce.clone(),
                order_hash,
                minimum_intermediate_amount: parsed.minimum_intermediate_amount,
                effective_dependencies: local_build_dependencies(&facts),
                source_rpc_evidence: rpc.evidence,
            },
            validation: MayanSwiftV2LocalBuildValidation {
                level: "local-structural".to_owned(),
                quote_signature_locally_verified: false,
                plan_binding_locally_verified: true,
                transaction_bytes_locally_constructed: true,
                settlement_locally_verified: false,
            },
        })
    }
    .await;
    match result {
        Ok(build) => Ok(build),
        Err(error)
            if local_plan_error_passthrough(error.code())
                || matches!(
                    error.code(),
                    BridgeErrorCode::LocalRpcRequired
                        | BridgeErrorCode::SourceRpcTransport
                        | BridgeErrorCode::SourceRpcInvalidResponse
                ) =>
        {
            Err(error)
        }
        Err(_) => Err(local_error(BridgeErrorCode::LocalBuildInvalid)),
    }
}
