//! Errors, one type per stage: configuration, check, connect, send, confirm.
//!
//! Every variant names the next thing to do (`next_step`), and none of them
//! carries the identity's secret key, or the file path or variable name an
//! identity was read from.

mod check;
mod config;
mod confirm;
mod connect;
#[cfg(test)]
mod message_with_detail_tests;
mod send;

pub use check::CheckError;
pub use config::ConfigError;
pub use confirm::ConfirmError;
pub use connect::ConnectError;
pub use send::SendError;

/// The most characters of entry-supplied text an error carries.
const PEER_TEXT_MAX_CHARS: usize = 256;

/// Entry-supplied text as an error carries it: every character outside
/// printable ASCII (U+0020 to U+007E) escaped, cut to at most 256 characters
/// (then `...`).
pub(crate) fn peer_text(text: &str) -> String {
    let mut out = String::new();
    let mut count = 0;
    for character in text.chars() {
        let escape = !matches!(character, ' '..='~');
        let width = if escape {
            character.escape_default().count()
        } else {
            1
        };
        if count + width > PEER_TEXT_MAX_CHARS {
            out.push_str("...");
            break;
        }
        if escape {
            out.extend(character.escape_default());
        } else {
            out.push(character);
        }
        count += width;
    }
    out
}

/// Any SWQoS Premium error, by stage.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum SwqosError {
    /// The builder or identity configuration is invalid.
    #[error("{0}. {next}", next = .0.next_step())]
    Config(#[from] ConfigError),
    /// The transaction failed the pre-send check; nothing was sent.
    #[error("{0}. {next}", next = .0.next_step())]
    Check(#[from] CheckError),
    /// No connection could be established or kept.
    #[error("{0}. {next}{detail}", next = .0.next_step(), detail = entry_detail(.0))]
    Connect(#[from] ConnectError),
    /// The transaction could not be handed to QUIC, or the peer refused it.
    #[error("{0}. {next}", next = .0.next_step())]
    Send(#[from] SendError),
    /// The landing status could not be read.
    #[error("{0}. {next}", next = .0.next_step())]
    Confirm(#[from] ConfirmError),
}

/// What the entry said, as the last part of a connect error's message: the
/// text for [`ConnectError::NotAllowlisted`], and nothing for the others
/// (their messages already carry theirs).
pub(super) fn entry_detail(error: &ConnectError) -> String {
    match error {
        ConnectError::NotAllowlisted { reason, .. } => {
            format!(" Detail from the entry: {reason}")
        }
        _ => String::new(),
    }
}

/// A connect error's message with the entry's own text kept: for
/// [`ConnectError::NotAllowlisted`] the sentence, a full stop, then the
/// detail; for the others the message unchanged.
pub(super) fn message_with_detail(error: &ConnectError) -> String {
    let detail = entry_detail(error);
    if detail.is_empty() {
        error.to_string()
    } else {
        format!("{error}.{detail}")
    }
}

impl SwqosError {
    /// One sentence on what to do next.
    #[must_use]
    pub fn next_step(&self) -> &'static str {
        match self {
            Self::Config(error) => error.next_step(),
            Self::Check(error) => error.next_step(),
            Self::Connect(error) => error.next_step(),
            Self::Send(error) => error.next_step(),
            Self::Confirm(error) => error.next_step(),
        }
    }
}
