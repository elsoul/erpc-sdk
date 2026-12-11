#![allow(missing_docs)]
#![cfg(feature = "swqos")]

#[path = "support/swqos_entry.rs"]
mod swqos_entry;

use std::time::Duration;

use erpc_sdk::{
    ErpcClient, ErpcClientConfig,
    swqos::{
        CheckError, ConfigError, ConfirmOptions, ConnectError, Landing, SendError, Swqos,
        SwqosCommitment, SwqosError, SwqosIdentity, SwqosProvider, SwqosRegion,
        certificate_public_key, check_transaction, client_certificate_der,
    },
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use swqos_entry::{EntryOptions, FakeEntry, random_identity, random_seed};
use wiremock::{Mock, MockServer, Request, ResponseTemplate, matchers::method};

const VECTORS: &str = include_str!("../../../registry/swqos-check-vectors.json");
const DATA: &str = include_str!("../../../registry/swqos.json");

fn hex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(&text[index..index + 2], 16).unwrap())
        .collect()
}

fn to_hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::new(), |mut out, byte| {
        let _ = write!(out, "{byte:02x}");
        out
    })
}

fn vector(name: &str) -> Vec<u8> {
    let vectors: Value = serde_json::from_str(VECTORS).unwrap();
    let entry = vectors["vectors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["name"] == name)
        .unwrap();
    hex(entry["hex"].as_str().unwrap())
}

const BASE58_ALPHABET: &[u8; 58] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

fn to_base58(bytes: &[u8]) -> String {
    let mut digits: Vec<u8> = Vec::new();
    for byte in bytes {
        let mut carry = u32::from(*byte);
        for digit in &mut digits {
            carry += u32::from(*digit) << 8;
            *digit = u8::try_from(carry % 58).unwrap();
            carry /= 58;
        }
        while carry > 0 {
            digits.push(u8::try_from(carry % 58).unwrap());
            carry /= 58;
        }
    }
    let zeros = bytes.iter().take_while(|byte| **byte == 0).count();
    "1".repeat(zeros)
        + &digits
            .iter()
            .rev()
            .map(|digit| char::from(BASE58_ALPHABET[usize::from(*digit)]))
            .collect::<String>()
}

/// Base64 (RFC 4648), standard or URL-safe, with or without padding.
fn to_base64(bytes: &[u8], url_safe: bool, padded: bool) -> String {
    let alphabet: &[u8; 64] = if url_safe {
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    } else {
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    };
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let group = chunk
            .iter()
            .enumerate()
            .fold(0_usize, |group, (index, byte)| {
                group | (usize::from(*byte) << (16 - 8 * index))
            });
        for index in 0..4 {
            if index <= chunk.len() {
                out.push(char::from(alphabet[(group >> (18 - 6 * index)) & 63]));
            } else if padded {
                out.push('=');
            }
        }
    }
    out
}

/// Base32 (RFC 4648), upper case, without padding.
fn to_base32(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let (mut out, mut buffer, mut bits) = (String::new(), 0_usize, 0_usize);
    for byte in bytes {
        buffer = ((buffer << 8) | usize::from(*byte)) & 0xffff;
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(char::from(ALPHABET[(buffer >> bits) & 31]));
        }
    }
    if bits > 0 {
        out.push(char::from(ALPHABET[(buffer << (5 - bits)) & 31]));
    }
    out
}

fn keypair_json(seed: &[u8; 32], public_key: &[u8; 32]) -> String {
    let numbers: Vec<String> = seed
        .iter()
        .chain(public_key.iter())
        .map(u8::to_string)
        .collect();
    format!("[{}]", numbers.join(","))
}

fn builder(
    identity: &SwqosIdentity,
    entries: &[(SwqosRegion, &FakeEntry)],
) -> erpc_sdk::swqos::SwqosBuilder {
    let mut builder = Swqos::builder()
        .identity(identity.clone())
        .regions(entries.iter().map(|(region, _)| *region))
        .connect_timeout(Duration::from_secs(3));
    for (region, entry) in entries {
        builder = builder.endpoint(*region, entry.address());
    }
    builder
}

#[test]
fn identity_accepts_every_keypair_form_and_rejects_a_mismatched_public_half() {
    let seed = random_seed();
    let identity = SwqosIdentity::from_seed(&seed);
    let public_key = *identity.public_key_bytes();
    let json = keypair_json(&seed, &public_key);
    let mut bytes = seed.to_vec();
    bytes.extend_from_slice(&public_key);
    let path = std::path::Path::new(env!("CARGO_TARGET_TMPDIR"))
        .join(format!("swqos-identity-{}.json", identity.public_key()));
    std::fs::write(&path, &json).unwrap();

    for parsed in [
        SwqosIdentity::from_keypair_bytes(&bytes).unwrap(),
        SwqosIdentity::from_json(&json).unwrap(),
        SwqosIdentity::from_file(&path).unwrap(),
    ] {
        assert_eq!(parsed.public_key(), identity.public_key());
    }
    std::fs::remove_file(&path).unwrap();

    let other = random_identity();
    let mismatched = keypair_json(&seed, other.public_key_bytes());
    assert!(matches!(
        SwqosIdentity::from_json(&mismatched),
        Err(ConfigError::IdentityMismatch { .. })
    ));
    assert!(matches!(
        SwqosIdentity::from_env("ERPC_SDK_SWQOS_TEST_IDENTITY_THAT_IS_NOT_SET"),
        Err(ConfigError::IdentityEnvMissing { .. })
    ));
}

