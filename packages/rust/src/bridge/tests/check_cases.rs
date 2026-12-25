//! Runs the shared check cases of the bridge. Each one changes documents that pass as they
//! are: what the caller gives, or what the servers answer.

use std::collections::HashMap;

use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tokio::net::TcpListener;

use super::{
    FIXED_CLOCK,
    cases::bridge_config,
    server::{read_http_request, write_provider_response},
};
use crate::{
    bridge::{
        BridgeResult, MayanSwiftV2BridgeClient, MayanSwiftV2BuildRequest,
        MayanSwiftV2LocalBuildConfig, MayanSwiftV2QuoteRequest, MayanSwiftV2StatusRequest,
    },
    bridge_local::{MayanSwiftV2LocalBuildRequest, MayanSwiftV2LocalContext},
};

const FIXTURE: &str =
    include_str!("../../../../../registry/fixtures/mayan-swift-v2-check-cases.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    now_seconds: u64,
    bases: Vec<Base>,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Base {
    #[serde(rename = "baseId")]
    id: String,
    method: String,
    answers: Vec<String>,
    texts: HashMap<String, String>,
}

#[derive(Deserialize)]
struct Case {
    #[serde(rename = "caseId")]
    id: String,
    base: String,
    replace: Vec<Change>,
    status: Option<u16>,
    /// The types of this crate cannot hold such a value.
    #[serde(default)]
    untyped: bool,
    expected: String,
    reason: Option<String>,
    requests: usize,
}

#[derive(Deserialize)]
struct Change {
    text: String,
    from: String,
    to: String,
    times: Option<usize>,
}

fn changed_texts(base: &Base, case: &Case) -> HashMap<String, String> {
    let mut texts = base.texts.clone();
    for change in &case.replace {
        let text = texts.get_mut(&change.text).expect("text to change");
        let count = text.matches(&change.from).count();
        assert_eq!(count, 1, "{}: {} to replace", case.id, change.text);
        *text = text.replacen(
            &change.from,
            &change.to.repeat(change.times.unwrap_or(1)),
            1,
        );
    }
    texts
}

type Answer<'a> = (&'a str, Option<&'a str>, usize);

/// What the client says to a case, with its reason, and after how many requests.
async fn run(base: &Base, case: &Case) -> Answer<'static> {
    let texts = changed_texts(base, case);
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listener");
    let url = format!("http://{}", listener.local_addr().expect("address"));
    let mut requests = 0;
    let serve = async {
        while let Ok((mut stream, _)) = listener.accept().await {
            read_http_request(&mut stream).await.expect("request");
            requests += 1;
            // One request more than the case has answers gets none.
            if let Some(answer) = base.answers.get(requests - 1) {
                let status = case.status.filter(|_| requests == case.requests);
                write_provider_response(&mut stream, status.unwrap_or(200), &texts[answer]).await;
            }
        }
    };
    let result = tokio::select! {
        result = call(&base.method, &texts, &url) => result,
        () = serve => panic!("the server stopped"),
    };
    match result {
        Ok(()) => ("success", None, requests),
        Err(error) => (error.code_string(), error.reason(), requests),
    }
}

/// A client whose servers are all at the URL, except for the addresses that a case is about.
fn client(config: &Value, url: &str) -> BridgeResult<MayanSwiftV2BridgeClient> {
    let endpoint = |given: &Value| given.as_str().unwrap_or(url).to_owned();
    let node = |given: &Value| match given["httpUrl"].as_str() {
        Some("https://node.example") => Some(url.to_owned()),
        other => other.map(str::to_owned),
    };
    let mut settings = bridge_config(
        &endpoint(&config["builderEndpoint"]),
        &endpoint(&config["explorerEndpoint"]),
        &json!({ "config": config }),
    );
    if let Some(local) = config.get("localBuild") {
        let mut build = MayanSwiftV2LocalBuildConfig::new()
            .with_source_swap_endpoint(endpoint(&local["sourceSwapEndpoint"]));
        if let Some(rpc) = node(&local["ethereumRpc"]) {
            build = build.with_ethereum_rpc(rpc);
        }
        if let Some(rpc) = node(&local["solanaRpc"]) {
            build = build.with_solana_rpc(rpc);
        }
        settings = settings.with_local_build(build);
    }
    Ok(MayanSwiftV2BridgeClient::new(settings)?.with_clock(FIXED_CLOCK))
}

fn read<T: DeserializeOwned>(request: Value) -> T {
    serde_json::from_value(request).expect("request that the types can hold")
}

async fn call(method: &str, texts: &HashMap<String, String>, url: &str) -> BridgeResult<()> {
    let config = serde_json::from_str(&texts["config"]).expect("config");
    let mut request: Value = serde_json::from_str(&texts["request"]).expect("request");
    if let Some(signed_quote) = texts.get("signedQuote") {
        request["quote"]["rawSignedQuoteJson"] = json!(signed_quote);
    }
    let client = client(&config, url)?;
    match method {
        "quote" => {
            let request = read::<MayanSwiftV2QuoteRequest>(request);
            client.quote_exact_input(request).await.map(drop)
        }
        "build" => {
            let request = read::<MayanSwiftV2BuildRequest>(request);
            client.build_unsigned(request).await.map(drop)
        }
        "status" => {
            let request = read::<MayanSwiftV2StatusRequest>(request);
            client.get_status(request).await.map(drop)
        }
        "prepareSourceSwap" => {
            let request = read::<MayanSwiftV2LocalContext>(request);
            client.prepare_source_swap(request).await.map(drop)
        }
        "buildLocalUnsigned" => {
            // A method of its own takes the minimum of the caller.
            let fields = request.as_object_mut().expect("request object");
            let own_minimum = fields.remove("minimumSourceUsdcAmount");
            let request = read::<MayanSwiftV2LocalBuildRequest>(request);
            match own_minimum.unwrap_or_default() {
                Value::Null => client.build_local_unsigned(request).await,
                minimum => {
                    let minimum = minimum.as_str().expect("minimum");
                    client
                        .build_local_unsigned_with_minimum(request, minimum, None)
                        .await
                }
            }
            .map(drop)
        }
        _ => panic!("no method {method}"),
    }
}

#[tokio::test]
async fn every_check_case_gets_the_shared_answer() {
    let fixture: Fixture = serde_json::from_str(FIXTURE).expect("check cases");
    assert_eq!(fixture.now_seconds, FIXED_CLOCK);
    let mut others = Vec::new();
    for case in fixture.cases.iter().filter(|case| !case.untyped) {
        let base = fixture.bases.iter().find(|base| base.id == case.base);
        let answer = run(base.expect("base"), case).await;
        let expected = (
            case.expected.as_str(),
            case.reason.as_deref(),
            case.requests,
        );
        if answer != expected {
            others.push(format!("{}: {answer:?}, not {expected:?}", case.id));
        }
    }
    assert!(others.is_empty(), "{}", others.join("\n"));
}
