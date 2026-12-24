//! Sui gRPC-Web client with a bounded public surface.

use std::{fmt, iter::once, marker::PhantomData, sync::Arc};

use crate::{
    ErpcError, Result,
    generated::sui_rpc_v2,
    rpc::{RequestOptions, print_unsent},
    sui_grpc_web,
    sui_measure::{Measured, Refusal, measure},
};
use prost::Message;

/// Exact case-sensitive Sui unary method paths supported by this SDK.
pub const SUI_GRPC_WEB_METHODS: &[&str] = sui_rpc_v2::SUI_GRPC_WEB_METHODS;

/// Binary gRPC-Web content type required by the Sui endpoint.
pub const SUI_GRPC_WEB_CONTENT_TYPE: &str = sui_grpc_web::SUI_GRPC_WEB_CONTENT_TYPE;

/// Sui service identity returned by `GetServiceInfo`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SuiServiceInfo {
    /// Full Sui genesis digest used as the chain identifier.
    pub chain_id: String,
    /// Human-readable Sui chain name.
    pub chain: String,
    /// Current epoch number.
    pub epoch: u64,
    /// Current checkpoint height.
    pub checkpoint_height: u64,
    /// Service timestamp in Unix seconds.
    pub timestamp_seconds: i64,
    /// Nanosecond component of the service timestamp.
    pub timestamp_nanos: i32,
    /// Lowest checkpoint retained by the service.
    pub lowest_available_checkpoint: u64,
    /// Lowest checkpoint retained for object queries.
    pub lowest_available_checkpoint_objects: u64,
    /// Optional server version string.
    pub server: Option<String>,
}

/// Sui object identity projection returned by `GetObject`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SuiObjectSummary {
    /// Sui object identifier.
    pub object_id: String,
    /// Object version.
    pub version: u64,
    /// Object digest.
    pub digest: String,
}

/// Sui balance projection returned by `GetBalance`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SuiBalance {
    /// Coin type tag as returned by Sui.
    pub coin_type: String,
    /// Total balance in the exact base unit returned by Sui.
    pub balance: u64,
    /// Address balance component in the exact base unit.
    pub address_balance: u64,
    /// Coin balance component in the exact base unit.
    pub coin_balance: u64,
}

/// Public Sui namespace containing only the binary gRPC-Web client.
#[derive(Clone)]
pub struct SuiClient {
    /// Sui gRPC-Web client.
    pub grpc: SuiGrpcWebClient,
}

impl SuiClient {
    /// Constructs the namespace from the integrator-owned transport.
    pub(crate) fn new(transport: Arc<sui_grpc_web::SuiGrpcWebTransport>) -> SuiClient {
        Self {
            grpc: SuiGrpcWebClient { transport },
        }
    }
}

/// Sui gRPC-Web client.
///
/// `get_service_info`, `get_object` and `get_balance` return a short summary.
/// Every other method takes one request message of [`sui_rpc_v2`] and returns the
/// whole response message.
/// When the server refuses such a call, the error is [`ErpcError::JsonRpc`]
/// with the gRPC status number as its code.
///
/// ```no_run
/// use erpc_sdk::sui_rpc_v2::{FieldMask, GetTransactionRequest};
/// # async fn example(erpc: erpc_sdk::ErpcClient) -> erpc_sdk::Result<()> {
/// let response = erpc
///     .sui
///     .grpc
///     .get_transaction(&GetTransactionRequest {
///         digest: Some("transaction digest".to_owned()),
///         read_mask: Some(FieldMask {
///             paths: vec!["effects".to_owned()],
///         }),
///     })?
///     .send()
///     .await?;
/// # Ok(())
/// # }
/// ```
///
/// The namespace intentionally has no arbitrary request or transport escape
/// hatch. Each boundary below is checked independently by rustdoc.
///
/// ~~~compile_fail
/// use erpc_sdk::SuiGrpcWebClient;
/// let client: SuiGrpcWebClient = todo!();
/// let _ = client.raw("method", None);
/// ~~~
///
/// ~~~compile_fail
/// use erpc_sdk::SuiGrpcWebClient;
/// let client: SuiGrpcWebClient = todo!();
/// let _ = client.request("method", ());
/// ~~~
///
/// ~~~compile_fail
/// use erpc_sdk::SuiGrpcWebClient;
/// let client: SuiGrpcWebClient = todo!();
/// let _ = client.path("/arbitrary");
/// ~~~
///
/// ~~~compile_fail
/// use erpc_sdk::SuiGrpcWebClient;
/// let client: SuiGrpcWebClient = todo!();
/// let _ = client.bytes(Vec::<u8>::new());
/// ~~~
///
/// ~~~compile_fail
/// use erpc_sdk::SuiGrpcWebClient;
/// let client: SuiGrpcWebClient = todo!();
/// let _ = client.batch(Vec::<()>::new());
/// ~~~
///
/// ~~~compile_fail
/// use erpc_sdk::SuiGrpcWebClient;
/// let client: SuiGrpcWebClient = todo!();
/// let _ = client.stream();
/// ~~~
///
/// ~~~compile_fail
/// use erpc_sdk::SuiGrpcWebClient;
/// let client: SuiGrpcWebClient = todo!();
/// let _ = client.subscription();
/// ~~~
///
/// ~~~compile_fail
/// use erpc_sdk::SuiGrpcWebClient;
/// let client: SuiGrpcWebClient = todo!();
/// let _ = client.transport();
/// ~~~
#[derive(Clone)]
pub struct SuiGrpcWebClient {
    transport: Arc<sui_grpc_web::SuiGrpcWebTransport>,
}

