//! The QUIC identity. The secret stays in Rust: JavaScript holds only the
//! handle and the public key.

use erpc_sdk::swqos::{ConfigError, SwqosError, SwqosIdentity};
use napi::{Either, bindgen_prelude::Buffer};
use napi_derive::napi;
use zeroize::Zeroizing;

use crate::Failure;

/// An identity held by Rust.
#[napi]
pub struct NativeIdentity {
    pub(crate) inner: SwqosIdentity,
}

#[napi]
impl NativeIdentity {
    /// The public key in base58.
    #[napi(getter)]
    #[must_use]
    pub fn public_key(&self) -> String {
        self.inner.public_key()
    }
}

/// `{ ok: true, identity }`.
#[napi(object, object_from_js = false)]
pub struct IdentityLoaded {
    pub ok: bool,
    pub identity: NativeIdentity,
}

type Loaded = Either<IdentityLoaded, Failure>;

fn loaded(result: Result<SwqosIdentity, ConfigError>) -> Loaded {
    match result {
        Ok(inner) => Either::A(IdentityLoaded {
            ok: true,
            identity: NativeIdentity { inner },
        }),
        Err(error) => Either::B(Failure::from(&SwqosError::from(error))),
    }
}

/// Reads the keypair JSON from the environment variable `name`.
#[napi(strict)]
#[must_use]
pub fn identity_from_env(name: String) -> Loaded {
    loaded(SwqosIdentity::from_env(&name))
}

/// Reads the keypair JSON file at `path`.
#[napi(strict)]
#[must_use]
pub fn identity_from_file(path: String) -> Loaded {
    loaded(SwqosIdentity::from_file(path))
}

/// Parses a Solana keypair JSON array.
#[napi(strict)]
#[must_use]
pub fn identity_from_json(json: String) -> Loaded {
    let json = Zeroizing::new(json);
    loaded(SwqosIdentity::from_json(&json))
}

/// The 64-byte keypair layout (seed, then public key).
#[napi]
#[must_use]
pub fn identity_from_keypair_bytes(bytes: Buffer) -> Loaded {
    loaded(SwqosIdentity::from_keypair_bytes(&bytes))
}

/// A 32-byte Ed25519 seed.
#[napi]
#[must_use]
pub fn identity_from_seed(seed: Buffer) -> Loaded {
    loaded(
        <[u8; 32]>::try_from(&seed[..])
            .map(Zeroizing::new)
            .map_or_else(
                |_| {
                    Err(ConfigError::IdentityFormat {
                        origin: "seed".to_owned(),
                        problem: format!("expected 32 bytes, found {}", seed.len()),
                    })
                },
                |seed| Ok(SwqosIdentity::from_seed(&seed)),
            ),
    )
}

/// The failure of a connect with no identity, in the Rust crate's words.
#[napi]
#[must_use]
pub fn missing_identity() -> Failure {
    Failure::from(&SwqosError::from(ConfigError::MissingIdentity))
}
