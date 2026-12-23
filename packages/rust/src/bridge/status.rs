//! Reads the status of a transfer.

use serde_json::Value;

use super::{
    errors::BridgeResult,
    provider_quote_fields::{provider_invalid, provider_string},
    strict_json::{ProviderResponse, object_value},
    types::{MayanSwiftV2Status, MayanSwiftV2StatusRequest},
};

pub(super) fn status_from_response(
    response: &ProviderResponse,
    request: &(MayanSwiftV2StatusRequest, String),
) -> BridgeResult<MayanSwiftV2Status> {
    if !matches!(response.root.value, Value::Object(_)) {
        return provider_invalid();
    }
    let provider_client_status = provider_string(&response.root, "clientStatus", false)?;
    if provider_client_status.len() > 128 {
        return provider_invalid();
    }
    let provider_status = match object_value(&response.root, "status") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) if value.len() <= 1024 => Some(value.clone()),
        _ => return provider_invalid(),
    };
    let state = match provider_client_status.as_str() {
        "INPROGRESS" => "in-progress",
        "COMPLETED" => "completed",
        "REFUNDED" => "refunded",
        _ => "unknown",
    };
    Ok(MayanSwiftV2Status {
        status_kind: "mayan-explorer-index".to_owned(),
        provider_id: "mayan-swift-v2".to_owned(),
        source_chain_id: request.0.source_chain_id.clone(),
        source_transaction_hash: request.1.clone(),
        state: state.to_owned(),
        provider_client_status,
        provider_status,
        status_verification: "provider-indexed-not-locally-verified".to_owned(),
        raw_provider_status_json: response.text.clone(),
    })
}
