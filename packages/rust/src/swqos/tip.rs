use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};

use crate::generated::swqos::{TIP_RECIPIENTS, TipRecipient};

/// Picks one tip recipient for a transaction.
///
/// Each call hashes with a freshly seeded [`RandomState`], so consecutive
/// calls spread across [`TIP_RECIPIENTS`](crate::swqos::TIP_RECIPIENTS). The
/// only goal is to spread writes over the accounts, so no cryptographic
/// randomness is needed, and `std` alone keeps the signature free of arguments
/// and the crate free of new dependencies. To choose one yourself, index
/// `TIP_RECIPIENTS` directly.
///
/// ```
/// use erpc_sdk::swqos::{MIN_TIP_LAMPORTS, TIP_RECIPIENTS, tip_recipient};
///
/// let to = tip_recipient();
/// assert!(TIP_RECIPIENTS.contains(&to));
/// assert!(MIN_TIP_LAMPORTS > 0);
/// ```
#[must_use]
pub fn tip_recipient() -> TipRecipient {
    let draw = RandomState::new().build_hasher().finish();
    let length = u64::try_from(TIP_RECIPIENTS.len()).unwrap_or(1);
    let index = usize::try_from(draw % length).unwrap_or(0);
    TIP_RECIPIENTS[index]
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::{TIP_RECIPIENTS, tip_recipient};
    use crate::shared::encoding::{decode_base58, encode_base58};

    #[test]
    fn every_recipient_is_a_distinct_canonical_32_byte_address() {
        let mut seen = HashSet::new();
        for recipient in TIP_RECIPIENTS {
            let decoded = decode_base58(recipient.as_str(), 32)
                .unwrap_or_else(|()| panic!("{recipient} is not 32 bytes of base58"));
            assert_eq!(
                encode_base58(&decoded),
                recipient.as_str(),
                "{recipient} is not canonical"
            );
            assert_eq!(
                decoded,
                recipient.to_bytes(),
                "{recipient} bytes differ from its address"
            );
            assert!(
                seen.insert(recipient.as_str()),
                "{recipient} is listed twice"
            );
        }
    }

    #[test]
    fn tip_recipient_returns_listed_accounts_and_spreads_across_them() {
        let mut seen = HashSet::new();
        for _ in 0..1_000 {
            let picked = tip_recipient();
            assert!(
                TIP_RECIPIENTS.contains(&picked),
                "{picked} is not in the list"
            );
            seen.insert(picked.as_str());
        }
        assert!(seen.len() >= 2, "1,000 picks all landed on one account");
    }
}
