//! WebSocket subscriptions.

use std::{convert::identity, iter::once, sync::Arc};

use serde::de::DeserializeOwned;
use serde_json::Value;

use super::notifications::SolanaLogsFilter;
use crate::{
    Result,
    rpc::to_params,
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
        let params = with_options(address.into(), options);
        self.raw_subscribe("accountSubscribe", params, "accountUnsubscribe")
            .await
    }

    /// Starts a `transactionSubscribe` subscription.
    pub async fn transaction_subscribe(
        &self,
        filter: Value,
        options: Option<Value>,
    ) -> Result<RpcSubscription> {
        let params = with_options(filter, options);
        self.raw_subscribe("transactionSubscribe", params, "transactionUnsubscribe")
            .await
    }

    /// Subscribes to the slots that the node processes. Each notification is a
    /// [`SolanaSlotNotification`](crate::SolanaSlotNotification).
    pub async fn slot_subscribe(&self) -> Result<RpcSubscription> {
        self.raw_subscribe("slotSubscribe", Value::Array(vec![]), "slotUnsubscribe")
            .await
    }

    /// Subscribes to the root slots of the node. Each notification is a `u64`.
    pub async fn root_subscribe(&self) -> Result<RpcSubscription> {
        self.raw_subscribe("rootSubscribe", Value::Array(vec![]), "rootUnsubscribe")
            .await
    }

    /// Subscribes to the logs of transactions. Each notification is a
    /// [`SolanaContextResult`](crate::SolanaContextResult) with
    /// [`SolanaTransactionLogs`](crate::SolanaTransactionLogs).
    pub async fn logs_subscribe(
        &self,
        filter: SolanaLogsFilter,
        options: Option<Value>,
    ) -> Result<RpcSubscription> {
        let params = with_options(to_params(filter)?, options);
        self.raw_subscribe("logsSubscribe", params, "logsUnsubscribe")
            .await
    }

    /// Waits for the result of one transaction. Each notification is a
    /// [`SolanaContextResult`](crate::SolanaContextResult) with a
    /// [`SolanaSignatureResult`](crate::SolanaSignatureResult).
    ///
    /// The subscription ends after the result: [`try_next`](RpcSubscription::try_next) returns
    /// `None`, and [`unsubscribe`](RpcSubscription::unsubscribe) sends nothing. A transaction
    /// that is never processed has no result, so set a time limit.
    pub async fn signature_subscribe(
        &self,
        signature: &str,
        options: Option<Value>,
    ) -> Result<RpcSubscription> {
        let params = with_options(signature.into(), options);
        let has_result = |notification: &Value| notification.pointer("/value/err").is_some();
        let (subscribe, unsubscribe) = ("signatureSubscribe", "signatureUnsubscribe");
        let transport = &self.transport;
        transport
            .subscribe(subscribe, params, unsubscribe, identity, has_result)
            .await
    }

    /// Subscribes to the accounts that a program owns. Each notification is a
    /// [`SolanaContextResult`](crate::SolanaContextResult) with a
    /// [`SolanaKeyedAccount`](crate::SolanaKeyedAccount), for an account that has changed.
    pub async fn program_subscribe(
        &self,
        program: &str,
        options: Option<Value>,
    ) -> Result<RpcSubscription> {
        let params = with_options(program.into(), options);
        self.raw_subscribe("programSubscribe", params, "programUnsubscribe")
            .await
    }

    /// Starts an arbitrary subscribe/unsubscribe method pair.
    pub async fn raw_subscribe(
        &self,
        subscribe_method: &str,
        params: Value,
        unsubscribe_method: &str,
    ) -> Result<RpcSubscription> {
        let transport = &self.transport;
        transport
            .subscribe(
                subscribe_method,
                params,
                unsubscribe_method,
                identity,
                |_| false,
            )
            .await
    }

    /// Sends an arbitrary request on the subscription connection.
    pub async fn raw<T: DeserializeOwned>(&self, method: &str, params: Value) -> Result<T> {
        self.transport.request(method, params).await
    }

    /// Closes the WebSocket connection. The next call opens a new one.
    pub async fn close(&self) {
        self.transport.close().await;
    }
}

fn with_options(first: Value, options: Option<Value>) -> Value {
    once(first).chain(options).collect()
}
