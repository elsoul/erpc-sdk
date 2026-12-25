//! One WebSocket connection, and everything that ends with it.

use std::{
    pin::pin,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use futures_util::{
    Sink, SinkExt, StreamExt,
    stream::{self, SplitStream},
};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};
use tokio::{net::TcpStream, sync::mpsc};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, tungstenite::Message};
use tokio_util::sync::CancellationToken;

use super::{
    SubscriptionId,
    closing::{connection_closed, why},
    inbox::{End, Inbox},
    routes::{Effect, Routes, request},
};
use crate::{
    ErpcError, JsonRpcErrorObject, JsonRpcId, Result,
    error::{interrupted, invalid_response, rpc_error_with_secrets},
    rpc::{decode_json, parse_json_rpc_id},
    shared::limits::limited,
};

/// How long a connection is read after `close`, twice. What has arrived before is not lost:
/// the runtime looks at the network before it ends a timer. On a busy machine it may have
/// looked before `close`, and ended the first timer after it, but not the second one.
const LAST_LOOK: Duration = Duration::from_millis(1);

pub(super) type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// An open connection. Its calls and its subscriptions end with it.
pub(super) struct Connection {
    requests: mpsc::UnboundedSender<Message>,
    routes: Arc<Mutex<Routes>>,
    /// Cancelled when the program has closed the connection. That ends the calls and the
    /// subscriptions now, and tells the server in the background.
    closed: CancellationToken,
    /// Cancelled when the connection is over, also when it was lost.
    over: CancellationToken,
    timeout: Duration,
}

impl Connection {
    /// Reads and writes in two tasks. They end when either side closes the
    /// connection, and when nobody has this value any more.
    pub(super) fn new(
        socket: Socket,
        closed: CancellationToken,
        timeout: Duration,
        redaction_secrets: Vec<String>,
    ) -> Self {
        let (sink, stream) = socket.split();
        let (requests, received_requests) = mpsc::unbounded_channel();
        let routes = Arc::new(Mutex::new(Routes::default()));
        let over = closed.child_token();
        let reader = Reader {
            requests: requests.clone(),
            routes: Arc::clone(&routes),
            redaction_secrets,
            closed: closed.clone(),
            over: over.clone(),
        };
        tokio::spawn(write(sink, received_requests, over.clone(), timeout));
        tokio::spawn(read(stream, reader, timeout));
        Self {
            requests,
            routes,
            closed,
            over,
            timeout,
        }
    }

    pub(super) fn is_over(&self) -> bool {
        self.over.is_cancelled()
    }

    /// The error of a call that ends with the connection.
    fn closed_error(&self) -> ErpcError {
        connection_closed(&lock(&self.routes).why)
    }

    /// Returns the answer, and the call, which goes on until it is dropped.
    pub(super) async fn request<T: DeserializeOwned>(
        self: &Arc<Self>,
        method: &str,
        params: Value,
        effect: Effect,
    ) -> Result<(T, Call)> {
        let (id, answer) = lock(&self.routes).add_call(effect);
        let connection = Arc::clone(self);
        let call = Call { connection, id };
        if self.requests.send(request(id, method, &params)).is_err() {
            return Err(if self.is_over() {
                self.closed_error()
            } else {
                ErpcError::Transport("Unable to send ERPC WebSocket request".to_owned())
            });
        }
        let answer = pin!(async {
            tokio::select! {
                biased;
                answer = answer => answer.unwrap_or_else(|_| Err(self.closed_error())),
                () = self.over.cancelled() => Err(self.closed_error()),
            }
        });
        let value = limited(self.timeout, None, answer)
            .await
            .map_err(interrupted)??;
        serde_json::from_value(value)
            .map(|answer| (answer, call))
            .map_err(|_| invalid_response("ERPC returned an unexpected result shape"))
    }

    /// Ends one subscription. Returns `true` without a request when it has ended already, and
    /// when another one of this connection is equal to it.
    pub(super) async fn unsubscribe(
        self: &Arc<Self>,
        id: &SubscriptionId,
        inbox: &Arc<Inbox>,
    ) -> Result<bool> {
        // The next connection may use this identifier for another subscription.
        if self.is_over() || lock(&self.routes).leave(id, inbox) {
            return Ok(true);
        }
        let (method, effect) = (&inbox.unsubscribe_method, Effect::Stop(id.clone()));
        let result = self.request(method, serde_json::json!([id]), effect).await;
        // Its last notification, `close`, or the end of an equal one may have come first.
        let has_finished = self.closed.is_cancelled() || inbox.ended() == Some(End::Finished);
        if has_finished {
            return Ok(true);
        }
        result.map(|(has_ended, _)| has_ended)
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.closed.cancel();
    }
}

