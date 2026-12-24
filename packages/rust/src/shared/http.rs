//! The HTTP client of the requests, their JSON headers, and the size limit of a response.

use reqwest::{
    Client, Response,
    header::{ACCEPT, CONTENT_TYPE, HeaderMap, HeaderValue},
    redirect::Policy,
};

/// Creates an HTTP client. It returns a redirect answer as it is.
pub(crate) fn http_client() -> reqwest::Result<Client> {
    Client::builder().redirect(Policy::none()).build()
}

/// Puts the headers of a JSON request in place of the caller's.
pub(crate) fn json_headers(mut headers: HeaderMap) -> HeaderMap {
    for name in [ACCEPT, CONTENT_TYPE] {
        headers.insert(name, HeaderValue::from_static("application/json"));
    }
    headers
}

/// Creates an HTTP client like [`http_client`], but each request opens its own connection.
pub(crate) fn http_client_without_reuse() -> reqwest::Result<Client> {
    Client::builder()
        .redirect(Policy::none())
        .pool_max_idle_per_host(0)
        .build()
}

/// Reads a response body, or returns `None` when it has more bytes than `limit`.
pub(crate) async fn limited_body(
    mut response: Response,
    limit: usize,
) -> reqwest::Result<Option<Vec<u8>>> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if body.len().saturating_add(chunk.len()) > limit {
            return Ok(None);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(Some(body))
}
