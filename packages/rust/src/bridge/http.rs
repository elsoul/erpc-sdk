//! Calls to the provider: the endpoint path, the time limit, cancellation, and the response size limit.

use reqwest::{Response, header::HeaderValue};
use tokio_util::sync::CancellationToken;
use url::Url;

use super::{
    client::MayanSwiftV2BridgeClient,
    errors::{BridgeErrorCode, BridgeResult, bridge_error, bridge_error_status},
    strict_json::{ProviderResponse, parse_provider_response},
};

pub(super) const MAX_RESPONSE_BYTES: usize = 1024 * 1024;

pub(super) fn endpoint_with_path(base: &Url, path: &str) -> Url {
    let mut endpoint = base.clone();
    let prefix = endpoint.path().trim_end_matches('/');
    endpoint.set_path(&format!("{prefix}/{}", path.trim_start_matches('/')));
    endpoint
}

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
        if cancellation.is_some_and(CancellationToken::is_cancelled) {
            return Err(bridge_error(BridgeErrorCode::Aborted));
        }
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
            let body = read_response_body(response).await?;
            parse_provider_response(body)
        };
        let timed = tokio::time::timeout(self.config.timeout, operation);
        if let Some(cancellation) = cancellation {
            tokio::select! {
                biased;
                () = cancellation.cancelled() => Err(bridge_error(BridgeErrorCode::Aborted)),
                result = timed => result.map_err(|_| bridge_error(BridgeErrorCode::Timeout))?,
            }
        } else {
            timed
                .await
                .map_err(|_| bridge_error(BridgeErrorCode::Timeout))?
        }
    }
}

async fn read_response_body(mut response: Response) -> BridgeResult<String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| bridge_error(BridgeErrorCode::ProviderTransport))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse));
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| bridge_error(BridgeErrorCode::ProviderInvalidResponse))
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
