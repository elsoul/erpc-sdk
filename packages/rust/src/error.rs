use std::{fmt, str::FromStr};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::shared::limits::Interrupted;

/// Result type returned by this crate.
pub type Result<T> = std::result::Result<T, ErpcError>;

/// Stable category for an SDK error.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ErpcErrorCode {
    /// A caller-provided cancellation token was cancelled.
    Aborted,
    /// A locally enforced batch policy was violated.
    BatchPolicy,
    /// Client configuration was invalid.
    Config,
    /// A requested service has no configured transport.
    NotConfigured,
    /// An HTTP response had a non-success status.
    Http,
    /// A response did not satisfy the ERPC contract.
    InvalidResponse,
    /// A JSON-RPC error response was returned.
    Rpc,
    /// A request exceeded its timeout.
    Timeout,
    /// A connection failed or ended, or a subscription missed notifications.
    Transport,
}

/// Wire representation of a JSON-RPC error object.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct JsonRpcErrorObject {
    /// Numeric JSON-RPC error code.
    pub code: i64,
    /// Public error message, with the configured credential redacted.
    pub message: String,
    /// Optional structured error data.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

/// All errors produced by the SDK.
#[derive(Debug, thiserror::Error)]
pub enum ErpcError {
    /// A caller cancelled the request.
    #[error("ERPC request was aborted")]
    Aborted,
    /// A batch violates a server boundary that must remain intact.
    #[error("{0}")]
    BatchPolicy(String),
    /// Invalid client configuration.
    #[error("{0}")]
    Config(String),
    /// A requested namespace has no configured transport.
    #[error("ERPC namespace '{0}' is not configured")]
    NotConfigured(String),
    /// Non-success HTTP response.
    #[error("ERPC request failed with HTTP {status}{}", key_advice(*.status))]
    Http {
        /// HTTP status code.
        status: u16,
    },
    /// Malformed or contract-incompatible response.
    #[error("{0}")]
    InvalidResponse(String),
    /// JSON-RPC error returned by ERPC.
    #[error("{message}")]
    JsonRpc {
        /// Numeric JSON-RPC error code.
        code: i64,
        /// Redacted server message.
        message: String,
        /// Redacted optional server data.
        data: Option<Value>,
    },
    /// Request timeout.
    #[error("ERPC request timed out after {timeout_ms}ms")]
    Timeout {
        /// Configured timeout in milliseconds.
        timeout_ms: u64,
    },
    /// Sanitized network or WebSocket failure, or notifications that a subscription has
    /// missed: see [`close_code`](Self::close_code) and
    /// [`missed_notifications`](Self::missed_notifications).
    #[error("{0}")]
    Transport(String),
}

impl ErpcError {
    /// Returns a stable error category.
    #[must_use]
    pub const fn code(&self) -> ErpcErrorCode {
        match self {
            Self::Aborted => ErpcErrorCode::Aborted,
            Self::BatchPolicy(_) => ErpcErrorCode::BatchPolicy,
            Self::Config(_) => ErpcErrorCode::Config,
            Self::NotConfigured(_) => ErpcErrorCode::NotConfigured,
            Self::Http { .. } => ErpcErrorCode::Http,
            Self::InvalidResponse(_) => ErpcErrorCode::InvalidResponse,
            Self::JsonRpc { .. } => ErpcErrorCode::Rpc,
            Self::Timeout { .. } => ErpcErrorCode::Timeout,
            Self::Transport(_) => ErpcErrorCode::Transport,
        }
    }

    /// Returns the HTTP status with which the endpoint refused a request or a WebSocket.
    ///
    /// A refused WebSocket is an [`ErpcError::Transport`], which has no field for the status.
    #[must_use]
    pub fn http_status(&self) -> Option<u16> {
        match self {
            Self::Http { status } => Some(*status),
            Self::Transport(message) => number_after(message, HTTP_STATUS),
            _ => None,
        }
    }

    /// Returns the code with which the server closed a WebSocket connection, such as 1008 if
    /// it does not allow the connection any more. The message has the reason that came with it.
    #[must_use]
    pub fn close_code(&self) -> Option<u16> {
        match self {
            Self::Transport(message) => number_after(message, CLOSE_CODE),
            _ => None,
        }
    }

    /// Returns how many notifications a subscription has dropped, because the program did not
    /// read them in time. The subscription is still open then.
    ///
    /// This is `None` for any other error. When a subscription returns another
    /// [`ErpcError::Transport`], it has ended.
    #[must_use]
    pub fn missed_notifications(&self) -> Option<usize> {
        match self {
            Self::Transport(message) => number_after(message, MISSED),
            _ => None,
        }
    }
}

