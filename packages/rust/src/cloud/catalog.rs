//! Public catalog of offerings.

use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use super::{
    Envelope, invalid_cloud,
    resources::{CloudResourceKind, CloudResourceMode},
};
use crate::{Result, rest::RestTransport};

/// Hourly catalog billing quote.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudOfferingBilling {
    /// Amount in cents.
    pub amount_cents: u64,
    /// Billing unit. Must be `cents-per-hour`.
    pub unit: String,
}

/// Compute metadata for an offering.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CloudOfferingComputeTenancy {
    /// Dedicated machine.
    BareMetal,
    /// Virtual machine.
    VirtualMachine,
}

/// Compute section of an offering.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct CloudOfferingCompute {
    /// Compute tenancy.
    pub tenancy: CloudOfferingComputeTenancy,
}

/// Solana transport offered by a catalog item.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CloudOfferingSolanaTransport {
    /// gRPC transport.
    Grpc,
    /// Shred stream transport.
    Shredstream,
}

/// Solana section of an offering.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct CloudOfferingSolana {
    /// Transport type.
    pub transport: CloudOfferingSolanaTransport,
}

/// One available Cloud offering.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudOffering {
    /// Optional hourly quote.
    pub billing: Option<CloudOfferingBilling>,
    /// Neutral capability names.
    pub capabilities: Vec<String>,
    /// Optional compute metadata.
    pub compute: Option<CloudOfferingCompute>,
    /// Human-readable description.
    pub description: String,
    /// Stable offering identifier.
    pub id: String,
    /// Resource kind.
    pub kind: CloudResourceKind,
    /// Optional delivery mode.
    pub mode: Option<CloudResourceMode>,
    /// Human-readable name.
    pub name: String,
    /// Available regions.
    pub regions: Vec<String>,
    /// Optional Solana transport metadata.
    pub solana: Option<CloudOfferingSolana>,
}

/// Public Cloud catalog API.
#[derive(Clone)]
pub struct CloudCatalogClient {
    transport: RestTransport,
}

impl CloudCatalogClient {
    pub(super) const fn new(transport: RestTransport) -> Self {
        Self { transport }
    }

    /// Lists available offerings.
    pub async fn list(&self) -> Result<Vec<CloudOffering>> {
        self.list_with(None).await
    }

    /// Lists available offerings with cancellation.
    pub async fn list_with(
        &self,
        cancellation: Option<&CancellationToken>,
    ) -> Result<Vec<CloudOffering>> {
        let envelope: Envelope<CatalogMessage> = self
            .transport
            .get("/v4/cloud/catalog", Vec::new(), cancellation)
            .await?;
        if !envelope.success
            || envelope.message.offerings.iter().any(|offering| {
                offering
                    .billing
                    .as_ref()
                    .is_some_and(|billing| billing.unit != "cents-per-hour")
            })
        {
            return Err(invalid_cloud("catalog"));
        }
        Ok(envelope.message.offerings)
    }
}

#[derive(Deserialize)]
struct CatalogMessage {
    offerings: Vec<CloudOffering>,
}
