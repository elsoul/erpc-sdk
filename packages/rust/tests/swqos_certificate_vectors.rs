#![allow(missing_docs)]
#![cfg(feature = "swqos")]

use erpc_sdk::swqos::client_certificate_der;
use serde_json::Value;

const VECTORS: &str = include_str!("../../../registry/swqos-certificate-vectors.json");

fn hex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(&text[index..index + 2], 16).unwrap())
        .collect()
}

#[test]
fn client_certificate_der_matches_every_shared_vector() {
    let vectors: Value = serde_json::from_str(VECTORS).unwrap();
    let entries = vectors["vectors"].as_array().unwrap();
    assert!(
        !entries.is_empty(),
        "certificate vector file has no vectors"
    );
    for entry in entries {
        let name = entry["name"].as_str().unwrap();
        let public_key: [u8; 32] = hex(entry["publicKeyHex"].as_str().unwrap())
            .try_into()
            .unwrap_or_else(|_| panic!("{name}: public key is not 32 bytes"));
        let expected = hex(entry["certificateDerHex"].as_str().unwrap());
        assert_eq!(client_certificate_der(&public_key), expected, "{name}");
    }
}
