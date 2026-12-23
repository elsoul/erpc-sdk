//! The QUIC authentication identity (an Ed25519 key registered for SWQoS Premium).

use std::{fmt, path::Path};

use curve25519_dalek::edwards::EdwardsPoint;
use sha2::{Digest, Sha512};
use zeroize::Zeroizing;

use super::error::ConfigError;

/// The Ed25519 key that authenticates QUIC connections to SWQoS Premium.
///
/// This is a connection credential only: it is never used to sign
/// transactions. The secret half is wiped from memory when the value is
/// dropped. `Debug` and `Display` print only the public key, and the errors
/// the constructors return never carry the key, the file path, or the
/// variable name.
#[derive(Clone)]
pub struct SwqosIdentity {
    seed: Zeroizing<[u8; 32]>,
    public_key: [u8; 32],
}

impl SwqosIdentity {
    /// Builds the identity from a 32-byte Ed25519 seed.
    #[must_use]
    pub fn from_seed(seed: &[u8; 32]) -> Self {
        let seed = Zeroizing::new(*seed);
        let public_key = public_key_from_seed(&seed);
        Self { seed, public_key }
    }

    /// Builds the identity from the 64-byte Solana keypair layout (seed
    /// followed by public key). The public half must match the seed.
    pub fn from_keypair_bytes(bytes: &[u8]) -> Result<Self, ConfigError> {
        if bytes.len() != 64 {
            return Err(ConfigError::IdentityFormat {
                origin: "keypair bytes".to_owned(),
                problem: format!("expected 64 bytes, found {}", bytes.len()),
            });
        }
        let mut seed = Zeroizing::new([0_u8; 32]);
        seed.copy_from_slice(&bytes[..32]);
        let identity = Self::from_seed(&seed);
        if identity.public_key[..] != bytes[32..] {
            return Err(ConfigError::IdentityMismatch {
                origin: "keypair bytes".to_owned(),
            });
        }
        Ok(identity)
    }

    /// Parses a Solana keypair JSON array of 64 numbers (the
    /// `solana-keygen` file format).
    pub fn from_json(json: &str) -> Result<Self, ConfigError> {
        Self::parse_json(json, "keypair JSON")
    }

    /// Reads a Solana keypair JSON array from the environment variable `name`.
    ///
    /// Errors never repeat `name`, so a key passed in its place is not shown.
    pub fn from_env(name: &str) -> Result<Self, ConfigError> {
        const ORIGIN: &str = "the environment variable passed to from_env";
        let value = Zeroizing::new(std::env::var(name).map_err(|error| match error {
            std::env::VarError::NotPresent => ConfigError::IdentityEnvMissing,
            std::env::VarError::NotUnicode(_) => ConfigError::IdentityFormat {
                origin: ORIGIN.to_owned(),
                problem: "the value is not valid UTF-8".to_owned(),
            },
        })?);
        Self::parse_json(&value, ORIGIN)
    }

    /// Reads a Solana keypair JSON file.
    ///
    /// Errors never repeat the path, so a key passed in its place is not shown.
    pub fn from_file(path: impl AsRef<Path>) -> Result<Self, ConfigError> {
        const ORIGIN: &str = "the file passed to from_file";
        let contents = Zeroizing::new(
            std::fs::read_to_string(path)
                .map_err(|error| ConfigError::IdentityFile { kind: error.kind() })?,
        );
        Self::parse_json(&contents, ORIGIN)
    }

    /// The public key in base58.
    #[must_use]
    pub fn public_key(&self) -> String {
        crate::shared::encoding::encode_base58(&self.public_key)
    }

    /// The raw 32-byte public key.
    #[must_use]
    pub const fn public_key_bytes(&self) -> &[u8; 32] {
        &self.public_key
    }

    pub(crate) fn seed(&self) -> &[u8; 32] {
        &self.seed
    }

    fn parse_json(json: &str, origin: &str) -> Result<Self, ConfigError> {
        let format_error = |problem: &str| ConfigError::IdentityFormat {
            origin: origin.to_owned(),
            problem: problem.to_owned(),
        };
        let inner = json
            .trim()
            .strip_prefix('[')
            .and_then(|rest| rest.strip_suffix(']'))
            .ok_or_else(|| format_error("expected a JSON array of 64 numbers"))?;
        let mut bytes = Zeroizing::new([0_u8; 64]);
        let mut count = 0_usize;
        for part in inner.split(',') {
            let part = part.trim();
            if part.is_empty() && count == 0 && inner.trim().is_empty() {
                break;
            }
            if count >= 64 {
                return Err(format_error("expected 64 numbers, found more"));
            }
            bytes[count] = part
                .parse::<u8>()
                .map_err(|_| format_error("every element must be a number from 0 to 255"))?;
            count += 1;
        }
        if count != 64 {
            return Err(format_error(&format!("expected 64 numbers, found {count}")));
        }
        Self::from_keypair_bytes(&bytes[..]).map_err(|error| match error {
            ConfigError::IdentityMismatch { .. } => ConfigError::IdentityMismatch {
                origin: origin.to_owned(),
            },
            other => other,
        })
    }
}

impl fmt::Debug for SwqosIdentity {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("SwqosIdentity")
            .field("public_key", &self.public_key())
            .finish_non_exhaustive()
    }
}

impl fmt::Display for SwqosIdentity {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.public_key())
    }
}

fn public_key_from_seed(seed: &[u8; 32]) -> [u8; 32] {
    let mut hash = Zeroizing::new([0_u8; 64]);
    Sha512::new().chain_update(seed).finalize_into(
        sha2::digest::generic_array::GenericArray::from_mut_slice(&mut hash[..]),
    );
    let mut scalar = Zeroizing::new([0_u8; 32]);
    scalar.copy_from_slice(&hash[..32]);
    EdwardsPoint::mul_base_clamped(*scalar)
        .compress()
        .to_bytes()
}
