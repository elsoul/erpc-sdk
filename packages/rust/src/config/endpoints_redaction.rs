//! The secrets of an endpoint and its headers that errors and debug output must not show.

use percent_encoding::percent_decode_str;
use reqwest::header::HeaderMap;
use url::Url;

use crate::error::UNBOUNDED_VARIANT_LEN;

/// What debug output shows of the headers.
pub(crate) fn header_names(headers: &[(String, String)]) -> Vec<&String> {
    headers.iter().map(|(name, _)| name).collect()
}

pub(super) fn collect_query_values(url: &Url, secrets: &mut Vec<String>) {
    for component in url.query().unwrap_or_default().split('&') {
        let raw_value = component
            .split_once('=')
            .map_or(component, |(_, value)| value);
        let decoded = percent_decode_str(&raw_value.replace('+', " "))
            .decode_utf8_lossy()
            .into_owned();
        for value in [raw_value.to_owned(), decoded] {
            if !value.is_empty() && !secrets.contains(&value) {
                secrets.push(value);
            }
        }
    }
}

pub(super) fn collect_path_values(url: &Url, secrets: &mut Vec<String>) {
    for component in url
        .path()
        .split('/')
        .filter(|component| !component.is_empty())
    {
        if !secrets.contains(&component.to_owned()) {
            secrets.push(component.to_owned());
        }
        if let Ok(decoded) = percent_decode_str(component).decode_utf8() {
            let decoded = decoded.into_owned();
            if !decoded.is_empty() && !secrets.contains(&decoded) {
                secrets.push(decoded);
            }
        }
    }
}

/// Every header, query and path value of a caller-owned endpoint.
pub(crate) fn redaction_secrets_for_endpoint(url: &Url, headers: &HeaderMap) -> Vec<String> {
    let mut secrets = redaction_secrets_for_headers(headers);
    collect_query_values(url, &mut secrets);
    collect_path_values(url, &mut secrets);
    secrets
}

/// What a hosted call sends: the API key, the values of the global headers and
/// the path of a caller's own endpoint. The shorter path segments are the routes
/// that the SDK adds, such as `bitcoin`.
pub(crate) fn hosted_redaction_secrets(
    api_key: &str,
    url: &Url,
    headers: &HeaderMap,
) -> Vec<String> {
    let mut secrets = Vec::new();
    collect_path_values(url, &mut secrets);
    secrets.retain(|value| value.len() >= UNBOUNDED_VARIANT_LEN);
    secrets.extend(redaction_secrets_for_headers(headers));
    if !api_key.is_empty() {
        secrets.push(api_key.to_owned());
    }
    secrets
}

pub(crate) fn redaction_secrets_for_headers(headers: &HeaderMap) -> Vec<String> {
    let mut secrets = Vec::new();
    for (name, value) in headers {
        let Ok(value) = value.to_str() else { continue };
        add_header_redaction_secrets(&mut secrets, name.as_str(), value);
    }
    secrets
}

pub(super) fn redaction_secrets_for_raw_headers(headers: &[(String, String)]) -> Vec<String> {
    let mut secrets = Vec::new();
    for (name, value) in headers {
        add_header_redaction_secrets(&mut secrets, name, value);
    }
    secrets
}

fn add_header_redaction_secrets(secrets: &mut Vec<String>, name: &str, value: &str) {
    let value = value.trim();
    if value.is_empty() {
        return;
    }
    for candidate in [
        value.to_owned(),
        format!("{name}: {value}"),
        format!("{name}:{value}"),
        format!("{name}={value}"),
    ] {
        if !secrets.contains(&candidate) {
            secrets.push(candidate);
        }
    }
    let mut parts = value.splitn(2, char::is_whitespace);
    let scheme = parts.next().unwrap_or_default();
    let authorization = ["authorization", "proxy-authorization"]
        .iter()
        .any(|header| name.eq_ignore_ascii_case(header));
    if !authorization && !matches!(scheme.to_ascii_lowercase().as_str(), "bearer" | "basic") {
        return;
    }
    let Some(component) = parts
        .next()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return;
    };
    if !secrets.iter().any(|secret| secret == component) {
        secrets.push(component.to_owned());
    }
    if !scheme.eq_ignore_ascii_case("basic") {
        return;
    }
    let Some(decoded) = decode_base64(component).and_then(|bytes| String::from_utf8(bytes).ok())
    else {
        return;
    };
    if !secrets.iter().any(|secret| secret == &decoded) {
        secrets.push(decoded.clone());
    }
    if let Some((username, password)) = decoded.split_once(':') {
        for value in [username, password] {
            if !value.is_empty() && !secrets.iter().any(|secret| secret == value) {
                secrets.push(value.to_owned());
            }
        }
    }
}

fn decode_base64(value: &str) -> Option<Vec<u8>> {
    if value.is_empty() {
        return None;
    }
    let mut output = Vec::new();
    let mut accumulator = 0_u32;
    let mut bits = 0_u8;
    let mut padding = false;
    let mut padding_count = 0_usize;
    let mut data_count = 0_usize;
    for byte in value.bytes() {
        if byte == b'=' {
            padding = true;
            padding_count += 1;
            if padding_count > 2 {
                return None;
            }
            continue;
        }
        if padding {
            return None;
        }
        data_count += 1;
        let digit = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        accumulator = (accumulator << 6) | u32::from(digit);
        bits += 6;
        while bits >= 8 {
            bits -= 8;
            let byte = (accumulator >> bits) & 0xff;
            output.push(u8::try_from(byte).ok()?);
            if bits == 0 {
                accumulator = 0;
            } else {
                accumulator &= (1_u32 << bits) - 1;
            }
        }
    }
    if data_count == 0 || data_count % 4 == 1 {
        return None;
    }
    if padding_count > 0
        && ((data_count + padding_count) % 4 != 0 || 4 - (data_count % 4) != padding_count)
    {
        return None;
    }
    if bits > 0 && accumulator & ((1_u32 << bits) - 1) != 0 {
        return None;
    }
    Some(output)
}
