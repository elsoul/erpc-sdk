//! Errors of the quote and the execution, with their stable codes.

use std::{error::Error, fmt};

use crate::ErpcError;

/// Fixed domain error codes for exact-input quote validation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SwapQuoteErrorCode {
    /// An identifier is empty or has a wrong character, `amount_in` is not a positive whole
    /// number of base units, or a freshness limit is above its maximum.
    InvalidArgument,
    /// The requested chain is not represented by the DEX catalog. Only the form of `chain_id`
    /// is checked before this.
    UnsupportedChain,
    /// The requested pool identifier is unknown.
    UnknownPool,
    /// The selected pool or token record is on another chain.
    ChainMismatch,
    /// A selected pool or DEX record is not active or otherwise valid.
    InvalidPoolState,
    /// An input or output token identifier is unknown.
    UnknownToken,
    /// A selected token record is not active.
    TokenNotActive,
    /// A selected token standard is outside the quote adapter boundary.
    UnsupportedTokenStandard,
    /// The selected token or pool is outside the reviewed quote capability.
    UnsupportedToken,
    /// The requested pair is not the selected pool pair.
    PoolTokenMismatch,
    /// The selected pool adapter cannot produce this quote.
    UnsupportedAdapter,
    /// The on-chain factory or pool program identity does not match the catalog.
    ProgramMismatch,
    /// The block snapshot is stale, inconsistent, or reorged.
    StateStale,
    /// The pool has no usable liquidity for the requested direction.
    InsufficientLiquidity,
    /// A checked uint256 calculation or fee configuration is invalid.
    Arithmetic,
}

impl SwapQuoteErrorCode {
    /// Stable spelling for [`Self::InvalidArgument`].
    pub const SWAP_INVALID_ARGUMENT: Self = Self::InvalidArgument;
    /// Stable spelling for [`Self::UnsupportedChain`].
    pub const SWAP_UNSUPPORTED_CHAIN: Self = Self::UnsupportedChain;
    /// Stable spelling for [`Self::UnknownPool`].
    pub const SWAP_UNKNOWN_POOL: Self = Self::UnknownPool;
    /// Stable spelling for [`Self::ChainMismatch`].
    pub const SWAP_CHAIN_MISMATCH: Self = Self::ChainMismatch;
    /// Stable spelling for [`Self::InvalidPoolState`].
    pub const SWAP_INVALID_POOL_STATE: Self = Self::InvalidPoolState;
    /// Stable spelling for [`Self::UnknownToken`].
    pub const SWAP_UNKNOWN_TOKEN: Self = Self::UnknownToken;
    /// Stable spelling for [`Self::TokenNotActive`].
    pub const SWAP_TOKEN_NOT_ACTIVE: Self = Self::TokenNotActive;
    /// Stable spelling for [`Self::UnsupportedTokenStandard`].
    pub const SWAP_UNSUPPORTED_TOKEN_STANDARD: Self = Self::UnsupportedTokenStandard;
    /// Stable spelling for [`Self::UnsupportedToken`].
    pub const SWAP_UNSUPPORTED_TOKEN: Self = Self::UnsupportedToken;
    /// Stable spelling for [`Self::PoolTokenMismatch`].
    pub const SWAP_POOL_TOKEN_MISMATCH: Self = Self::PoolTokenMismatch;
    /// Stable spelling for [`Self::UnsupportedAdapter`].
    pub const SWAP_UNSUPPORTED_ADAPTER: Self = Self::UnsupportedAdapter;
    /// Stable spelling for [`Self::ProgramMismatch`].
    pub const SWAP_PROGRAM_MISMATCH: Self = Self::ProgramMismatch;
    /// Stable spelling for [`Self::StateStale`].
    pub const SWAP_STATE_STALE: Self = Self::StateStale;
    /// Stable spelling for [`Self::InsufficientLiquidity`].
    pub const SWAP_INSUFFICIENT_LIQUIDITY: Self = Self::InsufficientLiquidity;
    /// Stable spelling for [`Self::Arithmetic`].
    pub const SWAP_ARITHMETIC: Self = Self::Arithmetic;