#[test]
fn identity_output_and_errors_never_contain_the_secret() {
    let seed = random_seed();
    let identity = SwqosIdentity::from_seed(&seed);
    let mut keypair = seed.to_vec();
    keypair.extend_from_slice(identity.public_key_bytes());
    assert_eq!(
        to_base58(identity.public_key_bytes()),
        identity.public_key()
    );
    let comma_separated = seed.iter().map(u8::to_string).collect::<Vec<_>>().join(",");
    let digits = seed.iter().map(u8::to_string).collect::<String>();
    let upper_hex = to_hex(&seed).to_uppercase();
    let json = keypair_json(&seed, identity.public_key_bytes());
    let base58 = to_base58(&keypair);
    let secrets = [
        format!("{seed:?}"),
        format!("{keypair:?}"),
        comma_separated.clone(),
        digits.clone(),
        to_hex(&seed),
        upper_hex.clone(),
        to_base58(&seed),
        base58.clone(),
        to_base64(&seed, false, false),
        to_base64(&keypair, false, false),
        to_base64(&keypair, true, false),
        to_base32(&seed),
        to_base32(&keypair),
    ];
    let other = random_identity();
    let mismatched = SwqosError::from(
        SwqosIdentity::from_json(&keypair_json(&seed, other.public_key_bytes())).unwrap_err(),
    );
    let mut rendered_all = vec![
        format!("{identity:?}"),
        format!("{identity}"),
        format!("{:?}", Swqos::builder().identity(identity.clone())),
        mismatched.to_string(),
        format!("{mismatched:?}"),
    ];
    // Whatever is passed as the variable name or the file path, a key in any
    // encoding or wrapping or a plain name and path, is not repeated.
    for passed in [
        json.clone(),
        upper_hex,
        digits,
        comma_separated,
        base58.clone(),
        to_base64(&keypair, false, true),
        to_base64(&seed, false, false),
        to_base64(&keypair, true, false),
        to_base32(&seed),
        format!("0x{}", to_hex(&seed)),
        format!("0X{}", to_hex(&seed).to_uppercase()),
        format!("\"{base58}\""),
        format!("\u{feff}{json}"),
        format!("{{\"secretKey\": {json}}}"),
        format!("SWQOS_IDENTITY={json}"),
        "ERPC_SDK_SWQOS_TEST_IDENTITY_THAT_IS_NOT_SET".to_owned(),
        "missing-swqos-identity.json".to_owned(),
    ] {
        for misused in [
            SwqosIdentity::from_env(&passed).unwrap_err(),
            SwqosIdentity::from_file(&passed).unwrap_err(),
        ] {
            let misused = SwqosError::from(misused);
            for rendered in [misused.to_string(), format!("{misused:?}")] {
                assert!(!rendered.contains(&passed), "{rendered}");
                rendered_all.push(rendered);
            }
        }
    }
    for rendered in rendered_all {
        for secret in &secrets {
            assert!(!rendered.contains(secret.as_str()), "{rendered}");
        }
    }
    assert_eq!(
        format!("{identity:?}"),
        format!(
            "SwqosIdentity {{ public_key: {:?}, .. }}",
            identity.public_key()
        )
    );
}

#[test]
fn client_certificate_matches_solana_tls_utils() {
    // Reference: solana-tls-utils 4.4.1 `new_dummy_x509_certificate` for the
    // keypair `solana-keypair` 4.0.1 `Keypair::new_from_array([7; 32])`.
    let identity = SwqosIdentity::from_seed(&[7; 32]);
    let certificate = client_certificate_der(identity.public_key_bytes());
    let digest = to_hex(&Sha256::digest(&certificate));
    assert_eq!(certificate.len(), 249);
    assert_eq!(
        digest,
        "6b590380ca3c6a2b2fd2f8efa45333e7c36170110615c9e2f0f89b65f1b0416c"
    );
}

#[test]
fn certificate_key_comes_from_the_subject_public_key_info_not_a_lookalike() {
    let real = random_identity();
    let decoy = random_identity();
    let template = client_certificate_der(real.public_key_bytes());
    // Replace the 11-byte issuer common name with a 44-byte UTF8String that
    // holds the Ed25519 SPKI prefix followed by the decoy key.
    let spki_prefix = [
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
    ];
    let mut common_name = spki_prefix.to_vec();
    common_name.extend_from_slice(decoy.public_key_bytes());
    let issuer_start = 28;
    assert_eq!(&template[issuer_start..issuer_start + 2], &[0x30, 0x16]);
    let mut issuer = vec![
        0x30, 0x37, 0x31, 0x35, 0x30, 0x33, 0x06, 0x03, 0x55, 0x04, 0x03, 0x0c, 0x2c,
    ];
    issuer.extend_from_slice(&common_name);
    let mut tbs_body = template[6..issuer_start].to_vec();
    tbs_body.extend_from_slice(&issuer);
    tbs_body.extend_from_slice(&template[issuer_start + 24..175]);
    let tail = &template[175..];
    let mut tbs = vec![0x30, 0x81, u8::try_from(tbs_body.len()).unwrap()];
    tbs.extend_from_slice(&tbs_body);
    let mut body = tbs;
    body.extend_from_slice(tail);
    let mut certificate = vec![0x30, 0x82];
    certificate.extend_from_slice(&u16::try_from(body.len()).unwrap().to_be_bytes());
    certificate.extend_from_slice(&body);

    assert!(
        certificate
            .windows(spki_prefix.len())
            .position(|window| window == spki_prefix)
            .unwrap()
            < 0x40,
        "the decoy must come before the real key"
    );
    assert_eq!(
        certificate_public_key(&template),
        Some(*real.public_key_bytes())
    );
    assert_eq!(
        certificate_public_key(&certificate),
        Some(*real.public_key_bytes())
    );
}

fn actual_check_result(bytes: &[u8]) -> Value {
    match check_transaction(bytes) {
        Ok(checked) => json!({"ok": {
            "format": checked.format().as_str(),
            "size": checked.size(),
            "signatureCount": checked.signature_count(),
            "firstSignature": checked.signature(),
            "recentBlockhash": checked.recent_blockhash(),
            "usesDurableNonce": checked.uses_durable_nonce(),
        }}),
        Err(error) => {
            let mut fields = json!({"kind": error.kind()});
            let object = fields.as_object_mut().unwrap();
            match &error {
                CheckError::Truncated { format } | CheckError::Malformed { format, .. } => {
                    if let Some(format) = format {
                        object.insert("format".into(), json!(format.as_str()));
                    }
                }
                CheckError::TrailingBytes { format, extra } => {
                    if let Some(format) = format {
                        object.insert("format".into(), json!(format.as_str()));
                    }
                    object.insert("extra".into(), json!(extra));
                }
                CheckError::TooLarge {
                    format,
                    size,
                    limit,
                } => {
                    if let Some(format) = format {
                        object.insert("format".into(), json!(format.as_str()));
                    }
                    object.insert("size".into(), json!(size));
                    object.insert("limit".into(), json!(limit));
                }
                CheckError::SignatureCountMismatch { required, present } => {
                    object.insert("required".into(), json!(required));
                    object.insert("present".into(), json!(present));
                }
                CheckError::EmptySignature { index } => {
                    object.insert("index".into(), json!(index));
                }
                CheckError::UnsupportedFormat { first_byte } => {
                    object.insert("firstByte".into(), json!(first_byte));
                }
                other => panic!("unmapped check error {other:?}"),
            }
            json!({"error": fields})
        }
    }
}

