//! Bridge errors with their stable codes.

use std::{error::Error, fmt};

use crate::shared::limits::Interrupted;

/// Stable error codes for the optional bridge client.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BridgeErrorCode {
    /// The request or bridge configuration is invalid.
    InvalidArgument,
    /// The requested native EURC direction is outside the reviewed routes.
    UnsupportedRoute,
    /// The provider requires a builder key for this operation.
    ProviderAuthRequired,
    /// The provider could not be reached or returned a redirect.
    ProviderTransport,
    /// The provider returned a non-success HTTP status.
    ProviderHttp,
    /// The provider body or schema is invalid.
    ProviderInvalidResponse,
    /// No valid Swift v2 quote was returned.
    QuoteUnavailable,
    /// A quote is expired or too close to expiry.
    QuoteExpired,
    /// A supplied quote does not match its signed raw object or request.
    QuoteMismatch,
    /// The provider returned an invalid unsigned build.
    BuildInvalid,
    /// The explorer did not find the source transaction.
    StatusNotFound,
    /// The provider request exceeded the configured timeout.
    Timeout,
    /// The caller cancelled the provider request.
    Aborted,
    /// A local build needs a configured source-chain RPC endpoint.
    LocalRpcRequired,
    /// The configured source-chain RPC failed to respond.
    SourceRpcTransport,
    /// The configured source-chain RPC response is invalid.
    SourceRpcInvalidResponse,
    /// A local source-swap plan is invalid.
    LocalPlanInvalid,
    /// A local unsigned build is invalid.
    LocalBuildInvalid,
}

impl BridgeErrorCode {
    /// Stable spelling for [`Self::InvalidArgument`].
    pub const BRIDGE_INVALID_ARGUMENT: Self = Self::InvalidArgument;
    /// Stable spelling for [`Self::UnsupportedRoute`].
    pub const BRIDGE_UNSUPPORTED_ROUTE: Self = Self::UnsupportedRoute;
    /// Stable spelling for [`Self::ProviderAuthRequired`].
    pub const BRIDGE_PROVIDER_AUTH_REQUIRED: Self = Self::ProviderAuthRequired;
    /// Stable spelling for [`Self::ProviderTransport`].
    pub const BRIDGE_PROVIDER_TRANSPORT: Self = Self::ProviderTransport;
    /// Stable spelling for [`Self::ProviderHttp`].
    pub const BRIDGE_PROVIDER_HTTP: Self = Self::ProviderHttp;
    /// Stable spelling for [`Self::ProviderInvalidResponse`].
    pub const BRIDGE_PROVIDER_INVALID_RESPONSE: Self = Self::ProviderInvalidResponse;
    /// Stable spelling for [`Self::QuoteUnavailable`].
    pub const BRIDGE_QUOTE_UNAVAILABLE: Self = Self::QuoteUnavailable;
    /// Stable spelling for [`Self::QuoteExpired`].
    pub const BRIDGE_QUOTE_EXPIRED: Self = Self::QuoteExpired;
    /// Stable spelling for [`Self::QuoteMismatch`].
    pub const BRIDGE_QUOTE_MISMATCH: Self = Self::QuoteMismatch;
    /// Stable spelling for [`Self::BuildInvalid`].
    pub const BRIDGE_BUILD_INVALID: Self = Self::BuildInvalid;
    /// Stable spelling for [`Self::StatusNotFound`].
    pub const BRIDGE_STATUS_NOT_FOUND: Self = Self::StatusNotFound;
    /// Stable spelling for [`Self::Timeout`].
    pub const BRIDGE_TIMEOUT: Self = Self::Timeout;
    /// Stable spelling for [`Self::Aborted`].
    pub const BRIDGE_ABORTED: Self = Self::Aborted;
    /// Stable spelling for [`Self::LocalRpcRequired`].
    pub const BRIDGE_LOCAL_RPC_REQUIRED: Self = Self::LocalRpcRequired;
    /// Stable spelling for [`Self::SourceRpcTransport`].
    pub const BRIDGE_SOURCE_RPC_TRANSPORT: Self = Self::SourceRpcTransport;
    /// Stable spelling for [`Self::SourceRpcInvalidResponse`].
    pub const BRIDGE_SOURCE_RPC_INVALID_RESPONSE: Self = Self::SourceRpcInvalidResponse;
    /// Stable spelling for [`Self::LocalPlanInvalid`].
    pub const BRIDGE_LOCAL_PLAN_INVALID: Self = Self::LocalPlanInvalid;
    /// Stable spelling for [`Self::LocalBuildInvalid`].
    pub const BRIDGE_LOCAL_BUILD_INVALID: Self = Self::LocalBuildInvalid;

