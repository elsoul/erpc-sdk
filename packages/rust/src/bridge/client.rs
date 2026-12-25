//! The bridge client and its public calls.

use std::{
    borrow::Borrow,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use tokio_util::sync::CancellationToken;

use super::{
    build::{build_request_body, validate_build_response},
    config::{
        MayanSwiftV2BridgeConfig, MayanSwiftV2LocalBuildConfig, NormalizedBridgeConfig,
        normalize_bridge_config,
    },
    errors::{BridgeErrorCode, BridgeResult, bridge_error},
    http::{ProviderOperation, percent_encode_path_segment},
    provider_quote::{ensure_quote_deadline, quote_from_response, quote_request_body},
    quote::{request_of_quote, validate_raw_quote_for_build},
    request::{normalize_chain_address, normalize_status_request, validate_quote_request},
    status::status_from_response,
    types::{
        MayanSwiftV2Build, MayanSwiftV2BuildRequest, MayanSwiftV2Quote, MayanSwiftV2QuoteRequest,
        MayanSwiftV2Status, MayanSwiftV2StatusRequest,
    },
};
use crate::config::endpoint_with_path;

/// Standalone optional Mayan Swift v2 bridge client.
#[derive(Clone)]
pub struct MayanSwiftV2BridgeClient {
    pub(super) config: Arc<NormalizedBridgeConfig>,
    #[cfg(test)]
    clock: Option<u64>,
}

impl MayanSwiftV2BridgeClient {
    /// Creates a client after validating endpoints and provider settings.
    pub fn new(config: MayanSwiftV2BridgeConfig) -> BridgeResult<Self> {
        Ok(Self {
            config: Arc::new(normalize_bridge_config(config)?),
            #[cfg(test)]
            clock: None,
        })
    }

    /// Creates a client with the default Mayan endpoints.
    pub fn default_client() -> BridgeResult<Self> {
        Self::new(MayanSwiftV2BridgeConfig::default())
    }

    /// Returns an immutable copy of the configured builder endpoint.
    #[must_use]
    pub fn builder_endpoint(&self) -> String {
        self.config.builder_endpoint.to_string()
    }

    /// Returns an immutable copy of the configured explorer endpoint.
    #[must_use]
    pub fn explorer_endpoint(&self) -> String {
        self.config.explorer_endpoint.to_string()
    }

    /// Quotes native issued EURC or USDC in one of the four reviewed directions.
    pub async fn quote_exact_input<R>(&self, request: R) -> BridgeResult<Vec<MayanSwiftV2Quote>>
    where
        R: Borrow<MayanSwiftV2QuoteRequest>,
    {
        self.quote_exact_input_with(request.borrow(), None).await
    }

    /// Quotes native issued EURC or USDC with optional cancellation.
    pub async fn quote_exact_input_with<R>(
        &self,
        request: R,
        cancellation: Option<&CancellationToken>,
    ) -> BridgeResult<Vec<MayanSwiftV2Quote>>
    where
        R: Borrow<MayanSwiftV2QuoteRequest>,
    {
        let request = request.borrow().clone();
        let facts = validate_quote_request(&request)?;
        let body = quote_request_body(&request, &facts);
        let endpoint = endpoint_with_path(&self.config.builder_endpoint, "/quote");
        let response = self
            .provider_json(
                endpoint,
                reqwest::Method::POST,
                Some(body),
                false,
                ProviderOperation::Quote,
                cancellation,
            )
            .await?;
        quote_from_response(&response, &request, &facts, self)
    }

    /// Builds a provider unsigned source transaction from a signed quote.
    pub async fn build_unsigned<R>(&self, request: R) -> BridgeResult<MayanSwiftV2Build>
    where
        R: Borrow<MayanSwiftV2BuildRequest>,
    {
        self.build_unsigned_with(request.borrow(), None).await
    }

    /// Builds a provider unsigned source transaction with optional cancellation.
    pub async fn build_unsigned_with<R>(
        &self,
        request: R,
        cancellation: Option<&CancellationToken>,
    ) -> BridgeResult<MayanSwiftV2Build>
    where
        R: Borrow<MayanSwiftV2BuildRequest>,
    {
        let request = request.borrow().clone();
        let route_request = request_of_quote(&request.quote);
        let facts = validate_quote_request(&route_request)
            .map_err(|_| bridge_error(BridgeErrorCode::QuoteMismatch))?;
        let swapper_address = normalize_chain_address(
            &request.swapper_address,
            facts.source_chain_id,
            BridgeErrorCode::InvalidArgument,
        )?;
        let destination_address = normalize_chain_address(
            &request.destination_address,
            facts.destination_chain_id,
            BridgeErrorCode::InvalidArgument,
        )?;
        let refund_address = request
            .refund_address
            .as_deref()
            .map(|address| {
                normalize_chain_address(
                    address,
                    facts.source_chain_id,
                    BridgeErrorCode::InvalidArgument,
                )
            })
            .transpose()?;
        if self.config.builder_api_key.is_none() && !self.config.allow_unauthenticated_build {
            return Err(bridge_error(BridgeErrorCode::ProviderAuthRequired));
        }
        let quote = validate_raw_quote_for_build(&request.quote, &route_request, &facts, self)?;
        let body = build_request_body(
            &quote,
            facts.source_chain_id,
            &swapper_address,
            &destination_address,
            refund_address.as_deref(),
        )?;
        let endpoint = endpoint_with_path(&self.config.builder_endpoint, "/build");
        let response = self
            .provider_json(
                endpoint,
                reqwest::Method::POST,
                Some(body),
                true,
                ProviderOperation::Build,
                cancellation,
            )
            .await?;
        ensure_quote_deadline(&quote.deadline, self)?;
        validate_build_response(&response, &quote, &facts, &swapper_address).map_err(|error| {
            if error.code() == BridgeErrorCode::ProviderInvalidResponse {
                bridge_error(BridgeErrorCode::BuildInvalid)
            } else {
                error
            }
        })
    }

    /// Reads one indexed source transaction status from Mayan Explorer.
    pub async fn get_status<R>(&self, request: R) -> BridgeResult<MayanSwiftV2Status>
    where
        R: Borrow<MayanSwiftV2StatusRequest>,
    {
        self.get_status_with(request.borrow(), None).await
    }

    /// Reads indexed status with optional cancellation.
    pub async fn get_status_with<R>(
        &self,
        request: R,
        cancellation: Option<&CancellationToken>,
    ) -> BridgeResult<MayanSwiftV2Status>
    where
        R: Borrow<MayanSwiftV2StatusRequest>,
    {
        let request = request.borrow().clone();
        let normalized = normalize_status_request(&request)?;
        let endpoint = endpoint_with_path(
            &self.config.explorer_endpoint,
            &format!("/swap/trx/{}", percent_encode_path_segment(&normalized.1)),
        );
        let response = self
            .provider_json(
                endpoint,
                reqwest::Method::GET,
                None,
                false,
                ProviderOperation::Status,
                cancellation,
            )
            .await?;
        status_from_response(&response, &normalized)
    }

    /// Prepares a local, read-only source-swap plan for a reviewed quote.
    pub async fn prepare_source_swap(
        &self,
        context: crate::bridge_local::MayanSwiftV2LocalContext,
    ) -> BridgeResult<crate::bridge_local::MayanSwiftV2SourceSwapPlan> {
        crate::bridge_local::prepare_source_swap(self, context, None).await
    }

    /// Prepares a local source-swap plan with optional cancellation.
    pub async fn prepare_source_swap_with(
        &self,
        context: crate::bridge_local::MayanSwiftV2LocalContext,
        cancellation: Option<&CancellationToken>,
    ) -> BridgeResult<crate::bridge_local::MayanSwiftV2SourceSwapPlan> {
        crate::bridge_local::prepare_source_swap(self, context, cancellation).await
    }

    /// Builds a local unsigned transaction from a reviewed quote and plan.
    pub async fn build_local_unsigned(
        &self,
        request: crate::bridge_local::MayanSwiftV2LocalBuildRequest,
    ) -> BridgeResult<crate::bridge_local::MayanSwiftV2LocalBuild> {
        crate::bridge_local::build_local_unsigned(self, request, None, None).await
    }

    /// Builds a local unsigned transaction with optional cancellation.
    pub async fn build_local_unsigned_with(
        &self,
        request: crate::bridge_local::MayanSwiftV2LocalBuildRequest,
        cancellation: Option<&CancellationToken>,
    ) -> BridgeResult<crate::bridge_local::MayanSwiftV2LocalBuild> {
        crate::bridge_local::build_local_unsigned(self, request, None, cancellation).await
    }

    /// Builds a local unsigned transaction that swaps the EURC for no less USDC than you say.
    ///
    /// The other two methods compare the least USDC of the swap with a price that they read from
    /// the source chain. Use this one when you have a price of your own, or when they refuse with
    /// the reason `price-unavailable`. It then judges the quote by your minimum alone.
    ///
    /// `minimum_source_usdc_amount` is in the smallest units of USDC, such as `"114000000"` for
    /// 114 USDC. A quote whose least USDC is below it is refused with the reason
    /// `minimum-too-low`. For an order in USDC, the least USDC is what the order takes.
    pub async fn build_local_unsigned_with_minimum(
        &self,
        request: crate::bridge_local::MayanSwiftV2LocalBuildRequest,
        minimum_source_usdc_amount: &str,
        cancellation: Option<&CancellationToken>,
    ) -> BridgeResult<crate::bridge_local::MayanSwiftV2LocalBuild> {
        let own_minimum = Some(minimum_source_usdc_amount);
        crate::bridge_local::build_local_unsigned(self, request, own_minimum, cancellation).await
    }

    /// Closes no external resources; this client owns no caller HTTP client.
    pub fn close(&self) {}

    pub(crate) fn local_build_config(&self) -> Option<&MayanSwiftV2LocalBuildConfig> {
        self.config.local_build.as_ref()
    }

    pub(crate) fn local_timeout(&self) -> Duration {
        self.config.timeout
    }

    #[cfg(test)]
    #[allow(dead_code)]
    pub(crate) fn with_clock(mut self, clock: u64) -> Self {
        self.clock = Some(clock);
        self
    }

    #[cfg(test)]
    pub(crate) fn now_seconds(&self) -> BridgeResult<u64> {
        if let Some(clock) = self.clock {
            return Ok(clock);
        }
        current_wall_clock()
    }

    #[cfg(not(test))]
    #[allow(clippy::unused_self)]
    pub(crate) fn now_seconds(&self) -> BridgeResult<u64> {
        current_wall_clock()
    }
}

/// Creates a standalone Mayan Swift v2 bridge client.
pub fn create_mayan_swift_v2_bridge_client(
    config: MayanSwiftV2BridgeConfig,
) -> BridgeResult<MayanSwiftV2BridgeClient> {
    MayanSwiftV2BridgeClient::new(config)
}

fn current_wall_clock() -> BridgeResult<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .map_err(|_| bridge_error(BridgeErrorCode::InvalidArgument))
}
