//! Checks and changes of endpoint URLs.

use percent_encoding::percent_decode_str;
use reqwest::header::{AUTHORIZATION, HeaderMap};
use url::Url;

use crate::{ErpcError, Result, shared::encoding::encode_base64};

pub(crate) fn endpoint(value: &str, local_http_only: bool) -> Result<Url> {
    let mut url = Url::parse(value)
        .map_err(|_| ErpcError::Config("endpoint must be an absolute HTTP(S) URL".to_owned()))?;
    let local = matches!(url.host_str(), Some("127.0.0.1" | "::1" | "localhost"));
    let allowed =
        url.scheme() == "https" || (url.scheme() == "http" && (!local_http_only || local));
    if !allowed {
        let message = if local_http_only {
            "endpoint must use HTTPS except on localhost"
        } else {
            "endpoint must use HTTP or HTTPS"
        };
        return Err(ErpcError::Config(message.to_owned()));
    }
    url.set_query(None);
    url.set_fragment(None);
    let normalized = url.path().trim_end_matches('/').to_owned();
    url.set_path(if normalized.is_empty() {
        "/"
    } else {
        &normalized
    });
    Ok(url)
}

pub(super) fn resolve_sui_hosted_endpoint(value: &str) -> Result<Url> {
    let parsed = Url::parse(value).map_err(|_| {
        ErpcError::Config("Sui hosted endpoint must be an absolute HTTP(S) URL".to_owned())
    })?;
    if has_normalized_userinfo(value, &parsed) {
        return Err(ErpcError::Config(
            "Sui hosted endpoint must not contain userinfo".to_owned(),
        ));
    }
    if parsed.fragment().is_some() {
        return Err(ErpcError::Config(
            "Sui hosted endpoint must not contain a fragment".to_owned(),
        ));
    }
    endpoint(value, false)
}

pub(super) fn direct_http_endpoint(value: &str) -> Result<Url> {
    direct_endpoint(value, false)
        .map_err(|_| ErpcError::Config("rpc http_url must be an absolute HTTP(S) URL".to_owned()))
}

pub(super) fn direct_sui_endpoint(value: &str) -> Result<Url> {
    direct_endpoint(value, false).map_err(|_| {
        ErpcError::Config("Sui gRPC-Web base_url must be an absolute HTTP(S) URL".to_owned())
    })
}

pub(super) fn direct_websocket_endpoint(value: &str) -> Result<Url> {
    direct_endpoint(value, true).map_err(|_| {
        ErpcError::Config("rpc websocket_url must be an absolute WS(S) URL".to_owned())
    })
}

fn direct_endpoint(value: &str, websocket: bool) -> Result<Url> {
    let value = value.trim();
    let Some(scheme_end) = value.find("://") else {
        return Err(ErpcError::Config(
            "direct endpoint is missing an authority".to_owned(),
        ));
    };
    let authority = &value[scheme_end + 3..];
    let authority_end = authority.find(['/', '?', '#']).unwrap_or(authority.len());
    let authority = &authority[..authority_end];
    if authority.is_empty() || authority.contains('@') || value.contains('#') {
        return Err(ErpcError::Config(
            "direct endpoint authority is invalid".to_owned(),
        ));
    }
    let url = Url::parse(value)
        .map_err(|_| ErpcError::Config("direct endpoint is invalid".to_owned()))?;
    let allowed = if websocket {
        matches!(url.scheme(), "ws" | "wss")
    } else {
        matches!(url.scheme(), "http" | "https")
    };
    if !allowed || url.host_str().is_none() {
        return Err(ErpcError::Config(
            "direct endpoint scheme or authority is invalid".to_owned(),
        ));
    }
    if has_normalized_userinfo(value, &url) {
        return Err(ErpcError::Config(
            "direct endpoint authority is invalid".to_owned(),
        ));
    }
    Ok(url)
}

fn has_normalized_userinfo(value: &str, url: &Url) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return true;
    }
    let special_scheme = matches!(url.scheme(), "http" | "https" | "ws" | "wss");
    let mut normalized = String::with_capacity(value.len());
    for character in value.trim().chars() {
        match character {
            '\t' | '\n' | '\r' => {}
            '\\' if special_scheme => normalized.push('/'),
            character => normalized.push(character),
        }
    }
    let Some(scheme_end) = normalized.find(':') else {
        return false;
    };
    let authority = normalized[scheme_end + 1..].trim_start_matches('/');
    let authority_end = authority.find(['/', '?', '#']).unwrap_or(authority.len());
    authority[..authority_end].contains('@')
}

pub(crate) fn debug_origin(value: &str) -> String {
    origin(value).unwrap_or_else(|| "[REDACTED]".to_owned())
}

/// Scheme, host and port of a URL, with `/` as its path.
pub(crate) fn origin(value: &str) -> Option<String> {
    let mut url = public_endpoint(Url::parse(value).ok()?);
    // `name:password@host` without `https://` is a URL whose scheme is the name.
    url.host_str()?;
    url.set_path("/");
    Some(url.into())
}

/// What a program may see of an endpoint: no user name, password, query or fragment.
pub(crate) fn public_endpoint(mut endpoint: Url) -> Url {
    let _ = endpoint.set_username("");
    let _ = endpoint.set_password(None);
    endpoint.set_query(None);
    endpoint.set_fragment(None);
    endpoint
}

/// The `Authorization` that sends the user name and the password of a URL.
pub(super) fn login_header(url: &Url) -> Option<String> {
    let (name, password) = (url.username(), url.password().unwrap_or_default());
    if name.is_empty() && password.is_empty() {
        return None;
    }
    let mut login: Vec<u8> = percent_decode_str(name).collect();
    login.push(b':');
    login.extend(percent_decode_str(password));
    Some(format!("Basic {}", encode_base64(&login)))
}

/// The header for a URL with a user name or a password: the `Authorization` of the caller, or
/// else the login of the URL. The HTTP library does the same with a login in UTF-8.
pub(crate) fn login_headers(url: &Url, headers: &HeaderMap) -> HeaderMap {
    let mut sent = HeaderMap::new();
    if let Some(login) = login_header(url) {
        let own = headers.get(AUTHORIZATION).cloned();
        let value = own.unwrap_or_else(|| login.parse().expect("base64 is a valid header"));
        sent.insert(AUTHORIZATION, value);
    }
    sent
}

pub(crate) fn endpoint_with_path(endpoint: &Url, path: &str) -> Url {
    let mut url = endpoint.clone();
    let base = endpoint.path().trim_end_matches('/');
    let path = path.trim_start_matches('/');
    url.set_path(&format!("{base}/{path}"));
    url
}

pub(crate) fn websocket_url(endpoint: &Url, api_key: &str, path: &str) -> Result<Url> {
    let mut url = endpoint_with_path(endpoint, path);
    let scheme = if url.scheme() == "https" { "wss" } else { "ws" };
    url.set_scheme(scheme)
        .map_err(|()| ErpcError::Config("unable to create WebSocket URL".to_owned()))?;
    url.query_pairs_mut().append_pair("api-key", api_key);
    Ok(url)
}
