//! WebSocket JSON-RPC: the transport of a chain and its subscriptions.

mod closing;
mod connect;
mod connection;
mod early;
mod inbox;
mod routes;

use std::{marker::PhantomData, pin::pin, sync::Arc, time::Duration};

use reqwest::header::HeaderMap;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;
use url::Url;

use self::{
    closing::{connection_closed, stream_closed},
    connect::connect,
    connection::{Call, Connection, lock},
    inbox::Inbox,
    routes::Effect,
};
use crate::{
    Result,
    config::{hosted_redaction_secrets, login_headers, origin, public_endpoint},
    error::{invalid_response, require_configured, timeout},
    shared::limits::{Interrupted, limited},
};

/// JSON-RPC subscription identifier.
#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(untagged)]
pub enum SubscriptionId {
    /// Numeric identifier used by Solana subscriptions.
    Number(u64),
    /// String identifier used by Ethereum subscriptions.
    String(String),
}

/// One JSON-RPC notification received over WebSocket.
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct RpcNotification {
    /// JSON-RPC protocol version.
    pub jsonrpc: String,
    /// Wire-compatible notification method.
    pub method: String,
    /// Notification parameters.
    pub params: Value,
}

/// What the calls share until the program closes the client. The next calls get a new one.
#[derive(Default)]
struct Session {
    /// The last one that was opened. It may be over.
    connection: Mutex<Option<Arc<Connection>>>,
    /// Cancelled by `close`. That ends the connection, and the calls that wait for one.
    closed: CancellationToken,
}

pub(crate) struct WebSocketJsonRpcTransport {
    connection_url: Url,
    /// For a URL with a user name or a password.
    login: HeaderMap,
    /// Whether the URL has an RPC key of ERPC.
    has_rpc_key: bool,
    public_endpoint: String,
    redaction_secrets: Vec<String>,
    timeout: Duration,
    session: std::sync::Mutex<Arc<Session>>,
    configured: bool,
    namespace: String,
    /// `SolanaSubscriptions` and `EthereumSubscriptions` have never been `UnwindSafe`. To
    /// become so would be a new promise.
    not_unwind_safe: PhantomData<Box<dyn Send + Sync>>,
}

impl WebSocketJsonRpcTransport {
    /// Of the headers of the caller, it uses only those that replace the login of the URL.
    pub fn new(connection_url: Url, headers: &HeaderMap, timeout: Duration) -> Self {
        let credential = connection_url
            .query_pairs()
            .find_map(|(key, value)| (key == "api-key").then(|| value.into_owned()))
            .unwrap_or_default();
        let login = login_headers(&connection_url, headers);
        let redaction_secrets = hosted_redaction_secrets(&credential, &connection_url, &login);
        Self {
            login,
            has_rpc_key: true,
            ..Self::new_direct(connection_url, redaction_secrets, timeout, "subscriptions")
        }
    }

    pub(crate) fn new_direct(
        connection_url: Url,
        redaction_secrets: Vec<String>,
        timeout: Duration,
        namespace: impl Into<String>,
    ) -> Self {
        Self::from_parts(connection_url, redaction_secrets, timeout, namespace, true)
    }

    pub(crate) fn unavailable(namespace: impl Into<String>, timeout: Duration) -> Self {
        Self::from_parts(
            Url::parse("ws://127.0.0.1/").expect("static unavailable endpoint"),
            Vec::new(),
            timeout,
            namespace,
            false,
        )
    }

    fn from_parts(
        connection_url: Url,
        redaction_secrets: Vec<String>,
        timeout: Duration,
        namespace: impl Into<String>,
        configured: bool,
    ) -> Self {
        let public_endpoint = if configured {
            public_endpoint(connection_url.clone()).into()
        } else {
            String::new()
        };
        Self {
            connection_url,
            login: HeaderMap::new(),
            has_rpc_key: false,
            public_endpoint,
            redaction_secrets,
            timeout,
            session: std::sync::Mutex::default(),
            configured,
            namespace: namespace.into(),
            not_unwind_safe: PhantomData,
        }
    }

    /// Shows the endpoint without its path, which may hold a credential.
    pub(crate) fn with_origin_endpoint(mut self) -> Self {
        self.public_endpoint = origin(&self.public_endpoint).unwrap_or_default();
        self
    }

    pub fn endpoint(&self) -> &str {
        &self.public_endpoint
    }

    /// The open connection, or a new one. The time limit includes the wait for another call
    /// that opens it.
    async fn connection(&self) -> Result<Arc<Connection>> {
        require_configured(self.configured, &self.namespace)?;
        let session = Arc::clone(&lock(&self.session));
        let opening = pin!(self.open(&session));
        match limited(self.timeout, Some(&session.closed), opening).await {
            Ok(result) => result,
            Err(Interrupted::Aborted) => Err(connection_closed(&None)),
            Err(Interrupted::TimedOut(limit)) => Err(timeout(limit)),
        }
    }

