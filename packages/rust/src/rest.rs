use std::{pin::pin, time::Duration};

use reqwest::{
    Client, Response,
    header::{ACCEPT, AUTHORIZATION, HeaderMap, HeaderValue},
};
use serde::de::DeserializeOwned;
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::{
    ErpcError, Result,
    config::{endpoint_with_path, public_endpoint},
    error::{interrupted, require_configured, transport},
    rpc::decode_json,
    shared::limits::limited,
};

pub(crate) type Query = Vec<(String, String)>;

#[derive(Clone)]
pub(crate) struct RestTransport {
    api_key: String,
    endpoint: Url,
    headers: HeaderMap,
    timeout: Duration,
    client: Client,
    configured: bool,
    namespace: String,
}

impl RestTransport {
    pub fn new(
        api_key: String,
        endpoint: Url,
        mut headers: HeaderMap,
        timeout: Duration,
        client: Client,
    ) -> Self {
        headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
        // The API key is the only authorization. The HTTP library would send it beside one
        // of the caller, or beside the one that it makes of a login in the URL.
        headers.remove(AUTHORIZATION);
        Self {
            api_key,
            endpoint: public_endpoint(endpoint),
            headers,
            timeout,
            client,
            configured: true,
            namespace: "REST".to_owned(),
        }
    }

    pub fn unavailable(namespace: impl Into<String>, timeout: Duration, client: Client) -> Self {
        Self {
            api_key: String::new(),
            endpoint: Url::parse("http://127.0.0.1/").expect("static unavailable endpoint"),
            headers: HeaderMap::new(),
            timeout,
            client,
            configured: false,
            namespace: namespace.into(),
        }
    }

    pub fn url(&self, path: &str, query: &Query) -> Url {
        let mut url = endpoint_with_path(&self.endpoint, path);
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query.iter());
        }
        url
    }

    pub async fn get<T: DeserializeOwned>(
        &self,
        path: &str,
        query: Query,
        cancellation: Option<&CancellationToken>,
    ) -> Result<T> {
        let operation = async {
            let response = self.send(path, query).await?;
            let body = response
                .text()
                .await
                .map_err(|error| transport(&error, "Unable to read ERPC response"))?;
            decode_json(&body)
        };
        limited(self.timeout, cancellation, pin!(operation))
            .await
            .map_err(interrupted)?
    }

    async fn send(&self, path: &str, query: Query) -> Result<Response> {
        require_configured(self.configured, &self.namespace)?;
        let url = self.url(path, &query);
        let response = self
            .client
            .get(url)
            .headers(self.headers.clone())
            .bearer_auth(&self.api_key)
            .send()
            .await
            .map_err(|error| transport(&error, "Unable to reach ERPC"))?;
        if !response.status().is_success() {
            return Err(ErpcError::Http {
                status: response.status().as_u16(),
            });
        }
        Ok(response)
    }
}
