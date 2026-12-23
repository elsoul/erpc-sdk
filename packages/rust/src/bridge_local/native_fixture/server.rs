//! Local source-swap and RPC servers that answer from the fixture.

use std::{collections::HashMap, time::Duration};

use serde_json::Value;
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate, matchers::method};

use super::mutation::{mutate_rpc_body, mutate_source_body, mutation};

/// The delay of an answer that no client waits for.
const NO_ANSWER: Duration = Duration::from_secs(5);

#[derive(Clone, Debug)]
struct RpcResponse {
    status: u16,
    body: String,
}

struct RpcResponder {
    responses: HashMap<String, RpcResponse>,
    delay: Option<Duration>,
}

impl Respond for RpcResponder {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let body = String::from_utf8(request.body.clone()).expect("RPC request UTF-8");
        let response = self
            .responses
            .get(&body)
            .expect("RPC request is present in the fixture");
        let mut template =
            ResponseTemplate::new(response.status).set_body_string(response.body.clone());
        if let Some(delay) = self.delay {
            template = template.set_delay(delay);
        }
        template
    }
}

fn source_mock_for_case<'a>(fixture: &'a Value, case: &Value) -> Option<&'a Value> {
    let ids = case["sourceSwapMockIds"].as_array()?;
    let id = ids.first()?.as_str()?;
    fixture["sourceSwapMocks"]
        .as_array()?
        .iter()
        .find(|mock| mock["mockId"].as_str() == Some(id))
}

fn rpc_mocks_for_case(fixture: &Value, case: &Value) -> Vec<Value> {
    let ids = case["rpcMockIds"]
        .as_array()
        .expect("fixture RPC mock IDs")
        .iter()
        .map(|id| id.as_str().expect("RPC mock ID"))
        .collect::<Vec<_>>();
    fixture["rpcMocks"]
        .as_array()
        .expect("fixture RPC mocks")
        .iter()
        .filter(|mock| mock["mockId"].as_str().is_some_and(|id| ids.contains(&id)))
        .cloned()
        .collect()
}

pub(super) async fn start_source_server(
    fixture: &Value,
    case: &Value,
) -> Option<(MockServer, String)> {
    let source_mock = source_mock_for_case(fixture, case)?;
    let server = MockServer::start().await;
    let status = source_mock["response"]["status"]
        .as_u64()
        .expect("source response status") as u16;
    let body = mutate_source_body(source_mock, case);
    let mut response = ResponseTemplate::new(status).set_body_string(body);
    if matches!(
        mutation(case, "transport")
            .and_then(|value| value.get("event"))
            .and_then(Value::as_str),
        Some("source-swap-timeout" | "source-swap-abort")
    ) {
        response = response.set_delay(NO_ANSWER);
    }
    Mock::given(method("GET"))
        .respond_with(response)
        .mount(&server)
        .await;
    let endpoint = format!("{}/v3", server.uri());
    Some((server, endpoint))
}

pub(super) async fn start_rpc_server(fixture: &Value, case: &Value) -> Option<MockServer> {
    let mocks = rpc_mocks_for_case(fixture, case);
    if mocks.is_empty() {
        return None;
    }
    let event = mutation(case, "transport")
        .and_then(|value| value.get("event"))
        .and_then(Value::as_str);
    let mut responses = HashMap::new();
    for mock in mocks {
        let request = mock["request"]["body"]
            .as_str()
            .expect("RPC request body")
            .to_owned();
        let mut status = mock["response"]["status"].as_u64().expect("RPC status") as u16;
        if event == Some("rpc-transport-error") {
            status = 500;
        }
        responses.insert(
            request,
            RpcResponse {
                status,
                body: mutate_rpc_body(&mock, case),
            },
        );
    }
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(RpcResponder {
            responses,
            delay: (event == Some("rpc-timeout") || event == Some("rpc-abort"))
                .then_some(NO_ANSWER),
        })
        .mount(&server)
        .await;
    Some(server)
}
