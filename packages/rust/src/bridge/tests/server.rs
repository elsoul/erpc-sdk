//! A local provider that answers one request and records what it received.

use std::time::Duration;

use serde_json::{Map, Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
};

use crate::bridge::http::MAX_RESPONSE_BYTES;

/// How long the server waits for a client that should give up.
const NO_ANSWER: Duration = Duration::from_secs(5);

pub(super) async fn read_http_request(
    stream: &mut TcpStream,
) -> Option<(String, String, Map<String, Value>)> {
    let mut bytes = Vec::new();
    let mut chunk = [0_u8; 8192];
    loop {
        let count = stream.read(&mut chunk).await.ok()?;
        if count == 0 {
            return None;
        }
        bytes.extend_from_slice(&chunk[..count]);
        let header_end = bytes.windows(4).position(|window| window == b"\r\n\r\n")?;
        let header_bytes = &bytes[..header_end];
        let header_text = String::from_utf8_lossy(header_bytes);
        let request_line = header_text.lines().next()?;
        let mut parts = request_line.split_whitespace();
        let method = parts.next()?.to_owned();
        let path = parts.next()?.to_owned();
        let content_length = header_text
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse::<usize>().ok())
                    .flatten()
            })
            .unwrap_or(0);
        let body_start = header_end + 4;
        if bytes.len() < body_start + content_length {
            continue;
        }
        let body = if content_length == 0 {
            Value::Null
        } else {
            String::from_utf8(bytes[body_start..body_start + content_length].to_vec())
                .map(Value::String)
                .unwrap_or(Value::Null)
        };
        let mut headers = Map::new();
        for line in header_text.lines().skip(1) {
            let Some((name, value)) = line.split_once(':') else {
                continue;
            };
            let name = name.to_ascii_lowercase();
            if matches!(
                name.as_str(),
                "accept" | "content-type" | "x-api-key" | "authorization" | "cookie"
            ) {
                headers.insert(name, Value::String(value.trim().to_owned()));
            }
        }
        headers.insert("body".to_owned(), body);
        return Some((method, path, headers));
    }
}

pub(super) async fn write_provider_response(stream: &mut TcpStream, status: u16, body: &str) {
    let reason = match status {
        200 => "OK",
        201 => "Created",
        302 => "Found",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        429 => "Too Many Requests",
        _ => "Error",
    };
    let body = body.as_bytes();
    let headers = format!(
        "HTTP/1.1 {status} {reason}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(headers.as_bytes()).await;
    let _ = stream.write_all(body).await;
}

pub(super) async fn start_provider_server(
    case: &Value,
    expected_url: String,
) -> (String, JoinHandle<Vec<Value>>) {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bridge fixture listener");
    let address = listener
        .local_addr()
        .expect("bridge fixture listener address");
    let status = u16::try_from(case["providerStatus"].as_u64().unwrap_or(200))
        .expect("synthetic status fits u16");
    let body = case["providerBody"].as_str().map(str::to_owned);
    let case_id = case["caseId"].as_str().unwrap_or_default().to_owned();
    let handle = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.expect("bridge fixture connection");
        let Some((method, path, headers)) = read_http_request(&mut stream).await else {
            return Vec::new();
        };
        let captured = vec![json!({
            "method": method,
            "url": expected_url,
            "headers": headers.iter()
                .filter(|(key, _)| !matches!(key.as_str(), "body" | "authorization" | "cookie"))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect::<Map<_, _>>(),
            "path": path,
            "body": headers.get("body").cloned().unwrap_or(Value::Null),
            "forbiddenHeaders": headers.iter().filter_map(|(key, value)| {
                matches!(key.as_str(), "authorization" | "cookie")
                    .then(|| (key.clone(), value.clone()))
            }).collect::<Map<_, _>>(),
        })];
        if case_id == "quote-timeout" || case_id == "quote-aborted" {
            // The client gives up and closes the connection. One that does not
            // is cut off here, and gets another error than the case expects.
            let _ = tokio::time::timeout(NO_ANSWER, stream.read(&mut [0])).await;
            return captured;
        }
        let response_body = if body.as_deref() == Some("__SYNTHETIC_BODY_EXCEEDS_1MIB__") {
            "x".repeat(MAX_RESPONSE_BYTES + 1)
        } else {
            body.unwrap_or_default()
        };
        write_provider_response(&mut stream, status, &response_body).await;
        captured
    });
    (format!("http://{address}"), handle)
}
