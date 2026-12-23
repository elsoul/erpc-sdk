//! Credit balance and burn rate.

use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use super::{Envelope, invalid_cloud, likely_datetime};
use crate::{Result, rest::RestTransport};

/// Credit alert level.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CloudCreditAlertLevel {
    /// Balance is critically low.
    Critical,
    /// Balance is healthy.
    Normal,
    /// Resource charging is suspended.
    Suspended,
    /// Balance warning threshold.
    Warning,
}

/// Point-in-time Cloud credit and burn-rate quote.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudCredit {
    /// Alert level derived by the service.
    pub alert_level: CloudCreditAlertLevel,
    /// Current balance in cents.
    pub balance_cents: i64,
    /// Current hourly burn rate in cents.
    pub burn_rate_cents_per_hour: u64,
    /// Quote expiration timestamp.
    pub quote_expires_at: String,
    /// Quote timestamp.
    pub quote_timestamp: String,
    /// Estimated hours until zero, when applicable.
    pub time_to_zero_hours: Option<f64>,
}

/// Cloud credit API.
#[derive(Clone)]
pub struct CloudCreditClient {
    transport: RestTransport,
}

impl CloudCreditClient {
    pub(super) const fn new(transport: RestTransport) -> Self {
        Self { transport }
    }

    /// Gets the current credit snapshot.
    pub async fn get(&self) -> Result<CloudCredit> {
        self.get_with(None).await
    }

    /// Gets the current credit snapshot with cancellation.
    pub async fn get_with(&self, cancellation: Option<&CancellationToken>) -> Result<CloudCredit> {
        let envelope: Envelope<CloudCredit> = self
            .transport
            .get("/v4/cloud/credit", Vec::new(), cancellation)
            .await?;
        let credit = envelope.message;
        if !envelope.success
            || credit
                .time_to_zero_hours
                .is_some_and(|value| !value.is_finite() || value < 0.0)
            || !likely_datetime(&credit.quote_timestamp)
            || !likely_datetime(&credit.quote_expires_at)
        {
            return Err(invalid_cloud("credit snapshot"));
        }
        Ok(credit)
    }
}
