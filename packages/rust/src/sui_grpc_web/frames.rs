//! Frames of a gRPC-Web body, and the status in its trailer.

use percent_encoding::percent_decode_str;
use reqwest::header::HeaderMap;

use crate::{ErpcError, Result, error::invalid_response};

const REQUEST_LIMIT: usize = 1_048_576;
pub(super) const TRAILER_LIMIT: usize = 8 * 1024;
pub(crate) const FRAME_HEADER_LEN: usize = 5;

pub(super) fn invalid_framing() -> ErpcError {
    invalid_response("Sui gRPC-Web response framing is invalid")
}

/// Splits a body into its data frame, if there is one, and its trailer.
pub(super) fn split_frames(body: &[u8]) -> Result<(Option<&[u8]>, &[u8])> {
    let (data, trailer) = if body.first() == Some(&0) {
        let end = frame_end(body)?;
        let data = body
            .get(FRAME_HEADER_LEN..end)
            .ok_or_else(invalid_framing)?;
        (Some(data), &body[end..])
    } else {
        (None, body)
    };
    if trailer.first() != Some(&0x80) {
        return Err(invalid_framing());
    }
    let end = frame_end(trailer)?;
    if end - FRAME_HEADER_LEN > TRAILER_LIMIT {
        return Err(invalid_response(
            "Sui gRPC-Web response trailer is too large",
        ));
    }
    if end != trailer.len() {
        return Err(invalid_framing());
    }
    Ok((data, &trailer[FRAME_HEADER_LEN..]))
}

/// Returns where the frame at the start of `bytes` says it ends.
fn frame_end(bytes: &[u8]) -> Result<usize> {
    let Some(&[_, a, b, c, d]) = bytes.first_chunk::<FRAME_HEADER_LEN>() else {
        return Err(invalid_framing());
    };
    usize::try_from(u32::from_be_bytes([a, b, c, d]))
        .ok()
        .and_then(|length| length.checked_add(FRAME_HEADER_LEN))
        .ok_or_else(invalid_framing)
}

pub(super) struct GrpcStatus {
    pub(super) code: String,
    pub(super) message: String,
}

impl GrpcStatus {
    pub(super) fn from_headers(headers: &HeaderMap) -> Option<Self> {
        let text = |name| {
            let values = headers.get_all(name).iter();
            let values = values.map(|value| String::from_utf8_lossy(value.as_bytes()));
            values.collect::<Vec<_>>().join(", ")
        };
        headers.contains_key("grpc-status").then(|| Self {
            code: text("grpc-status"),
            message: text("grpc-message"),
        })
    }
}

pub(super) fn read_trailer(trailer: &[u8]) -> Result<GrpcStatus> {
    let trailer = std::str::from_utf8(trailer)
        .map_err(|_| invalid_response("Sui gRPC-Web response trailer is invalid"))?;
    if !trailer.ends_with("\r\n") {
        return Err(invalid_response("Sui gRPC-Web response trailer is invalid"));
    }
    let mut status = None;
    let mut message = "";
    for line in trailer.split_terminator("\r\n") {
        let Some((name, value)) = line.split_once(':') else {
            return Err(invalid_response("Sui gRPC-Web response trailer is invalid"));
        };
        if !is_header_name(name)
            || value
                .chars()
                .any(|character| character.is_control() && character != '\t')
        {
            return Err(invalid_response("Sui gRPC-Web response trailer is invalid"));
        }
        let value = value.trim_matches([' ', '\t']);
        if name == "grpc-status" {
            if status.replace(value).is_some() {
                return Err(invalid_response("Sui gRPC-Web response status is invalid"));
            }
        } else if name == "grpc-message" {
            message = value;
        }
    }
    let code = status.ok_or_else(|| invalid_response("Sui gRPC-Web response status is missing"))?;
    Ok(GrpcStatus {
        code: code.to_owned(),
        message: message.to_owned(),
    })
}

/// Percent-decodes a `grpc-message`, or returns it as sent when it is malformed.
pub(super) fn decode_status_message(message: &str) -> String {
    let well_formed = message.split('%').skip(1).all(|part| {
        let hex = part.as_bytes().get(..2);
        hex.is_some_and(|hex| hex.iter().all(u8::is_ascii_hexdigit))
    });
    match percent_decode_str(message).decode_utf8() {
        Ok(decoded) if well_formed => decoded.into_owned(),
        _ => message.to_owned(),
    }
}

fn is_header_name(name: &str) -> bool {
    !name.is_empty()
        && name.bytes().all(|byte| {
            byte.is_ascii_lowercase()
                || byte.is_ascii_digit()
                || b"!#$%&'*+-.^_|~".contains(&byte)
                || byte == 96
        })
}

/// Frames one protobuf message as one uncompressed gRPC-Web request.
pub(crate) fn frame_request<M: prost::Message>(message: &M) -> Result<Vec<u8>> {
    let payload = message.encode_to_vec();
    let payload_len = u32::try_from(payload.len())
        .map_err(|_| ErpcError::Config("Sui gRPC-Web request is too large".to_owned()))?;
    let frame_len = payload
        .len()
        .checked_add(FRAME_HEADER_LEN)
        .ok_or_else(|| ErpcError::Config("Sui gRPC-Web request is too large".to_owned()))?;
    if frame_len > REQUEST_LIMIT {
        return Err(ErpcError::Config(
            "Sui gRPC-Web request is too large".to_owned(),
        ));
    }
    let mut frame = Vec::with_capacity(frame_len);
    frame.push(0);
    frame.extend_from_slice(&payload_len.to_be_bytes());
    frame.extend_from_slice(&payload);
    Ok(frame)
}
