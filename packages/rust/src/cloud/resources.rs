//! Provisioned resources and their status.

use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use super::{Envelope, invalid_cloud, likely_datetime};
use crate::{ErpcError, Result, rest::RestTransport};

/// Cloud resource kind.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CloudResourceKind {
    /// Dedicated bare-metal compute.
    BareMetal,
    /// Solana gRPC stream.
    SolanaGrpc,
    /// Solana shred stream.
    SolanaShredstream,
    /// Virtual private server.
    Vps,
}

/// Cloud resource delivery mode.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CloudResourceMode {
    /// Dedicated resource.
    Dedicated,
    /// Direct delivery.
    Direct,
    /// Shared resource.
    Shared,
}

/// Credential-free Cloud resource projection.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudResource {
    /// Creation timestamp, when available.
    pub created_at: Option<String>,
    /// Stable resource identifier.
    pub id: String,
    /// Resource kind.
    pub kind: CloudResourceKind,
    /// Optional delivery mode.
    pub mode: Option<CloudResourceMode>,
    /// Optional display name.
    pub name: Option<String>,
    /// Optional deployment region.
    pub region: Option<String>,
    /// Service-defined lifecycle status.
    pub status: String,
}

/// Billing state attached to a resource status response.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudResourceStatusBilling {
    /// End of the current grace period.
    pub grace_ends_at: Option<String>,
    /// Hourly credits charged.
    pub hourly_credits: Option<f64>,
    /// Next charge timestamp.
    pub next_charge_at: Option<String>,
    /// Current billing state.
    pub status: CloudResourceBillingStatus,
}

/// Resource billing state.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CloudResourceBillingStatus {
    /// Billing is active.
    Active,
    /// Resource is in a grace period.
    GracePeriod,
    /// Billing is inactive.
    Inactive,
    /// Billing is suspended.
    Suspended,
}

/// Cloud resource status response.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudResourceStatus {
    /// Optional billing section.
    pub billing: Option<CloudResourceStatusBilling>,
    /// Stable resource identifier.
    pub id: String,
    /// Service-defined lifecycle status.
    pub status: String,
}

/// Cloud resource inventory and status API.
#[derive(Clone)]
pub struct CloudResourcesClient {
    transport: RestTransport,
}

impl CloudResourcesClient {
    pub(super) const fn new(transport: RestTransport) -> Self {
        Self { transport }
    }

    /// Lists provisioned resources.
    pub async fn list(&self) -> Result<Vec<CloudResource>> {
        self.list_with(None).await
    }

    /// Lists provisioned resources with cancellation.
    pub async fn list_with(
        &self,
        cancellation: Option<&CancellationToken>,
    ) -> Result<Vec<CloudResource>> {
        let envelope: Envelope<ResourceListMessage> = self
            .transport
            .get("/v4/cloud/resources", Vec::new(), cancellation)
            .await?;
        if !envelope.success {
            return Err(invalid_cloud("resource list"));
        }
        Ok(envelope.message.resources)
    }

    /// Gets one resource by identifier.
    pub async fn get(&self, resource_id: &str) -> Result<CloudResource> {
        self.get_with(resource_id, None).await
    }

    /// Gets one resource by identifier with cancellation.
    pub async fn get_with(
        &self,
        resource_id: &str,
        cancellation: Option<&CancellationToken>,
    ) -> Result<CloudResource> {
        let id = resource_id.trim();
        if id.is_empty() {
            return Err(ErpcError::Config(
                "resource_id must not be empty".to_owned(),
            ));
        }
        let path = format!(
            "/v4/cloud/resources/{}",
            utf8_percent_encode(id, NON_ALPHANUMERIC)
        );
        let envelope: Envelope<ResourceMessage> =
            self.transport.get(&path, Vec::new(), cancellation).await?;
        if !envelope.success {
            return Err(invalid_cloud("resource"));
        }
        Ok(envelope.message.resource)
    }

    /// Gets lifecycle and billing status for one resource.
    pub async fn get_status(&self, resource_id: &str) -> Result<CloudResourceStatus> {
        self.get_status_with(resource_id, None).await
    }

    /// Gets lifecycle and billing status for one resource with cancellation.
    pub async fn get_status_with(
        &self,
        resource_id: &str,
        cancellation: Option<&CancellationToken>,
    ) -> Result<CloudResourceStatus> {
        let id = resource_id.trim();
        if id.is_empty() {
            return Err(ErpcError::Config(
                "resource_id must not be empty".to_owned(),
            ));
        }
        let path = format!(
            "/v4/cloud/resources/{}/status",
            utf8_percent_encode(id, NON_ALPHANUMERIC)
        );
        let envelope: Envelope<CloudResourceStatus> =
            self.transport.get(&path, Vec::new(), cancellation).await?;
        if !envelope.success || !valid_billing(envelope.message.billing.as_ref()) {
            return Err(invalid_cloud("resource status"));
        }
        Ok(envelope.message)
    }
}

#[derive(Deserialize)]
struct ResourceListMessage {
    resources: Vec<CloudResource>,
}

#[derive(Deserialize)]
struct ResourceMessage {
    resource: CloudResource,
}

fn valid_billing(billing: Option<&CloudResourceStatusBilling>) -> bool {
    billing.is_none_or(|billing| {
        billing
            .hourly_credits
            .is_none_or(|value| value.is_finite() && value >= 0.0)
            && billing
                .next_charge_at
                .as_deref()
                .is_none_or(likely_datetime)
            && billing.grace_ends_at.as_deref().is_none_or(likely_datetime)
    })
}
