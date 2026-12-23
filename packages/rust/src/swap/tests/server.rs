//! Fixture files and the local JSON-RPC server that replays them.

use std::{env, fs, path::Path};

use serde_json::{Map, Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
};

pub(super) fn fixture_value(file_name: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join("registry/fixtures")
        .join(file_name);
    let source = fs::read_to_string(&path).expect("workspace fixture is readable");
    serde_json::from_str(&source).expect("workspace fixture is valid JSON")
}

pub(super) fn fixed_fixture_clock() -> u64 {
    1_789_498_700
}

pub(super) async fn read_http_json(stream: &mut TcpStream) -> Option<Value> {
    let mut bytes = Vec::new();
    let mut chunk = [0_u8; 4096];
    loop {
        let count = stream.read(&mut chunk).await.ok()?;
        if count == 0 {
            return None;
        }
        bytes.extend_from_slice(&chunk[..count]);
        let header_end = bytes.windows(4).position(|window| window == b"\r\n\r\n")?;
        let body_start = header_end + 4;
        let headers = String::from_utf8_lossy(&bytes[..header_end]);
        let body_length = headers.lines().find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse::<usize>().ok())
                .flatten()
        })?;
        if bytes.len() < body_start + body_length {
            continue;
        }
        return serde_json::from_slice(&bytes[body_start..body_start + body_length]).ok();
    }
}

pub(super) async fn write_http_json(stream: &mut TcpStream, body: &Value) {
    let body = serde_json::to_vec(body).expect("fixture response serializes");
    let headers = format!(
        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
        body.len()
    );
    stream
        .write_all(headers.as_bytes())
        .await
        .expect("fixture response headers write");
    stream
        .write_all(&body)
        .await
        .expect("fixture response body write");
}

pub(super) async fn write_http_rpc_error(
    stream: &mut TcpStream,
    id: &Value,
    code: i64,
    message: &str,
) {
    let body = json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message,
            "data": "0x",
        },
    });
    let body = serde_json::to_vec(&body).expect("fixture RPC error serializes");
    let headers = format!(
        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
        body.len()
    );
    stream
        .write_all(headers.as_bytes())
        .await
        .expect("fixture RPC error headers write");
    stream
        .write_all(&body)
        .await
        .expect("fixture RPC error body write");
}

pub(super) async fn start_fixture_server(
    responses: Vec<Value>,
) -> (String, JoinHandle<Vec<Value>>) {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("fixture listener");
    let address = listener.local_addr().expect("fixture listener address");
    let expected_count = responses.len();
    let handle = tokio::spawn(async move {
        let mut captured = Vec::with_capacity(expected_count);
        while captured.len() < expected_count {
            let (mut stream, _) = listener.accept().await.expect("fixture connection");
            let Some(request) = read_http_json(&mut stream).await else {
                continue;
            };
            let index = captured.len();
            let id = request.get("id").cloned().unwrap_or_else(|| json!(1));
            captured.push(request);
            write_http_json(
                &mut stream,
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": responses[index].clone(),
                }),
            )
            .await;
        }

        captured
    });
    (format!("http://{address}"), handle)
}

pub(super) fn push_behavior(behavior: &mut Map<String, Value>, key: &str, row: Value) {
    behavior
        .get_mut(key)
        .and_then(Value::as_array_mut)
        .expect("behavior row array")
        .push(row);
}
