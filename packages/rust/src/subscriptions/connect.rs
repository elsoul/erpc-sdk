//! Opens a WebSocket, and says why that failed.

use reqwest::header::HeaderMap;
use tokio::net::{TcpStream, lookup_host};
use tokio_tungstenite::{
    client_async_tls_with_config,
    tungstenite::{
        Error, client::IntoClientRequest, error::ProtocolError, protocol::WebSocketConfig,
    },
};
use url::Url;

use super::connection::Socket;
use crate::{
    Result,
    error::{CLOSED, HOST_NOT_FOUND, HTTP_STATUS, connection_failed, transport_reason},
};

/// The largest message from the server, in one frame or in several. The library takes the memory
/// that a frame announces before the frame has arrived, so there is a limit.
const MAX_MESSAGE_BYTES: usize = 256 << 20;

/// The library leaves out the user name and the password of the URL, so `login` has them. With
/// `has_rpc_key`, the URL has an RPC key of ERPC.
pub(super) async fn connect(url: &Url, login: &HeaderMap, has_rpc_key: bool) -> Result<Socket> {
    let failed = |reason| connection_failed("Unable to connect to ERPC WebSocket", reason);
    let host = url.host_str().unwrap_or_default();
    let port = url.port_or_known_default().unwrap_or_default();
    let addresses: Vec<_> = lookup_host(format!("{host}:{port}"))
        .await
        .map_err(|_| failed(Some(HOST_NOT_FOUND)))?
        .collect();
    let stream = TcpStream::connect(&*addresses)
        .await
        .map_err(|error| failed(transport_reason(&error, false)))?;
    // Send a small request at once, and not after the server has confirmed the one before. The
    // connection also works when the system refuses this.
    let _ = stream.set_nodelay(true);
    let opening = async {
        let mut request = url.as_str().into_client_request()?;
        request.headers_mut().extend(login.clone());
        let limits = WebSocketConfig::default()
            .max_message_size(Some(MAX_MESSAGE_BYTES))
            .max_frame_size(Some(MAX_MESSAGE_BYTES));
        client_async_tls_with_config(request, stream, Some(limits), None).await
    };
    match opening.await {
        Ok((socket, _)) => Ok(socket),
        // What the server wrote with its refusal may hold the URL.
        Err(Error::Http(refusal)) => {
            let status = refusal.status().as_u16();
            let advice = if has_rpc_key && status == 401 {
                "; check the RPC key"
            } else {
                ""
            };
            Err(failed(Some(&format!("{HTTP_STATUS}{status}{advice}"))))
        }
        Err(Error::Protocol(ProtocolError::HandshakeIncomplete)) => Err(failed(Some(CLOSED))),
        Err(error) => Err(failed(transport_reason(&error, false))),
    }
}

#[cfg(test)]
mod tests {
    use tokio::net::TcpListener;
    use tokio_tungstenite::{MaybeTlsStream, accept_async};

    use super::*;

    /// Otherwise, the second of two requests waits until the server has confirmed the first.
    #[tokio::test]
    async fn a_small_request_is_sent_at_once() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (url, login) = (Url::parse(&url).unwrap(), HeaderMap::new());
        let server = async { accept_async(listener.accept().await.unwrap().0).await };
        let (client, _server) = tokio::join!(connect(&url, &login, false), server);
        let socket = client.unwrap();
        let MaybeTlsStream::Plain(stream) = socket.get_ref() else {
            panic!("this URL has no TLS");
        };
        assert!(stream.nodelay().unwrap());
    }
}
