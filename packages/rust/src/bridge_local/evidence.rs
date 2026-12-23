//! Reads the accounts and code of the source chain that a build relies on.

use std::time::Duration;

use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::{
    address::canonical_solana_address,
    encoding::{hex_to_bytes, keccak_hex, local_error, sha256_hex},
    evidence_rpc::{fetch_rpc_result, source_rpc_endpoint_config},
    types::{
        ETHEREUM_CHAIN_ID, ETHEREUM_FORWARDER, LocalLookupTable, MAX_LOOKUP_TABLE_ADDRESSES,
        MAX_LOOKUP_TABLES, MayanSwiftV2LocalEvmCodeEvidence, MayanSwiftV2LocalEvmRpcEvidence,
        MayanSwiftV2LocalSolanaRpcEvidence, MayanSwiftV2LocalSolanaRpcLookupTableEvidence,
        MayanSwiftV2LocalSourceRpcEvidence, MayanSwiftV2LocalSourceSwapPlan,
        SOLANA_ADDRESS_LOOKUP_TABLE_OWNER, SOLANA_MAINNET_GENESIS_HASH, SOLANA_MAYAN_LOOKUP_TABLE,
    },
};
use crate::{
    RpcEndpointConfig,
    bridge::{
        BridgeErrorCode, BridgeResult, DirectionFacts, MayanSwiftV2BridgeClient,
        normalize_evm_address,
    },
    shared::{
        encoding::{decode_base64, encode_base58},
        http::http_client_without_reuse,
    },
};

#[derive(Clone, Debug)]
pub(super) struct SourceRpcResult {
    pub(super) evidence: MayanSwiftV2LocalSourceRpcEvidence,
    pub(super) lookup_tables: Vec<LocalLookupTable>,
    pub(super) recent_blockhash: Option<String>,
}

fn safe_json_u64(value: Option<&Value>) -> BridgeResult<u64> {
    let number = value
        .and_then(Value::as_u64)
        .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
    if number > 9_007_199_254_740_991 {
        return Err(local_error(BridgeErrorCode::SourceRpcInvalidResponse));
    }
    Ok(number)
}

