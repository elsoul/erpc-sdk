//! Parameters of the typed NEAR and TRON HTTP methods.

use serde::Serialize;
use serde_json::{Map, Value};

use crate::{ErpcError, Result, rpc::to_params};

/// The named parameters of one call.
#[derive(Serialize)]
pub(crate) struct ServiceParams(Map<String, Value>);

impl ServiceParams {
    pub(crate) fn new() -> Self {
        Self(Map::new())
    }

    /// Starts with a parameter the method always sends.
    pub(crate) fn with(name: &str, value: &str) -> Self {
        Self(Map::from_iter([(name.to_owned(), Value::from(value))]))
    }

    /// Takes a caller's whole parameter object.
    pub(crate) fn body(body: impl Serialize) -> Result<Self> {
        match to_params(body)? {
            Value::Object(body) => Ok(Self(body)),
            _ => Err(ErpcError::Config(
                "RPC parameters must be a JSON object".to_owned(),
            )),
        }
    }

    pub(crate) fn set(&mut self, name: &str, value: impl Serialize) -> Result<()> {
        self.0.insert(name.to_owned(), to_params(value)?);
        Ok(())
    }

    /// Leaves an omitted parameter out.
    pub(crate) fn set_optional(&mut self, name: &str, value: Option<impl Serialize>) -> Result<()> {
        value.map_or(Ok(()), |value| self.set(name, value))
    }

    /// Adds the one or two parameters a reference stands for.
    pub(crate) fn select(&mut self, reference: impl Serialize) -> Result<()> {
        self.0.extend(Self::body(reference)?.0);
        Ok(())
    }

    /// Adds a reference, or `name` as null when there is none.
    pub(crate) fn select_or_null(
        &mut self,
        reference: Option<impl Serialize>,
        name: &str,
    ) -> Result<()> {
        match reference {
            Some(reference) => self.select(reference),
            None => self.set(name, Value::Null),
        }
    }

    pub(crate) fn into_value(self) -> Value {
        Value::Object(self.0)
    }
}

pub(crate) fn strings(values: impl IntoIterator<Item = impl Into<String>>) -> Vec<String> {
    values.into_iter().map(Into::into).collect()
}
