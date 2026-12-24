//! A strict JSON reader that keeps the source range of every value and rejects duplicate keys.

use std::collections::HashMap;

use serde_json::{Map, Value};

use super::errors::{BridgeErrorCode, BridgeResult, bridge_error};

const MAX_JSON_DEPTH: usize = 32;

#[derive(Clone, Debug)]
pub(crate) struct JsonNode {
    pub(crate) value: Value,
    pub(crate) start: usize,
    pub(crate) end: usize,
    pub(crate) object_entries: Option<HashMap<String, JsonNode>>,
    pub(crate) array_items: Option<Vec<JsonNode>>,
    pub(crate) raw_number: Option<String>,
}

pub(crate) struct ProviderResponse {
    pub(crate) text: String,
    pub(crate) root: JsonNode,
}

pub(crate) struct StrictJsonParser<'a> {
    source: &'a str,
    index: usize,
}

impl<'a> StrictJsonParser<'a> {
    pub(crate) fn new(source: &'a str) -> Self {
        Self { source, index: 0 }
    }

    pub(crate) fn parse(mut self) -> BridgeResult<JsonNode> {
        self.skip_whitespace();
        let value = self.value(0)?;
        self.skip_whitespace();
        if self.index != self.source.len() {
            return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse));
        }
        Ok(value)
    }

    fn value(&mut self, depth: usize) -> BridgeResult<JsonNode> {
        if depth > MAX_JSON_DEPTH {
            return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse));
        }
        let start = self.index;
        let Some(character) = self.source.as_bytes().get(self.index).copied() else {
            return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse));
        };
        match character {
            b'{' => self.object(start, depth),
            b'[' => self.array(start, depth),
            b'"' => {
                let value = self.string()?;
                Ok(JsonNode {
                    value: Value::String(value),
                    start,
                    end: self.index,
                    object_entries: None,
                    array_items: None,
                    raw_number: None,
                })
            }
            b't' if self.source[self.index..].starts_with("true") => {
                self.index += 4;
                Ok(self.scalar(start, Value::Bool(true)))
            }
            b'f' if self.source[self.index..].starts_with("false") => {
                self.index += 5;
                Ok(self.scalar(start, Value::Bool(false)))
            }
            b'n' if self.source[self.index..].starts_with("null") => {
                self.index += 4;
                Ok(self.scalar(start, Value::Null))
            }
            b'-' | b'0'..=b'9' => self.number(start),
            _ => Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse)),
        }
    }

    fn scalar(&self, start: usize, value: Value) -> JsonNode {
        JsonNode {
            value,
            start,
            end: self.index,
            object_entries: None,
            array_items: None,
            raw_number: None,
        }
    }

    fn object(&mut self, start: usize, depth: usize) -> BridgeResult<JsonNode> {
        self.index += 1;
        self.skip_whitespace();
        let mut entries = HashMap::new();
        let mut values = Map::new();
        if self.peek() == Some(b'}') {
            self.index += 1;
            return Ok(JsonNode {
                value: Value::Object(values),
                start,
                end: self.index,
                object_entries: Some(entries),
                array_items: None,
                raw_number: None,
            });
        }
        loop {
            if self.peek() != Some(b'"') {
                return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse));
            }
            let key = self.string()?;
            self.skip_whitespace();
            if self.peek() != Some(b':') {
                return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse));
            }
            self.index += 1;
            self.skip_whitespace();
            let child = self.value(depth + 1)?;
            values.insert(key.clone(), child.value.clone());
            if entries.insert(key, child).is_some() {
                return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse));
            }
            self.skip_whitespace();
            match self.peek() {
                Some(b'}') => {
                    self.index += 1;
                    break;
                }
                Some(b',') => {
                    self.index += 1;
                    self.skip_whitespace();
                }
                _ => return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse)),
            }
        }
        Ok(JsonNode {
            value: Value::Object(values),
            start,
            end: self.index,
            object_entries: Some(entries),
            array_items: None,
            raw_number: None,
        })
    }

    fn array(&mut self, start: usize, depth: usize) -> BridgeResult<JsonNode> {
        self.index += 1;
        self.skip_whitespace();
        let mut items = Vec::new();
        if self.peek() == Some(b']') {
            self.index += 1;
            return Ok(JsonNode {
                value: Value::Array(Vec::new()),
                start,
                end: self.index,
                object_entries: None,
                array_items: Some(items),
                raw_number: None,
            });
        }
        loop {
            items.push(self.value(depth + 1)?);
            self.skip_whitespace();
            match self.peek() {
                Some(b']') => {
                    self.index += 1;
                    break;
                }
                Some(b',') => {
                    self.index += 1;
                    self.skip_whitespace();
                }
                _ => return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse)),
            }
        }
        let values = items.iter().map(|item| item.value.clone()).collect();
        Ok(JsonNode {
            value: Value::Array(values),
            start,
            end: self.index,
            object_entries: None,
            array_items: Some(items),
            raw_number: None,
        })
    }

    fn string(&mut self) -> BridgeResult<String> {
        let start = self.index;
        self.index += 1;
        while self.index < self.source.len() {
            let character = self.source.as_bytes()[self.index];
            match character {
                b'"' => {
                    self.index += 1;
                    let raw = &self.source[start..self.index];
                    return serde_json::from_str(raw)
                        .map_err(|_| bridge_error(BridgeErrorCode::ProviderInvalidResponse));
                }
                b'\\' => {
                    self.index += 1;
                    let Some(escape) = self.source.as_bytes().get(self.index).copied() else {
                        return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse));
                    };
                    if escape == b'u' {
                        if self.index + 4 >= self.source.len()
                            || !self.source.as_bytes()[self.index + 1..self.index + 5]
                                .iter()
                                .all(u8::is_ascii_hexdigit)
                        {
                            return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse));
                        }
                        self.index += 5;
                    } else if b"\"\\/bfnrt".contains(&escape) {
                        self.index += 1;
                    } else {
                        return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse));
                    }
                }
                0..=0x1f => {
                    return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse));
                }
                _ => self.index += 1,
            }
        }
        Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse))
    }

    fn number(&mut self, start: usize) -> BridgeResult<JsonNode> {
        if self.peek() == Some(b'-') {
            self.index += 1;
        }
        match self.peek() {
            Some(b'0') => self.index += 1,
            Some(b'1'..=b'9') => {
                self.index += 1;
                while self.peek().is_some_and(|value| value.is_ascii_digit()) {
                    self.index += 1;
                }
            }
            _ => return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse)),
        }
        if self.peek() == Some(b'.') {
            self.index += 1;
            let fraction_start = self.index;
            while self.peek().is_some_and(|value| value.is_ascii_digit()) {
                self.index += 1;
            }
            if self.index == fraction_start {
                return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse));
            }
        }
        if self
            .peek()
            .is_some_and(|value| value == b'e' || value == b'E')
        {
            self.index += 1;
            if self
                .peek()
                .is_some_and(|value| value == b'+' || value == b'-')
            {
                self.index += 1;
            }
            let exponent_start = self.index;
            while self.peek().is_some_and(|value| value.is_ascii_digit()) {
                self.index += 1;
            }
            if self.index == exponent_start {
                return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse));
            }
        }
        let raw = self.source[start..self.index].to_owned();
        let value = serde_json::from_str::<Value>(&raw)
            .map_err(|_| bridge_error(BridgeErrorCode::ProviderInvalidResponse))?;
        // Also refuses a number that is too large, such as 1e400.
        if value.as_f64().is_none() {
            return Err(bridge_error(BridgeErrorCode::ProviderInvalidResponse));
        }
        Ok(JsonNode {
            value,
            start,
            end: self.index,
            object_entries: None,
            array_items: None,
            raw_number: Some(raw),
        })
    }

    fn peek(&self) -> Option<u8> {
        self.source.as_bytes().get(self.index).copied()
    }

    fn skip_whitespace(&mut self) {
        while self
            .peek()
            .is_some_and(|value| matches!(value, b' ' | b'\n' | b'\r' | b'\t'))
        {
            self.index += 1;
        }
    }
}

pub(crate) fn object_entry<'a>(node: &'a JsonNode, key: &str) -> Option<&'a JsonNode> {
    node.object_entries.as_ref()?.get(key)
}

pub(crate) fn object_value<'a>(node: &'a JsonNode, key: &str) -> Option<&'a Value> {
    Some(&object_entry(node, key)?.value)
}

pub(crate) fn required_node<'a>(node: &'a JsonNode, key: &str) -> BridgeResult<&'a JsonNode> {
    object_entry(node, key).ok_or_else(|| bridge_error(BridgeErrorCode::ProviderInvalidResponse))
}

pub(crate) fn parse_provider_response(text: String) -> BridgeResult<ProviderResponse> {
    let root = StrictJsonParser::new(&text).parse()?;
    Ok(ProviderResponse { text, root })
}
