//! Private binary gRPC-Web transport for the bounded Sui API.

use std::time::Duration;

use futures_util::StreamExt;
use percent_encoding::percent_decode_str;
use reqwest::{
    Client, Response,
    header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue},
};
use url::Url;

use crate::{
    ErpcError, JsonRpcErrorObject, Result,
    config::{redaction_secrets_for_endpoint, redaction_secrets_for_headers},
    error::{invalid_response, rpc_error_with_secrets, timeout},
    rpc::RequestOptions,
};

/// Binary gRPC-Web content type required by the Sui endpoint.
pub(crate) const SUI_GRPC_WEB_CONTENT_TYPE: &str = "application/grpc-web+proto";

const REQUEST_LIMIT: usize = 1_048_576;
const RESPONSE_LIMIT: usize = 8 * 1024 * 1024;
const TRAILER_LIMIT: usize = 8 * 1024;
pub(crate) const FRAME_HEADER_LEN: usize = 5;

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
        let mut redaction_secrets = redaction_secrets_for_headers(&headers);
        redaction_secrets.push(api_key.clone());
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
    /// than 0 is an invalid response, or the server's error when
    /// `returns_status` is set.
    pub(crate) async fn execute(
        &self,
        method: &'static str,
        body: &[u8],
        options: &RequestOptions,
        returns_status: bool,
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
                .map_err(|_| ErpcError::Transport(TRANSPORT_SEND_ERROR.to_owned()))?;
            if response.status().as_u16() != 200 {
                return Err(ErpcError::Http {
                    status: response.status().as_u16(),
                });
            }
            validate_content_type(&response)?;
            let header_status = GrpcStatus::from_headers(response.headers());
            let body = read_bounded_body(response).await?;
            // A server that fails before the first frame may send the status as HTTP headers.
            if let Some(status) = header_status.filter(|_| returns_status && body.is_empty()) {
                self.check_status(&status, returns_status)?;
            }
            let (data, trailer) = split_frames(&body)?;
            if data.is_none() && !returns_status {
                return Err(invalid_framing());
            }
            self.check_status(&read_trailer(trailer)?, returns_status)?;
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

    fn check_status(&self, status: &GrpcStatus, returns_status: bool) -> Result<()> {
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
            Ok(code) if valid && returns_status => Err(rpc_error_with_secrets(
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
        let chunk = chunk.map_err(|_| ErpcError::Transport(TRANSPORT_READ_ERROR.to_owned()))?;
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

fn invalid_framing() -> ErpcError {
    invalid_response("Sui gRPC-Web response framing is invalid")
}

/// Splits a body into its data frame, if there is one, and its trailer.
fn split_frames(body: &[u8]) -> Result<(Option<&[u8]>, &[u8])> {
    let (data, trailer) = if body.first() == Some(&0) {
        let end = frame_end(body)?;
        let data = body
            .get(FRAME_HEADER_LEN..end)
            .ok_or_else(invalid_framing)?;
        (Some(data), &body[end..])
    } else {
        (None, body)
    };
    if trailer.first() != Some(&0x80) {
        return Err(invalid_framing());
    }
    let end = frame_end(trailer)?;
    if end - FRAME_HEADER_LEN > TRAILER_LIMIT {
        return Err(invalid_response(
            "Sui gRPC-Web response trailer is too large",
        ));
    }
    if end != trailer.len() {
        return Err(invalid_framing());
    }
    Ok((data, &trailer[FRAME_HEADER_LEN..]))
}

/// Returns where the frame at the start of `bytes` says it ends.
fn frame_end(bytes: &[u8]) -> Result<usize> {
    let Some(&[_, a, b, c, d]) = bytes.first_chunk::<FRAME_HEADER_LEN>() else {
        return Err(invalid_framing());
    };
    usize::try_from(u32::from_be_bytes([a, b, c, d]))
        .ok()
        .and_then(|length| length.checked_add(FRAME_HEADER_LEN))
        .ok_or_else(invalid_framing)
}

struct GrpcStatus {
    code: String,
    message: String,
}

impl GrpcStatus {
    fn from_headers(headers: &HeaderMap) -> Option<Self> {
        let text = |name| {
            let values = headers.get_all(name).iter();
            let values = values.map(|value| String::from_utf8_lossy(value.as_bytes()));
            values.collect::<Vec<_>>().join(", ")
        };
        headers.contains_key("grpc-status").then(|| Self {
            code: text("grpc-status"),
            message: text("grpc-message"),
        })
    }
}

fn read_trailer(trailer: &[u8]) -> Result<GrpcStatus> {
    let trailer = std::str::from_utf8(trailer)
        .map_err(|_| invalid_response("Sui gRPC-Web response trailer is invalid"))?;
    if !trailer.ends_with("\r\n") {
        return Err(invalid_response("Sui gRPC-Web response trailer is invalid"));
    }
    let mut status = None;
    let mut message = "";
    for line in trailer.split_terminator("\r\n") {
        let Some((name, value)) = line.split_once(':') else {
            return Err(invalid_response("Sui gRPC-Web response trailer is invalid"));
        };
        if !is_header_name(name)
            || value
                .chars()
                .any(|character| character.is_control() && character != '\t')
        {
            return Err(invalid_response("Sui gRPC-Web response trailer is invalid"));
        }
        let value = value.trim_matches([' ', '\t']);
        if name == "grpc-status" {
            if status.replace(value).is_some() {
                return Err(invalid_response("Sui gRPC-Web response status is invalid"));
            }
        } else if name == "grpc-message" {
            message = value;
        }
    }
    let code = status.ok_or_else(|| invalid_response("Sui gRPC-Web response status is missing"))?;
    Ok(GrpcStatus {
        code: code.to_owned(),
        message: message.to_owned(),
    })
}

/// Percent-decodes a `grpc-message`, or returns it as sent when it is malformed.
fn decode_status_message(message: &str) -> String {
    let well_formed = message.split('%').skip(1).all(|part| {
        let hex = part.as_bytes().get(..2);
        hex.is_some_and(|hex| hex.iter().all(u8::is_ascii_hexdigit))
    });
    match percent_decode_str(message).decode_utf8() {
        Ok(decoded) if well_formed => decoded.into_owned(),
        _ => message.to_owned(),
    }
}

fn is_header_name(name: &str) -> bool {
    !name.is_empty()
        && name.bytes().all(|byte| {
            byte.is_ascii_lowercase()
                || byte.is_ascii_digit()
                || b"!#$%&'*+-.^_|~".contains(&byte)
                || byte == 96
        })
}

/// Frames one protobuf message as one uncompressed gRPC-Web request.
pub(crate) fn frame_request<M: prost::Message>(message: &M) -> Result<Vec<u8>> {
    let payload = message.encode_to_vec();
    let payload_len = u32::try_from(payload.len())
        .map_err(|_| ErpcError::Config("Sui gRPC-Web request is too large".to_owned()))?;
    let frame_len = payload
        .len()
        .checked_add(FRAME_HEADER_LEN)
        .ok_or_else(|| ErpcError::Config("Sui gRPC-Web request is too large".to_owned()))?;
    if frame_len > REQUEST_LIMIT {
        return Err(ErpcError::Config(
            "Sui gRPC-Web request is too large".to_owned(),
        ));
    }
    let mut frame = Vec::with_capacity(frame_len);
    frame.push(0);
    frame.extend_from_slice(&payload_len.to_be_bytes());
    frame.extend_from_slice(&payload);
    Ok(frame)
}