    /// Returns the stable wire/error code string.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InvalidArgument => "SWAP_INVALID_ARGUMENT",
            Self::UnsupportedChain => "SWAP_UNSUPPORTED_CHAIN",
            Self::UnknownPool => "SWAP_UNKNOWN_POOL",
            Self::ChainMismatch => "SWAP_CHAIN_MISMATCH",
            Self::InvalidPoolState => "SWAP_INVALID_POOL_STATE",
            Self::UnknownToken => "SWAP_UNKNOWN_TOKEN",
            Self::TokenNotActive => "SWAP_TOKEN_NOT_ACTIVE",
            Self::UnsupportedTokenStandard => "SWAP_UNSUPPORTED_TOKEN_STANDARD",
            Self::UnsupportedToken => "SWAP_UNSUPPORTED_TOKEN",
            Self::PoolTokenMismatch => "SWAP_POOL_TOKEN_MISMATCH",
            Self::UnsupportedAdapter => "SWAP_UNSUPPORTED_ADAPTER",
            Self::ProgramMismatch => "SWAP_PROGRAM_MISMATCH",
            Self::StateStale => "SWAP_STATE_STALE",
            Self::InsufficientLiquidity => "SWAP_INSUFFICIENT_LIQUIDITY",
            Self::Arithmetic => "SWAP_ARITHMETIC",
        }
    }

    const fn message(self) -> &'static str {
        match self {
            Self::InvalidArgument => "Swap request is invalid",
            Self::UnsupportedChain => {
                "Swap chain is unsupported; quotes work on Ethereum and Avalanche C-Chain"
            }
            Self::UnknownPool => "Swap pool is unknown",
            Self::ChainMismatch => "Swap chain does not match the selected records",
            Self::InvalidPoolState => "Swap pool state is invalid",
            Self::UnknownToken => "Swap token is unknown",
            Self::TokenNotActive => "Swap token is not active",
            Self::UnsupportedTokenStandard => {
                "Swap token standard is unsupported; pass WETH for ETH, and WAVAX for AVAX"
            }
            Self::UnsupportedToken => "Swap token is unsupported for the selected pool",
            Self::PoolTokenMismatch => "Swap pool tokens do not match the request",
            Self::UnsupportedAdapter => "Swap adapter is unsupported",
            Self::ProgramMismatch => "Swap program does not match the selected records",
            Self::StateStale => "Swap pool state is stale",
            Self::InsufficientLiquidity => "Swap pool liquidity is insufficient",
            Self::Arithmetic => "Swap arithmetic overflowed or produced an invalid result",
        }
    }
}

impl fmt::Display for SwapQuoteErrorCode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Domain errors produced by quote validation, with upstream errors preserved.
#[derive(Debug)]
pub enum SwapQuoteError {
    /// A deterministic local quote-domain failure.
    Domain(SwapQuoteErrorCode),
    /// An existing transport, timeout, cancellation, or JSON-RPC error.
    Upstream(ErpcError),
}

impl SwapQuoteError {
    /// Returns the domain code, or `None` when an upstream error was preserved.
    #[must_use]
    pub const fn code(&self) -> Option<SwapQuoteErrorCode> {
        match self {
            Self::Domain(code) => Some(*code),
            Self::Upstream(_) => None,
        }
    }

    /// Returns the preserved upstream error when the quote failed in transport.
    #[must_use]
    pub const fn upstream(&self) -> Option<&ErpcError> {
        match self {
            Self::Domain(_) => None,
            Self::Upstream(error) => Some(error),
        }
    }

    /// Returns the stable code string for a domain error.
    #[must_use]
    pub const fn code_string(&self) -> Option<&'static str> {
        match self {
            Self::Domain(code) => Some(code.as_str()),
            Self::Upstream(_) => None,
        }
    }
}

impl fmt::Display for SwapQuoteError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Domain(code) => formatter.write_str(code.message()),
            Self::Upstream(error) => error.fmt(formatter),
        }
    }
}

impl Error for SwapQuoteError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Domain(_) => None,
            Self::Upstream(error) => Some(error),
        }
    }
}

impl From<ErpcError> for SwapQuoteError {
    fn from(error: ErpcError) -> Self {
        Self::Upstream(error)
    }
}

/// Result type for the public swap quote client.
pub type SwapResult<T> = std::result::Result<T, SwapQuoteError>;

/// Fixed domain error codes for unsigned EVM swap preparation and simulation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SwapExecutionErrorCode {
    /// The execution request shape or scalar value is invalid.
    InvalidArgument,
    /// The selected records do not have an approved execution capability.
    UnsupportedExecution,
    /// A reviewed router binding did not match the selected records.
    ProgramMismatch,
    /// The caller's current token allowance is below the requested amount.
    InsufficientAllowance,
    /// The final router simulation returned a recognized execution revert.
    SimulationReverted,
    /// A preflight or final simulation response was malformed or inconsistent.
    InvalidSimulation,
}

impl SwapExecutionErrorCode {
    /// Stable spelling for [`Self::InvalidArgument`].
    pub const SWAP_EXECUTION_INVALID_ARGUMENT: Self = Self::InvalidArgument;
    /// Stable spelling for [`Self::UnsupportedExecution`].
    pub const SWAP_UNSUPPORTED_EXECUTION: Self = Self::UnsupportedExecution;
    /// Stable spelling for [`Self::ProgramMismatch`].
    pub const SWAP_PROGRAM_MISMATCH: Self = Self::ProgramMismatch;
    /// Stable spelling for [`Self::InsufficientAllowance`].
    pub const SWAP_INSUFFICIENT_ALLOWANCE: Self = Self::InsufficientAllowance;
    /// Stable spelling for [`Self::SimulationReverted`].
    pub const SWAP_SIMULATION_REVERTED: Self = Self::SimulationReverted;
    /// Stable spelling for [`Self::InvalidSimulation`].
    pub const SWAP_INVALID_SIMULATION: Self = Self::InvalidSimulation;

