//! Leader information RPC.

use std::{collections::HashMap, ops::Deref, sync::Arc};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::namespace::namespace_client;
use crate::{
    PendingRpcRequest, Result, RpcNamespace,
    rpc::{BatchPolicy, HttpJsonRpcTransport},
};

/// One network measurement to a scheduled leader.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PingMeasurement {
    /// City inferred from the target address.
    pub city: Option<String>,
    /// Country inferred from the target address.
    pub country: Option<String>,
    /// Measurement source address.
    pub from_ip: Option<String>,
    /// Whether ICMP replied.
    pub icmp_replied: bool,
    /// Latitude.
    pub lat: Option<f64>,
    /// Longitude.
    pub lon: Option<f64>,
    /// Measurement timestamp.
    pub measured_at: Option<String>,
    /// Round-trip milliseconds.
    pub ms: Option<f64>,
    /// Network organization.
    pub org: Option<String>,
    /// Postal code.
    pub postal: Option<String>,
    /// Region.
    pub region: Option<String>,
    /// Time zone.
    pub timezone: Option<String>,
    /// Forward-compatible response fields.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

/// Scheduled leader and public network metadata.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeaderSlot {
    /// Epoch.
    pub epoch: u64,
    /// Feature-set identifier.
    pub feature_set: Option<String>,
    /// Gossip port.
    pub gossip_port: Option<u16>,
    /// Gossip observation timestamp.
    pub gossip_updated_at: Option<String>,
    /// Validator identity.
    pub identity: String,
    /// Public IP address.
    pub ip_address: Option<String>,
    /// Leader city.
    pub leader_city: Option<String>,
    /// Leader country.
    pub leader_country: Option<String>,
    /// Leader latitude.
    pub leader_lat: Option<f64>,
    /// Leader longitude.
    pub leader_lon: Option<f64>,
    /// Leader network organization.
    pub leader_org: Option<String>,
    /// Leader region.
    pub leader_region: Option<String>,
    /// Leader time zone.
    pub leader_timezone: Option<String>,
    /// Measurements to scheduled leaders.
    pub ping_to_leaders: Vec<PingMeasurement>,
    /// Public RPC address.
    pub rpc_address: Option<String>,
    /// Slot represented as a decimal string.
    pub slot: String,
    /// Stake weight.
    pub stake_weight: f64,
    /// TPU port.
    pub tpu_port: Option<u16>,
    /// QUIC TPU port.
    pub tpu_quic_port: Option<u16>,
    /// Validator software version.
    pub version: Option<String>,
    /// Forward-compatible response fields.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

/// Leader slot response envelope.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct LeaderSlotsResult {
    /// Leader slots.
    pub data: Vec<LeaderSlot>,
    /// Service message.
    pub message: String,
    /// Success flag.
    pub success: bool,
    /// Returned row count.
    pub total: u64,
    /// Forward-compatible response fields.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

/// Validator information query.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct ValidatorsInformationOptions {
    /// Country filter.
    pub country: Option<String>,
    /// Maximum validator count.
    pub limit: Option<u64>,
    /// Region filter.
    pub region: Option<String>,
}

/// Validator information and public network metadata.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidatorInformation {
    /// Feature-set identifier.
    pub feature_set: Option<String>,
    /// Gossip database row identifier.
    pub gossip_node_id: Option<u64>,
    /// Gossip port.
    pub gossip_port: Option<u16>,
    /// Gossip observation timestamp.
    pub gossip_updated_at: Option<String>,
    /// Validator identity.
    pub identity: String,
    /// Public IP address.
    pub ip_address: Option<String>,
    /// Validator city.
    pub leader_city: Option<String>,
    /// Validator country.
    pub leader_country: Option<String>,
    /// Validator latitude.
    pub leader_lat: Option<f64>,
    /// Validator longitude.
    pub leader_lon: Option<f64>,
    /// Validator network organization.
    pub leader_org: Option<String>,
    /// Validator region.
    pub leader_region: Option<String>,
    /// Validator time zone.
    pub leader_timezone: Option<String>,
    /// Measurements to scheduled leaders.
    pub ping_to_leaders: Vec<PingMeasurement>,
    /// Public RPC address.
    pub rpc_address: Option<String>,
    /// Scheduled slot count.
    pub slot_count: u64,
    /// Stake weight.
    pub stake_weight: f64,
    /// TPU port.
    pub tpu_port: Option<u16>,
    /// QUIC TPU port.
    pub tpu_quic_port: Option<u16>,
    /// Validator software version.
    pub version: Option<String>,
    /// Forward-compatible response fields.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

/// Validator information response envelope.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidatorsInformationResult {
    /// Validators.
    pub data: Vec<ValidatorInformation>,
    /// Epoch.
    pub epoch: u64,
    /// Service message.
    pub message: String,
    /// Success flag.
    pub success: bool,
    /// Returned row count.
    pub total: u64,
    /// Total validator count before limiting.
    pub total_validators: u64,
    /// Forward-compatible response fields.
    #[serde(flatten)]
    pub additional: HashMap<String, Value>,
}

namespace_client!(
    SolanaLeaderClient,
    BatchPolicy::Unsupported,
    (get_leader_slots, "getLeaderSlots", LeaderSlotsResult),
    (
        get_validators_information,
        "getValidatorsInformation",
        ValidatorsInformationResult
    ),
);
