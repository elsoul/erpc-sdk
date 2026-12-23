//! Indexed asset RPC.

use std::{collections::HashMap, ops::Deref, sync::Arc};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::namespace::namespace_client;
use crate::{
    PendingRpcRequest, Result, RpcNamespace,
    rpc::{BatchPolicy, HttpJsonRpcTransport},
};

/// Named request for one indexed asset or proof.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetRequest {
    /// Asset identifier.
    pub id: String,
    /// Optional display flags.
    pub display_options: Option<HashMap<String, bool>>,
}

/// Named request for a batch of indexed assets or proofs.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetBatchRequest {
    /// Asset identifiers.
    pub ids: Vec<String>,
    /// Optional display flags.
    pub display_options: Option<HashMap<String, bool>>,
}

/// Shared indexed-asset pagination request.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetListRequest {
    /// Cursor pagination token.
    pub cursor: Option<String>,
    /// Maximum item count.
    pub limit: Option<u64>,
    /// Page number.
    pub page: Option<u64>,
    /// Method-specific named parameters.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

/// Forward-compatible indexed asset object.
pub type IndexedAsset = HashMap<String, Value>;

/// Forward-compatible indexed asset proof object.
pub type IndexedAssetProof = HashMap<String, Value>;

/// Paginated indexed-asset list.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct IndexedAssetList<T = IndexedAsset> {
    /// Next cursor when available.
    pub cursor: Option<String>,
    /// Returned items.
    pub items: Vec<T>,
    /// Effective page limit.
    pub limit: Option<u64>,
    /// Effective page number.
    pub page: Option<u64>,
    /// Total item count when supplied.
    pub total: Option<u64>,
    /// Forward-compatible response fields.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

namespace_client!(
    SolanaDasClient,
    BatchPolicy::Any,
    (get_asset, "getAsset", Option<IndexedAsset>),
    (
        get_asset_batch,
        "getAssetBatch",
        Vec<Option<IndexedAsset>>
    ),
    (get_asset_proof, "getAssetProof", Option<IndexedAssetProof>),
    (
        get_asset_proof_batch,
        "getAssetProofBatch",
        Vec<Option<IndexedAssetProof>>
    ),
    (
        get_assets_by_authority,
        "getAssetsByAuthority",
        IndexedAssetList
    ),
    (
        get_assets_by_creator,
        "getAssetsByCreator",
        IndexedAssetList
    ),
    (get_assets_by_group, "getAssetsByGroup", IndexedAssetList),
    (get_assets_by_owner, "getAssetsByOwner", IndexedAssetList),
    (get_nft_editions, "getNftEditions", HashMap<String, Value>),
    (
        get_signatures_for_asset,
        "getSignaturesForAsset",
        HashMap<String, Value>
    ),
    (
        get_token_accounts,
        "getTokenAccounts",
        HashMap<String, Value>
    ),
    (
        get_tokens_by_delegate,
        "getTokensByDelegate",
        HashMap<String, Value>
    ),
    (
        get_tokens_by_owner,
        "getTokensByOwner",
        HashMap<String, Value>
    ),
    (search_assets, "searchAssets", IndexedAssetList),
);
