//! Shared shape of the documented JSON-RPC clients.

/// Defines the JSON-RPC client of one chain. Its typed methods come from
/// `generated::documented_rpc_methods`.
macro_rules! documented_rpc_client {
    ($(#[$doc:meta])* $client:ident $({ $($field:ident: $type:ty),+ })?) => {
        $(#[$doc])*
        ///
        /// `raw`, `request` and `batch` come from [`RpcNamespace`](crate::RpcNamespace).
        /// Every call is sent once: nothing is retried and no redirect is
        /// followed. No method takes a wallet key.
        ///
        /// The namespace opens no subscription and keeps its transport private:
        ///
        /// ```compile_fail,E0599
        #[doc = concat!("# fn check(rpc: &erpc_sdk::", stringify!($client), ") {")]
        /// let _ = rpc.subscribe("newHeads", Vec::new());
        /// # }
        /// ```
        ///
        /// ```compile_fail,E0616
        #[doc = concat!("# fn check(rpc: &erpc_sdk::", stringify!($client), ") {")]
        /// let _ = &rpc.transport;
        /// # }
        /// ```
        #[derive(Clone)]
        pub struct $client {
            namespace: $crate::RpcNamespace,
            $($($field: $type,)+)?
        }

        impl $client {
            pub(crate) const fn new(
                transport: ::std::sync::Arc<$crate::HttpJsonRpcTransport>,
                $($($field: $type,)+)?
            ) -> Self {
                Self {
                    namespace: $crate::RpcNamespace::origin_only(transport),
                    $($($field,)+)?
                }
            }

            /// Returns the endpoint's origin, without credentials, path or query.
            #[must_use]
            pub fn endpoint(&self) -> String {
                self.namespace.endpoint()
            }
        }

        impl ::std::ops::Deref for $client {
            type Target = $crate::RpcNamespace;

            fn deref(&self) -> &Self::Target {
                &self.namespace
            }
        }
    };
}

/// Adds the typed methods of one catalog to every client that offers it.
macro_rules! documented_rpc_methods {
    ($($client:ident)+ => $methods:tt) => {
        $(documented_rpc_methods!(@client $client $methods);)+
    };
    (@client $client:ident {
        without_params { $($(#[$plain_doc:meta])* $plain:ident $plain_wire:literal $plain_result:ty;)* }
        with_params { $($(#[$doc:meta])* $name:ident $wire:literal $result:ty;)* }
    }) => {
        impl $crate::$client {
            $(
                $(#[$plain_doc])*
                #[must_use]
                pub fn $plain(&self) -> $crate::PendingRpcRequest<$plain_result> {
                    self.raw($plain_wire, Some(::serde_json::Value::Array(Vec::new())))
                }
            )*
            $(
                $(#[$doc])*
                pub fn $name<P: ::serde::Serialize>(
                    &self,
                    params: P,
                ) -> $crate::Result<$crate::PendingRpcRequest<$result>> {
                    self.request($wire, params)
                }
            )*
        }
    };
}

pub(crate) use documented_rpc_client;
pub(crate) use documented_rpc_methods;