    async fn open(&self, session: &Session) -> Result<Arc<Connection>> {
        let mut current = session.connection.lock().await;
        if let Some(connection) = current.as_ref() {
            if !connection.is_over() {
                return Ok(Arc::clone(connection));
            }
        }
        // Its state is large, and most calls find an open connection.
        let connecting = connect(&self.connection_url, &self.login, self.has_rpc_key);
        let socket = Box::pin(connecting).await?;
        let connection = Arc::new(Connection::new(
            socket,
            session.closed.child_token(),
            self.timeout,
            self.redaction_secrets.clone(),
        ));
        *current = Some(Arc::clone(&connection));
        Ok(connection)
    }

    pub async fn request<T: DeserializeOwned>(&self, method: &str, params: Value) -> Result<T> {
        let connection = self.connection().await?;
        let answered = connection.request(method, params, Effect::Nothing).await;
        answered.map(|(answer, _)| answer)
    }

    /// Starts a subscription, whose identifier is `id` of the answer. The server ends it
    /// with a notification that `is_last`.
    pub async fn subscribe<T: DeserializeOwned>(
        &self,
        method: &str,
        params: Value,
        unsubscribe_method: &str,
        id: impl FnOnce(T) -> SubscriptionId,
        is_last: fn(&Value) -> bool,
    ) -> Result<RpcSubscription> {
        let connection = self.connection().await?;
        let inbox = Inbox::new(is_last, unsubscribe_method);
        let effect = Effect::Start(Arc::clone(&inbox));
        let (answer, call) = connection.request(method, params, effect).await?;
        Ok(RpcSubscription {
            id: id(answer),
            call,
            inbox,
            not_unwind_safe: PhantomData,
        })
    }

    /// Waits for nothing, because a call that the program keeps but does not look at may be
    /// opening the connection. It is `async` like the public methods that call it.
    #[allow(clippy::unused_async)]
    pub async fn close(&self) {
        let session = std::mem::take(&mut *lock(&self.session));
        session.closed.cancel();
    }
}

/// Active subscription with typed notification retrieval and idempotent unsubscribe.
///
/// It ends with [`unsubscribe`](Self::unsubscribe), when it is dropped, when its client is
/// closed, and when the connection is lost. The client does not subscribe again by itself.
pub struct RpcSubscription {
    /// Server subscription identifier.
    pub id: SubscriptionId,
    /// Ends the subscription on the server when it is dropped. `RpcSubscription` itself cannot
    /// have a `Drop`, because a program may move `id` out of it.
    call: Call,
    inbox: Arc<Inbox>,
    /// This type has never been `UnwindSafe`. To become so would be a new promise.
    not_unwind_safe: PhantomData<Box<dyn Send + Sync>>,
}

impl RpcSubscription {
    /// Waits for the next matching notification and deserializes its `result`.
    ///
    /// When the subscription has ended, this returns the notifications that have arrived
    /// before, and then an [`ErpcError::Transport`] at every call.
    ///
    /// A subscription keeps the last 256 notifications that were not read. When it had to
    /// drop older ones, this returns an [`ErpcError::Transport`] once, whose
    /// [`missed_notifications`] says how many. The subscription is still open then, and the
    /// next call returns the oldest one that it has.
    ///
    /// [`ErpcError::Transport`]: crate::ErpcError::Transport
    /// [`missed_notifications`]: crate::ErpcError::missed_notifications
    pub async fn next<T: DeserializeOwned>(&self) -> Result<T> {
        self.try_next().await?.ok_or_else(|| stream_closed(&None))
    }

    /// Does what [`next`](Self::next) does, and returns `None` when the subscription has ended
    /// without a failure: after [`unsubscribe`](Self::unsubscribe), when its client was
    /// closed, and after the result of
    /// [`signature_subscribe`](crate::SolanaSubscriptions::signature_subscribe).
    ///
    /// It still returns an [`ErpcError::Transport`](crate::ErpcError::Transport) when it has
    /// missed notifications, and when the connection was lost.
    pub async fn try_next<T: DeserializeOwned>(&self) -> Result<Option<T>> {
        let Some(result) = self.inbox.take().await? else {
            return Ok(None);
        };
        serde_json::from_value(result)
            .map(Some)
            .map_err(|_| invalid_response("ERPC returned an unexpected result shape"))
    }

    /// Unsubscribes, which ends [`next`](Self::next). Returns `true` without a request when
    /// the subscription has ended already.
    pub async fn unsubscribe(&self) -> Result<bool> {
        let connection = &self.call.connection;
        connection.unsubscribe(&self.id, &self.inbox).await
    }
}
