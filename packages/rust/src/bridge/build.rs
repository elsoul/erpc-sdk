//! The body of a build request, and the checks of the unsigned transaction it returns.

use serde_json::Value;

use super::{
    capabilities::{ETHEREUM_FORWARDER, expected_forwarder_selector},
    capabilities_direction::{BridgeAsset, DirectionFacts, ETHEREUM_CHAIN_ID, SOLANA_CHAIN_ID},
    errors::{BridgeErrorCode, BridgeResult, bridge_error},
    provider_quote_fields::{provider_address, provider_bool, provider_integer, provider_string},
    strict_json::{JsonNode, ProviderResponse, object_value, required_node},
    types::{
        MayanEvmUnsignedTransaction, MayanSolanaUnsignedTransaction, MayanSwiftV2Allowance,
        MayanSwiftV2Build, MayanSwiftV2BuildValidation, MayanSwiftV2Quote,
        MayanSwiftV2UnsignedTransaction,
    },
    wire::validate_solana_transaction,
};

pub(super) fn build_request_body(
    quote: &MayanSwiftV2Quote,
    source_chain_id: &str,
    swapper_address: &str,
    destination_address: &str,
    refund_address: Option<&str>,
) -> BridgeResult<String> {
    let mut params = format!(
        "{{\"swapperAddress\":{},\"destinationAddress\":{}",
        serde_json::to_string(swapper_address)
            .map_err(|_| bridge_error(BridgeErrorCode::InvalidArgument))?,
        serde_json::to_string(destination_address)
            .map_err(|_| bridge_error(BridgeErrorCode::InvalidArgument))?,
    );
    if source_chain_id == ETHEREUM_CHAIN_ID {
        params.push_str(",\"signerChainId\":1");
    }
    if let Some(refund_address) = refund_address {
        params.push_str(",\"swiftRefundAddress\":");
        params.push_str(
            &serde_json::to_string(refund_address)
                .map_err(|_| bridge_error(BridgeErrorCode::InvalidArgument))?,
        );
    }
    params.push('}');
    Ok(format!(
        "{{\"quote\":{},\"params\":{}}}",
        quote.raw_signed_quote_json, params
    ))
}

fn numeric_zero(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Number(value)) => value.as_f64().is_some_and(|number| number == 0.0),
        Some(Value::String(value)) if value == "0" => true,
        Some(Value::String(value)) => {
            let bytes = value.as_bytes();
            bytes.len() >= 3
                && bytes[0] == b'0'
                && bytes[1] == b'x'
                && bytes[2..].iter().all(|byte| *byte == b'0')
        }
        _ => false,
    }
}

fn hex_bytes(value: &str) -> bool {
    value.len() >= 2
        && value.as_bytes()[0] == b'0'
        && value.as_bytes()[1] == b'x'
        && (value.len() - 2) % 2 == 0
        && value.as_bytes()[2..].iter().all(u8::is_ascii_hexdigit)
}

fn validate_evm_build_result(
    wrapper: &JsonNode,
    swapper_address: &str,
    facts: &DirectionFacts,
) -> BridgeResult<MayanSwiftV2UnsignedTransaction> {
    if provider_string(wrapper, "chainCategory", false)? != "evm"
        || provider_string(wrapper, "quoteType", false)? != "SWIFT"
        || provider_bool(wrapper, "gasless")?
    {
        return Err(bridge_error(BridgeErrorCode::BuildInvalid));
    }
    let transaction = required_node(wrapper, "transaction")?;
    if !matches!(transaction.value, Value::Object(_)) {
        return Err(bridge_error(BridgeErrorCode::BuildInvalid));
    }
    let to = provider_address(transaction, "to", ETHEREUM_FORWARDER)
        .map_err(|_| bridge_error(BridgeErrorCode::BuildInvalid))?;
    if provider_integer(transaction, "chainId")? != 1
        || !numeric_zero(object_value(transaction, "value"))
    {
        return Err(bridge_error(BridgeErrorCode::BuildInvalid));
    }
    let data = provider_string(transaction, "data", false)?.to_ascii_lowercase();
    let selector = expected_forwarder_selector(facts)
        .ok_or_else(|| bridge_error(BridgeErrorCode::BuildInvalid))?;
    let minimum_words = if facts.asset == BridgeAsset::Usdc {
        10
    } else {
        13
    };
    if !hex_bytes(&data) || !data.starts_with(selector) || data.len() < 2 + 8 + minimum_words * 64 {
        return Err(bridge_error(BridgeErrorCode::BuildInvalid));
    }
    Ok(MayanSwiftV2UnsignedTransaction::Evm(
        MayanEvmUnsignedTransaction {
            kind: "evm-unsigned-transaction".to_owned(),
            chain_id: ETHEREUM_CHAIN_ID.to_owned(),
            from: swapper_address.to_owned(),
            to,
            data,
            value: "0".to_owned(),
        },
    ))
}

