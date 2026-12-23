//! Private binary gRPC-Web transport for the bounded Sui API.

mod frames;

use std::time::Duration;

use futures_util::StreamExt;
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
    config::{hosted_redaction_secrets, redaction_secrets_for_endpoint},
    error::{invalid_response, rpc_error_with_secrets, timeout, transport},
    rpc::RequestOptions,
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
        let mut endpoint = self.base_url.clone();
        let _ = endpoint.set_username("");
        let _ = endpoint.set_password(None);
        endpoint.set_path("/");
        endpoint.set_query(None);
        endpoint.set_fragment(None);
        endpoint.to_string()
    }

    /// Posts one request and returns the response message. A gRPC status other
    /// than 0 is the server's error.
    pub(crate) async fn execute(
        &self,
        method: &'static str,
        body: &[u8],
        options: &RequestOptions,
    ) -> Result<Vec<u8>> {
        self.ensure_configured()?;
        if let Some(cancellation) = &options.cancellation {
            if cancellation.is_cancelled() {
                return Err(ErpcError::Aborted);
            }
        }
        let url = append_method(&self.base_url, method);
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
            let body = read_bounded_body(response).await?;
            // A server that fails before the first frame may send the status as HTTP headers.
            if let Some(status) = header_status.filter(|_| body.is_empty()) {
                self.check_status(&status)?;
            }
            let (data, trailer) = split_frames(&body)?;
            self.check_status(&read_trailer(trailer)?)?;
            data.map(<[u8]>::to_vec).ok_or_else(invalid_framing)
        };
        let timed = tokio::time::timeout(self.timeout, operation);
        if let Some(cancellation) = &options.cancellation {
            tokio::select! {
                biased;
                () = cancellation.cancelled() => Err(ErpcError::Aborted),
                result = timed => result.map_err(|_| timeout(self.timeout))?,
            }
        } else {
            timed.await.map_err(|_| timeout(self.timeout))?
        }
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

    fn ensure_configured(&self) -> Result<()> {
        if self.configured {
            Ok(())
        } else {
            Err(ErpcError::NotConfigured("sui.grpc".to_owned()))
        }
    }
}

impl Clone for SuiGrpcWebTransport {
    fn clone(&self) -> Self {
        Self {
            base_url: self.base_url.clone(),
            headers: self.headers.clone(),
            redaction_secrets: self.redaction_secrets.clone(),
            timeout: self.timeout,
            client: self.client.clone(),
            configured: self.configured,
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

fn append_method(base_url: &Url, method: &str) -> Url {
    let mut url = base_url.clone();
    let prefix = url.path().trim_end_matches('/');
    let method = method.trim_start_matches('/');
    let joined = if prefix.is_empty() {
        format!("/{method}")
    } else {
        format!("{prefix}/{method}")
    };
    url.set_path(&joined);
    url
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

async fn read_bounded_body(response: Response) -> Result<Vec<u8>> {
    let mut stream = response.bytes_stream();
    let mut body = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| transport(&error, TRANSPORT_READ_ERROR))?;
        let next_len = body
            .len()
            .checked_add(chunk.len())
            .ok_or_else(|| invalid_response("Sui gRPC-Web response is too large"))?;
        if next_len > RESPONSE_LIMIT {
            return Err(invalid_response("Sui gRPC-Web response is too large"));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}
