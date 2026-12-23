//! Analytics RPC.

use std::{collections::HashMap, ops::Deref, sync::Arc};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::namespace::namespace_client;
use crate::{
    PendingRpcRequest, Result, RpcNamespace,
    rpc::{BatchPolicy, HttpJsonRpcTransport},
};

/// Number or timestamp string accepted by analytics time bounds.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(untagged)]
pub enum AnalyticsTimeBound {
    /// Numeric Unix timestamp.
    Number(i64),
    /// Server-supported timestamp string.
    String(String),
}

/// Top-program analytics options.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopProgramsOptions {
    /// Include vote transactions.
    pub include_votes: Option<bool>,
    /// Maximum row count.
    pub limit: Option<u64>,
    /// Inclusive lower time bound.
    pub since: Option<AnalyticsTimeBound>,
    /// Exclusive upper time bound.
    pub until: Option<AnalyticsTimeBound>,
}

/// One top-program analytics row.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct TopProgramRow {
    /// Error count as a decimal string.
    pub errors: String,
    /// Invocation count as a decimal string.
    pub invocations: String,
    /// Program address.
    pub program: String,
    /// Total compute units as a decimal string.
    pub total_cus: String,
    /// Forward-compatible response fields.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

/// Slot statistics query by one slot or inclusive range.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(untagged)]
pub enum SlotStatsOptions {
    /// One slot.
    Slot {
        /// Slot number.
        slot: u64,
    },
    /// Slot range.
    Range {
        /// First slot.
        #[serde(rename = "fromSlot")]
        from_slot: u64,
        /// Last slot.
        #[serde(rename = "toSlot")]
        to_slot: u64,
    },
}

/// One slot statistics row.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct SlotStatsRow {
    /// Block time.
    pub block_time: i64,
    /// Non-vote transaction count.
    pub non_vote_transaction_count: u64,
    /// Slot.
    pub slot: u64,
    /// Total transaction count.
    pub transaction_count: u64,
    /// Vote transaction count.
    pub vote_transaction_count: u64,
    /// Forward-compatible response fields.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

/// TPS time-series options.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TpsTimeseriesOptions {
    /// Bucket width in seconds.
    pub bucket_sec: Option<u64>,
    /// Inclusive lower time bound.
    pub from: AnalyticsTimeBound,
    /// Exclusive upper time bound.
    pub to: AnalyticsTimeBound,
}

/// One TPS time bucket.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct TpsBucket {
    /// Bucket timestamp.
    pub bucket: i64,
    /// Non-vote TPS.
    pub non_vote_tps: f64,
    /// Total TPS.
    pub total_tps: f64,
    /// Forward-compatible response fields.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

/// Epoch analytics summary.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct EpochSummary {
    /// Distinct invoked programs.
    pub distinct_programs: String,
    /// Epoch.
    pub epoch: u64,
    /// First block time.
    pub first_block_time: i64,
    /// Last block time.
    pub last_block_time: i64,
    /// Non-vote transaction count.
    pub non_vote_txs: String,
    /// Program invocation count.
    pub program_invocations: String,
    /// Slot count.
    pub slots: String,
    /// Total transaction count.
    pub total_txs: String,
    /// Vote transaction count.
    pub vote_txs: String,
    /// Forward-compatible response fields.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

/// Program statistics options.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgramStatsOptions {
    /// Bucket width in seconds.
    pub bucket_sec: Option<u64>,
    /// Program address.
    pub program_id_base58: String,
    /// Inclusive lower time bound.
    pub since: Option<AnalyticsTimeBound>,
    /// Exclusive upper time bound.
    pub until: Option<AnalyticsTimeBound>,
}

/// One program statistics time bucket.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct ProgramStatsBucket {
    /// Bucket timestamp.
    pub bucket: i64,
    /// Error count as a decimal string.
    pub errors: String,
    /// Invocation count as a decimal string.
    pub invocations: String,
    /// Total compute units as a decimal string.
    pub total_cus: String,
    /// Forward-compatible response fields.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

namespace_client!(
    SolanaAnalyticsClient,
    BatchPolicy::Any,
    (jet_epoch_summary, "jetEpochSummary", Option<EpochSummary>),
    (
        jet_program_stats,
        "jetProgramStats",
        Vec<ProgramStatsBucket>
    ),
    (jet_slot_stats, "jetSlotStats", Vec<SlotStatsRow>),
    (jet_top_programs, "jetTopPrograms", Vec<TopProgramRow>),
    (jet_tps_timeseries, "jetTpsTimeseries", Vec<TpsBucket>),
);
