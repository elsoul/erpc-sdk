//! The route of a quote, the raw quote behind it, and exact decimal amounts.

use serde_json::Value;

use super::{
    address::{local_uint64, local_value_string},
    encoding::local_error,
    order::validate_raw_router_fields,
    types::UINT64_MAX,
};
use crate::bridge::{
    BridgeErrorCode, BridgeResult, DirectionFacts, MayanSwiftV2BridgeClient, MayanSwiftV2Quote,
    MayanSwiftV2QuoteRequest, parse_provider_response, required_node,
    validate_normalized_quote_shape,
};

pub(super) fn local_route(quote: &MayanSwiftV2Quote) -> BridgeResult<DirectionFacts> {
    validate_normalized_quote_shape(quote)
        .map(|(_, facts)| facts)
        .map_err(|_| local_error(BridgeErrorCode::LocalPlanInvalid))
}

/// Re-run the hosted quote parser against the exact raw bytes before local
/// construction.  Local DTO fields are caller supplied, so accepting a
/// normalized field without proving that it still corresponds to the raw
/// provider object would permit a quote-binding substitution.
pub(super) fn trim_local_raw_trailing_json_whitespace(value: &str) -> &str {
    let mut end = value.len();
    while end > 0 && matches!(value.as_bytes()[end - 1], b' ' | b'\t' | b'\r' | b'\n') {
        end -= 1;
    }
    &value[..end]
}

pub(super) fn validate_local_raw_quote(
    client: &MayanSwiftV2BridgeClient,
    quote: &MayanSwiftV2Quote,
    facts: &DirectionFacts,
) -> BridgeResult<()> {
    let request = MayanSwiftV2QuoteRequest {
        source_chain_id: quote.source_chain_id.clone(),
        destination_chain_id: quote.destination_chain_id.clone(),
        source_token_deployment_id: quote.source_token_deployment_id.clone(),
        destination_token_deployment_id: quote.destination_token_deployment_id.clone(),
        amount_in: quote.amount_in.clone(),
        slippage_bps: quote.slippage_bps,
    };
    let mut hosted_quote = quote.clone();
    trim_local_raw_trailing_json_whitespace(&quote.raw_signed_quote_json)
        .clone_into(&mut hosted_quote.raw_signed_quote_json);
    crate::bridge::validate_raw_quote_for_build(&hosted_quote, &request, facts, client).map_or_else(
        |error| {
            if error.code() == BridgeErrorCode::QuoteExpired {
                Err(error)
            } else {
                Err(local_error(BridgeErrorCode::LocalPlanInvalid))
            }
        },
        |_| {
            let response = parse_provider_response(quote.raw_signed_quote_json.clone())
                .map_err(|_| local_error(BridgeErrorCode::LocalPlanInvalid))?;
            validate_raw_router_fields(&response, quote, facts)?;
            local_raw_decimal_matches_base(
                &response,
                "expectedAmountOut",
                &quote.expected_amount_out,
            )?;
            local_raw_decimal_matches_base(&response, "minAmountOut", &quote.minimum_amount_out)?;
            local_raw_decimal_matches_base(&response, "minReceived", &quote.minimum_received)?;
            Ok(())
        },
    )
}

pub(super) fn local_raw_string(root: &Value, key: &str, allow_empty: bool) -> BridgeResult<String> {
    local_value_string(
        root.as_object().and_then(|object| object.get(key)),
        BridgeErrorCode::LocalPlanInvalid,
        allow_empty,
    )
}

pub(super) fn local_raw_u64(root: &Value, key: &str, positive: bool) -> BridgeResult<u64> {
    let value = local_raw_string(root, key, false)?;
    local_uint64(&value, positive, BridgeErrorCode::LocalPlanInvalid)
}

pub(super) fn local_parse_integer_number(
    value: Option<&Value>,
    code: BridgeErrorCode,
) -> BridgeResult<Option<u64>> {
    let Some(value) = value else {
        return Ok(None);
    };
    let parsed = match value {
        Value::Number(value) => value.as_u64().or_else(|| {
            value
                .as_f64()
                .filter(|value| value.is_finite() && *value >= 0.0 && value.fract() == 0.0)
                .map(|value| value as u64)
        }),
        Value::String(value) => Some(local_uint64(value, false, code)?),
        _ => None,
    };
    let Some(parsed) = parsed else {
        return Err(local_error(code));
    };
    Ok(Some(parsed))
}