/// The words before the number in the message of an [`ErpcError::Transport`].
pub(crate) const HTTP_STATUS: &str = "HTTP ";
pub(crate) const CLOSE_CODE: &str = " closed with code ";
pub(crate) const MISSED: &str = "ERPC WebSocket subscription missed ";

fn number_after<N: FromStr>(message: &str, words: &str) -> Option<N> {
    let (before, number) = message.split_once(words)?;
    if before.contains(CLOSE_CODE) {
        return None; // The server has written this part.
    }
    let mut parts = number.split(|character: char| !character.is_ascii_digit());
    parts.next()?.parse().ok()
}

pub(crate) fn invalid_response(message: impl Into<String>) -> ErpcError {
    ErpcError::InvalidResponse(message.into())
}

/// ERPC has RPC keys and API keys, and a node of the caller has its own key.
const fn key_advice(status: u16) -> &'static str {
    if status == 401 {
        "; check the key for this endpoint"
    } else {
        ""
    }
}

/// Names why no answer arrived. The library's error is not kept, because it may
/// hold the request URL.
pub(crate) fn transport(error: &reqwest::Error, message: &str) -> ErpcError {
    // An answer that cannot be decoded fails with the same kinds as the TLS library.
    let answered = error.is_body() || error.is_decode();
    connection_failed(message, transport_reason(error, answered))
}

pub(crate) fn connection_failed(message: &str, reason: Option<&str>) -> ErpcError {
    ErpcError::Transport(match reason {
        Some(reason) => format!("{message}: {reason}"),
        None => message.to_owned(),
    })
}

pub(crate) const CLOSED: &str = "the connection was closed before the answer was complete";
pub(crate) const HOST_NOT_FOUND: &str = "the host name was not found";

pub(crate) fn transport_reason(
    error: &(dyn std::error::Error + 'static),
    answered: bool,
) -> Option<&'static str> {
    use std::io::ErrorKind;

    std::iter::successors(Some(error), |error| error.source()).find_map(|error| {
        // The HTTP library has no public type for these two.
        match error.to_string().as_str() {
            "dns error" => return Some(HOST_NOT_FOUND),
            "connection closed before message completed" => return Some(CLOSED),
            _ => {}
        }
        match error.downcast_ref::<std::io::Error>()?.kind() {
            ErrorKind::ConnectionRefused => Some("the connection was refused"),
            ErrorKind::HostUnreachable | ErrorKind::NetworkUnreachable => {
                Some("the network is unreachable")
            }
            ErrorKind::BrokenPipe | ErrorKind::ConnectionReset | ErrorKind::UnexpectedEof => {
                Some(CLOSED)
            }
            // The TLS library wraps its own errors in these two.
            ErrorKind::InvalidData | ErrorKind::Other if !answered => {
                Some("the TLS connection failed")
            }
            _ => None,
        }
    })
}

pub(crate) fn timeout(duration: std::time::Duration) -> ErpcError {
    let millis = u64::try_from(duration.as_millis()).unwrap_or(u64::MAX);
    ErpcError::Timeout { timeout_ms: millis }
}

pub(crate) fn interrupted(reason: Interrupted) -> ErpcError {
    match reason {
        Interrupted::Aborted => ErpcError::Aborted,
        Interrupted::TimedOut(limit) => timeout(limit),
    }
}

/// Refuses a call of a namespace that has neither a key nor an endpoint.
pub(crate) fn require_configured(configured: bool, namespace: &str) -> Result<()> {
    if configured {
        Ok(())
    } else {
        Err(ErpcError::NotConfigured(namespace.to_owned()))
    }
}