    /// Returns the stable wire/error code string.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InvalidArgument => "SWAP_EXECUTION_INVALID_ARGUMENT",
            Self::UnsupportedExecution => "SWAP_UNSUPPORTED_EXECUTION",
            Self::ProgramMismatch => "SWAP_PROGRAM_MISMATCH",
            Self::InsufficientAllowance => "SWAP_INSUFFICIENT_ALLOWANCE",
            Self::SimulationReverted => "SWAP_SIMULATION_REVERTED",
            Self::InvalidSimulation => "SWAP_INVALID_SIMULATION",
        }
    }

    const fn message(self) -> &'static str {
        match self {
            Self::InvalidArgument => "Swap execution request is invalid",
            Self::UnsupportedExecution => "Swap execution is unsupported for the selected records",
            Self::ProgramMismatch => "Swap program does not match the selected records",
            Self::InsufficientAllowance => "Swap allowance is insufficient",
            Self::SimulationReverted => "Swap simulation reverted",
            Self::InvalidSimulation => "Swap simulation result is invalid",
        }
    }
}

impl fmt::Display for SwapExecutionErrorCode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Errors produced by unsigned EVM swap preparation and simulation.
///
/// Quote-domain failures remain available through [`Self::Quote`], while
/// transport, timeout, cancellation, and non-revert JSON-RPC failures retain
/// their sanitized SDK error through [`Self::Upstream`].
#[derive(Debug)]
pub enum SwapExecutionError {
    /// A deterministic execution-domain failure.
    Domain(SwapExecutionErrorCode),
    /// A quote-domain failure that occurred before router execution reads.
    Quote(SwapQuoteError),
    /// An existing transport, timeout, cancellation, or JSON-RPC error.
    Upstream(ErpcError),
}

impl SwapExecutionError {
    /// Returns the execution-domain code, or `None` for a quote or upstream error.
    #[must_use]
    pub const fn code(&self) -> Option<SwapExecutionErrorCode> {
        match self {
            Self::Domain(code) => Some(*code),
            Self::Quote(_) | Self::Upstream(_) => None,
        }
    }

    /// Returns the nested quote error when quote validation failed.
    #[must_use]
    pub const fn quote(&self) -> Option<&SwapQuoteError> {
        match self {
            Self::Quote(error) => Some(error),
            Self::Domain(_) | Self::Upstream(_) => None,
        }
    }

    /// Returns the preserved upstream error when transport failed.
    #[must_use]
    pub const fn upstream(&self) -> Option<&ErpcError> {
        match self {
            Self::Upstream(error) => Some(error),
            Self::Domain(_) | Self::Quote(_) => None,
        }
    }

    /// Returns the stable code string for either execution or quote errors.
    #[must_use]
    pub const fn code_string(&self) -> Option<&'static str> {
        match self {
            Self::Domain(code) => Some(code.as_str()),
            Self::Quote(error) => error.code_string(),
            Self::Upstream(_) => None,
        }
    }

    /// Returns the nested quote-domain code when one is present.
    #[must_use]
    pub const fn quote_code(&self) -> Option<SwapQuoteErrorCode> {
        match self {
            Self::Quote(SwapQuoteError::Domain(code)) => Some(*code),
            Self::Domain(_) | Self::Quote(SwapQuoteError::Upstream(_)) | Self::Upstream(_) => None,
        }
    }
}

impl fmt::Display for SwapExecutionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Domain(code) => formatter.write_str(code.message()),
            Self::Quote(error) => error.fmt(formatter),
            Self::Upstream(error) => error.fmt(formatter),
        }
    }
}

impl Error for SwapExecutionError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Domain(_) => None,
            Self::Quote(error) => Some(error),
            Self::Upstream(error) => Some(error),
        }
    }
}

impl From<SwapQuoteError> for SwapExecutionError {
    fn from(error: SwapQuoteError) -> Self {
        match error {
            SwapQuoteError::Upstream(error) => Self::Upstream(error),
            SwapQuoteError::Domain(code) => match code {
                // These quote gates mean the records can be looked up but do
                // not have an approved execution capability.
                SwapQuoteErrorCode::UnsupportedAdapter
                | SwapQuoteErrorCode::UnsupportedToken
                | SwapQuoteErrorCode::UnsupportedTokenStandard
                | SwapQuoteErrorCode::UnknownPool => {
                    Self::Domain(SwapExecutionErrorCode::UnsupportedExecution)
                }
                other => Self::Quote(SwapQuoteError::Domain(other)),
            },
        }
    }
}

/// Result type for unsigned swap preparation and simulation.
pub type SwapExecutionResult<T> = std::result::Result<T, SwapExecutionError>;

pub(super) fn domain_error<T>(code: SwapQuoteErrorCode) -> SwapResult<T> {
    Err(SwapQuoteError::Domain(code))
}

pub(super) fn execution_domain_error<T>(code: SwapExecutionErrorCode) -> SwapExecutionResult<T> {
    Err(SwapExecutionError::Domain(code))
}

pub(super) fn execution_invalid_simulation<T>() -> SwapExecutionResult<T> {
    execution_domain_error(SwapExecutionErrorCode::InvalidSimulation)
}
