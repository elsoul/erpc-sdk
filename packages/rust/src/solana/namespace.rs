//! Shared shape of the extended JSON-RPC namespaces.

macro_rules! namespace_client {
    ($name:ident, $policy:expr, $(($method:ident, $wire:literal, $result:ty)),* $(,)?) => {
        #[doc = concat!(stringify!($name), " JSON-RPC namespace.")]
        #[derive(Clone)]
        pub struct $name {
            namespace: RpcNamespace,
        }

        impl $name {
            pub(super) const fn new(transport: Arc<HttpJsonRpcTransport>) -> Self {
                Self { namespace: RpcNamespace::new(transport, $policy) }
            }

            $(
                #[doc = concat!("Creates a pending `", $wire, "` request.")]
                pub fn $method<P: Serialize>(&self, params: P) -> Result<PendingRpcRequest<$result>> {
                    self.namespace.request($wire, params)
                }
            )*
        }

        impl Deref for $name {
            type Target = RpcNamespace;

            fn deref(&self) -> &Self::Target {
                &self.namespace
            }
        }
    };
}

pub(super) use namespace_client;
