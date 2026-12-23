//! The bytes of the fixture cases that must never change, and their hash.

use serde_json::Value;

use super::FIXTURE;
use crate::bridge::strict_json::{StrictJsonParser, object_entry, object_value};

pub(super) const FROZEN_LEGACY_FIXTURE_CASE_IDS: &[&str] = &[
    "quote-eth-sol-synthetic",
    "quote-sol-eth-synthetic",
    "build-eth-sol-synthetic",
    "build-sol-eth-synthetic",
    "status-eth-inprogress-synthetic",
    "status-eth-completed-synthetic",
    "status-sol-refunded-synthetic",
    "status-sol-unknown-synthetic",
    "status-eth-not-found-synthetic",
    "quote-duplicate-key",
    "quote-malformed-json",
    "quote-expired",
    "quote-mismatched-amount",
    "quote-bad-signature-shape",
    "quote-json-depth-limit",
    "quote-body-size-limit",
    "quote-unsupported-route",
    "build-auth-required-local",
    "build-quote-mismatch",
    "build-evm-forwarder-violation",
    "build-evm-selector-violation",
    "build-evm-value-violation",
    "build-solana-framing-violation",
    "build-solana-fee-payer-violation",
    "build-solana-extra-signer-violation",
    "build-solana-swap-message-violation",
    "build-http-auth-401",
    "build-http-rate-limit-429",
    "quote-redirect-rejected",
    "quote-timeout",
    "quote-aborted",
    "status-invalid-evm-hash",
    "status-invalid-provider-fields",
    "build-eth-sol-wrong-evm-destination",
    "build-sol-eth-wrong-solana-destination",
    "quote-eth-sol-zero-validity-margin",
];

fn compact_json(source: &str) -> Vec<u8> {
    let mut compact = Vec::with_capacity(source.len());
    let mut in_string = false;
    let mut escaped = false;
    for byte in source.bytes() {
        if in_string {
            compact.push(byte);
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                in_string = false;
            }
        } else if byte == b'"' {
            in_string = true;
            compact.push(byte);
        } else if !matches!(byte, b' ' | b'\n' | b'\r' | b'\t') {
            compact.push(byte);
        }
    }
    compact
}

pub(super) fn frozen_cases_json() -> Vec<u8> {
    let root = StrictJsonParser::new(FIXTURE)
        .parse()
        .expect("frozen bridge fixture parses");
    let cases = object_entry(&root, "cases")
        .and_then(|node| node.array_items.as_ref())
        .expect("frozen bridge fixture cases");
    let mut selected = Vec::new();
    selected.push(b'[');
    for (index, case_id) in FROZEN_LEGACY_FIXTURE_CASE_IDS.iter().enumerate() {
        let case = cases
            .iter()
            .find(|case| object_value(case, "caseId").and_then(Value::as_str) == Some(*case_id))
            .expect("frozen bridge fixture case");
        if index > 0 {
            selected.push(b',');
        }
        selected.extend(compact_json(&FIXTURE[case.start..case.end]));
    }
    selected.push(b']');
    selected
}