fn encoded_variants(credential: &str) -> Vec<String> {
    if credential.is_empty() {
        return Vec::new();
    }
    let mut values = vec![credential.to_owned()];
    let query_encoded: String =
        url::form_urlencoded::byte_serialize(credential.as_bytes()).collect();
    let component_encoded = credential
        .as_bytes()
        .iter()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(byte) {
                char::from(*byte).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect::<String>();
    for encoded in [query_encoded, component_encoded] {
        if !encoded.is_empty() && !values.contains(&encoded) {
            values.push(encoded);
        }
    }
    values.sort_by_key(|right| std::cmp::Reverse(right.len()));
    values
}

pub(crate) fn redaction_variants(secrets: &[String]) -> Vec<String> {
    let mut variants = secrets
        .iter()
        .flat_map(|secret| encoded_variants(secret))
        .collect::<Vec<_>>();
    variants.sort_by_key(|value| std::cmp::Reverse(value.len()));
    variants.dedup();
    variants
}

pub(crate) fn redact_text_with_variants(value: &str, variants: &[String]) -> String {
    // Escaped text such as `%3Dvalue` hides where a word starts.
    let whole_words = !value.contains(['%', '\\']);
    variants.iter().fold(value.to_owned(), |result, variant| {
        redact_variant(&result, variant, whole_words)
    })
}

/// A value of this length or more is redacted inside a longer word too. A
/// shorter one is redacted only where it stands alone.
pub(crate) const UNBOUNDED_VARIANT_LEN: usize = 8;

/// Removes one variant, folding only the case of hex digits in percent escapes.
///
/// With `whole_words`, a variant under eight bytes must stand alone: a chain ID
/// in a path, for example, also occurs inside revert data.
fn redact_variant(value: &str, variant: &str, whole_words: bool) -> String {
    let (bytes, pattern) = (value.as_bytes(), variant.as_bytes());
    let is_word = |byte: &u8| byte.is_ascii_alphanumeric() || *byte == b'_';
    let mut result = String::with_capacity(value.len());
    let (mut copied, mut start) = (0, 0);
    while start + pattern.len() <= bytes.len() {
        let end = start + pattern.len();
        let inside_word = whole_words
            && pattern.len() < UNBOUNDED_VARIANT_LEN
            && (bytes[..start].last().is_some_and(is_word) || bytes.get(end).is_some_and(is_word));
        if !inside_word && percent_escape_pattern_matches(&bytes[start..end], pattern) {
            result.push_str(&value[copied..start]);
            result.push_str("[REDACTED]");
            start = end;
            copied = end;
        } else {
            start += 1;
        }
    }
    result.push_str(&value[copied..]);
    result
}

fn percent_escape_pattern_matches(candidate: &[u8], pattern: &[u8]) -> bool {
    let mut index = 0;
    while index < pattern.len() {
        if index + 2 < pattern.len()
            && pattern[index] == b'%'
            && pattern[index + 1].is_ascii_hexdigit()
            && pattern[index + 2].is_ascii_hexdigit()
        {
            if candidate[index] != b'%'
                || !candidate[index + 1].eq_ignore_ascii_case(&pattern[index + 1])
                || !candidate[index + 2].eq_ignore_ascii_case(&pattern[index + 2])
            {
                return false;
            }
            index += 3;
        } else {
            if candidate[index] != pattern[index] {
                return false;
            }
            index += 1;
        }
    }
    true
}

fn redact_value_with_variants(value: Value, variants: &[String], depth: usize) -> Value {
    if depth >= 32 {
        return Value::String("[REDACTED]".to_owned());
    }
    match value {
        Value::String(value) => Value::String(redact_text_with_variants(&value, variants)),
        Value::Array(values) => Value::Array(
            values
                .into_iter()
                .map(|value| redact_value_with_variants(value, variants, depth + 1))
                .collect(),
        ),
        Value::Object(values) => Value::Object(
            values
                .into_iter()
                .map(|(key, value)| {
                    (
                        redact_text_with_variants(&key, variants),
                        redact_value_with_variants(value, variants, depth + 1),
                    )
                })
                .collect(),
        ),
        other => other,
    }
}

pub(crate) fn rpc_error_with_secrets(error: JsonRpcErrorObject, secrets: &[String]) -> ErpcError {
    let variants = redaction_variants(secrets);
    ErpcError::JsonRpc {
        code: error.code,
        message: redact_text_with_variants(&error.message, &variants),
        data: error
            .data
            .map(|value| redact_value_with_variants(value, &variants, 0)),
    }
}

impl fmt::Display for ErpcErrorCode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let code = match self {
            Self::Aborted => "ERPC_ABORTED",
            Self::BatchPolicy => "ERPC_BATCH_POLICY",
            Self::Config => "ERPC_CONFIG",
            Self::NotConfigured => "ERPC_NOT_CONFIGURED",
            Self::Http => "ERPC_HTTP",
            Self::InvalidResponse => "ERPC_INVALID_RESPONSE",
            Self::Rpc => "ERPC_RPC",
            Self::Timeout => "ERPC_TIMEOUT",
            Self::Transport => "ERPC_TRANSPORT",
        };
        formatter.write_str(code)
    }
}
