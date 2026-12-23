//! The catalog lookups recorded in the parity snapshot.

use std::collections::BTreeSet;

use serde_json::{Map, Value, json};

use super::server::push_behavior;
use crate::{
    dex_catalog::{
        DEX_ALIASES, DEX_CHAIN_IDS, DEX_DEPLOYMENTS, ListPoolDefinitionsOptions, POOL_DEFINITIONS,
        PoolDefinition, find_pool_definition_by_address, find_pool_definitions_by_pair,
        get_dex_deployment, get_native_wrap_definition, get_pool_definition, list_pool_definitions,
    },
    token_catalog::{TOKEN_DEPLOYMENTS, TokenStandard},
};

fn ids(pools: Vec<&'static PoolDefinition>) -> Value {
    let mut ids: Vec<_> = pools
        .into_iter()
        .map(|pool| pool.pool_definition_id)
        .collect();
    ids.sort_unstable();
    json!(ids)
}

#[allow(clippy::too_many_lines)]
pub(super) fn lookup_behavior() -> Map<String, Value> {
    let mut behavior = Map::from_iter([
        ("getDexDeployment".to_owned(), json!([])),
        ("getPoolDefinition".to_owned(), json!([])),
        ("findPoolDefinitionByAddress".to_owned(), json!([])),
        ("findPoolDefinitionsByPair".to_owned(), json!([])),
        ("listPoolDefinitions".to_owned(), json!([])),
        ("getNativeWrapDefinition".to_owned(), json!([])),
        ("alias".to_owned(), json!([])),
        ("quote".to_owned(), json!([])),
    ]);

    for deployment in DEX_DEPLOYMENTS {
        push_behavior(
            &mut behavior,
            "getDexDeployment",
            json!({
                "input": deployment.dex_deployment_id,
                "result": get_dex_deployment(deployment.dex_deployment_id).map(|value| value.dex_deployment_id),
            }),
        );
    }
    push_behavior(
        &mut behavior,
        "getDexDeployment",
        json!({
            "input": "dex-unknown",
            "result": get_dex_deployment("dex-unknown").map(|value| value.dex_deployment_id),
        }),
    );

    for pool in POOL_DEFINITIONS {
        push_behavior(
            &mut behavior,
            "getPoolDefinition",
            json!({
                "input": pool.pool_definition_id,
                "result": get_pool_definition(pool.pool_definition_id).map(|value| value.pool_definition_id),
            }),
        );
    }
    push_behavior(
        &mut behavior,
        "getPoolDefinition",
        json!({
            "input": "pool-unknown",
            "result": get_pool_definition("pool-unknown").map(|value| value.pool_definition_id),
        }),
    );

    for pool in POOL_DEFINITIONS {
        push_behavior(
            &mut behavior,
            "findPoolDefinitionByAddress",
            json!({
                "chainId": pool.chain_id,
                "address": pool.address,
                "result": find_pool_definition_by_address(pool.chain_id, pool.address).map(|value| value.pool_definition_id),
            }),
        );
        if pool.chain_id.starts_with("eip155:") {
            let uppercase = format!("0x{}", pool.address[2..].to_ascii_uppercase());
            push_behavior(
                &mut behavior,
                "findPoolDefinitionByAddress",
                json!({
                    "chainId": pool.chain_id,
                    "address": uppercase,
                    "result": find_pool_definition_by_address(pool.chain_id, &uppercase).map(|value| value.pool_definition_id),
                }),
            );
        }
    }
    push_behavior(
        &mut behavior,
        "findPoolDefinitionByAddress",
        json!({
            "chainId": chain_id("ethereum"),
            "address": "0x0000000000000000000000000000000000000000",
            "result": find_pool_definition_by_address(
                chain_id("ethereum"),
                "0x0000000000000000000000000000000000000000",
            )
            .map(|value| value.pool_definition_id),
        }),
    );
    push_behavior(
        &mut behavior,
        "findPoolDefinitionByAddress",
        json!({
            "chainId": chain_id("ethereum"),
            "address": "not-an-address",
            "result": find_pool_definition_by_address(chain_id("ethereum"), "not-an-address")
                .map(|value| value.pool_definition_id),
        }),
    );
    push_behavior(
        &mut behavior,
        "findPoolDefinitionByAddress",
        json!({
            "chainId": "unknown:chain",
            "address": "0x0000000000000000000000000000000000000001",
            "result": find_pool_definition_by_address(
                "unknown:chain",
                "0x0000000000000000000000000000000000000001",
            )
            .map(|value| value.pool_definition_id),
        }),
    );

    for pool in POOL_DEFINITIONS {
        let forward = find_pool_definitions_by_pair(
            pool.chain_id,
            pool.token0_deployment_id,
            pool.token1_deployment_id,
        );
        let reverse = find_pool_definitions_by_pair(
            pool.chain_id,
            pool.token1_deployment_id,
            pool.token0_deployment_id,
        );
        push_behavior(
            &mut behavior,
            "findPoolDefinitionsByPair",
            json!({
                "chainId": pool.chain_id,
                "token0DeploymentId": pool.token0_deployment_id,
                "token1DeploymentId": pool.token1_deployment_id,
                "result": ids(forward),
            }),
        );
        push_behavior(
            &mut behavior,
            "findPoolDefinitionsByPair",
            json!({
                "chainId": pool.chain_id,
                "token0DeploymentId": pool.token1_deployment_id,
                "token1DeploymentId": pool.token0_deployment_id,
                "result": ids(reverse),
            }),
        );
    }
    push_behavior(
        &mut behavior,
        "findPoolDefinitionsByPair",
        json!({
            "chainId": chain_id("ethereum"),
            "token0DeploymentId": "deployment-0001",
            "token1DeploymentId": "deployment-0003",
            "result": ids(find_pool_definitions_by_pair(
                chain_id("ethereum"),
                "deployment-0001",
                "deployment-0003",
            )),
        }),
    );
    push_behavior(
        &mut behavior,
        "findPoolDefinitionsByPair",
        json!({
            "chainId": "unknown:chain",
            "token0DeploymentId": "deployment-0002",
            "token1DeploymentId": "deployment-0008",
            "result": ids(find_pool_definitions_by_pair(
                "unknown:chain",
                "deployment-0002",
                "deployment-0008",
            )),
        }),
    );

    let mut filters = vec![json!({})];
    for (_, chain) in DEX_CHAIN_IDS {
        filters.push(json!({ "chainId": chain }));
    }
    for pool in POOL_DEFINITIONS {
        filters.push(json!({ "tokenDeploymentId": pool.token0_deployment_id }));
        filters.push(json!({ "tokenDeploymentId": pool.token1_deployment_id }));
    }
    let adapters: BTreeSet<_> = POOL_DEFINITIONS
        .iter()
        .map(|pool| pool.adapter.kind)
        .collect();
    for adapter in adapters {
        filters.push(json!({ "adapterKind": adapter }));
    }
    for pool in POOL_DEFINITIONS {
        filters.push(json!({
            "chainId": pool.chain_id,
            "tokenDeploymentId": pool.token0_deployment_id,
            "adapterKind": pool.adapter.kind,
        }));
    }
    filters.extend([
        json!({ "chainId": "unknown:chain" }),
        json!({ "tokenDeploymentId": "deployment-unknown" }),
        json!({ "adapterKind": "unknown-adapter" }),
    ]);
    for filter in filters {
        let options = ListPoolDefinitionsOptions {
            chain_id: filter.get("chainId").and_then(Value::as_str),
            token_deployment_id: filter.get("tokenDeploymentId").and_then(Value::as_str),
            adapter_kind: filter.get("adapterKind").and_then(Value::as_str),
        };
        push_behavior(
            &mut behavior,
            "listPoolDefinitions",
            json!({ "filter": filter, "result": ids(list_pool_definitions(options)) }),
        );
    }

    for deployment in TOKEN_DEPLOYMENTS
        .iter()
        .filter(|deployment| deployment.standard == TokenStandard::Native)
    {
        push_behavior(
            &mut behavior,
            "getNativeWrapDefinition",
            json!({
                "input": deployment.deployment_id,
                "result": get_native_wrap_definition(deployment.deployment_id).map(|value| value.native_wrap_definition_id),
            }),
        );
    }
    for input in ["deployment-unknown", "native-wrap-0001"] {
        push_behavior(
            &mut behavior,
            "getNativeWrapDefinition",
            json!({
                "input": input,
                "result": get_native_wrap_definition(input)
                    .map(|value| value.native_wrap_definition_id),
            }),
        );
    }
    for alias in DEX_ALIASES {
        let (kind, result) = match (alias.dex_deployment_id, alias.pool_definition_id) {
            (Some(result), None) => ("dex", result),
            (None, Some(result)) => ("pool", result),
            _ => continue,
        };
        push_behavior(
            &mut behavior,
            "alias",
            json!({
                "namespace": alias.namespace,
                "name": alias.name,
                "kind": kind,
                "result": result,
            }),
        );
    }
    behavior
}

pub(super) fn chain_id(name: &str) -> &'static str {
    DEX_CHAIN_IDS
        .iter()
        .find(|(candidate, _)| *candidate == name)
        .map_or("", |(_, value)| value)
}
