//! What an error says about a WebSocket connection that has ended.

use std::sync::Arc;

use tokio_tungstenite::tungstenite::protocol::CloseFrame;

use crate::{
    ErpcError,
    error::{CLOSE_CODE, redact_text_with_variants, redaction_variants},
};

/// The code and the reason with which the server has closed a connection, or `None`.
pub(super) type Why = Option<Arc<str>>;

/// Reads the last message of the server. The library gives a code that no server may send as
/// 1002.
pub(super) fn why(frame: &CloseFrame, secrets: &[String]) -> Arc<str> {
    let reason = redact_text_with_variants(&frame.reason, &redaction_variants(secrets));
    let words = reason
        .trim_start_matches(['\u{26a0}', '\u{fe0f}'])
        .split(|character: char| character.is_whitespace() || character.is_control())
        .filter(|word| !word.is_empty());
    let reason = words.collect::<Vec<_>>().join(" ");
    let separator = if reason.is_empty() { "" } else { ": " };
    format!("{}{separator}{reason}", frame.code).into()
}

pub(super) fn connection_closed(why: &Why) -> ErpcError {
    closed("connection", why)
}

pub(super) fn stream_closed(why: &Why) -> ErpcError {
    closed("notification stream", why)
}

fn closed(what: &str, why: &Why) -> ErpcError {
    ErpcError::Transport(match why {
        Some(why) => format!("ERPC WebSocket {what}{CLOSE_CODE}{why}"),
        None => format!("ERPC WebSocket {what} closed"),
    })
}