#[test]
fn pre_send_check_matches_every_shared_vector() {
    let vectors: Value = serde_json::from_str(VECTORS).unwrap();
    let vectors = vectors["vectors"].as_array().unwrap();
    assert!(vectors.len() >= 20);
    for entry in vectors {
        let name = entry["name"].as_str().unwrap();
        let actual = actual_check_result(&hex(entry["hex"].as_str().unwrap()));
        let expected = &entry["expected"];
        let (side, fields) = expected.as_object().unwrap().iter().next().unwrap();
        let actual_fields = actual
            .get(side)
            .unwrap_or_else(|| panic!("{name}: expected {expected}, got {actual}"));
        for (key, value) in fields.as_object().unwrap() {
            assert_eq!(
                actual_fields.get(key),
                Some(value),
                "{name}: {key} in {actual}"
            );
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn connect_waits_for_the_entry_and_records_its_server_identity_without_a_warning() {
    let entry = FakeEntry::start(EntryOptions::default());
    let identity = random_identity();
    let swqos = builder(&identity, &[(SwqosRegion::Frankfurt, &entry)])
        .connect()
        .await
        .unwrap();

    let connections = swqos.connections();
    assert_eq!(connections.len(), 1);
    assert_eq!(connections[0].region, SwqosRegion::Frankfurt);
    // The fake entry's key is random, so no bundled data could hold it: the
    // SDK records the key it saw and does not compare it with anything.
    assert_eq!(
        connections[0].server_identity.as_deref(),
        Some(entry.server_identity().as_str())
    );
    assert!(connections[0].open);
    assert_eq!(swqos.warnings(), Vec::new());
    swqos.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_default_provider_is_named_erpc_swqos() {
    let entry = FakeEntry::start(EntryOptions::default());
    let identity = random_identity();
    // `.provider(...)` is not called: this is what existing callers write.
    let swqos = builder(&identity, &[(SwqosRegion::Frankfurt, &entry)])
        .connect()
        .await
        .unwrap();

    assert_eq!(SwqosProvider::default().as_str(), "erpc_swqos");
    assert_eq!(swqos.provider(), SwqosProvider::ErpcSwqos);
    let data: Value = serde_json::from_str(DATA).unwrap();
    assert_eq!(data["provider"].as_str(), Some(swqos.provider().as_str()));
    swqos.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_values_that_reach_the_six_entries_are_the_0_13_0_values() {
    // Fixed here on purpose: reading them back from the data would pass for
    // any value the data holds.
    let addresses = [
        ("frankfurt", "64.130.57.62:11809"),
        ("amsterdam", "198.13.134.234:11809"),
        ("london", "64.130.63.60:11809"),
        ("ny", "198.13.136.184:11809"),
        ("tokyo", "63.254.162.45:11809"),
        ("singapore", "198.13.131.99:11809"),
    ];
    let data: Value = serde_json::from_str(DATA).unwrap();
    let generated = include_str!("../src/generated/swqos.rs");
    let regions = data["regions"].as_array().unwrap();
    assert_eq!(regions.len(), addresses.len());
    for (region, (name, address)) in regions.iter().zip(addresses) {
        assert_eq!(region["region"].as_str(), Some(name));
        assert_eq!(region["quicAddress"]["value"].as_str(), Some(address));
        assert!(
            generated.contains(&format!("=> \"{address}\",")),
            "{name}: {address} in the generated data"
        );
    }
    assert_eq!(erpc_sdk::swqos::ALPN, b"solana-tpu");
    assert_eq!(erpc_sdk::swqos::DATA_AS_OF, "2026-11-27");
    assert_eq!(erpc_sdk::swqos::MAX_STREAM_BYTES, 4096);
    assert_eq!(erpc_sdk::swqos::MAX_CONCURRENT_STREAMS, 256);
    assert_eq!(erpc_sdk::swqos::CONNECTIONS_PER_MINUTE, 8);
    assert_eq!(
        data["quic"]["transportParameters"]["maxIdleTimeoutMs"]["value"].as_u64(),
        Some(30000)
    );
    assert!(generated.contains("ENTRY_MAX_IDLE_TIMEOUT_MS: u64 = 30000;"));

    let entry = FakeEntry::start(EntryOptions::default());
    let identity = random_identity();
    let swqos = builder(&identity, &[(SwqosRegion::Frankfurt, &entry)])
        .connect()
        .await
        .unwrap();
    assert!(
        entry
            .wait_until(Duration::from_secs(2), |entry| !entry
                .server_names()
                .is_empty())
            .await
    );
    let names = entry.server_names();
    assert_eq!(names.len(), 1);
    // The expected TLS server name is held as its SHA-256, not as text.
    assert_eq!(
        to_hex(&Sha256::digest(names[0].as_bytes())),
        "68328584f2b7d874bc99385bcdf572819240536f4f37a10c9676e3ffea8125d3"
    );
    swqos.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_builder_reads_the_identity_from_a_keypair_file() {
    let seed = random_seed();
    let identity = SwqosIdentity::from_seed(&seed);
    let entry = FakeEntry::start(EntryOptions {
        allowlist: Some(vec![*identity.public_key_bytes()]),
        ..EntryOptions::default()
    });
    let path = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!(
        "swqos-builder-identity-{}.json",
        identity.public_key()
    ));
    std::fs::write(&path, keypair_json(&seed, identity.public_key_bytes())).unwrap();
    let built = Swqos::builder().identity_from_file(&path);
    std::fs::remove_file(&path).unwrap();
    let swqos = built
        .unwrap()
        .regions([SwqosRegion::Frankfurt])
        .endpoint(SwqosRegion::Frankfurt, entry.address())
        .connect_timeout(Duration::from_secs(3))
        .connect()
        .await
        .unwrap();
    assert_eq!(swqos.identity(), identity.public_key());
    swqos.close().await;
}

const DASHBOARD: &str = "https://dashboard.erpc.global/en/user/swqos";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unregistered_identity_is_reported_as_not_allowlisted() {
    let registered = random_identity();
    let entry = FakeEntry::start(EntryOptions {
        allowlist: Some(vec![*registered.public_key_bytes()]),
        ..EntryOptions::default()
    });
    let error = builder(&random_identity(), &[(SwqosRegion::Amsterdam, &entry)])
        .connect()
        .await
        .unwrap_err();
    assert!(
        matches!(
            &error,
            SwqosError::Connect(ConnectError::NotAllowlisted { region: SwqosRegion::Amsterdam, reason, .. })
                if reason.contains("whitelist")
        ),
        "{error:?}"
    );
    assert!(error.next_step().contains("Register"));
    assert!(
        error.next_step().contains(DASHBOARD),
        "{}",
        error.next_step()
    );
    let message = error.to_string();
    let dashboard_at = message
        .find(DASHBOARD)
        .expect("the message names the dashboard");
    let entry_at = message
        .find("whitelist")
        .expect("the message keeps the entry's text");
    assert!(dashboard_at < entry_at, "{message}");

    builder(&registered, &[(SwqosRegion::Amsterdam, &entry)])
        .connect()
        .await
        .unwrap();
}

/// A bidi mark, the line and paragraph separators, zero-width characters, a
/// tag character, a soft hyphen, and a variation selector.
const HIDDEN: &str =
    "\u{61c}\u{2028}\u{2029}\u{200b}\u{200c}\u{200d}\u{2060}\u{feff}\u{e0001}\u{ad}\u{fe0f}";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn any_other_rejection_keeps_its_code_and_an_escaped_bounded_reason() {
    let entry = FakeEntry::start(EntryOptions {
        reject_reason: Some(format!(
            "identity suspended\n\u{1b}[2K\u{202e}{HIDDEN}{}",
            "x".repeat(400)
        )),
        ..EntryOptions::default()
    });
    let error = builder(&random_identity(), &[(SwqosRegion::Frankfurt, &entry)])
        .connect()
        .await
        .unwrap_err();
    match error {
        SwqosError::Connect(ConnectError::Rejected {
            region,
            code,
            reason,
        }) => {
            assert_eq!(region, SwqosRegion::Frankfurt);
            assert_eq!(code, 0x100 + 40, "TLS alert 40 (handshake_failure)");
            assert!(reason.contains("identity suspended"), "{reason}");
            let escaped: String = HIDDEN.chars().flat_map(char::escape_default).collect();
            assert!(
                reason.contains(&format!("\\n\\u{{1b}}[2K\\u{{202e}}{escaped}xx")),
                "{reason}"
            );
            assert!(
                reason
                    .chars()
                    .all(|character| matches!(character, ' '..='~')),
                "{reason}"
            );
            assert!(reason.ends_with("x..."), "{reason}");
            assert_eq!(reason.chars().count(), 256 + "...".len(), "{reason}");
        }
        other => panic!("{other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn alpn_mismatch_is_reported() {
    let entry = FakeEntry::start(EntryOptions {
        alpn: b"another-protocol".to_vec(),
        ..EntryOptions::default()
    });
    let error = builder(&random_identity(), &[(SwqosRegion::London, &entry)])
        .connect()
        .await
        .unwrap_err();
    assert!(
        matches!(
            error,
            SwqosError::Connect(ConnectError::AlpnMismatch {
                region: SwqosRegion::London
            })
        ),
        "{error:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn send_writes_one_stream_with_the_exact_bytes() {
    let entry = FakeEntry::start(EntryOptions::default());
    let swqos = builder(&random_identity(), &[(SwqosRegion::Tokyo, &entry)])
        .connect()
        .await
        .unwrap();
    let transaction = vector("v1_above_legacy_limit");
    let checked = check_transaction(&transaction).unwrap();

    let receipt = swqos.send(transaction.clone()).await.unwrap();
    assert_eq!(receipt.signature(), checked.signature());
    assert_eq!(receipt.region(), SwqosRegion::Tokyo);
    assert_eq!(receipt.size(), transaction.len());
    assert!(
        entry
            .wait_until(Duration::from_secs(2), |entry| !entry.streams().is_empty())
            .await
    );
    assert_eq!(entry.streams(), vec![transaction]);
    swqos.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn send_refuses_a_transaction_that_fails_the_check_before_opening_a_stream() {
    let entry = FakeEntry::start(EntryOptions::default());
    let swqos = builder(&random_identity(), &[(SwqosRegion::Singapore, &entry)])
        .connect()
        .await
        .unwrap();
    let error = swqos
        .send(vector("legacy_empty_signature"))
        .await
        .unwrap_err();
    assert!(matches!(
        error,
        SwqosError::Check(CheckError::EmptySignature { index: 0 })
    ));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(entry.streams().is_empty());
    swqos.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn acknowledged_reports_whether_the_entry_received_the_bytes() {
    let reading = FakeEntry::start(EntryOptions::default());
    let deaf = FakeEntry::start(EntryOptions::default());
    let transaction = vector("legacy_valid");

    let swqos = builder(&random_identity(), &[(SwqosRegion::Ny, &reading)])
        .connect()
        .await
        .unwrap();
    let receipt = swqos.send(transaction.clone()).await.unwrap();
    tokio::time::timeout(Duration::from_secs(2), receipt.acknowledged())
        .await
        .unwrap()
        .unwrap();

    let swqos = builder(&random_identity(), &[(SwqosRegion::Ny, &deaf)])
        .connect()
        .await
        .unwrap();
    assert!(
        deaf.wait_until(Duration::from_secs(2), |entry| entry.connections() == 1)
            .await
    );
    deaf.drop_incoming_datagrams();
    let receipt = swqos.send(transaction).await.unwrap();
    assert!(
        tokio::time::timeout(Duration::from_millis(200), receipt.acknowledged())
            .await
            .is_err()
    );
    deaf.close_all_connections();
    let error = tokio::time::timeout(Duration::from_secs(2), receipt.acknowledged())
        .await
        .unwrap()
        .unwrap_err();
    assert!(
        matches!(
            error,
            SwqosError::Send(SendError::ConnectionLost {
                handed_off: true,
                ..
            })
        ),
        "{error:?}"
    );
    assert!(deaf.streams().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_send_is_not_written_again_to_any_region() {
    let full = FakeEntry::start(EntryOptions {
        max_uni_streams: 0,
        ..EntryOptions::default()
    });
    let spare = FakeEntry::start(EntryOptions::default());
    let swqos = builder(
        &random_identity(),
        &[
            (SwqosRegion::Frankfurt, &full),
            (SwqosRegion::Amsterdam, &spare),
        ],
    )
    .send_timeout(Duration::from_millis(300))
    .connect()
    .await
    .unwrap();

    let error = swqos.send(vector("legacy_valid")).await.unwrap_err();
    assert!(
        matches!(
            error,
            SwqosError::Send(SendError::Timeout {
                region: SwqosRegion::Frankfurt,
                ..
            })
        ),
        "{error:?}"
    );
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(full.streams().is_empty());
    assert!(spare.streams().is_empty());
    assert_eq!((full.connections(), spare.connections()), (1, 1));
    swqos.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_dropped_connection_is_reopened_within_the_identity_budget() {
    let entry = FakeEntry::start(EntryOptions::default());
    let identity = random_identity();
    let swqos = builder(&identity, &[(SwqosRegion::London, &entry)])
        .connect()
        .await
        .unwrap();

    entry.close_all_connections();
    let started = std::time::Instant::now();
    while swqos.connections()[0].open {
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "the close never arrived"
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    swqos.send(vector("legacy_valid")).await.unwrap();
    assert!(
        entry
            .wait_until(Duration::from_secs(2), |entry| entry.streams().len() == 1)
            .await
    );
    assert_eq!(entry.connections(), 2);
    // The re-opened connection is a full handshake: the entry checks the
    // client certificate again.
    assert_eq!(entry.client_certificate_checks(), 2);

    // Two connections used; six more fit in the per-minute budget.
    let mut kept = Vec::new();
    for _ in 0..(erpc_sdk::swqos::CONNECTIONS_PER_MINUTE - 2) {
        kept.push(
            builder(&identity, &[(SwqosRegion::London, &entry)])
                .connect()
                .await
                .unwrap(),
        );
    }
    let error = builder(&identity, &[(SwqosRegion::London, &entry)])
        .connect()
        .await
        .unwrap_err();
    match error {
        SwqosError::Connect(ConnectError::ConnectBudgetExhausted { retry_after }) => {
            assert!(retry_after > Duration::ZERO && retry_after <= Duration::from_secs(60));
        }
        other => panic!("{other:?}"),
    }
    assert!(
        entry
            .wait_until(Duration::from_secs(2), |entry| {
                entry.connections() == erpc_sdk::swqos::CONNECTIONS_PER_MINUTE
            })
            .await
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_closed_region_is_not_reopened_while_a_later_one_is_open() {
    let closed = FakeEntry::start(EntryOptions::default());
    let open = FakeEntry::start(EntryOptions::default());
    let identity = random_identity();
    let swqos = builder(
        &identity,
        &[
            (SwqosRegion::Frankfurt, &closed),
            (SwqosRegion::Amsterdam, &open),
        ],
    )
    .connect()
    .await
    .unwrap();

    closed.close_all_connections();
    let started = std::time::Instant::now();
    while swqos.connections()[0].open {
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "the close never arrived"
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let receipt = swqos.send(vector("legacy_valid")).await.unwrap();
    assert_eq!(receipt.region(), SwqosRegion::Amsterdam);
    assert!(
        open.wait_until(Duration::from_secs(2), |entry| entry.streams().len() == 1)
            .await
    );
    assert_eq!(closed.connections(), 1);

    // Two connections used; six more fit in the per-minute budget.
    for _ in 0..(erpc_sdk::swqos::CONNECTIONS_PER_MINUTE - 2) {
        builder(&identity, &[(SwqosRegion::Amsterdam, &open)])
            .connect()
            .await
            .unwrap();
    }
    let error = builder(&identity, &[(SwqosRegion::Amsterdam, &open)])
        .connect()
        .await
        .unwrap_err();
    assert!(
        matches!(
            error,
            SwqosError::Connect(ConnectError::ConnectBudgetExhausted { .. })
        ),
        "{error:?}"
    );
    swqos.close().await;
}

/// Waits until `swqos` sees every one of its connections closed.
async fn wait_until_all_closed(swqos: &Swqos) {
    let started = std::time::Instant::now();
    while swqos.connections().iter().any(|connection| connection.open) {
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "the close never arrived"
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_reopen_is_tried_once_per_region_and_not_repeated_by_waiting_sends() {
    let first = FakeEntry::start(EntryOptions::default());
    let second = FakeEntry::start(EntryOptions::default());
    let counter = FakeEntry::start(EntryOptions::default());
    let identity = random_identity();
    // Each re-open fails only at the connect timeout, which is longer than a
    // failed re-open is remembered.
    let swqos = builder(
        &identity,
        &[
            (SwqosRegion::Frankfurt, &first),
            (SwqosRegion::Amsterdam, &second),
        ],
    )
    .connect_timeout(Duration::from_secs(2))
    .connect()
    .await
    .unwrap();

    for entry in [&first, &second] {
        entry.close_all_connections();
    }
    wait_until_all_closed(&swqos).await;
    for entry in [&first, &second] {
        entry.drop_incoming_datagrams();
    }
    let transaction = vector("legacy_valid");
    let sends = tokio::join!(
        swqos.send(transaction.clone()),
        swqos.send(transaction.clone()),
        swqos.send(transaction),
    );
    for sent in [sends.0, sends.1, sends.2] {
        assert!(
            matches!(
                &sent,
                Err(SwqosError::Connect(ConnectError::Timeout {
                    region: SwqosRegion::Frankfurt,
                    ..
                }))
            ),
            "{sent:?}"
        );
    }
    // Two connections at connect and one re-open of each region: four more
    // fit in the per-minute budget.
    for _ in 0..(erpc_sdk::swqos::CONNECTIONS_PER_MINUTE - 4) {
        builder(&identity, &[(SwqosRegion::London, &counter)])
            .connect()
            .await
            .unwrap();
    }
    let error = builder(&identity, &[(SwqosRegion::London, &counter)])
        .connect()
        .await
        .unwrap_err();
    assert!(
        matches!(
            error,
            SwqosError::Connect(ConnectError::ConnectBudgetExhausted { .. })
        ),
        "{error:?}"
    );
    assert!(first.streams().is_empty() && second.streams().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_send_dropped_during_a_reopen_does_not_make_the_next_send_spend_the_budget_again() {
    let entry = FakeEntry::start(EntryOptions::default());
    let counter = FakeEntry::start(EntryOptions::default());
    let identity = random_identity();
    let swqos = builder(&identity, &[(SwqosRegion::London, &entry)])
        .connect_timeout(Duration::from_secs(2))
        .connect()
        .await
        .unwrap();

    entry.close_all_connections();
    wait_until_all_closed(&swqos).await;
    entry.drop_incoming_datagrams();
    // The caller stops waiting while the send's re-open waits for the
    // handshake, then sends again at once.
    let send = || {
        tokio::time::timeout(
            Duration::from_millis(200),
            swqos.send(vector("legacy_valid")),
        )
    };
    assert!(send().await.is_err());
    let next = send().await;
    assert!(
        matches!(
            &next,
            Ok(Err(SwqosError::Connect(ConnectError::ReopenCancelled {
                region: SwqosRegion::London
            })))
        ),
        "{next:?}"
    );
    // One connection at connect and the dropped re-open: six more fit in the
    // per-minute budget.
    for _ in 0..(erpc_sdk::swqos::CONNECTIONS_PER_MINUTE - 2) {
        builder(&identity, &[(SwqosRegion::Ny, &counter)])
            .connect()
            .await
            .unwrap();
    }
    let error = builder(&identity, &[(SwqosRegion::Ny, &counter)])
        .connect()
        .await
        .unwrap_err();
    assert!(
        matches!(
            error,
            SwqosError::Connect(ConnectError::ConnectBudgetExhausted { .. })
        ),
        "{error:?}"
    );
    assert!(entry.streams().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_send_goes_on_to_the_next_region_when_a_reopen_is_refused() {
    let refusing = FakeEntry::start(EntryOptions::default());
    let accepting = FakeEntry::start(EntryOptions::default());
    let swqos = builder(
        &random_identity(),
        &[
            (SwqosRegion::Frankfurt, &refusing),
            (SwqosRegion::Amsterdam, &accepting),
        ],
    )
    .connect()
    .await
    .unwrap();

    refusing.reject_every_identity();
    for entry in [&refusing, &accepting] {
        entry.close_all_connections();
    }
    wait_until_all_closed(&swqos).await;
    let receipt = swqos.send(vector("legacy_valid")).await.unwrap();
    assert_eq!(receipt.region(), SwqosRegion::Amsterdam);
    assert!(
        accepting
            .wait_until(Duration::from_secs(2), |entry| entry.streams().len() == 1)
            .await
    );
    assert!(refusing.streams().is_empty());
    assert_eq!(refusing.client_certificate_checks(), 2);
    swqos.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_reopen_is_remembered_for_one_second_and_a_refused_budget_is_not() {
    let entry = FakeEntry::start(EntryOptions::default());
    let identity = random_identity();
    let swqos = builder(&identity, &[(SwqosRegion::London, &entry)])
        .connect()
        .await
        .unwrap();

    entry.reject_every_identity();
    entry.close_all_connections();
    wait_until_all_closed(&swqos).await;
    for _ in 0..2 {
        let sent = swqos.send(vector("legacy_valid")).await;
        assert!(
            matches!(
                &sent,
                Err(SwqosError::Connect(ConnectError::NotAllowlisted {
                    region: SwqosRegion::London,
                    ..
                }))
            ),
            "{sent:?}"
        );
    }
    // The second send got the remembered failure without a handshake.
    assert_eq!(entry.client_certificate_checks(), 2);

    entry.stop_rejecting_identities();
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let receipt = swqos.send(vector("legacy_valid")).await.unwrap();
    assert_eq!(receipt.region(), SwqosRegion::London);
    assert_eq!(entry.client_certificate_checks(), 3);

    // Three connections used; the other five use up the budget.
    let mut kept = Vec::new();
    for _ in 0..(erpc_sdk::swqos::CONNECTIONS_PER_MINUTE - 3) {
        kept.push(
            builder(&identity, &[(SwqosRegion::London, &entry)])
                .connect()
                .await
                .unwrap(),
        );
    }
    entry.close_all_connections();
    wait_until_all_closed(&swqos).await;
    let retry_after = |sent: Result<_, SwqosError>| match sent {
        Err(SwqosError::Connect(ConnectError::ConnectBudgetExhausted { retry_after })) => {
            retry_after
        }
        other => panic!("{other:?}"),
    };
    let first = retry_after(swqos.send(vector("legacy_valid")).await);
    tokio::time::sleep(Duration::from_millis(50)).await;
    let second = retry_after(swqos.send(vector("legacy_valid")).await);
    assert!(second < first, "{first:?} then {second:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_entry_without_the_key_of_its_certificate_is_refused() {
    let entry = FakeEntry::start(EntryOptions {
        certificate_key: Some(*random_identity().public_key_bytes()),
        ..EntryOptions::default()
    });
    let error = builder(&random_identity(), &[(SwqosRegion::Frankfurt, &entry)])
        .connect()
        .await
        .unwrap_err();
    assert!(
        matches!(
            &error,
            SwqosError::Connect(ConnectError::ServerAuthenticationFailed {
                region: SwqosRegion::Frankfurt,
                ..
            })
        ),
        "{error:?}"
    );
    assert!(error.next_step().contains("Do not send"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nearest_keeps_the_fastest_handshakes_and_closes_the_rest() {
    let slow = EntryOptions {
        verify_delay: Duration::from_millis(300),
        ..EntryOptions::default()
    };
    let slow_frankfurt = FakeEntry::start(slow.clone());
    let fast_london = FakeEntry::start(EntryOptions::default());
    let slow_amsterdam = FakeEntry::start(slow);
    let swqos = builder(
        &random_identity(),
        &[
            (SwqosRegion::Frankfurt, &slow_frankfurt),
            (SwqosRegion::London, &fast_london),
            (SwqosRegion::Amsterdam, &slow_amsterdam),
        ],
    )
    .nearest(1)
    .connect()
    .await
    .unwrap();

    let regions: Vec<_> = swqos.connections().iter().map(|info| info.region).collect();
    assert_eq!(regions, vec![SwqosRegion::London]);
    for entry in [&slow_frankfurt, &slow_amsterdam] {
        assert!(
            entry
                .wait_until(Duration::from_secs(2), |entry| entry.closed() == 1)
                .await
        );
    }
    assert_eq!(fast_london.closed(), 0);
    let receipt = swqos.send(vector("v0_valid")).await.unwrap();
    assert_eq!(receipt.region(), SwqosRegion::London);
    swqos.close().await;
}

fn rpc_responder(statuses: Value, blockhash_valid: bool) -> impl Fn(&Request) -> ResponseTemplate {
    move |request: &Request| {
        let body: Value = serde_json::from_slice(&request.body).unwrap();
        let result = match body["method"].as_str().unwrap() {
            "getSignatureStatuses" => json!({"context": {"slot": 500}, "value": [statuses]}),
            "isBlockhashValid" => json!({"context": {"slot": 500}, "value": blockhash_valid}),
            other => panic!("unexpected {other}"),
        };
        ResponseTemplate::new(200)
            .set_body_json(json!({"jsonrpc": "2.0", "id": body["id"], "result": result}))
    }
}

#[tokio::test]
async fn confirm_reports_landed_failed_and_timed_out() {
    let checked = check_transaction(&vector("legacy_valid")).unwrap();
    let options = ConfirmOptions {
        timeout: Duration::from_millis(300),
        poll_interval: Duration::from_millis(50),
        initial_timeout: Duration::from_millis(100),
        ..ConfirmOptions::default()
    };
    let cases = [
        (
            json!({"slot": 410, "confirmations": 3, "err": null, "confirmationStatus": "confirmed"}),
            true,
            Landing::Landed {
                slot: 410,
                commitment: SwqosCommitment::Confirmed,
            },
        ),
        (
            json!({"slot": 411, "confirmations": null, "err": {"InstructionError": [0, "Custom"]}, "confirmationStatus": "finalized"}),
            true,
            Landing::Failed {
                slot: 411,
                commitment: SwqosCommitment::Finalized,
                error: json!({"InstructionError": [0, "Custom"]}),
            },
        ),
        (
            json!({"slot": 412, "confirmations": 0, "err": null, "confirmationStatus": "processed"}),
            true,
            Landing::TimedOut {
                seen_in_slot: Some(412),
            },
        ),
        (Value::Null, true, Landing::TimedOut { seen_in_slot: None }),
    ];
    for (statuses, blockhash_valid, expected) in cases {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(rpc_responder(statuses, blockhash_valid))
            .mount(&server)
            .await;
        let erpc =
            ErpcClient::new(ErpcClientConfig::new("key").with_endpoint(server.uri())).unwrap();
        let landing = erpc.solana.swqos_confirm(&checked, options).await.unwrap();
        assert_eq!(landing, expected);
        let requests = server.received_requests().await.unwrap();
        assert!(requests.iter().all(|request| {
            let body: Value = serde_json::from_slice(&request.body).unwrap();
            body["method"] != "sendTransaction"
        }));
    }
}

/// A stand-in RPC for landing reads. Each list answers its reads in order
/// with `(context slot, value)` pairs and repeats its last pair. A status
/// read must say whether it searches transaction history and a blockhash
/// read must ask for processed or finalized commitment; any other read gets
/// an RPC error.
#[derive(Clone)]
struct LandingRpc {
    /// `getSignatureStatuses` with `searchTransactionHistory: false`.
    statuses: Vec<(u64, Value)>,
    /// `getSignatureStatuses` with `searchTransactionHistory: true`.
    history: Vec<(u64, Value)>,
    /// `isBlockhashValid` at processed commitment.
    processed: Vec<(u64, bool)>,
    /// `isBlockhashValid` at finalized commitment.
    finalized: Vec<(u64, bool)>,
}

impl LandingRpc {
    /// An RPC that has no status for the transaction in any read.
    fn without_status(processed: &[(u64, bool)], finalized: &[(u64, bool)], slot: u64) -> Self {
        Self {
            statuses: vec![(500, Value::Null), (slot, Value::Null)],
            history: vec![(slot, Value::Null)],
            processed: processed.to_vec(),
            finalized: finalized.to_vec(),
        }
    }
}

fn next_answer<T: Clone>(answers: &[(u64, T)], read: &mut usize) -> (u64, T) {
    let answer = answers[(*read).min(answers.len() - 1)].clone();
    *read += 1;
    answer
}

/// The read a landing request made: `status`, `history` (a status read that
/// searches transaction history), `processed`, or `finalized` (blockhash
/// reads at that commitment).
fn landing_read(request: &Request) -> String {
    let body: Value = serde_json::from_slice(&request.body).unwrap();
    let params = &body["params"][1];
    match body["method"].as_str().unwrap() {
        "getSignatureStatuses" => match params["searchTransactionHistory"].as_bool() {
            Some(true) => "history".to_owned(),
            Some(false) => "status".to_owned(),
            None => "status without a history flag".to_owned(),
        },
        "isBlockhashValid" => params["commitment"]
            .as_str()
            .unwrap_or("default")
            .to_owned(),
        other => other.to_owned(),
    }
}

/// Reads a landing from `rpc` and returns it with the reads made, in order
/// ([`landing_read`]).
async fn confirm_against(
    transaction: &str,
    rpc: LandingRpc,
    options: ConfirmOptions,
) -> (Landing, Vec<String>) {
    let checked = check_transaction(&vector(transaction)).unwrap();
    let server = MockServer::start().await;
    let reads = std::sync::Mutex::new([0_usize; 4]);
    Mock::given(method("POST"))
        .respond_with(move |request: &Request| {
            let body: Value = serde_json::from_slice(&request.body).unwrap();
            let mut reads = reads.lock().unwrap();
            let result = match landing_read(request).as_str() {
                "status" => {
                    let (slot, status) = next_answer(&rpc.statuses, &mut reads[0]);
                    json!({"context": {"slot": slot}, "value": [status]})
                }
                "history" => {
                    let (slot, status) = next_answer(&rpc.history, &mut reads[1]);
                    json!({"context": {"slot": slot}, "value": [status]})
                }
                "processed" => {
                    let (slot, valid) = next_answer(&rpc.processed, &mut reads[2]);
                    json!({"context": {"slot": slot}, "value": valid})
                }
                "finalized" => {
                    let (slot, valid) = next_answer(&rpc.finalized, &mut reads[3]);
                    json!({"context": {"slot": slot}, "value": valid})
                }
                other => {
                    return ResponseTemplate::new(200).set_body_json(json!({
                        "jsonrpc": "2.0",
                        "id": body["id"],
                        "error": {"code": -32602, "message": format!("refused read: {other}")},
                    }));
                }
            };
            ResponseTemplate::new(200)
                .set_body_json(json!({"jsonrpc": "2.0", "id": body["id"], "result": result}))
        })
        .mount(&server)
        .await;
    let erpc = ErpcClient::new(ErpcClientConfig::new("key").with_endpoint(server.uri())).unwrap();
    let landing = erpc.solana.swqos_confirm(&checked, options).await.unwrap();
    let reads = server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .map(landing_read)
        .collect();
    (landing, reads)
}

fn count(reads: &[String], read: &str) -> usize {
    reads.iter().filter(|made| *made == read).count()
}

const SHORT_CONFIRM: ConfirmOptions = ConfirmOptions {
    commitment: SwqosCommitment::Confirmed,
    timeout: Duration::from_millis(300),
    poll_interval: Duration::from_millis(50),
    initial_timeout: Duration::ZERO,
};

/// Room for many polls, for a test whose outcome needs several reads.
const SEVERAL_READS: ConfirmOptions = ConfirmOptions {
    timeout: Duration::from_secs(1),
    poll_interval: Duration::from_millis(20),
    ..SHORT_CONFIRM
};

#[tokio::test]
async fn a_blockhash_known_only_at_processed_is_not_reported_expired() {
    let rpc = LandingRpc::without_status(&[(500, true)], &[(500, false)], 500);
    let (landing, _) = confirm_against("legacy_valid", rpc, SHORT_CONFIRM).await;
    assert_eq!(landing, Landing::TimedOut { seen_in_slot: None });
}

#[tokio::test]
async fn a_durable_nonce_transaction_is_never_reported_expired() {
    let rpc = LandingRpc::without_status(&[(500, true), (650, false)], &[(610, false)], 650);
    let (landing, reads) = confirm_against("legacy_durable_nonce", rpc, SHORT_CONFIRM).await;
    assert_eq!(landing, Landing::TimedOut { seen_in_slot: None });
    assert!(reads.iter().all(|read| read == "status"), "{reads:?}");
}

#[tokio::test]
async fn a_blockhash_already_expired_at_the_first_read_is_not_reported_expired() {
    // A transaction that landed long ago has left the RPC's recent status
    // cache, and its blockhash has expired since.
    let rpc = LandingRpc::without_status(&[(500, false)], &[(500, false)], 500);
    let (landing, reads) = confirm_against("legacy_valid", rpc, SHORT_CONFIRM).await;
    assert_eq!(landing, Landing::TimedOut { seen_in_slot: None });
    assert!(count(&reads, "processed") > 0);
    assert_eq!(count(&reads, "history"), 0);
}

#[tokio::test]
async fn a_blockhash_seen_valid_and_then_expired_is_reported_expired() {
    let options = ConfirmOptions {
        commitment: SwqosCommitment::Confirmed,
        timeout: Duration::from_secs(10),
        poll_interval: Duration::from_millis(10),
        initial_timeout: Duration::from_millis(300),
    };
    let started = std::time::Instant::now();
    // Found valid at processed in slot 500, then expired at processed and in
    // the finalized bank at slot 610, and the history read 150 slots after
    // the valid read still finds no status.
    let rpc = LandingRpc::without_status(&[(500, true), (649, false)], &[(610, false)], 650);
    let (landing, reads) = confirm_against("legacy_valid", rpc, options).await;
    assert_eq!(landing, Landing::BlockhashExpired);
    assert!(started.elapsed() >= options.initial_timeout);
    assert_eq!(
        (
            count(&reads, "processed"),
            count(&reads, "finalized"),
            count(&reads, "history"),
        ),
        (2, 1, 1),
        "{reads:?}"
    );
    assert_eq!(
        reads[reads.len() - 6..],
        [
            "status",
            "processed",
            "status",
            "processed",
            "finalized",
            "history",
        ],
        "{reads:?}"
    );
}

#[tokio::test]
async fn a_status_read_more_than_150_slots_after_the_valid_read_is_not_reported_expired() {
    // A transaction that landed just after slot 500 may have left the
    // status cache by slot 651.
    let options = ConfirmOptions {
        timeout: Duration::from_secs(2),
        poll_interval: Duration::from_millis(20),
        ..SHORT_CONFIRM
    };
    let rpc = LandingRpc::without_status(&[(500, true), (651, false)], &[(610, false)], 651);
    let (landing, reads) = confirm_against("legacy_valid", rpc, options).await;
    assert_eq!(landing, Landing::TimedOut { seen_in_slot: None });
    assert!(count(&reads, "history") >= 2, "{reads:?}");
}

/// Reads a landing from an RPC that finds the blockhash valid at processed
/// in the bank at slot 500 once, then expired in the finalized bank at
/// `slots.0`, and answers the status reads from then on, the history reads
/// among them, from the bank at `slots.1`.
async fn confirm_with_valid_read_at_500(slots: (u64, u64)) -> Landing {
    let options = ConfirmOptions {
        timeout: Duration::from_secs(1),
        poll_interval: Duration::from_millis(20),
        ..SHORT_CONFIRM
    };
    let rpc = LandingRpc::without_status(
        &[(500, true), (slots.1, false)],
        &[(slots.0, false)],
        slots.1,
    );
    let (landing, reads) = confirm_against("legacy_valid", rpc, options).await;
    assert!(count(&reads, "finalized") >= 2, "{reads:?}");
    landing
}

#[tokio::test]
async fn an_expired_read_from_a_bank_older_than_the_valid_read_is_not_reported_expired() {
    // A finalized bank behind the one that found the blockhash valid may not
    // know it yet.
    let landing = confirm_with_valid_read_at_500((499, 500)).await;
    assert_eq!(landing, Landing::TimedOut { seen_in_slot: None });
}

#[tokio::test]
async fn a_status_read_from_a_bank_older_than_the_expired_read_is_not_reported_expired() {
    // A landing in slot 600 is not in the bank at slot 599.
    let landing = confirm_with_valid_read_at_500((600, 599)).await;
    assert_eq!(landing, Landing::TimedOut { seen_in_slot: None });
}

#[tokio::test]
async fn a_status_read_from_a_bank_older_than_the_valid_read_is_not_reported_expired() {
    // A landing in slot 500 is not in the bank at slot 499.
    let landing = confirm_with_valid_read_at_500((500, 499)).await;
    assert_eq!(landing, Landing::TimedOut { seen_in_slot: None });
}

#[tokio::test]
async fn a_transaction_seen_once_is_never_reported_expired() {
    // Seen at processed in slot 501, on a branch the RPC node later left.
    let rpc = LandingRpc {
        statuses: vec![
            (500, Value::Null),
            (
                501,
                json!({"slot": 501, "confirmations": 0, "err": null, "confirmationStatus": "processed"}),
            ),
            (502, Value::Null),
        ],
        ..LandingRpc::without_status(&[(500, true), (502, false)], &[(502, false)], 502)
    };
    let (landing, reads) = confirm_against("legacy_valid", rpc, SEVERAL_READS).await;
    assert_eq!(
        landing,
        Landing::TimedOut {
            seen_in_slot: Some(501)
        }
    );
    // Status reads went on after the one that saw it.
    assert!(count(&reads, "status") >= 3, "{reads:?}");
}

#[tokio::test]
async fn a_blockhash_expired_only_at_processed_is_not_reported_expired() {
    // The processed bank may sit on a branch that the cluster abandons; the
    // finalized bank at slot 610 still finds the blockhash valid.
    let rpc = LandingRpc::without_status(&[(500, true), (640, false)], &[(610, true)], 650);
    let (landing, reads) = confirm_against("legacy_valid", rpc, SEVERAL_READS).await;
    assert_eq!(landing, Landing::TimedOut { seen_in_slot: None });
    assert!(count(&reads, "finalized") > 0, "{reads:?}");
    assert_eq!(count(&reads, "history"), 0, "{reads:?}");
}

#[tokio::test]
async fn a_landing_found_only_in_transaction_history_is_reported_landed() {
    // The status reads without history miss a transaction rooted in slot 600;
    // the history read finds it.
    let rpc = LandingRpc {
        history: vec![(
            650,
            json!({"slot": 600, "confirmations": null, "err": null, "confirmationStatus": "finalized"}),
        )],
        ..LandingRpc::without_status(&[(500, true), (640, false)], &[(610, false)], 650)
    };
    let options = ConfirmOptions {
        timeout: Duration::from_secs(10),
        ..SEVERAL_READS
    };
    let (landing, _) = confirm_against("legacy_valid", rpc, options).await;
    assert_eq!(
        landing,
        Landing::Landed {
            slot: 600,
            commitment: SwqosCommitment::Finalized
        }
    );
}
