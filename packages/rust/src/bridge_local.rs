//! Local Mayan Swift v2 source-swap preparation and unsigned construction.
//!
//! The local path is deliberately additive to the hosted bridge client. It
//! performs bounded, read-only source-swap and caller-configured RPC reads,
//! then constructs unsigned bytes without importing keys, signing, or
//! submitting transactions.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::ignored_unit_patterns,
    clippy::manual_ignore_case_cmp,
    clippy::map_unwrap_or,
    clippy::match_same_arms,
    clippy::needless_lifetimes,
    clippy::needless_pass_by_value,
    clippy::struct_excessive_bools,
    clippy::too_many_arguments,
    clippy::too_many_lines,
    clippy::unnecessary_wraps,
    clippy::vec_init_then_push
)]

mod address;
mod build;
mod encoding;
mod evidence;
mod evidence_rpc;
mod evm_order;
#[cfg(test)]
pub(crate) mod native_fixture;
mod order;
mod plan;
mod route;
mod solana_message;
mod solana_message_instructions;
mod source_swap;
mod source_swap_check;
mod source_swap_check_instructions;
mod source_swap_check_route;
mod swap_bounds;
#[cfg(test)]
mod tests;
mod types;

pub use types::{
    MayanSwiftV2LocalBuild, MayanSwiftV2LocalBuildRequest, MayanSwiftV2LocalBuildValidation,
    MayanSwiftV2LocalConstruction, MayanSwiftV2LocalContext, MayanSwiftV2LocalEvmCodeEvidence,
    MayanSwiftV2LocalEvmRpcEvidence, MayanSwiftV2LocalSolanaRpcEvidence,
    MayanSwiftV2LocalSolanaRpcLookupTableEvidence, MayanSwiftV2LocalSourceRpcEvidence,
    MayanSwiftV2LocalSourceSwapInstruction, MayanSwiftV2LocalSourceSwapInstructionAccount,
    MayanSwiftV2LocalSourceSwapPlan, MayanSwiftV2SourceSwapPlan,
};

pub(crate) use build::build_local_unsigned;
pub(crate) use plan::prepare_source_swap;
