//! Measures a Sui message before it is encoded or decoded.
//!
//! An empty message takes two bytes on the wire and a whole struct in memory,
//! and the first value of a list or map makes room for more, so a limit on the
//! bytes of a response does not limit what decoding it allocates.

use prost::{
    DecodeError,
    encoding::{DecodeContext, WireType, decode_key, decode_varint, skip_field},
};

const MAX_DEPTH: usize = 100;
/// The memory the structs, lists and maps of one decoded message may take.
const MAX_SIZE: usize = 256 * 1024 * 1024;

/// How a field holds its values.
#[derive(Clone, Copy)]
pub(crate) enum Holder {
    One,
    List,
    Map,
}

impl Holder {
    /// The memory the first or a later value of `size` bytes adds at most.
    fn takes(self, size: usize, first: bool) -> usize {
        match (self, first) {
            (Self::One, _) => size,
            // A `Vec` starts with room for four values, a `BTreeMap` with a
            // node of 11 entries.
            (Self::List, true) => 4 * size,
            (Self::Map, true) => 11 * size + 16,
            // A `Vec` that doubles holds its old and its new room at once, and
            // a node that is split leaves both halves half empty.
            (Self::List | Self::Map, false) => 3 * size,
        }
    }
}

/// A field whose values take memory outside the scalars of its message.
pub(crate) struct Field {
    pub(crate) number: u32,
    pub(crate) holder: Holder,
    pub(crate) value: fn() -> &'static Layout,
}

/// The size of a value in memory, and its fields when it is a message.
pub(crate) struct Layout {
    pub(crate) size: usize,
    pub(crate) fields: Option<&'static [Field]>,
}

pub(crate) trait Measured {
    fn layout() -> &'static Layout;
}

/// Implements [`Measured`] for `Type { Holder field-number Value, ... }` rows.
macro_rules! measured {
    ($($name:ty { $($holder:ident $number:literal $value:ty),* })*) => {
        $(
            impl $crate::sui_measure::Measured for $name {
                fn layout() -> &'static $crate::sui_measure::Layout {
                    static LAYOUT: $crate::sui_measure::Layout = $crate::sui_measure::Layout {
                        size: size_of::<$name>(),
                        fields: Some(&[
                            $($crate::sui_measure::Field {
                                number: $number,
                                holder: $crate::sui_measure::Holder::$holder,
                                value: <$value as $crate::sui_measure::Measured>::layout,
                            }),*
                        ]),
                    };
                    &LAYOUT
                }
            }
        )*
    };
}

pub(crate) use measured;

/// Implements [`Measured`] for values that hold no message. The text and bytes
/// they own are not counted: the limit on a response already bounds those.
macro_rules! measured_scalars {
    ($($name:ty),*) => {
        $(
            impl Measured for $name {
                fn layout() -> &'static Layout {
                    static LAYOUT: Layout = Layout {
                        size: size_of::<$name>(),
                        fields: None,
                    };
                    &LAYOUT
                }
            }
        )*
    };
}

measured_scalars!(
    String,
    Vec<u8>,
    (String, String),
    (String, bool),
    (String, u64)
);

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
    let layout = T::layout();
    visit(message, layout.fields.unwrap_or_default(), 0, &mut {
        layout.size
    })
}

fn visit(
    mut message: &[u8],
    fields: &[Field],
    depth: usize,
    size: &mut usize,
) -> Result<(), Refusal> {
    if depth > MAX_DEPTH {
        return Err(Refusal::TooDeep);
    }
    // One bit for each field that already has a value.
    let mut present = 0_u64;
    while !message.is_empty() {
        let (number, wire_type) = decode_key(&mut message)?;
        let field = fields.iter().position(|field| field.number == number);
        match field {
            Some(index) if wire_type == WireType::LengthDelimited => {
                let length = usize::try_from(decode_varint(&mut message)?);
                let (value, rest) = length
                    .ok()
                    .and_then(|length| message.split_at_checked(length))
                    .ok_or(Refusal::Malformed)?;
                let layout = (fields[index].value)();
                let first = present & (1 << index) == 0;
                present |= 1 << index;
                *size += fields[index].holder.takes(layout.size, first);
                if *size > MAX_SIZE {
                    return Err(Refusal::TooLarge);
                }
                if let Some(nested) = layout.fields {
                    visit(value, nested, depth + 1, size)?;
                }
                message = rest;
            }
            _ => skip_field(wire_type, number, &mut message, DecodeContext::default())?,
        }
    }
    Ok(())
}
