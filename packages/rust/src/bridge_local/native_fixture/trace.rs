//! Compares the requests the servers received with the recorded ones.

use std::time::Duration;

use serde_json::Value;
use tokio::time::sleep;
use url::Url;
use wiremock::{MockServer, Request};

pub(super) async fn wait_for_requests(server: &MockServer, expected: usize) -> Vec<Request> {
    for _ in 0..1_000 {
        if let Some(requests) = server.received_requests().await {
            if requests.len() >= expected {
                return requests;
            }
        }
        sleep(Duration::from_millis(2)).await;
    }
    server.received_requests().await.unwrap_or_default()
}

pub(super) fn assert_source_trace(case_id: &str, requests: &[Request], expected: &Value) {
    let expected = expected.as_array().expect("source trace array");
    assert_eq!(
        requests.len(),
        expected.len(),
        "source requests of {case_id}"
    );
    for (request, expected) in requests.iter().zip(expected) {
        let request_url = request.url.to_string();
        let request_body = String::from_utf8_lossy(&request.body);
        for sentinel in [
            "synthetic-builder-api-key",
            "synthetic-source-rpc-credential",
            "unused-builder.invalid",
            "source-rpc.invalid",
        ] {
            assert!(!request_url.contains(sentinel));
            assert!(!request_body.contains(sentinel));
            assert!(
                request
                    .headers
                    .iter()
                    .all(|(_, value)| !value.to_str().unwrap_or_default().contains(sentinel))
            );
        }
        assert_eq!(request.method.as_str(), expected["method"]);
        let expected_url =
            Url::parse(expected["url"].as_str().expect("source URL")).expect("source expected URL");
        assert_eq!(request.url.path(), expected_url.path());
        assert_eq!(request.url.query(), expected_url.query());
        assert_eq!(
            request
                .headers
                .get("accept")
                .and_then(|value| value.to_str().ok()),
            Some("application/json")
        );
        assert!(request.headers.get("authorization").is_none());
        assert!(request.headers.get("cookie").is_none());
        assert!(request.body.is_empty());
    }
}

pub(super) fn assert_rpc_trace(case_id: &str, requests: &[Request], expected: &Value) {
    let expected = expected.as_array().expect("RPC trace array");
    assert_eq!(requests.len(), expected.len(), "RPC requests of {case_id}");
    for (request, expected) in requests.iter().zip(expected) {
        assert_eq!(request.method.as_str(), expected["method"]);
        assert_eq!(request.url.path(), "/");
        let body = String::from_utf8(request.body.clone()).expect("RPC request UTF-8");
        assert_eq!(body, expected["body"]);
        assert_eq!(
            request
                .headers
                .get("accept")
                .and_then(|value| value.to_str().ok()),
            Some("application/json")
        );
        assert_eq!(
            request
                .headers
                .get("content-type")
                .and_then(|value| value.to_str().ok()),
            Some("application/json")
        );
        assert!(request.headers.get("authorization").is_none());
        assert!(request.headers.get("cookie").is_none());
    }
}
