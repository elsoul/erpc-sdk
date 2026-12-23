//! Enhanced WebSocket subscriptions.

use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::{
    Result,
    subscriptions::{RpcSubscription, WebSocketJsonRpcTransport},
};

/// Solana WebSocket subscription client.
#[derive(Clone)]
pub struct SolanaSubscriptions {
    transport: Arc<WebSocketJsonRpcTransport>,
}

impl SolanaSubscriptions {
    pub(crate) const fn new(transport: Arc<WebSocketJsonRpcTransport>) -> Self {
        Self { transport }
    }

    /// Credential-free WebSocket endpoint.
    #[must_use]
    pub fn endpoint(&self) -> &str {
        self.transport.endpoint()
    }

    /// Starts an `accountSubscribe` subscription.
    pub async fn account_subscribe(
        &self,
        address: &str,
        options: Option<Value>,
    ) -> Result<RpcSubscription> {
        let mut params = vec![Value::String(address.to_owned())];
        if let Some(options) = options {
            params.push(options);
        }
        self.raw_subscribe(
            "accountSubscribe",
            Value::Array(params),
            "accountUnsubscribe",
        )
        .await
    }

    /// Starts a `transactionSubscribe` subscription.
    pub async fn transaction_subscribe(
        &self,
        filter: Value,
        options: Option<Value>,
    ) -> Result<RpcSubscription> {
        let mut params = vec![filter];
        if let Some(options) = options {
            params.push(options);
        }
        self.raw_subscribe(
            "transactionSubscribe",
            Value::Array(params),
            "transactionUnsubscribe",
        )
        .await
    }

    /// Starts an arbitrary subscribe/unsubscribe method pair.
    pub async fn raw_subscribe(
        &self,
        subscribe_method: &str,
        params: Value,
        unsubscribe_method: &str,
    ) -> Result<RpcSubscription> {
        let receiver = self.transport.subscribe_notifications();
        let id: crate::SubscriptionId = self
            .transport
            .request(subscribe_method, params, None)
            .await?;
        Ok(RpcSubscription::new(
            id,
            Arc::clone(&self.transport),
            unsubscribe_method,
            receiver,
        ))
    }

    /// Sends an arbitrary request on the subscription connection.
    pub async fn raw<T: DeserializeOwned>(&self, method: &str, params: Value) -> Result<T> {
        self.transport.request(method, params, None).await
    }

    /// Closes the WebSocket connection.
    pub async fn close(&self) {
        self.transport.close().await;
    }
}