async fn fetch_solana_multiple_accounts(
    http: &reqwest::Client,
    endpoint: &RpcEndpointConfig,
    addresses: &[String],
    min_context_slot: u64,
    timeout: Duration,
    cancellation: Option<&CancellationToken>,
) -> BridgeResult<Value> {
    let address_json = serde_json::to_string(addresses)
        .map_err(|_| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
    let params = format!(
        "[{address_json},{{\"encoding\":\"base64\",\"commitment\":\"confirmed\",\"minContextSlot\":{min_context_slot}}}]"
    );
    fetch_rpc_result(
        http,
        endpoint,
        "getMultipleAccounts",
        &params,
        timeout,
        cancellation,
    )
    .await
}

fn local_hex_bytes(value: &str, code: BridgeErrorCode) -> BridgeResult<Vec<u8>> {
    let bytes = hex_to_bytes(value).map_err(|_| local_error(code))?;
    if !value.starts_with("0x") {
        return Err(local_error(code));
    }
    Ok(bytes)
}

pub(super) async fn fetch_source_rpc(
    client: &MayanSwiftV2BridgeClient,
    facts: &DirectionFacts,
    source_swap: &MayanSwiftV2LocalSourceSwapPlan,
    cancellation: Option<&CancellationToken>,
) -> BridgeResult<SourceRpcResult> {
    let endpoint = source_rpc_endpoint_config(client, facts)?;
    // A node may close a connection after an answer without saying so, and a call that is
    // already on its way then fails.
    let http = http_client_without_reuse()
        .map_err(|_| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
    if facts.source_chain_id == ETHEREUM_CHAIN_ID {
        let chain_id = fetch_rpc_result(
            &http,
            &endpoint,
            "eth_chainId",
            "[]",
            client.local_timeout(),
            cancellation,
        )
        .await?
        .as_str()
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
        if chain_id != "0x1" {
            return Err(local_error(BridgeErrorCode::SourceRpcInvalidResponse));
        }
        let mut addresses = vec![
            ETHEREUM_FORWARDER.to_owned(),
            facts.swift_contract.to_owned(),
        ];
        if let MayanSwiftV2LocalSourceSwapPlan::EvmRouter { router_address, .. } = source_swap {
            addresses.push(router_address.clone());
        }
        let mut code = Vec::with_capacity(addresses.len());
        for address in addresses {
            let params = format!(
                "[{},\"latest\"]",
                serde_json::to_string(&address)
                    .map_err(|_| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?
            );
            let bytecode = fetch_rpc_result(
                &http,
                &endpoint,
                "eth_getCode",
                &params,
                client.local_timeout(),
                cancellation,
            )
            .await?
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
            let bytes = local_hex_bytes(&bytecode, BridgeErrorCode::SourceRpcInvalidResponse)?;
            if bytes.is_empty() {
                return Err(local_error(BridgeErrorCode::SourceRpcInvalidResponse));
            }
            let normalized =
                normalize_evm_address(&address, BridgeErrorCode::SourceRpcInvalidResponse)?;
            code.push(MayanSwiftV2LocalEvmCodeEvidence {
                address: normalized,
                keccak256: format!("0x{}", keccak_hex(&bytes)),
            });
        }
        return Ok(SourceRpcResult {
            evidence: MayanSwiftV2LocalSourceRpcEvidence::Evm(MayanSwiftV2LocalEvmRpcEvidence {
                kind: "evm".to_owned(),
                rpc_chain_id: "0x1".to_owned(),
                code,
            }),
            lookup_tables: Vec::new(),
            recent_blockhash: None,
        });
    }

    let genesis_hash = fetch_rpc_result(
        &http,
        &endpoint,
        "getGenesisHash",
        "[]",
        client.local_timeout(),
        cancellation,
    )
    .await?
    .as_str()
    .map(str::to_owned)
    .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
    if genesis_hash != SOLANA_MAINNET_GENESIS_HASH {
        return Err(local_error(BridgeErrorCode::SourceRpcInvalidResponse));
    }
    let blockhash_result = fetch_rpc_result(
        &http,
        &endpoint,
        "getLatestBlockhash",
        "[{\"commitment\":\"confirmed\"}]",
        client.local_timeout(),
        cancellation,
    )
    .await?;
    let blockhash_context = blockhash_result
        .get("context")
        .and_then(Value::as_object)
        .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
    let blockhash_value = blockhash_result
        .get("value")
        .and_then(Value::as_object)
        .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
    let blockhash_slot = safe_json_u64(blockhash_context.get("slot"))?;
    let recent_blockhash = blockhash_value
        .get("blockhash")
        .and_then(Value::as_str)
        .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
    canonical_solana_address(recent_blockhash, BridgeErrorCode::SourceRpcInvalidResponse)?;
    let last_valid_block_height = safe_json_u64(blockhash_value.get("lastValidBlockHeight"))?;
    let provider_alts = match source_swap {
        MayanSwiftV2LocalSourceSwapPlan::SolanaJupiterV6 {
            address_lookup_table_addresses,
            ..
        } => address_lookup_table_addresses.clone(),
        _ => Vec::new(),
    };
    let mut alt_addresses = vec![SOLANA_MAYAN_LOOKUP_TABLE.to_owned()];
    for address in provider_alts {
        if !alt_addresses.contains(&address) {
            alt_addresses.push(address);
        }
    }
    if alt_addresses.len() > MAX_LOOKUP_TABLES {
        return Err(local_error(BridgeErrorCode::SourceRpcInvalidResponse));
    }
    let accounts = fetch_solana_multiple_accounts(
        &http,
        &endpoint,
        &alt_addresses,
        blockhash_slot,
        client.local_timeout(),
        cancellation,
    )
    .await?;
    let account_obj = accounts
        .as_object()
        .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
    let account_slot = safe_json_u64(
        account_obj
            .get("context")
            .and_then(Value::as_object)
            .and_then(|context| context.get("slot")),
    )?;
    if account_slot < blockhash_slot {
        return Err(local_error(BridgeErrorCode::SourceRpcInvalidResponse));
    }
    let values = account_obj
        .get("value")
        .and_then(Value::as_array)
        .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
    if values.len() != alt_addresses.len() {
        return Err(local_error(BridgeErrorCode::SourceRpcInvalidResponse));
    }
    let mut lookup_tables = Vec::with_capacity(values.len());
    let mut lookup_evidence = Vec::with_capacity(values.len());
    for (address, value) in alt_addresses.into_iter().zip(values) {
        let account = value
            .as_object()
            .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
        if account.get("executable") != Some(&Value::Bool(false)) {
            return Err(local_error(BridgeErrorCode::SourceRpcInvalidResponse));
        }
        let data = account
            .get("data")
            .and_then(Value::as_array)
            .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
        if data.len() != 2 || data[1].as_str() != Some("base64") {
            return Err(local_error(BridgeErrorCode::SourceRpcInvalidResponse));
        }
        let data_text = data[0]
            .as_str()
            .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
        let data = decode_base64(data_text)
            .map_err(|_| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?;
        let owner = canonical_solana_address(
            account
                .get("owner")
                .and_then(Value::as_str)
                .ok_or_else(|| local_error(BridgeErrorCode::SourceRpcInvalidResponse))?,
            BridgeErrorCode::SourceRpcInvalidResponse,
        )?;
        let table = decode_lookup_table(
            address.clone(),
            &data,
            &owner,
            account_slot,
            BridgeErrorCode::SourceRpcInvalidResponse,
        )?;
        lookup_evidence.push(MayanSwiftV2LocalSolanaRpcLookupTableEvidence {
            address: address.clone(),
            data_sha256: sha256_hex(&data),
        });
        lookup_tables.push(table);
    }
    Ok(SourceRpcResult {
        evidence: MayanSwiftV2LocalSourceRpcEvidence::Solana(MayanSwiftV2LocalSolanaRpcEvidence {
            kind: "solana".to_owned(),
            genesis_hash,
            blockhash_context_slot: blockhash_slot.to_string(),
            account_context_slot: account_slot.to_string(),
            recent_blockhash: recent_blockhash.to_owned(),
            last_valid_block_height: last_valid_block_height.to_string(),
            lookup_tables: lookup_evidence,
        }),
        lookup_tables,
        recent_blockhash: Some(recent_blockhash.to_owned()),
    })
}

pub(super) fn decode_lookup_table(
    address: String,
    data: &[u8],
    owner: &str,
    account_context_slot: u64,
    code: BridgeErrorCode,
) -> BridgeResult<LocalLookupTable> {
    if owner != SOLANA_ADDRESS_LOOKUP_TABLE_OWNER
        || data.len() < 56
        || (data.len() - 56) % 32 != 0
        || data[0..4] != [1, 0, 0, 0]
    {
        return Err(local_error(code));
    }
    let deactivation_slot =
        u64::from_le_bytes(data[4..12].try_into().map_err(|_| local_error(code))?);
    if deactivation_slot != u64::MAX {
        return Err(local_error(code));
    }
    let last_extended_slot =
        u64::from_le_bytes(data[12..20].try_into().map_err(|_| local_error(code))?);
    let last_extended_start_index = data[20];
    let authority_option = data[21];
    if authority_option > 1
        || data[54..56].iter().any(|byte| *byte != 0)
        || (authority_option == 0 && data[22..54].iter().any(|byte| *byte != 0))
    {
        return Err(local_error(code));
    }
    if last_extended_slot > account_context_slot {
        return Err(local_error(code));
    }
    let count = (data.len() - 56) / 32;
    if count > MAX_LOOKUP_TABLE_ADDRESSES {
        return Err(local_error(code));
    }
    if usize::from(last_extended_start_index) > count {
        return Err(local_error(code));
    }
    let active_count = if last_extended_slot == account_context_slot {
        usize::from(last_extended_start_index)
    } else {
        count
    };
    if active_count > count {
        return Err(local_error(code));
    }
    let addresses = data[56..]
        .chunks_exact(32)
        .take(active_count)
        .map(encode_base58)
        .collect::<Vec<_>>();
    Ok(LocalLookupTable { address, addresses })
}