    /// Returns the stable wire/error code string.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InvalidArgument => "BRIDGE_INVALID_ARGUMENT",
            Self::UnsupportedRoute => "BRIDGE_UNSUPPORTED_ROUTE",
            Self::ProviderAuthRequired => "BRIDGE_PROVIDER_AUTH_REQUIRED",
            Self::ProviderTransport => "BRIDGE_PROVIDER_TRANSPORT",
            Self::ProviderHttp => "BRIDGE_PROVIDER_HTTP",
            Self::ProviderInvalidResponse => "BRIDGE_PROVIDER_INVALID_RESPONSE",
            Self::QuoteUnavailable => "BRIDGE_QUOTE_UNAVAILABLE",
            Self::QuoteExpired => "BRIDGE_QUOTE_EXPIRED",
            Self::QuoteMismatch => "BRIDGE_QUOTE_MISMATCH",
            Self::BuildInvalid => "BRIDGE_BUILD_INVALID",
            Self::StatusNotFound => "BRIDGE_STATUS_NOT_FOUND",
            Self::Timeout => "BRIDGE_TIMEOUT",
            Self::Aborted => "BRIDGE_ABORTED",
            Self::LocalRpcRequired => "BRIDGE_LOCAL_RPC_REQUIRED",
            Self::SourceRpcTransport => "BRIDGE_SOURCE_RPC_TRANSPORT",
            Self::SourceRpcInvalidResponse => "BRIDGE_SOURCE_RPC_INVALID_RESPONSE",
            Self::LocalPlanInvalid => "BRIDGE_LOCAL_PLAN_INVALID",
            Self::LocalBuildInvalid => "BRIDGE_LOCAL_BUILD_INVALID",
        }
    }

    pub(super) const fn message(self) -> &'static str {
        match self {
            Self::InvalidArgument => "Bridge request is invalid",
            Self::UnsupportedRoute => "Bridge route is unsupported",
            Self::ProviderAuthRequired => "Bridge provider authentication is required",
            Self::ProviderTransport => "Bridge provider transport failed",
            Self::ProviderHttp => "Bridge provider HTTP request failed",
            Self::ProviderInvalidResponse => "Bridge provider response is invalid",
            Self::QuoteUnavailable => "Bridge quote is unavailable",
            Self::QuoteExpired => "Bridge quote is expired",
            Self::QuoteMismatch => "Bridge quote does not match the request",
            Self::BuildInvalid => "Bridge provider build is invalid",
            Self::StatusNotFound => "Bridge status was not found",
            Self::Timeout => "Bridge provider request timed out",
            Self::Aborted => "Bridge provider request was aborted",
            Self::LocalRpcRequired => "Bridge local source RPC is required",
            Self::SourceRpcTransport => "Bridge source RPC transport failed",
            Self::SourceRpcInvalidResponse => "Bridge source RPC response is invalid",
            Self::LocalPlanInvalid => "Bridge local source-swap plan is invalid",
            Self::LocalBuildInvalid => "Bridge local unsigned build is invalid",
        }
    }
}

impl fmt::Display for BridgeErrorCode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Secret-free error returned by the standalone bridge client.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BridgeError {
    code: BridgeErrorCode,
    status: Option<u16>,
    reason: Option<&'static str>,
}

impl BridgeError {
    /// Returns the stable bridge error code.
    #[must_use]
    pub const fn code(&self) -> BridgeErrorCode {
        self.code
    }

    /// Returns the stable bridge error code string.
    #[must_use]
    pub const fn code_string(&self) -> &'static str {
        self.code.as_str()
    }

    /// Returns an HTTP status when the provider supplied one.
    #[must_use]
    pub const fn status(&self) -> Option<u16> {
        self.status
    }

    /// Says why a local plan or build was refused, when the caller can do something about it.
    ///
    /// - `refund-fees-too-high`: the quote takes too much out of an order that is refunded. Ask
    ///   for another quote.
    /// - `deadline-too-far`: the quote may lock the tokens for more than a day. Ask for another
    ///   quote.
    /// - `minimum-too-low`: the quote lets the swap of the EURC give too little USDC. Ask for
    ///   another quote.
    /// - `route-not-supported`: the swap uses a program, or an account of the wallet, that the SDK
    ///   does not allow. Prepare again.
    /// - `insufficient-balance`: the wallet holds less EURC than the order takes, or no SOL at all.
    /// - `wallet-not-supported`: the wallet is no plain account, or its EURC or USDC account is
    ///   frozen, or has a delegate or a close authority.
    /// - `price-unavailable`: the SDK found no fresh price. Use
    ///   [`build_local_unsigned_with_minimum`](crate::MayanSwiftV2BridgeClient::build_local_unsigned_with_minimum),
    ///   or try again later.
    /// - `transaction-too-large`: the swap uses more accounts than a transaction can name. Prepare
    ///   again, or ask for a smaller amount.
    #[must_use]
    pub const fn reason(&self) -> Option<&'static str> {
        self.reason
    }
}

impl fmt::Display for BridgeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.code.message())?;
        match self.reason {
            Some(reason) => write!(formatter, ": {reason}"),
            None => Ok(()),
        }
    }
}

impl Error for BridgeError {}

/// Result type used by the standalone Mayan bridge client.
pub type BridgeResult<T> = std::result::Result<T, BridgeError>;

pub(crate) fn bridge_error(code: BridgeErrorCode) -> BridgeError {
    BridgeError {
        code,
        status: None,
        reason: None,
    }
}

/// A refusal that the caller can do something about. The step that ends with it adds its own code.
pub(crate) fn refusal(reason: &'static str) -> BridgeError {
    BridgeError {
        reason: Some(reason),
        ..bridge_error(BridgeErrorCode::LocalBuildInvalid)
    }
}

/// The error that ends a step: the code of the step, and the reason of a refusal.
pub(crate) fn step_error(code: BridgeErrorCode, error: &BridgeError) -> BridgeError {
    BridgeError {
        reason: error.reason,
        ..bridge_error(code)
    }
}

pub(crate) fn interrupted(reason: Interrupted) -> BridgeError {
    bridge_error(match reason {
        Interrupted::Aborted => BridgeErrorCode::Aborted,
        Interrupted::TimedOut(_) => BridgeErrorCode::Timeout,
    })
}

pub(crate) fn bridge_error_status(code: BridgeErrorCode, status: u16) -> BridgeError {
    BridgeError {
        status: Some(status),
        ..bridge_error(code)
    }
}
