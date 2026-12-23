//! Calls to the provider, and the size limit of a response.

use std::pin::pin;

use reqwest::{Response, header::HeaderValue};
use tokio_util::sync::CancellationToken;
use url::Url;

use super::{
    client::MayanSwiftV2BridgeClient,
    errors::{BridgeErrorCode, BridgeResult, bridge_error, bridge_error_status, interrupted},
    strict_json::{ProviderResponse, parse_provider_response},
};
use crate::shared::{http::limited_body, limits::limited};

pub(super) const MAX_RESPONSE_BYTES: usize = 1024 * 1024;

#[derive(Clone, Copy)]
pub(super) enum ProviderOperation {
    Quote,
    Build,
    Status,
}

impl MayanSwiftV2BridgeClient {
    pub(super) async fn provider_json(
        &self,
        endpoint: Url,
        method: reqwest::Method,
        body: Option<String>,
        include_builder_key: bool,
        operation: ProviderOperation,
        cancellation: Option<&CancellationToken>,
    ) -> BridgeResult<ProviderResponse> {
        let mut request = self
            .config
            .http_client
            .request(method, endpoint)
            .header(reqwest::header::ACCEPT, "application/json");
        if let Some(body) = body {
            request = request
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(body);
        }
        if include_builder_key {
            if let Some(key) = &self.config.builder_api_key {
                let key = HeaderValue::from_str(key)
                    .map_err(|_| bridge_error(BridgeErrorCode::InvalidArgument))?;
                request = request.header("x-api-key", key);
            }
        }
        let operation = async {
            let response = request
                .send()
                .await
                .map_err(|_| bridge_error(BridgeErrorCode::ProviderTransport))?;
            let status = response.status().as_u16();
            if matches!(operation, ProviderOperation::Status) && status == 404 {
                return Err(bridge_error_status(BridgeErrorCode::StatusNotFound, status));
            }
            if (300..400).contains(&status) {
                return Err(bridge_error_status(
                    BridgeErrorCode::ProviderTransport,
                    status,
                ));
            }
            if matches!(operation, ProviderOperation::Build) && (status == 401 || status == 403) {
                return Err(bridge_error_status(
                    BridgeErrorCode::ProviderAuthRequired,
                    status,
                ));
            }
            if status != 200 && status != 201 {
                return Err(bridge_error_status(BridgeErrorCode::ProviderHttp, status));
            }
            let body = read_text(
                response,
                BridgeErrorCode::ProviderTransport,
                BridgeErrorCode::ProviderInvalidResponse,
            )
            .await?;
            parse_provider_response(body)
        };
        limited(self.config.timeout, cancellation, pin!(operation))
            .await
            .map_err(interrupted)?
    }
}

/// Reads a response body as text of at most [`MAX_RESPONSE_BYTES`].
pub(crate) async fn read_text(
    response: Response,
    unreadable: BridgeErrorCode,
    invalid: BridgeErrorCode,
) -> BridgeResult<String> {
    limited_body(response, MAX_RESPONSE_BYTES)
        .await
        .map_err(|_| bridge_error(unreadable))?
        .and_then(|body| String::from_utf8(body).ok())
        .ok_or_else(|| bridge_error(invalid))
}

pub(super) fn percent_encode_path_segment(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}
