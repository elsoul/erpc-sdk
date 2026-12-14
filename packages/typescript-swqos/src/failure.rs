//! A Rust error as the plain object the TypeScript layer turns into an error
//! class. The sentences and `next_step` texts are the Rust crate's own.

use std::time::Duration;

use erpc_sdk::swqos::{ConfigError, ConnectError, SendError, SwqosError};
use napi::bindgen_prelude::BigInt;
use napi_derive::napi;

/// `{ ok: false, stage, kind, message, nextStep, ... }`.
#[napi(object)]
pub struct Failure {
    pub ok: bool,
    /// `config`, `check`, `connect`, `send` (or `confirm`, never produced here).
    pub stage: String,
    pub kind: String,
    /// The Rust error's display text, which ends with the next step.
    pub message: String,
    pub next_step: String,
    pub region: Option<String>,
    /// The identity the entry refused.
    pub identity: Option<String>,
    /// Entry-supplied text, already escaped and cut by the Rust crate.
    pub reason: Option<String>,
    /// QUIC or stream code from the peer.
    pub code: Option<BigInt>,
    pub detail: Option<String>,
    pub retry_after_ms: Option<f64>,
    pub after_ms: Option<f64>,
    pub handed_off: Option<bool>,
}

impl Failure {
    fn new(stage: &str, kind: &str, error: &SwqosError) -> Self {
        Self {
            ok: false,
            stage: stage.to_owned(),
            kind: kind.to_owned(),
            message: error.to_string(),
            next_step: error.next_step().to_owned(),
            region: None,
            identity: None,
            reason: None,
            code: None,
            detail: None,
            retry_after_ms: None,
            after_ms: None,
            handed_off: None,
        }
    }

    /// An option the caller passed that no Rust type can hold (an unknown
    /// region or provider name, a timeout out of range). The wording is this
    /// crate's, since the Rust builder takes typed values.
    pub fn invalid_option(message: String, next_step: &str) -> Self {
        Self {
            ok: false,
            stage: "config".to_owned(),
            kind: "invalid_option".to_owned(),
            message: format!("{message}. {next_step}"),
            next_step: next_step.to_owned(),
            region: None,
            identity: None,
            reason: None,
            code: None,
            detail: None,
            retry_after_ms: None,
            after_ms: None,
            handed_off: None,
        }
    }
}

fn millis(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

fn config_failure(inner: &ConfigError, error: &SwqosError) -> Failure {
    let kind = match inner {
        ConfigError::IdentityEnvMissing => "identity_env_missing",
        ConfigError::IdentityFormat { .. } => "identity_format",
        ConfigError::IdentityMismatch { .. } => "identity_mismatch",
        ConfigError::IdentityFile { .. } => "identity_file",
        ConfigError::MissingIdentity => "missing_identity",
        ConfigError::NoRegions => "no_regions",
        ConfigError::DuplicateRegion { .. } => "duplicate_region",
        ConfigError::InvalidNearest { .. } => "invalid_nearest",
        ConfigError::InvalidAddress { .. } => "invalid_address",
        ConfigError::Transport { .. } => "transport",
        _ => "unknown",
    };
    let mut failure = Failure::new("config", kind, error);
    match inner {
        ConfigError::DuplicateRegion { region } | ConfigError::InvalidAddress { region, .. } => {
            failure.region = Some(region.as_str().to_owned());
        }
        ConfigError::Transport { detail } => failure.detail = Some(detail.clone()),
        _ => {}
    }
    failure
}

impl From<&SwqosError> for Failure {
    fn from(error: &SwqosError) -> Self {
        match error {
            SwqosError::Config(inner) => config_failure(inner, error),
            SwqosError::Check(inner) => Self::new("check", inner.kind(), error),
            SwqosError::Connect(inner) => connect_failure(inner, error),
            SwqosError::Send(inner) => send_failure(inner, error),
            _ => Self::new("confirm", "unknown", error),
        }
    }
}

fn connect_failure(inner: &ConnectError, error: &SwqosError) -> Failure {
    let kind = match inner {
        ConnectError::NotAllowlisted { .. } => "not_allowlisted",
        ConnectError::Rejected { .. } => "rejected",
        ConnectError::AlpnMismatch { .. } => "alpn_mismatch",
        ConnectError::Timeout { .. } => "timeout",
        ConnectError::Unreachable { .. } => "unreachable",
        ConnectError::ConnectBudgetExhausted { .. } => "connect_budget_exhausted",
        ConnectError::ServerAuthenticationFailed { .. } => "server_authentication_failed",
        ConnectError::ReopenCancelled { .. } => "reopen_cancelled",
        _ => "unknown",
    };
    let mut failure = Failure::new("connect", kind, error);
    match inner {
        ConnectError::NotAllowlisted {
            region,
            identity,
            reason,
        } => {
            failure.region = Some(region.as_str().to_owned());
            failure.identity = Some(identity.clone());
            failure.reason = Some(reason.clone());
        }
        ConnectError::Rejected {
            region,
            code,
            reason,
        } => {
            failure.region = Some(region.as_str().to_owned());
            failure.code = Some(BigInt::from(*code));
            failure.reason = Some(reason.clone());
        }
        ConnectError::AlpnMismatch { region } | ConnectError::ReopenCancelled { region } => {
            failure.region = Some(region.as_str().to_owned());
        }
        ConnectError::Timeout { region, after } => {
            failure.region = Some(region.as_str().to_owned());
            failure.after_ms = Some(millis(*after));
        }
        ConnectError::Unreachable { region, detail } => {
            failure.region = Some(region.as_str().to_owned());
            failure.detail = Some(detail.clone());
        }
        ConnectError::ConnectBudgetExhausted { retry_after } => {
            failure.retry_after_ms = Some(millis(*retry_after));
        }
        ConnectError::ServerAuthenticationFailed { region, reason } => {
            failure.region = Some(region.as_str().to_owned());
            failure.reason = Some(reason.clone());
        }
        _ => {}
    }
    failure
}

fn send_failure(inner: &SendError, error: &SwqosError) -> Failure {
    let kind = match inner {
        SendError::ConnectionLost { .. } => "connection_lost",
        SendError::StreamStopped { .. } => "stream_stopped",
        SendError::Timeout { .. } => "timeout",
        _ => "unknown",
    };
    let mut failure = Failure::new("send", kind, error);
    match inner {
        SendError::ConnectionLost {
            region,
            handed_off,
            detail,
        } => {
            failure.region = Some(region.as_str().to_owned());
            failure.handed_off = Some(*handed_off);
            failure.detail = Some(detail.clone());
        }
        SendError::StreamStopped { region, code } => {
            failure.region = Some(region.as_str().to_owned());
            failure.code = Some(BigInt::from(*code));
        }
        SendError::Timeout { region, after } => {
            failure.region = Some(region.as_str().to_owned());
            failure.after_ms = Some(millis(*after));
        }
        _ => {}
    }
    failure
}
