//! Transports made from the checked configuration.

use std::sync::Arc;

use crate::{
    HttpJsonRpcTransport, HttpTransportConfig, Result, avalanche,
    config::{ResolvedErpcClientConfig, ResolvedRpcEndpoint, endpoint_with_path, websocket_url},
    rest::RestTransport,
    rpc::DEFAULT_BATCH_LIMIT,
    subscriptions::WebSocketJsonRpcTransport,
    sui_grpc_web,
};

/// Transport of one chain: the caller's own endpoint, the hosted one when there
/// is an API key, or none.
pub(super) fn rpc_transport(
    resolved: &ResolvedErpcClientConfig,
    direct: Option<&ResolvedRpcEndpoint>,
    hosted_endpoint: &url::Url,
    client: &reqwest::Client,
    namespace: &str,
    max_batch_size: usize,
) -> HttpJsonRpcTransport {
    let timeout = resolved.timeout;
    let client = client.clone();
    if let Some(endpoint) = direct {
        HttpJsonRpcTransport::new_direct(
            endpoint.http_url.clone(),
            endpoint.headers.clone(),
            endpoint.redaction_secrets.clone(),
            max_batch_size,
            timeout,
            client,
            namespace,
        )
    } else if let Some(api_key) = &resolved.api_key {
        HttpJsonRpcTransport::new(HttpTransportConfig {
            api_key: api_key.clone(),
            endpoint: hosted_endpoint.clone(),
            headers: resolved.headers.clone(),
            max_batch_size,
            timeout,
            client,
        })
    } else {
        HttpJsonRpcTransport::unavailable(namespace, timeout, client)
    }
}

pub(super) fn bitcoin_rpc_transport(
    resolved: &ResolvedErpcClientConfig,
    client: &reqwest::Client,
) -> Result<Arc<HttpJsonRpcTransport>> {
    if let Some(endpoint) = &resolved.bitcoin_rpc {
        return Ok(Arc::new(HttpJsonRpcTransport::new_direct_bitcoin(
            endpoint.http_url.clone(),
            endpoint.headers.clone(),
            endpoint.redaction_secrets.clone(),
            resolved.timeout,
            client.clone(),
            "bitcoin.rpc",
        )));
    }
    if let Some(api_key) = &resolved.api_key {
        return Ok(Arc::new(HttpJsonRpcTransport::new_bitcoin(
            api_key.clone(),
            endpoint_with_path(&resolved.endpoint, "/bitcoin"),
            resolved.headers.clone(),
            resolved.timeout,
            client.clone(),
        )?));
    }
    Ok(Arc::new(HttpJsonRpcTransport::unavailable(
        "bitcoin.rpc",
        resolved.timeout,
        client.clone(),
    )))
}

pub(super) fn sui_grpc_web_transport(
    resolved: &ResolvedErpcClientConfig,
    client: &reqwest::Client,
) -> Result<Arc<sui_grpc_web::SuiGrpcWebTransport>> {
    if let Some(endpoint) = &resolved.sui_grpc_web {
        return Ok(Arc::new(sui_grpc_web::SuiGrpcWebTransport::new_direct(
            endpoint.base_url.clone(),
            endpoint.headers.clone(),
            resolved.timeout,
            client.clone(),
        )));
    }
    if let Some(api_key) = &resolved.api_key {
        return Ok(Arc::new(sui_grpc_web::SuiGrpcWebTransport::new_hosted(
            api_key.clone(),
            resolved.sui_endpoint.clone(),
            resolved.headers.clone(),
            resolved.timeout,
            client.clone(),
        )?));
    }
    Ok(Arc::new(sui_grpc_web::SuiGrpcWebTransport::unavailable(
        resolved.timeout,
        client.clone(),
    )))
}

pub(super) fn rest_transport(
    resolved: &ResolvedErpcClientConfig,
    endpoint: &url::Url,
    client: &reqwest::Client,
    namespace: &str,
) -> RestTransport {
    resolved.api_key.as_ref().map_or_else(
        || RestTransport::unavailable(namespace, resolved.timeout, client.clone()),
        |api_key| {
            RestTransport::new(
                api_key.clone(),
                endpoint.clone(),
                resolved.headers.clone(),
                resolved.timeout,
                client.clone(),
            )
        },
    )
}

pub(super) fn websocket_transport(
    resolved: &ResolvedErpcClientConfig,
    direct: Option<&ResolvedRpcEndpoint>,
    legacy_endpoint: &url::Url,
    legacy_path: &str,
    namespace: &str,
) -> Result<WebSocketJsonRpcTransport> {
    if let Some(endpoint) = direct {
        return Ok(if let Some(websocket_url) = &endpoint.websocket_url {
            WebSocketJsonRpcTransport::new_direct(
                websocket_url.clone(),
                endpoint.redaction_secrets.clone(),
                resolved.timeout,
                namespace,
            )
        } else {
            WebSocketJsonRpcTransport::unavailable(namespace, resolved.timeout)
        });
    }
    if let Some(api_key) = &resolved.api_key {
        return Ok(WebSocketJsonRpcTransport::new(
            websocket_url(legacy_endpoint, api_key, legacy_path)?,
            &resolved.headers,
            resolved.timeout,
        ));
    }
    Ok(WebSocketJsonRpcTransport::unavailable(
        namespace,
        resolved.timeout,
    ))
}

pub(super) fn avalanche_index_transports(
    resolved: &ResolvedErpcClientConfig,
    client: &reqwest::Client,
) -> avalanche::AvalancheIndexTransports {
    let index_transport = |path| {
        Arc::new(rpc_transport(
            resolved,
            None,
            &endpoint_with_path(&resolved.avalanche_endpoint, path),
            client,
            "avalanche.index",
            DEFAULT_BATCH_LIMIT,
        ))
    };
    avalanche::AvalancheIndexTransports {
        c_chain_blocks: index_transport("/ava/ext/index/C/block"),
        p_chain_blocks: index_transport("/ava/ext/index/P/block"),
        x_chain_blocks: index_transport("/ava/ext/index/X/block"),
        x_chain_transactions: index_transport("/ava/ext/index/X/tx"),
    }
}
