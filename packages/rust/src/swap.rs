//! RPC-backed exact-input quotes for the catalogued EVM constant-product pools.
//!
//! The quote path owns request and response validation while delegating HTTP,
//! timeout, cancellation, and JSON-RPC error handling to the configured
//! [`crate::HttpJsonRpcTransport`]. Catalog records remain immutable and the
//! quote result contains only public, decimal-string quantities.

mod abi;
mod capabilities;
mod client;
mod errors;
mod execution;
mod quote;
mod request;
mod simulation;
mod state;
#[cfg(test)]
mod tests;
mod types;

pub use client::SwapClient;
pub use errors::{
    SwapExecutionError, SwapExecutionErrorCode, SwapExecutionResult, SwapQuoteError,
    SwapQuoteErrorCode, SwapResult,
};
pub use types::{
    EvmBlockSnapshot, EvmUnsignedTransaction, ExactInputQuoteRequest, ExactInputQuoteResult,
    ExactInputSwapPathEntry, ExactInputSwapPreparation, ExactInputSwapRequest,
    ExactInputSwapSimulation, PrepareExactInputSwapRequest, PrepareExactInputSwapResult, QuoteFee,
    SimulateExactInputSwapResult, SwapAllowance, SwapFreshness, SwapPathEntry, SwapPreparation,
    SwapQuoteRequest, SwapSimulation,
};