impl SuiGrpcWebClient {
    pub(crate) fn message_request<Q: Message + Measured, T: Message + Default + Measured>(
        &self,
        method: &'static str,
        request: &Q,
    ) -> Result<PendingSuiGrpcWebRequest<T>> {
        let body = sui_grpc_web::frame_request(request)?;
        if measure::<Q>(&body[sui_grpc_web::FRAME_HEADER_LEN..]) == Err(Refusal::TooDeep) {
            return Err(ErpcError::Config(
                "Sui request must be nested at most 100 deep".to_owned(),
            ));
        }
        Ok(PendingSuiGrpcWebRequest {
            transport: Arc::clone(&self.transport),
            method,
            body,
            decoder: decode_measured,
            marker: PhantomData,
        })
    }

    /// Returns the credential-safe configured origin, or an empty string.
    #[must_use]
    pub fn endpoint(&self) -> String {
        self.transport.endpoint()
    }

    /// Creates an inert `GetServiceInfo` request.
    #[must_use]
    pub fn get_service_info(&self) -> PendingSuiGrpcWebRequest<SuiServiceInfo> {
        PendingSuiGrpcWebRequest {
            transport: Arc::clone(&self.transport),
            method: SUI_GRPC_WEB_METHODS[0],
            body: vec![0, 0, 0, 0, 0],
            decoder: decode_service_info,
            marker: PhantomData,
        }
    }

    /// Creates an inert `GetObject` request.
    pub fn get_object(
        &self,
        object_id: impl Into<String>,
        version: Option<u64>,
    ) -> Result<PendingSuiGrpcWebRequest<SuiObjectSummary>> {
        let object_id = object_id.into();
        validate_input(&object_id)?;
        let body = sui_grpc_web::frame_request(&crate::sui_proto::GetObjectRequest {
            object_id: Some(object_id),
            version,
        })?;
        Ok(PendingSuiGrpcWebRequest {
            transport: Arc::clone(&self.transport),
            method: SUI_GRPC_WEB_METHODS[1],
            body,
            decoder: decode_object,
            marker: PhantomData,
        })
    }

    /// Creates an inert `GetBalance` request.
    pub fn get_balance(
        &self,
        owner: impl Into<String>,
        coin_type: impl Into<String>,
    ) -> Result<PendingSuiGrpcWebRequest<SuiBalance>> {
        let owner = owner.into();
        let coin_type = coin_type.into();
        validate_input(&owner)?;
        validate_input(&coin_type)?;
        let body = sui_grpc_web::frame_request(&crate::sui_proto::GetBalanceRequest {
            owner: Some(owner),
            coin_type: Some(coin_type),
        })?;
        Ok(PendingSuiGrpcWebRequest {
            transport: Arc::clone(&self.transport),
            method: SUI_GRPC_WEB_METHODS[2],
            body,
            decoder: decode_balance,
            marker: PhantomData,
        })
    }
}