/// What the program has of a call. The call of a subscription goes on after the answer, for as
/// long as the program has the subscription.
pub(super) struct Call {
    pub(super) connection: Arc<Connection>,
    id: u64,
}

impl Drop for Call {
    fn drop(&mut self) {
        let connection = &self.connection;
        let mut routes = lock(&connection.routes);
        routes.give_up(self.id);
        // Everything ends with the connection, and that ends when nobody else has it.
        if !connection.is_over() && Arc::strong_count(connection) > 1 {
            routes.clean_up(&connection.requests);
        }
    }
}

pub(super) fn lock<T>(shared: &Mutex<T>) -> MutexGuard<'_, T> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

async fn write(
    mut sink: impl Sink<Message> + Unpin,
    mut requests: mpsc::UnboundedReceiver<Message>,
    over: CancellationToken,
    timeout: Duration,
) {
    // The requests that wait go out together. When that fails, the other task finds the end as
    // well, after it has read what has arrived.
    let mut requests = stream::poll_fn(|context| requests.poll_recv(context)).map(Ok);
    over.run_until_cancelled(sink.send_all(&mut requests)).await;
    let _ = tokio::time::timeout(timeout, sink.close()).await;
}

async fn read(mut stream: SplitStream<Socket>, reader: Reader, timeout: Duration) {
    let reading = reader.receive_all(&mut stream);
    if reader.over.run_until_cancelled(reading).await.is_none() {
        for _ in 0..2 {
            let _ = tokio::time::timeout(LAST_LOOK, reader.receive_all(&mut stream)).await;
        }
    }
    // The calls and the subscriptions do not wait for the server to close its side.
    drop(reader);
    let closing = async { while let Some(Ok(_)) = stream.next().await {} };
    let _ = tokio::time::timeout(timeout, closing).await;
}

/// Hands over what the server sends. The connection is over when this is dropped,
/// which also happens when its runtime ends.
struct Reader {
    requests: mpsc::UnboundedSender<Message>,
    routes: Arc<Mutex<Routes>>,
    redaction_secrets: Vec<String>,
    closed: CancellationToken,
    over: CancellationToken,
}

impl Drop for Reader {
    fn drop(&mut self) {
        // First, because a program that sees the end may subscribe again at once.
        self.over.cancel();
        lock(&self.routes).end(self.closed.is_cancelled());
    }
}

impl Reader {
    /// Reads until the server closes the connection, or until it is lost.
    async fn receive_all(&self, stream: &mut SplitStream<Socket>) {
        while let Some(Ok(message)) = stream.next().await {
            self.receive(&message);
            if message.is_close() {
                break;
            }
        }
    }

    fn receive(&self, message: &Message) {
        let values = match message {
            Message::Text(text) => decode_json(text),
            Message::Binary(bytes) => decode_json(&String::from_utf8_lossy(bytes)),
            // After `close`, this only answers the message of the program.
            Message::Close(Some(frame)) if !self.closed.is_cancelled() => {
                lock(&self.routes).why = Some(why(frame, &self.redaction_secrets));
                return;
            }
            _ => return,
        };
        let values = match values {
            Ok(Value::Array(values)) => values,
            Ok(value) => vec![value],
            Err(_) => return,
        };
        for value in values {
            self.dispatch(value);
        }
    }

    fn dispatch(&self, value: Value) {
        let Value::Object(mut object) = value else {
            return;
        };
        if let Some(id) = object.get("id") {
            if let Ok(JsonRpcId::Number(id)) = parse_json_rpc_id(id) {
                let mut routes = lock(&self.routes);
                routes.answer(id, || self.result(object));
                routes.clean_up(&self.requests);
            }
            return;
        }
        if object.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
            return;
        }
        let (method, params) = (object.remove("method"), object.remove("params"));
        if let (Some(Value::String(_)), Some(Value::Object(mut params))) = (method, params) {
            let id = params.remove("subscription").map(serde_json::from_value);
            if let Some(Ok(id)) = id {
                lock(&self.routes).notify(id, Arc::new(params.remove("result")));
            }
        }
    }

    /// The result of a call, or its error without the credentials.
    fn result(&self, mut answer: Map<String, Value>) -> Result<Value> {
        if let Some(error) = answer.remove("error") {
            let error = serde_json::from_value::<JsonRpcErrorObject>(error)
                .map_err(|_| invalid_response("ERPC returned an invalid RPC error"))?;
            return Err(rpc_error_with_secrets(error, &self.redaction_secrets));
        }
        let result = answer.remove("result");
        result.ok_or_else(|| invalid_response("ERPC returned an invalid response"))
    }
}

