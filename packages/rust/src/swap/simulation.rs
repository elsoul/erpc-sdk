//! Runs the prepared transaction with `eth_call` and checks what it returns.

use num_bigint::BigUint;
use serde_json::json;

use super::{
    abi::{
        abi_call, execution_rpc_request, parse_execution_amounts, parse_execution_block_header,
        parse_execution_uint_word, rpc_selector,
    },
    client::SwapClient,
    errors::{
        SwapExecutionError, SwapExecutionErrorCode, SwapExecutionResult, execution_domain_error,
        execution_invalid_simulation,
    },
    execution::encode_allowance,
    request::{chain_id, parse_execution_decimal},
    state::{assert_freshness, now_seconds},
    types::{ExactInputSwapSimulation, PreparedExecution},
};
use crate::{ErpcError, RequestOptions};

impl SwapClient {
    pub(super) async fn simulate_internal(
        &self,
        prepared: PreparedExecution,
        options: &RequestOptions,
    ) -> SwapExecutionResult<ExactInputSwapSimulation> {
        let preparation = prepared.preparation;
        let selected_chain_id = preparation.transaction.chain_id.clone();
        let transport = if selected_chain_id == chain_id("ethereum") {
            &self.ethereum
        } else if selected_chain_id == chain_id("avalancheC") {
            &self.avalanche
        } else {
            return execution_domain_error(SwapExecutionErrorCode::UnsupportedExecution);
        };
        let amount_in = parse_execution_decimal(&preparation.quote.amount_in)?;
        let Ok(quote_amount_out) = parse_execution_decimal(&preparation.quote.amount_out) else {
            return execution_invalid_simulation();
        };
        let token_address = preparation.allowance.token_address.clone();
        let allowance_data =
            encode_allowance(&preparation.allowance.owner, &preparation.allowance.spender)?;
        let selector = rpc_selector(&preparation.quote.snapshot.block_hash);
        let allowance_raw = execution_rpc_request(
            transport,
            "eth_call",
            json!([abi_call(&token_address, &allowance_data), selector.clone()]),
            options,
        )
        .await?;
        let Ok(current_allowance) = parse_execution_uint_word(&allowance_raw) else {
            return execution_domain_error(SwapExecutionErrorCode::InsufficientAllowance);
        };
        if current_allowance < amount_in {
            return execution_domain_error(SwapExecutionErrorCode::InsufficientAllowance);
        }

        let simulation_call = json!({
            "from": preparation.transaction.from,
            "to": preparation.transaction.to,
            "data": preparation.transaction.data,
            "value": "0x0",
        });
        let simulated_raw = match execution_rpc_request(
            transport,
            "eth_call",
            json!([simulation_call, selector]),
            options,
        )
        .await
        {
            Ok(value) => value,
            Err(SwapExecutionError::Upstream(error)) if is_execution_revert(&error) => {
                return execution_domain_error(SwapExecutionErrorCode::SimulationReverted);
            }
            Err(error) => return Err(error),
        };
        let (simulated_amount_in, simulated_amount_out, mut invalid_result) =
            match parse_execution_amounts(&simulated_raw) {
                Ok((amount_in, amount_out)) => (amount_in, amount_out, false),
                Err(_) => (BigUint::default(), BigUint::default(), true),
            };
        let minimum_amount_out =
            if let Ok(value) = parse_execution_decimal(&preparation.minimum_amount_out) {
                value
            } else {
                invalid_result = true;
                BigUint::default()
            };

        let latest_raw = execution_rpc_request(
            transport,
            "eth_getBlockByNumber",
            json!(["latest", false]),
            options,
        )
        .await?;
        let latest = parse_execution_block_header(&latest_raw)?;
        assert_freshness(&prepared.initial, &latest, &prepared.freshness, self)
            .map_err(SwapExecutionError::from)?;
        let deadline_value = parse_execution_decimal(&preparation.deadline)?;
        let now = BigUint::from(now_seconds(self).map_err(SwapExecutionError::from)?);
        if deadline_value <= now {
            return execution_domain_error(SwapExecutionErrorCode::InvalidArgument);
        }

        if invalid_result
            || simulated_amount_in != amount_in
            || simulated_amount_out != quote_amount_out
            || simulated_amount_out < minimum_amount_out
        {
            return execution_invalid_simulation();
        }

        let amount_in_text = simulated_amount_in.to_str_radix(10);
        let amount_out_text = simulated_amount_out.to_str_radix(10);
        Ok(ExactInputSwapSimulation {
            simulation_kind: "evm-call".to_owned(),
            snapshot: preparation.quote.snapshot.clone(),
            current_allowance: current_allowance.to_str_radix(10),
            amounts: vec![amount_in_text, amount_out_text.clone()],
            amount_out: amount_out_text,
            preparation,
        })
    }
}

fn is_execution_revert(error: &ErpcError) -> bool {
    let ErpcError::JsonRpc {
        code,
        message,
        data: _,
    } = error
    else {
        return false;
    };
    let message = message.to_ascii_lowercase();
    (*code == 3 || *code == -32_000 || *code == -32_015 || *code == -32_603)
        && (message.contains("execution reverted")
            || message.contains("transaction reverted")
            || message.contains("vm execution error")
            || message.starts_with("revert"))
}
