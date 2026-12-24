//! Sending one call or one batch, and reading the answer.

use std::{collections::HashMap, pin::pin, sync::atomic::Ordering};

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use url::Url;

use super::{
    decode::{decode_json, parse_json_rpc_id},
    transport::{HttpJsonRpcTransport, ResponsePolicy},
    types::{JsonRpcId, RequestOptions, RpcBatchCall},
};
use crate::{
    ErpcError, JsonRpcErrorObject, Result,
    config::{endpoint_with_path, public_endpoint},
    error::{interrupted, invalid_response, require_configured, rpc_error_with_secrets, transport},
    shared::limits::limited,
};

impl HttpJsonRpcTransport {
    fn evm_endpoint(&self) -> Url {
        self.evm_path.map_or_else(
            || self.endpoint.clone(),
            |path| endpoint_with_path(&self.endpoint, path),
        )
    }

    /// Public endpoint without credentials, query, or fragment.
    #[must_use]
    pub fn endpoint(&self) -> String {
        if self.configured {
            public_endpoint(self.endpoint.clone()).into()
        } else {
            String::new()
        }
    }

    /// Maximum number of calls in one server batch.
    #[must_use]
    pub const fn max_batch_size(&self) -> usize {
        self.max_batch_size
    }

    /// Sends one JSON-RPC request.
    pub async fn request<T: DeserializeOwned>(
        &self,
        method: &str,
        params: Option<Value>,
        options: &RequestOptions,
    ) -> Result<T> {
        let result = self.request_value(method, params, options).await?;
        decode_result(result)
    }

    /// The part of a request that is the same for every result type, so that a
    /// program holds it once.
    async fn request_value(
        &self,
        method: &str,
        params: Option<Value>,
        options: &RequestOptions,
    ) -> Result<Value> {
        self.ensure_configured()?;
        let id = self.id();
        let request = WireRequest {
            jsonrpc: "2.0",
            id: id.clone(),
            method,
            params,
        };
        let url = if method.contains('.') {
            self.endpoint.clone()
        } else {
            self.evm_endpoint()
        };
        let response = self.post_to(url, &request, options).await?;
        self.take_result(response, &id)
    }

    /// Sends one intact JSON-RPC batch and returns results in caller order.
    pub async fn batch(
        &self,
        calls: &[RpcBatchCall],
        options: &RequestOptions,
    ) -> Result<Vec<Value>> {
        // Collecting stops at the first call that failed.
        self.send_batch(calls, options, |results| results.collect())
            .await
    }

    /// Sends the same batch, and keeps the error of a call in its place.
    pub(super) async fn batch_settled(
        &self,
        calls: &[RpcBatchCall],
        options: &RequestOptions,
    ) -> Result<Vec<Result<Value>>> {
        self.send_batch(calls, options, |results| Ok(results.collect()))
            .await
    }

    /// Sends one batch, and gives `collect` the result of each call in caller order.
    async fn send_batch<T>(
        &self,
        calls: &[RpcBatchCall],
        options: &RequestOptions,
        collect: fn(&mut dyn Iterator<Item = Result<Value>>) -> Result<T>,
    ) -> Result<T> {
        self.ensure_configured()?;
        if calls.is_empty() {
            return collect(&mut std::iter::empty());
        }
        if calls.len() > self.max_batch_size {
            return Err(invalid_response(format!(
                "A batch may contain at most {} calls",
                self.max_batch_size
            )));
        }
        let requests: Vec<_> = calls
            .iter()
            .map(|call| WireRequest {
                jsonrpc: "2.0",
                id: self.id(),
                method: call.method.as_str(),
                params: call.params.clone(),
            })
            .collect();
        let response = self
            .post_to(self.evm_endpoint(), &requests, options)
            .await?;
        let Value::Array(responses) = response else {
            if let Ok(failure) = serde_json::from_value::<WireFailure>(response) {
                return Err(rpc_error_with_secrets(
                    failure.error,
                    &self.redaction_secrets,
                ));
            }
            return Err(invalid_response("ERPC returned a non-array batch response"));
        };
        let mut by_id = HashMap::new();
        for response in responses {
            let id = response
                .get("id")
                .cloned()
                .ok_or_else(|| invalid_response("ERPC returned an invalid batch item"))?;
            let id = parse_json_rpc_id(&id)
                .map_err(|_| invalid_response("ERPC returned an invalid batch id"))?;
            if by_id.insert(id, response).is_some() {
                return Err(invalid_response("ERPC returned a duplicate batch id"));
            }
        }
        let results = collect(&mut requests.iter().map(|request| {
            let response = by_id.remove(&request.id).ok_or_else(|| {
                invalid_response(format!("ERPC omitted batch response id {}", request.id))
            })?;
            decode_result(self.take_result(response, &request.id)?)
        }))?;
        if !by_id.is_empty() {
            return Err(invalid_response(
                "ERPC returned an unexpected batch response id",
            ));
        }
        Ok(results)
    }