#[cfg(test)]
mod tests {
    use std::{
        pin::Pin,
        task::{Context, Poll},
    };

    use futures_util::FutureExt;
    use tokio::net::TcpListener;
    use tokio_tungstenite::{accept_async, connect_async};

    use super::*;

    const LIMIT: Duration = Duration::from_secs(10);

    async fn connect(closed: CancellationToken) -> (Arc<Connection>, WebSocketStream<TcpStream>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let server = async { accept_async(listener.accept().await.unwrap().0).await };
        let (client, server) = tokio::join!(connect_async(url), server);
        let connection = Connection::new(client.unwrap().0, closed, LIMIT, Vec::new());
        (Arc::new(connection), server.unwrap())
    }

    /// The program closes the client when a call has its connection, and has not sent yet.
    #[tokio::test]
    async fn a_call_that_comes_too_late_says_that_the_connection_is_closed() {
        let closed = CancellationToken::new();
        let (connection, _server) = connect(closed.clone()).await;
        closed.cancel();
        connection.requests.closed().await;
        let call = connection.request::<u64>("slotSubscribe", Value::Null, Effect::Nothing);
        assert_eq!(
            call.await.err().unwrap().to_string(),
            connection_closed(&None).to_string()
        );
    }

    /// A program may use one connection for months.
    #[tokio::test]
    async fn nothing_is_kept_of_a_call_that_has_ended() {
        let (connection, mut server) = connect(CancellationToken::new()).await;
        let start = || Effect::Start(Inbox::new(|_| false, "slotUnsubscribe"));
        let mut calls = [start(), start(), Effect::Nothing].map(|effect| {
            let mut call = Box::pin(connection.request::<u64>("method", Value::Null, effect));
            assert!((&mut call).now_or_never().is_none());
            Some(call)
        });
        for _ in 0..3 {
            server.next().await.unwrap().unwrap();
        }
        let answered = calls[0].take().unwrap();
        // The server answers only one of the other two.
        drop(calls);
        let params = serde_json::json!({"subscription": 1});
        let notification = serde_json::json!({"jsonrpc": "2.0", "method": "n", "params": params});
        let answer = |id| serde_json::json!({"jsonrpc": "2.0", "id": id, "result": id});
        for message in [notification, answer(1), answer(2)] {
            let message = Message::text(message.to_string());
            server.send(message).await.unwrap();
        }
        let (id, call) = answered.await.unwrap();
        assert_eq!(id, 1);
        drop(call);
        let kept = async {
            while !lock(&connection.routes).is_empty() {
                tokio::task::yield_now().await;
            }
        };
        tokio::time::timeout(LIMIT, kept).await.unwrap();
    }

    #[derive(Default)]
    struct Network {
        requests: usize,
        writes: usize,
    }

    impl Sink<Message> for &mut Network {
        type Error = ErpcError;

        fn poll_ready(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<()>> {
            Poll::Ready(Ok(()))
        }

        fn start_send(mut self: Pin<&mut Self>, _: Message) -> Result<()> {
            self.requests += 1;
            Ok(())
        }

        fn poll_flush(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<()>> {
            self.writes += 1;
            Poll::Ready(Ok(()))
        }

        fn poll_close(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<()>> {
            Poll::Ready(Ok(()))
        }
    }

    /// Every write is sent at once, so one for each request would be many small packets.
    #[tokio::test]
    async fn requests_that_wait_go_out_in_one_write() {
        let (requests, received_requests) = mpsc::unbounded_channel();
        for _ in 0..3 {
            requests.send(Message::text("")).unwrap();
        }
        drop(requests);
        let (mut network, over) = (Network::default(), CancellationToken::new());
        write(&mut network, received_requests, over, Duration::ZERO).await;
        assert_eq!((network.requests, network.writes), (3, 1));
    }
}
