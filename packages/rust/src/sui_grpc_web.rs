//! Private binary gRPC-Web transport for the bounded Sui API.

mod frames;

use std::{pin::pin, time::Duration};

use reqwest::{
    Client, Response,
    header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue},
};
use url::Url;

use self::frames::{
    GrpcStatus, TRAILER_LIMIT, decode_status_message, invalid_framing, read_trailer, split_frames,
};
use crate::{
    ErpcError, JsonRpcErrorObject, Result,
    config::{
        endpoint_with_path, hosted_redaction_secrets, origin, redaction_secrets_for_endpoint,
    },
    error::{interrupted, invalid_response, require_configured, rpc_error_with_secrets, transport},
    rpc::RequestOptions,
    shared::{http::limited_body, limits::limited},
};

pub(crate) use frames::{FRAME_HEADER_LEN, frame_request};

/// Binary gRPC-Web content type required by the Sui endpoint.
pub(crate) const SUI_GRPC_WEB_CONTENT_TYPE: &str = "application/grpc-web+proto";
const RESPONSE_LIMIT: usize = 8 * 1024 * 1024;

const TRANSPORT_SEND_ERROR: &str = "Unable to reach Sui gRPC-Web endpoint";
const TRANSPORT_READ_ERROR: &str = "Unable to read Sui gRPC-Web response";

/// A credential-safe Sui binary gRPC-Web transport.
pub(crate) struct SuiGrpcWebTransport {
    base_url: Url,
    headers: HeaderMap,
    redaction_secrets: Vec<String>,
    timeout: Duration,
    client: Client,
    configured: bool,
}

impl SuiGrpcWebTransport {
    /// Creates a hosted ERPC transport with bearer authentication.
    pub(crate) fn new_hosted(
        api_key: String,
        base_url: Url,
        headers: HeaderMap,
        timeout: Duration,
        client: Client,
    ) -> crate::Result<SuiGrpcWebTransport> {
        if api_key.is_empty() {
            return Err(ErpcError::Config(
                "Sui gRPC-Web API key is invalid".to_owned(),
            ));
        }
        let redaction_secrets = hosted_redaction_secrets(&api_key, &base_url, &headers);
        let mut headers = headers;
        let mut bearer = Vec::with_capacity("Bearer ".len() + api_key.len());
        bearer.extend_from_slice(b"Bearer ");
        bearer.extend(api_key.into_bytes());
        let value = HeaderValue::from_bytes(&bearer)
            .map_err(|_| ErpcError::Config("Sui gRPC-Web API key is invalid".to_owned()))?;
        headers.insert(AUTHORIZATION, value);
        set_protocol_headers(&mut headers);
        Ok(Self {
            base_url,
            headers,
            redaction_secrets,
            timeout,
            client,
            configured: true,
        })
    }

    /// Creates a caller-owned direct binary gRPC-Web transport.
    pub(crate) fn new_direct(
        base_url: Url,
        mut headers: HeaderMap,
        timeout: Duration,
        client: Client,
    ) -> SuiGrpcWebTransport {
        let redaction_secrets = redaction_secrets_for_endpoint(&base_url, &headers);
        set_protocol_headers(&mut headers);
        Self {
            base_url,
            headers,
            redaction_secrets,
            timeout,
            client,
            configured: true,
        }
    }

    /// Creates a local, non-networking transport for an unconfigured namespace.
    pub(crate) fn unavailable(timeout: Duration, client: Client) -> SuiGrpcWebTransport {
        Self {
            base_url: Url::parse("http://127.0.0.1/").expect("static unavailable URL"),
            headers: HeaderMap::new(),
            redaction_secrets: Vec::new(),
            timeout,
            client,
            configured: false,
        }
    }

    /// Returns only the configured origin and a root slash.
    pub(crate) fn endpoint(&self) -> String {
        if !self.configured {
            return String::new();
        }
        origin(self.base_url.as_str()).unwrap_or_default()
    }

    /// Posts one request and returns the response message. A gRPC status other
    /// than 0 is the server's error.
    pub(crate) async fn execute(
        &self,
        method: &'static str,
        body: &[u8],
        options: &RequestOptions,
    ) -> Result<Vec<u8>> {
        require_configured(self.configured, "sui.grpc")?;
        let url = endpoint_with_path(&self.base_url, method);
        let client = self.client.clone();
        let headers = self.headers.clone();
        let request_body = body.to_vec();
        let operation = async move {
            let response = client
                .post(url)
                .headers(headers)
                .body(request_body)
                .send()
                .await
                .map_err(|error| transport(&error, TRANSPORT_SEND_ERROR))?;
            if response.status().as_u16() != 200 {
                return Err(ErpcError::Http {
                    status: response.status().as_u16(),
                });
            }
            validate_content_type(&response)?;
            let header_status = GrpcStatus::from_headers(response.headers());
            let body = limited_body(response, RESPONSE_LIMIT)
                .await
                .map_err(|error| transport(&error, TRANSPORT_READ_ERROR))?
                .ok_or_else(|| invalid_response("Sui gRPC-Web response is too large"))?;
            // A server that fails before the first frame may send the status as HTTP headers.
            if let Some(status) = header_status.filter(|_| body.is_empty()) {
                self.check_status(&status)?;
            }
            let (data, trailer) = split_frames(&body)?;
            self.check_status(&read_trailer(trailer)?)?;
            data.map(<[u8]>::to_vec).ok_or_else(invalid_framing)
        };
        limited(self.timeout, options.cancellation.as_ref(), pin!(operation))
            .await
            .map_err(interrupted)?
    }

    fn check_status(&self, status: &GrpcStatus) -> Result<()> {
        if status.code == "0" {
            return Ok(());
        }
        let code = &status.code;
        let valid = (1..=9).contains(&code.len())
            && !code.starts_with('0')
            && code.bytes().all(|byte| byte.is_ascii_digit());
        if status.message.len() > TRAILER_LIMIT {
            return Err(invalid_response(
                "Sui gRPC-Web response trailer is too large",
            ));
        }
        match code.parse() {
            Ok(code) if valid => Err(rpc_error_with_secrets(
                JsonRpcErrorObject {
                    code,
                    message: decode_status_message(&status.message),
                    data: None,
                },
                &self.redaction_secrets,
            )),
            _ => Err(invalid_response("Sui gRPC-Web response status is invalid")),
        }
    }
}

fn set_protocol_headers(headers: &mut HeaderMap) {
    headers.insert(
        CONTENT_TYPE,
        HeaderValue::from_static(SUI_GRPC_WEB_CONTENT_TYPE),
    );
    headers.insert(ACCEPT, HeaderValue::from_static(SUI_GRPC_WEB_CONTENT_TYPE));
    headers.insert(
        reqwest::header::HeaderName::from_static("x-grpc-web"),
        HeaderValue::from_static("1"),
    );
}

fn validate_content_type(response: &Response) -> Result<()> {
    let mut values = response.headers().get_all(CONTENT_TYPE).iter();
    let Some(value) = values.next() else {
        return Err(invalid_response(
            "Sui gRPC-Web response content type is invalid",
        ));
    };
    if values.next().is_some()
        || value.to_str().is_err()
        || value.to_str().ok() != Some(SUI_GRPC_WEB_CONTENT_TYPE)
    {
        return Err(invalid_response(
            "Sui gRPC-Web response content type is invalid",
        ));
    }
    Ok(())
}