fn parse_plain_decimal(value: &str, code: BridgeErrorCode) -> BridgeResult<u64> {
    if value.is_empty() {
        return Err(local_error(code));
    }
    let (integer_part, fractional_part) = value.split_once('.').unwrap_or((value, ""));
    if integer_part.is_empty()
        || !integer_part.bytes().all(|byte| byte.is_ascii_digit())
        || (integer_part.len() > 1 && integer_part.as_bytes()[0] == b'0')
        || (!fractional_part.is_empty()
            && !fractional_part.bytes().all(|byte| byte.is_ascii_digit()))
        || (value.contains('.') && fractional_part.is_empty())
    {
        return Err(local_error(code));
    }
    let integer = integer_part
        .parse::<u128>()
        .map_err(|_| local_error(code))?;
    let kept = &fractional_part[..fractional_part.len().min(6)];
    let mut fraction = kept.to_owned();
    while fraction.len() < 6 {
        fraction.push('0');
    }
    let fraction = if fraction.is_empty() {
        0_u128
    } else {
        fraction.parse::<u128>().map_err(|_| local_error(code))?
    };
    let units = integer
        .checked_mul(1_000_000)
        .and_then(|value| value.checked_add(fraction))
        .ok_or_else(|| local_error(code))?;
    if units == 0 || units > UINT64_MAX {
        return Err(local_error(code));
    }
    u64::try_from(units).map_err(|_| local_error(code))
}

fn binary64_rounded_decimal_units(value: &str, code: BridgeErrorCode) -> BridgeResult<u64> {
    let parsed = value.parse::<f64>().map_err(|_| local_error(code))?;
    if !parsed.is_finite() || parsed <= 0.0 {
        return Err(local_error(code));
    }
    let bits = parsed.to_bits();
    let exponent = ((bits >> 52) & 0x7ff) as i32;
    let fraction = bits & ((1_u64 << 52) - 1);
    let mantissa = if exponent == 0 {
        u128::from(fraction)
    } else {
        u128::from((1_u64 << 52) | fraction)
    };
    let binary_exponent = if exponent == 0 {
        -1074
    } else {
        exponent - 1023 - 52
    };
    let mut numerator = mantissa
        .checked_mul(10_000_000)
        .ok_or_else(|| local_error(code))?;
    let mut denominator = 1_u128;
    if binary_exponent >= 0 {
        numerator = numerator
            .checked_shl(u32::try_from(binary_exponent).map_err(|_| local_error(code))?)
            .ok_or_else(|| local_error(code))?;
    } else {
        denominator = denominator
            .checked_shl(u32::try_from(-binary_exponent).map_err(|_| local_error(code))?)
            .ok_or_else(|| local_error(code))?;
    }
    let mut rounded = numerator / denominator;
    if numerator % denominator * 2 >= denominator {
        rounded = rounded.checked_add(1).ok_or_else(|| local_error(code))?;
    }
    let result = rounded / 10;
    if result == 0 || result > UINT64_MAX {
        return Err(local_error(code));
    }
    u64::try_from(result).map_err(|_| local_error(code))
}

pub(super) fn local_intermediate_amount(
    lexeme: &str,
    direct_usdc: bool,
    amount_in: &str,
) -> BridgeResult<String> {
    let exact = parse_plain_decimal(lexeme, BridgeErrorCode::LocalPlanInvalid)?;
    if direct_usdc {
        let amount = local_uint64(amount_in, true, BridgeErrorCode::LocalPlanInvalid)?;
        if exact != amount {
            return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
        }
    } else if binary64_rounded_decimal_units(lexeme, BridgeErrorCode::LocalPlanInvalid)? != exact {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    Ok(exact.to_string())
}

pub(super) fn local_destination_minimum_compatibility(value: &str) -> BridgeResult<()> {
    let units = local_uint64(value, true, BridgeErrorCode::LocalPlanInvalid)?;
    let whole = units / 1_000_000;
    let fraction = format!("{:06}", units % 1_000_000);
    let decimal = format!("{whole}.{fraction}");
    if binary64_rounded_decimal_units(&decimal, BridgeErrorCode::LocalPlanInvalid)? != units {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    Ok(())
}

fn local_raw_decimal_matches_base(
    response: &crate::bridge::ProviderResponse,
    key: &str,
    expected: &str,
) -> BridgeResult<()> {
    let node = required_node(&response.root, key)
        .map_err(|_| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    let lexeme = node
        .raw_number
        .as_deref()
        .ok_or_else(|| local_error(BridgeErrorCode::LocalPlanInvalid))?;
    let exact = parse_plain_decimal(lexeme, BridgeErrorCode::LocalPlanInvalid)?;
    let binary = binary64_rounded_decimal_units(lexeme, BridgeErrorCode::LocalPlanInvalid)?;
    let canonical = local_uint64(expected, true, BridgeErrorCode::LocalPlanInvalid)?;
    if exact != canonical || binary != canonical {
        return Err(local_error(BridgeErrorCode::LocalPlanInvalid));
    }
    Ok(())
}
