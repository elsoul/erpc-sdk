//! Replays the shared bridge fixtures and writes the native bridge parity snapshot.

mod cases;
mod check_cases;
mod frozen;
mod server;

use std::{env, fs, path::Path};

use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use self::{
    cases::execute_fixture_case,
    frozen::{FROZEN_LEGACY_FIXTURE_CASE_IDS, frozen_cases_json},
};
use crate::generated::bridge_capabilities::{
    BRIDGE_CAPABILITIES_AS_OF_DATE, BRIDGE_CAPABILITIES_CONTENT_DIGEST,
};

const FIXTURE: &str = include_str!("../../../../registry/fixtures/mayan-swift-v2-cases.json");
const LOCAL_FIXTURE: &str =
    include_str!("../../../../registry/fixtures/mayan-swift-v2-local-build-cases.json");
const FIXED_CLOCK: u64 = 1_789_600_000;

fn fixture_value() -> Value {
    serde_json::from_str(FIXTURE).expect("bridge fixture is valid JSON")
}

fn fixture_case<'a>(fixture: &'a Value, case_id: &str) -> &'a Value {
    fixture["cases"]
        .as_array()
        .expect("bridge fixture cases")
        .iter()
        .find(|case| case["caseId"].as_str() == Some(case_id))
        .expect("bridge fixture case")
}

fn fixed_clock() -> u64 {
    FIXED_CLOCK
}

fn normalize_trace(captured: Vec<Value>) -> Vec<Value> {
    captured
        .into_iter()
        .map(|entry| {
            let mut trace = Map::new();
            trace.insert("method".to_owned(), entry["method"].clone());
            trace.insert("url".to_owned(), entry["url"].clone());
            trace.insert("headers".to_owned(), entry["headers"].clone());
            trace.insert("body".to_owned(), entry["body"].clone());
            if entry["forbiddenHeaders"] != Value::Object(Map::new()) {
                trace.insert(
                    "forbiddenHeaders".to_owned(),
                    entry["forbiddenHeaders"].clone(),
                );
            }
            Value::Object(trace)
        })
        .collect()
}

#[tokio::test]
async fn replays_the_shared_bridge_cases() {
    let fixture = fixture_value();
    let mut behavior = Map::from_iter([
        ("quote".to_owned(), Value::Array(Vec::new())),
        ("build".to_owned(), Value::Array(Vec::new())),
        ("status".to_owned(), Value::Array(Vec::new())),
        ("prepareSourceSwap".to_owned(), Value::Array(Vec::new())),
        ("buildLocalUnsigned".to_owned(), Value::Array(Vec::new())),
    ]);
    assert_eq!(
        format!("{:x}", Sha256::digest(frozen_cases_json())),
        "dce10a654672921bc4b26d4d14312abe81c0b93ac1de3fce48be3bd5beb7e5ee"
    );
    for case in fixture["cases"].as_array().expect("fixture cases") {
        let case_id = case["caseId"].as_str().expect("case ID");
        if FROZEN_LEGACY_FIXTURE_CASE_IDS.contains(&case_id) {
            assert!(
                case.get("quoteMutation").is_none(),
                "legacy case gained mutation descriptor"
            );
        }
        let method = case["method"].as_str().expect("method");
        let (outcome, trace) = execute_fixture_case(case, &fixture).await;
        assert_eq!(
            outcome, case["expected"],
            "bridge fixture outcome mismatch for {case_id}"
        );
        let expected_trace = case["httpTrace"]
            .as_array()
            .cloned()
            .expect("fixture trace");
        assert_eq!(
            trace, expected_trace,
            "bridge fixture HTTP trace mismatch for {case_id}"
        );
        behavior[method]
            .as_array_mut()
            .expect("behavior array")
            .push(json!({"caseId":case_id,"outcome":outcome,"httpTrace":trace}));
    }
    for value in behavior.values_mut() {
        value
            .as_array_mut()
            .expect("behavior array")
            .sort_by(|left, right| left["caseId"].as_str().cmp(&right["caseId"].as_str()));
    }
    let local_fixture: Value =
        serde_json::from_str(LOCAL_FIXTURE).expect("local bridge fixture is valid JSON");
    assert_eq!(
        local_fixture["localFixtureDigest"],
        "4a9960ad4d0fcc0865f4afcd5e5403d81823f57a64bbc48039113e568b050c35"
    );
    let local_behavior =
        crate::bridge_local::native_fixture::replay_local_fixture(&local_fixture).await;
    behavior.extend(local_behavior);
    let snapshot = json!({
        "snapshotVersion": 2,
        "snapshotKind": "bridge-native-runtime",
        "language": "rust",
        "runtime": concat!(
            "Rust compiled-library unit tests (erpc-sdk ",
            env!("CARGO_PKG_VERSION"),
            ")"
        ),
        "capabilityAsOfDate": BRIDGE_CAPABILITIES_AS_OF_DATE,
        "capabilityDigest": BRIDGE_CAPABILITIES_CONTENT_DIGEST,
        "hostedFixtureDigest": "3c414e362b518a3845e365c3c7c6f78e43984aae396be19817ddb53bb0da6283",
        "localFixtureDigest": local_fixture["localFixtureDigest"],
        "behavior": behavior,
    });
    let Some(output) = env::var_os("ERPC_SDK_BRIDGE_PARITY_OUTPUT") else {
        return;
    };
    let output = Path::new(&output);
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent).expect("bridge parity output directory");
    }
    let mut encoded = serde_json::to_vec_pretty(&snapshot).expect("bridge snapshot serializes");
    encoded.push(b'\n');
    fs::write(output, encoded).expect("bridge parity snapshot write");
}
