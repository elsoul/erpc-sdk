//! Measures a Sui message before it is encoded or decoded.
//!
//! An empty message takes two bytes on the wire and a whole struct in memory,
//! so a limit on the bytes of a response does not limit what decoding it
//! allocates.

use prost::{
    DecodeError,
    encoding::{DecodeContext, WireType, decode_key, decode_varint, skip_field},
};

const MAX_DEPTH: usize = 100;
/// The structs one decoded message may fill.
const MAX_SIZE: usize = 256 * 1024 * 1024;

/// The number of a field that holds a message, and the layout of that message.
type Nested = (u32, fn() -> &'static Layout);

/// The size of a message in memory, and its fields that hold messages.
pub(crate) struct Layout {
    pub(crate) size: usize,
    pub(crate) messages: &'static [Nested],
}

pub(crate) trait Measured {
    fn layout() -> &'static Layout;
}

/// Implements [`Measured`] for `Type { field-number Message, ... }` rows.
macro_rules! measured {
    ($($name:ident { $($number:literal $message:ident),* })*) => {
        $(
            impl $crate::sui_measure::Measured for $name {
                fn layout() -> &'static $crate::sui_measure::Layout {
                    static LAYOUT: $crate::sui_measure::Layout = $crate::sui_measure::Layout {
                        size: size_of::<$name>(),
                        messages: &[
                            $(($number, <$message as $crate::sui_measure::Measured>::layout)),*
                        ],
                    };
                    &LAYOUT
                }
            }
        )*
    };
}

pub(crate) use measured;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Refusal {
    Malformed,
    TooDeep,
    TooLarge,
}

impl From<DecodeError> for Refusal {
    fn from(_: DecodeError) -> Self {
        Self::Malformed
    }
}

/// Reads the structure of an encoded `T` without building it.
pub(crate) fn measure<T: Measured>(message: &[u8]) -> Result<(), Refusal> {
    visit(message, T::layout(), 0, &mut 0)
}

fn visit(
    mut message: &[u8],
    layout: &Layout,
    depth: usize,
    size: &mut usize,
) -> Result<(), Refusal> {
    if depth > MAX_DEPTH {
        return Err(Refusal::TooDeep);
    }
    *size += layout.size;
    if *size > MAX_SIZE {
        return Err(Refusal::TooLarge);
    }
    while !message.is_empty() {
        let (number, wire_type) = decode_key(&mut message)?;
        let nested = layout.messages.iter().find(|(field, _)| *field == number);
        match nested {
            Some((_, nested)) if wire_type == WireType::LengthDelimited => {
                let length = usize::try_from(decode_varint(&mut message)?);
                let (value, rest) = length
                    .ok()
                    .and_then(|length| message.split_at_checked(length))
                    .ok_or(Refusal::Malformed)?;
                visit(value, nested(), depth + 1, size)?;
                message = rest;
            }
            _ => skip_field(wire_type, number, &mut message, DecodeContext::default())?,
        }
    }
    Ok(())
}
