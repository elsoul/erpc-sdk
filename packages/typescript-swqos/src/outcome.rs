//! The shapes that cross the boundary besides [`Failure`](crate::Failure).

use napi_derive::napi;

/// `{ ok: true }`: an operation with nothing to report but success.
#[napi(object)]
pub struct Done {
    pub ok: bool,
}

/// What the pre-send check read from a transaction.
#[napi(object)]
pub struct CheckedDetails {
    pub format: String,
    pub size: u32,
    pub signature_count: u32,
    pub signature: String,
    pub recent_blockhash: String,
    pub uses_durable_nonce: bool,
}

impl From<&erpc_sdk::swqos::CheckedTransaction> for CheckedDetails {
    fn from(checked: &erpc_sdk::swqos::CheckedTransaction) -> Self {
        Self {
            format: checked.format().as_str().to_owned(),
            size: u32::try_from(checked.size()).unwrap_or(u32::MAX),
            signature_count: u32::try_from(checked.signature_count()).unwrap_or(u32::MAX),
            signature: checked.signature(),
            recent_blockhash: checked.recent_blockhash(),
            uses_durable_nonce: checked.uses_durable_nonce(),
        }
    }
}

/// `{ ok: true, transaction }` from `checkTransaction`.
#[napi(object)]
pub struct Checked {
    pub ok: bool,
    pub transaction: CheckedDetails,
}