    fn id(&self) -> JsonRpcId {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        if id == u64::MAX {
            self.next_id.store(1, Ordering::Relaxed);
        }
        JsonRpcId::Number(id)
    }

    /// Posts one body to a path below the endpoint and returns the answer, which
    /// has no JSON-RPC envelope.
    pub(crate) async fn post_path(
        &self,
        path: &str,
        body: &Value,
        options: &RequestOptions,
    ) -> Result<Value> {
        self.ensure_configured()?;
        self.post_to(endpoint_with_path(&self.endpoint, path), body, options)
            .await
    }

    async fn post_to(
        &self,
        mut url: Url,
        body: &(impl Serialize + Sync),
        options: &RequestOptions,
    ) -> Result<Value> {
        if self.api_key_query {
            if let Some(api_key) = &self.api_key {
                url.query_pairs_mut().append_pair("api-key", api_key);
            }
        }
        let operation = async {
            let response = self
                .client
                .post(url)
                .headers(self.headers.clone())
                .json(body)
                .send()
                .await
                .map_err(|error| transport(&error, "Unable to reach ERPC"))?;
            if !response.status().is_success() {
                return Err(ErpcError::Http {
                    status: response.status().as_u16(),
                });
            }
            let text = response
                .text()
                .await
                .map_err(|error| transport(&error, "Unable to read ERPC response"))?;
            decode_json(&text)
        };
        limited(self.timeout, options.cancellation.as_ref(), pin!(operation))
            .await
            .map_err(interrupted)?
    }

    /// Takes the result out of one answer, or returns the error that it holds.
    fn take_result(&self, response: Value, expected: &JsonRpcId) -> Result<Value> {
        let Value::Object(mut object) = response else {
            return Err(invalid_response("ERPC returned an invalid response"));
        };
        let id = parse_json_rpc_id(
            object
                .get("id")
                .ok_or_else(|| invalid_response("ERPC returned an invalid response"))?,
        )
        .map_err(|_| invalid_response("ERPC returned an invalid response id"))?;
        if &id != expected {
            return Err(invalid_response("ERPC returned an unexpected response id"));
        }
        if let Some(error) = object.remove("error") {
            if !matches!(self.response_policy, ResponsePolicy::Bitcoin) || !error.is_null() {
                let error: JsonRpcErrorObject = serde_json::from_value(error)
                    .map_err(|_| invalid_response("ERPC returned an invalid RPC error"))?;
                return Err(rpc_error_with_secrets(error, &self.redaction_secrets));
            }
        }
        object
            .remove("result")
            .ok_or_else(|| invalid_response("ERPC returned an invalid response"))
    }

    pub(crate) fn ensure_configured(&self) -> Result<()> {
        require_configured(self.configured, &self.namespace)
    }
}

fn decode_result<T: DeserializeOwned>(result: Value) -> Result<T> {
    serde_json::from_value(result)
        .map_err(|_| invalid_response("ERPC returned an unexpected result shape"))
}

#[derive(Serialize)]
struct WireRequest<'a> {
    jsonrpc: &'static str,
    id: JsonRpcId,
    method: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    params: Option<Value>,
}

#[derive(Deserialize)]
struct WireFailure {
    error: JsonRpcErrorObject,
}
