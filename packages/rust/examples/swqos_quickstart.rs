//! SWQoS Premium quick start.
//!
//! Connects with the identity in `ERPC_SWQOS_IDENTITY` (a Solana keypair JSON
//! array, the QUIC credential, never a transaction signer) and prints each
//! region's handshake time and server identity.
//!
//! ```text
//! cargo run --example swqos_quickstart --features swqos -- frankfurt amsterdam
//! cargo run --example swqos_quickstart --features swqos -- --nearest 2
//! cargo run --example swqos_quickstart --features swqos -- london --endpoint "$ERPC_SWQOS_ENDPOINT"
//! ```
//!
//! To send one transaction you already signed, pass it as base64 with
//! `--transaction <base64>` or `SWQOS_SIGNED_TRANSACTION`. The example sends
//! it once, waits until whoever answered the connection acknowledges the
//! bytes, and, when `ERPC_API_KEY` is set, reads whether it landed.
#![allow(missing_docs, clippy::doc_markdown)]

#[cfg(feature = "swqos")]
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    quickstart::run().await
}

#[cfg(not(feature = "swqos"))]
fn main() {
    eprintln!("run with --features swqos");
    std::process::exit(2);
}

#[cfg(feature = "swqos")]
mod quickstart {
    use erpc_sdk::{
        ErpcClient, ErpcClientConfig,
        swqos::{ConfirmOptions, Swqos, SwqosRegion},
    };

    pub async fn run() -> Result<(), Box<dyn std::error::Error>> {
        let mut regions = Vec::new();
        let mut nearest = None;
        let mut endpoint = None;
        let mut transaction = std::env::var("SWQOS_SIGNED_TRANSACTION").ok();
        let mut arguments = std::env::args().skip(1);
        while let Some(argument) = arguments.next() {
            match argument.as_str() {
                "--nearest" => {
                    nearest = Some(arguments.next().ok_or("--nearest needs a count")?.parse()?);
                }
                "--endpoint" => {
                    if endpoint.is_some() {
                        return Err("supply only one subscription endpoint".into());
                    }
                    endpoint = Some(arguments.next().ok_or("--endpoint needs HOST:PORT")?);
                }
                "--transaction" => {
                    transaction = Some(arguments.next().ok_or("--transaction needs base64")?);
                }
                name => regions.push(
                    SwqosRegion::ALL
                        .into_iter()
                        .find(|region| region.as_str() == name)
                        .ok_or_else(|| format!("unknown region {name}"))?,
                ),
            }
        }
        let mut builder = Swqos::builder().regions(regions.clone());
        if let Some(endpoint) = endpoint {
            let [region] = regions.as_slice() else {
                return Err("--endpoint needs exactly one subscribed region".into());
            };
            if nearest.is_some() {
                return Err("--endpoint and --nearest cannot be used together".into());
            }
            let address = tokio::net::lookup_host(endpoint)
                .await?
                .next()
                .ok_or("subscription endpoint has no address")?;
            builder = builder.endpoint(*region, address);
        }
        if regions.is_empty() || nearest.is_some() {
            builder = builder.nearest(nearest.unwrap_or(2));
        }
        let swqos = builder
            .identity_from_env("ERPC_SWQOS_IDENTITY")?
            .connect()
            .await?;

        println!("identity {}", swqos.identity());
        for connection in swqos.connections() {
            println!(
                "{:<10} {:<22} handshake {:>7.1} ms  server {}",
                connection.region.as_str(),
                connection.address,
                connection.handshake.as_secs_f64() * 1e3,
                connection.server_identity.as_deref().unwrap_or("-"),
            );
        }
        for warning in swqos.warnings() {
            println!("warning: {warning:?}");
        }

        if let Some(transaction) = transaction {
            let bytes =
                decode_base64(transaction.trim()).ok_or("the transaction is not valid base64")?;
            let sent = swqos.send(bytes).await?;
            println!(
                "sent {} to {} ({} bytes)",
                sent.signature(),
                sent.region().as_str(),
                sent.size()
            );
            sent.acknowledged().await?;
            println!("whoever answered the connection acknowledged every byte");
            if let Ok(api_key) = std::env::var("ERPC_API_KEY") {
                let erpc = ErpcClient::new(ErpcClientConfig::new(api_key))?;
                let landing = erpc
                    .solana
                    .swqos_confirm(&sent, ConfirmOptions::default())
                    .await?;
                println!("landing: {landing:?}");
                erpc.close().await;
            }
        }
        swqos.close().await;
        Ok(())
    }

    fn decode_base64(text: &str) -> Option<Vec<u8>> {
        let value = |byte: u8| match byte {
            b'A'..=b'Z' => Some(byte - b'A'),
            b'a'..=b'z' => Some(byte - b'a' + 26),
            b'0'..=b'9' => Some(byte - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        };
        let text = text.trim_end_matches('=');
        let mut out = Vec::with_capacity(text.len() * 3 / 4);
        let mut buffer = 0_u32;
        let mut bits = 0;
        for byte in text.bytes() {
            buffer = (buffer << 6) | u32::from(value(byte)?);
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                out.push(u8::try_from((buffer >> bits) & 0xff).ok()?);
            }
        }
        Some(out)
    }
}
