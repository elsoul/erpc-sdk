//! The swap client and its public calls.

use std::{borrow::Borrow, sync::Arc};

use tokio_util::sync::CancellationToken;

use super::{
    capabilities::SUPPORTED_QUOTE_ADAPTER,
    errors::{SwapExecutionResult, SwapQuoteErrorCode, SwapResult, domain_error},
    quote::{calculate_quote, quote_result},
    request::{chain_id, normalize_request},
    state::{assert_freshness, read_evm_state},
    types::{
        ExactInputQuoteRequest, ExactInputQuoteResult, ExactInputSwapPreparation,
        ExactInputSwapSimulation, PrepareExactInputSwapRequest,
    },
};
use crate::{HttpJsonRpcTransport, RequestOptions};

/// Configured RPC-backed swap client.
#[derive(Clone)]
pub struct SwapClient {
    pub(super) ethereum: Arc<HttpJsonRpcTransport>,
    pub(super) avalanche: Arc<HttpJsonRpcTransport>,
    #[cfg(test)]
    pub(super) clock: Option<fn() -> u64>,
}

impl SwapClient {
    pub(crate) fn new(
        ethereum: Arc<HttpJsonRpcTransport>,
        avalanche: Arc<HttpJsonRpcTransport>,
    ) -> Self {
        Self {
            ethereum,
            avalanche,
            #[cfg(test)]
            clock: None,
        }
    }

    /// Executes an exact-input quote through the configured EVM transport.
    pub async fn quote_exact_input<R>(&self, request: R) -> SwapResult<ExactInputQuoteResult>
    where
        R: Borrow<ExactInputQuoteRequest>,
    {
        self.quote_exact_input_with(request.borrow(), None).await
    }

    /// Executes an exact-input quote while observing an optional cancellation token.
    pub async fn quote_exact_input_with<R>(
        &self,
        request: R,
        cancellation: Option<&CancellationToken>,
    ) -> SwapResult<ExactInputQuoteResult>
    where
        R: Borrow<ExactInputQuoteRequest>,
    {
        let request = request.borrow();
        let normalized = normalize_request(request)?;
        if normalized.pool.adapter.kind != SUPPORTED_QUOTE_ADAPTER
            || normalized.dex.adapter_kind != SUPPORTED_QUOTE_ADAPTER
        {
            return domain_error(SwapQuoteErrorCode::UnsupportedAdapter);
        }

        let transport = if normalized.pool.chain_id == chain_id("ethereum") {
            &self.ethereum
        } else if normalized.pool.chain_id == chain_id("avalancheC") {
            &self.avalanche
        } else {
            return domain_error(SwapQuoteErrorCode::UnsupportedAdapter);
        };
        let options = RequestOptions {
            cancellation: cancellation.cloned(),
        };
        let state = read_evm_state(transport, &normalized, &options, self).await?;
        assert_freshness(
            &state.initial,
            &state.latest_after_reads,
            &normalized.freshness,
            self,
        )?;
        let calculated = calculate_quote(&normalized, &state)?;
        Ok(quote_result(&normalized, &state, &calculated))
    }

    /// Prepares an unsigned ERC20-to-ERC20 router transaction from a fresh
    /// quote and the reviewed execution capability for the selected pool.
    ///
    /// The returned transaction is a chain-bound SDK envelope. It does not
    /// contain approval calldata, a signature, a nonce, fees, or a send
    /// operation; the caller's wallet remains responsible for those actions.
    pub async fn prepare_exact_input_swap<R>(
        &self,
        request: R,
    ) -> SwapExecutionResult<ExactInputSwapPreparation>
    where
        R: Borrow<PrepareExactInputSwapRequest>,
    {
        self.prepare_exact_input_swap_with(request.borrow(), None)
            .await
    }

    /// Prepares an unsigned swap while observing an optional cancellation token.
    pub async fn prepare_exact_input_swap_with<R>(
        &self,
        request: R,
        cancellation: Option<&CancellationToken>,
    ) -> SwapExecutionResult<ExactInputSwapPreparation>
    where
        R: Borrow<PrepareExactInputSwapRequest>,
    {
        // Copy every caller scalar before the first await. This also keeps
        // interior-mutable callers from changing the request during RPC I/O.
        let request = request.borrow().clone();
        let options = RequestOptions {
            cancellation: cancellation.cloned(),
        };
        let prepared = self.prepare_internal(request, &options).await?;
        Ok(prepared.preparation)
    }

    /// Simulates a freshly prepared unsigned ERC20-to-ERC20 router call.
    pub async fn simulate_exact_input_swap<R>(
        &self,
        request: R,
    ) -> SwapExecutionResult<ExactInputSwapSimulation>
    where
        R: Borrow<PrepareExactInputSwapRequest>,
    {
        self.simulate_exact_input_swap_with(request.borrow(), None)
            .await
    }

    /// Simulates a freshly prepared swap while observing an optional
    /// cancellation token.
    pub async fn simulate_exact_input_swap_with<R>(
        &self,
        request: R,
        cancellation: Option<&CancellationToken>,
    ) -> SwapExecutionResult<ExactInputSwapSimulation>
    where
        R: Borrow<PrepareExactInputSwapRequest>,
    {
        // Keep a caller-owned snapshot for the complete operation, including
        // the preparation phase and every simulation read.
        let request = request.borrow().clone();
        let options = RequestOptions {
            cancellation: cancellation.cloned(),
        };
        let prepared = self.prepare_internal(request, &options).await?;
        self.simulate_internal(prepared, &options).await
    }

    #[cfg(test)]
    #[allow(dead_code)]
    pub(crate) fn with_clock(mut self, clock: fn() -> u64) -> Self {
        self.clock = Some(clock);
        self
    }
}
