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

#[allow(
    clippy::format_collect,
    clippy::many_single_char_names,
    clippy::unreadable_literal
)]
pub(super) fn sha256_hex(input: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut message = input.to_vec();
    let bit_length = u64::try_from(message.len())
        .expect("fixture length fits u64")
        .saturating_mul(8);
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&bit_length.to_be_bytes());

    let mut hash = [
        0x6a09e667_u32,
        0xbb67ae85,
        0x3c6ef372,
        0xa54ff53a,
        0x510e527f,
        0x9b05688c,
        0x1f83d9ab,
        0x5be0cd19,
    ];
    for chunk in message.chunks_exact(64) {
        let mut schedule = [0_u32; 64];
        for (index, word) in schedule[..16].iter_mut().enumerate() {
            let offset = index * 4;
            *word = u32::from_be_bytes([
                chunk[offset],
                chunk[offset + 1],
                chunk[offset + 2],
                chunk[offset + 3],
            ]);
        }
        for index in 16..64 {
            let s0 = schedule[index - 15].rotate_right(7)
                ^ schedule[index - 15].rotate_right(18)
                ^ (schedule[index - 15] >> 3);
            let s1 = schedule[index - 2].rotate_right(17)
                ^ schedule[index - 2].rotate_right(19)
                ^ (schedule[index - 2] >> 10);
            schedule[index] = schedule[index - 16]
                .wrapping_add(s0)
                .wrapping_add(schedule[index - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = hash;
        for index in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let choice = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(choice)
                .wrapping_add(K[index])
                .wrapping_add(schedule[index]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let majority = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(majority);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        for (value, addend) in hash.iter_mut().zip([a, b, c, d, e, f, g, h]) {
            *value = value.wrapping_add(addend);
        }
    }
    hash.iter().map(|word| format!("{word:08x}")).collect()
}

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
