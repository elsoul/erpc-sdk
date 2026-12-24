use std::{fmt, iter::once, sync::Arc};

use serde_json::Value;

use crate::{
    RequestOptions, Result,
    config::origin,
    documented::documented_rpc_client,
    rpc::{HttpJsonRpcTransport, print_unsent},
    service::ServiceParams,
};

pub use crate::generated::documented_rpc_methods::TRON_RPC_METHODS;

/// TRON Mainnet service client.
///
/// TRON Mainnet uses chain ID `728126428` (`0x2b6653dc`). The native balance
/// returned by `eth_getBalance` is a raw JSON-RPC quantity in lowercase `sun`
/// units (`1 TRX = 1,000,000 sun`); this client does not parse or convert it.
#[derive(Clone)]
pub struct TronClient {
    /// TRON Mainnet JSON-RPC namespace.
    pub rpc: TronRpcClient,
}

impl TronClient {
    pub(crate) fn new(
        transport: Arc<HttpJsonRpcTransport>,
        http: Arc<HttpJsonRpcTransport>,
    ) -> Self {
        let wallet = TronWalletClient {
            http: Arc::clone(&http),
        };
        Self {
            rpc: TronRpcClient::new(transport, wallet, TronWalletSolidityClient { http }),
        }
    }

    /// The node's `/wallet` HTTP API: the latest state, and broadcasting.
    ///
    /// A method, because a second public field would break code that names every
    /// field of this struct.
    #[must_use]
    pub const fn wallet(&self) -> &TronWalletClient {
        &self.rpc.wallet
    }

    /// The node's `/walletsolidity` HTTP API: solidified state only.
    #[must_use]
    pub const fn wallet_solidity(&self) -> &TronWalletSolidityClient {
        &self.rpc.wallet_solidity
    }
}

documented_rpc_client! {
    /// TRON Mainnet JSON-RPC namespace.
    ///
    /// JSON-RPC quantities and results remain raw strings; in particular, no
    /// `41` prefix or `Base58Check` address conversion is applied. Callers
    /// should use the documented interoperable 20-byte `0x` hexadecimal address
    /// form and the `latest` state selector.
    ///
    /// A caller-owned direct endpoint is the complete request target, so its
    /// `/jsonrpc` suffix, encoded path and query are retained unchanged.
    TronRpcClient { wallet: TronWalletClient, wallet_solidity: TronWalletSolidityClient }
}

macro_rules! tron_http_client {
    ($(#[$doc:meta])* $client:ident) => {
        $(#[$doc])*
        ///
        /// Every call is one POST of a JSON object. The answer is returned as
        /// the node sent it, also when it holds an `Error` or a `code`.
        #[derive(Clone)]
        pub struct $client {
            http: Arc<HttpJsonRpcTransport>,
        }

        impl $client {
            /// Returns the endpoint's origin, without credentials, path or
            /// query. It is empty when the HTTP API is not configured.
            #[must_use]
            pub fn endpoint(&self) -> String {
                origin(&self.http.endpoint()).unwrap_or_default()
            }

            pub(crate) fn post(
                &self,
                path: &'static str,
                params: ServiceParams,
            ) -> PendingTronHttpRequest {
                PendingTronHttpRequest {
                    http: Arc::clone(&self.http),
                    path,
                    body: params.into_value(),
                }
            }
        }
    };
}

tron_http_client! {
    /// The `/wallet` HTTP API of a TRON node.
    TronWalletClient
}

tron_http_client! {
    /// The `/walletsolidity` HTTP API of a TRON node.
    TronWalletSolidityClient
}

/// An inert TRON HTTP call. Network I/O begins only when `send` is awaited.
#[must_use = "nothing is sent until you call `send`"]
pub struct PendingTronHttpRequest {
    http: Arc<HttpJsonRpcTransport>,
    path: &'static str,
    body: Value,
}

impl PendingTronHttpRequest {
    /// Sends with default options.
    pub async fn send(self) -> Result<Value> {
        self.send_with(RequestOptions::default()).await
    }

    /// Sends with cancellation options.
    pub async fn send_with(self, options: RequestOptions) -> Result<Value> {
        self.http.post_path(self.path, &self.body, &options).await
    }
}

impl fmt::Debug for PendingTronHttpRequest {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        print_unsent(formatter, "PendingTronHttpRequest", once(self.path))
    }
}