/// Adds the methods that exchange whole messages of the generated schema.
macro_rules! sui_message_methods {
    ($($(#[$doc:meta])* $name:ident $path:literal $request:ident $response:ident;)*) => {
        impl $crate::SuiGrpcWebClient {
            $(
                $(#[$doc])*
                pub fn $name(
                    &self,
                    request: &$request,
                ) -> $crate::Result<$crate::PendingSuiGrpcWebRequest<$response>> {
                    self.message_request($path, request)
                }
            )*
        }
    };
}

pub(crate) use sui_message_methods;

/// An inert, typed Sui gRPC-Web request.
#[must_use = "nothing is sent until you call `send`"]
pub struct PendingSuiGrpcWebRequest<T> {
    transport: Arc<sui_grpc_web::SuiGrpcWebTransport>,
    method: &'static str,
    body: Vec<u8>,
    decoder: fn(&[u8]) -> Result<T>,
    marker: PhantomData<fn() -> T>,
}

impl<T> PendingSuiGrpcWebRequest<T> {
    /// Sends this request with the default timeout and cancellation behavior.
    pub async fn send(self) -> Result<T> {
        self.send_with(RequestOptions::default()).await
    }

    /// Sends this request with caller-provided cancellation options.
    pub async fn send_with(self, options: RequestOptions) -> Result<T> {
        let bytes = self
            .transport
            .execute(self.method, &self.body, &options)
            .await?;
        (self.decoder)(&bytes)
    }
}

impl<T> fmt::Debug for PendingSuiGrpcWebRequest<T> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        print_unsent(formatter, "PendingSuiGrpcWebRequest", once(self.method))
    }
}

fn validate_input(value: &str) -> Result<()> {
    if value.is_empty() || value.bytes().any(|byte| byte.is_ascii_control()) {
        return Err(ErpcError::Config(
            "Sui input must be non-empty and contain no ASCII control characters".to_owned(),
        ));
    }
    Ok(())
}

fn decode_measured<T: Message + Default + Measured>(bytes: &[u8]) -> Result<T> {
    measure::<T>(bytes).map_err(|_| invalid_response())?;
    decode_message(bytes)
}

fn decode_message<T: Message + Default>(bytes: &[u8]) -> Result<T> {
    T::decode(bytes).map_err(|_| invalid_response())
}

fn decode_service_info(bytes: &[u8]) -> Result<SuiServiceInfo> {
    let response: crate::sui_proto::GetServiceInfoResponse = decode_message(bytes)?;
    let timestamp = response.timestamp.ok_or_else(invalid_response)?;
    let timestamp_nanos = timestamp.nanos;
    if !(0..1_000_000_000).contains(&timestamp_nanos) {
        return Err(invalid_response());
    }
    Ok(SuiServiceInfo {
        chain_id: required(response.chain_id)?,
        chain: required(response.chain)?,
        epoch: required(response.epoch)?,
        checkpoint_height: required(response.checkpoint_height)?,
        timestamp_seconds: timestamp.seconds,
        timestamp_nanos,
        lowest_available_checkpoint: required(response.lowest_available_checkpoint)?,
        lowest_available_checkpoint_objects: required(
            response.lowest_available_checkpoint_objects,
        )?,
        server: response.server,
    })
}

fn decode_object(bytes: &[u8]) -> Result<SuiObjectSummary> {
    let response: crate::sui_proto::GetObjectResponse = decode_message(bytes)?;
    let object = response.object.ok_or_else(invalid_response)?;
    Ok(SuiObjectSummary {
        object_id: required(object.id)?,
        version: required(object.version)?,
        digest: required(object.digest)?,
    })
}

fn decode_balance(bytes: &[u8]) -> Result<SuiBalance> {
    let response: crate::sui_proto::GetBalanceResponse = decode_message(bytes)?;
    let balance = response.balance.ok_or_else(invalid_response)?;
    let result = SuiBalance {
        coin_type: required(balance.coin_type)?,
        balance: required(balance.total)?,
        // Sui leaves out a part that is zero. The sum still has to match the total.
        address_balance: balance.address.unwrap_or(0),
        coin_balance: balance.coin.unwrap_or(0),
    };
    let components = result
        .address_balance
        .checked_add(result.coin_balance)
        .ok_or_else(invalid_response)?;
    if components != result.balance {
        return Err(invalid_response());
    }
    Ok(result)
}

fn required<T>(value: Option<T>) -> Result<T> {
    value.ok_or_else(invalid_response)
}

fn invalid_response() -> ErpcError {
    ErpcError::InvalidResponse("Sui gRPC-Web response protobuf is invalid".to_owned())
}