fn validate_solana_build_result(
    wrapper: &JsonNode,
    swapper_address: &str,
) -> BridgeResult<MayanSwiftV2UnsignedTransaction> {
    if provider_string(wrapper, "chainCategory", false)? != "svm"
        || provider_string(wrapper, "quoteType", false)? != "SWIFT"
    {
        return Err(bridge_error(BridgeErrorCode::BuildInvalid));
    }
    if let Some(gasless) = object_value(wrapper, "gasless") {
        if !gasless.is_null() && gasless != &Value::Bool(false) {
            return Err(bridge_error(BridgeErrorCode::BuildInvalid));
        }
    }
    let encoded = provider_string(wrapper, "transaction", false)?;
    let encoded = validate_solana_transaction(&encoded, swapper_address)?;
    Ok(MayanSwiftV2UnsignedTransaction::Solana(
        MayanSolanaUnsignedTransaction {
            kind: "solana-v0-unsigned-transaction".to_owned(),
            chain_id: SOLANA_CHAIN_ID.to_owned(),
            fee_payer: swapper_address.to_owned(),
            transaction_base64: encoded,
        },
    ))
}

pub(super) fn validate_build_response(
    response: &ProviderResponse,
    quote: &MayanSwiftV2Quote,
    facts: &DirectionFacts,
    swapper_address: &str,
) -> BridgeResult<MayanSwiftV2Build> {
    if object_value(&response.root, "success") != Some(&Value::Bool(true)) {
        return Err(bridge_error(BridgeErrorCode::BuildInvalid));
    }
    let wrapper = required_node(&response.root, "transaction")?;
    if !matches!(wrapper.value, Value::Object(_)) {
        return Err(bridge_error(BridgeErrorCode::BuildInvalid));
    }
    if let Some(signers) = object_value(wrapper, "signers") {
        if !signers.is_null() && (!signers.as_array().is_some_and(Vec::is_empty)) {
            return Err(bridge_error(BridgeErrorCode::BuildInvalid));
        }
    }
    if let Some(swap_message) = object_value(wrapper, "swapMessageV0Params") {
        if !swap_message.is_null() {
            return Err(bridge_error(BridgeErrorCode::BuildInvalid));
        }
    }
    let transaction = if facts.source_chain_id == ETHEREUM_CHAIN_ID {
        validate_evm_build_result(wrapper, swapper_address, facts)?
    } else {
        validate_solana_build_result(wrapper, swapper_address)?
    };
    let allowance = if facts.source_chain_id == ETHEREUM_CHAIN_ID {
        Some(MayanSwiftV2Allowance {
            token_deployment_id: facts.source_token_deployment_id.to_owned(),
            token_address: facts.source_token_address.to_owned(),
            owner: swapper_address.to_owned(),
            spender: ETHEREUM_FORWARDER.to_owned(),
            required_amount: quote.amount_in.clone(),
        })
    } else {
        None
    };
    Ok(MayanSwiftV2Build {
        build_kind: "mayan-swift-v2-unsigned".to_owned(),
        provider_id: "mayan-swift-v2".to_owned(),
        quote: quote.clone(),
        source_chain_id: quote.source_chain_id.clone(),
        destination_chain_id: quote.destination_chain_id.clone(),
        transaction,
        allowance,
        validation: MayanSwiftV2BuildValidation {
            level: "structural".to_owned(),
            quote_signature_locally_verified: false,
            transaction_semantics_locally_verified: false,
            settlement_locally_verified: false,
        },
        raw_provider_build_json: response.text.clone(),
    })
}
