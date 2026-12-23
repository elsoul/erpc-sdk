//! What applies when a program leaves an option out. The record of the public
//! API does not show these values.

use erpc_sdk::MayanSwiftV2BridgeConfig;

#[test]
fn a_bridge_request_takes_30_seconds_and_a_quote_stays_valid_for_60() {
    let config = format!("{:?}", MayanSwiftV2BridgeConfig::new());
    assert!(config.contains(" timeout: 30s,"), "{config}");
    assert!(
        config.contains(" minimum_quote_validity_seconds: 60,"),
        "{config}"
    );
}

#[cfg(feature = "swqos")]
#[path = "support/swqos_entry.rs"]
#[allow(dead_code)]
mod swqos_entry;

#[cfg(feature = "swqos")]
mod swqos {
    use std::{
        net::{SocketAddr, UdpSocket},
        time::Duration,
    };

    use super::swqos_entry::{EntryOptions, FakeEntry, random_identity};
    use erpc_sdk::swqos::{
        ConfirmOptions, ConnectError, SendError, Swqos, SwqosCommitment, SwqosError, SwqosRegion,
    };

    async fn connect(address: SocketAddr) -> Result<Swqos, SwqosError> {
        Swqos::builder()
            .identity(random_identity())
            .regions([SwqosRegion::Frankfurt])
            .endpoint(SwqosRegion::Frankfurt, address)
            .connect()
            .await
    }

    #[test]
    fn a_landing_is_read_every_400_milliseconds_for_90_seconds() {
        assert_eq!(
            ConfirmOptions::default(),
            ConfirmOptions {
                commitment: SwqosCommitment::Confirmed,
                timeout: Duration::from_secs(90),
                poll_interval: Duration::from_millis(400),
                initial_timeout: Duration::from_secs(5),
            }
        );
    }

    #[tokio::test]
    async fn a_connect_takes_at_most_5_seconds() {
        let silent = UdpSocket::bind("127.0.0.1:0").unwrap();
        let error = connect(silent.local_addr().unwrap()).await.unwrap_err();
        assert!(
            matches!(&error, SwqosError::Connect(ConnectError::Timeout { after, .. })
                if *after == Duration::from_secs(5)),
            "{error:?}"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_send_takes_at_most_2_seconds() {
        let entry = FakeEntry::start(EntryOptions {
            max_uni_streams: 0,
            ..EntryOptions::default()
        });
        let swqos = connect(entry.address()).await.unwrap();
        let vectors: serde_json::Value =
            serde_json::from_str(include_str!("../../../registry/swqos-check-vectors.json"))
                .unwrap();
        let transaction = vectors["vectors"][0]["hex"].as_str().unwrap();
        let bytes: Vec<u8> = (0..transaction.len())
            .step_by(2)
            .map(|index| u8::from_str_radix(&transaction[index..index + 2], 16).unwrap())
            .collect();
        let error = swqos.send(bytes).await.unwrap_err();
        assert!(
            matches!(&error, SwqosError::Send(SendError::Timeout { after, .. })
                if *after == Duration::from_secs(2)),
            "{error:?}"
        );
        swqos.close().await;
    }
}
