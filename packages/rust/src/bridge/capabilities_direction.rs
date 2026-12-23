//! The chains, tokens, and contracts of each reviewed bridge direction.

use super::errors::{BridgeErrorCode, BridgeResult, bridge_error};
use crate::token_catalog::{TokenStandard, TokenStatus, get_token_deployment};

pub(crate) const ETHEREUM_CHAIN_ID: &str = "eip155:1";
pub(crate) const SOLANA_CHAIN_ID: &str = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const ETHEREUM_NAME: &str = "ethereum";
const SOLANA_NAME: &str = "solana";
const ETHEREUM_EURC_DEPLOYMENT_ID: &str = "deployment-0011";
const SOLANA_EURC_DEPLOYMENT_ID: &str = "deployment-0013";
const ETHEREUM_USDC_DEPLOYMENT_ID: &str = "deployment-0008";
const SOLANA_USDC_DEPLOYMENT_ID: &str = "deployment-0010";
const ETHEREUM_EURC_ADDRESS: &str = "0x1abaea1f7c830bd89acc67ec4af516284b1bc33c";
const SOLANA_EURC_ADDRESS: &str = "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr";
const ETHEREUM_USDC_ADDRESS: &str = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const SOLANA_USDC_ADDRESS: &str = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const ETHEREUM_SWIFT_CONTRACT: &str = "0x40ffe85a28dc9993541449464d7529a922142960";
pub(crate) const SOLANA_SWIFT_PROGRAM: &str = "mayan34VedncxdK2XobtvWFDXQASUTBXhUVzt2kKgny";
const MAYAN_USDC_MINT: &str = "A9mUU4qviSctJVPJdBJWkb28deg915LYJKrzQ19ji3FM";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum BridgeAsset {
    Eurc,
    Usdc,
}

#[derive(Clone, Debug)]
pub(crate) struct DirectionFacts {
    pub(crate) asset: BridgeAsset,
    pub(crate) bridge_capability_id: &'static str,
    pub(crate) source_chain_id: &'static str,
    pub(crate) destination_chain_id: &'static str,
    pub(crate) source_token_deployment_id: &'static str,
    pub(crate) destination_token_deployment_id: &'static str,
    pub(crate) source_token_address: &'static str,
    pub(crate) destination_token_address: &'static str,
    pub(crate) source_token_standard: &'static str,
    pub(crate) destination_token_standard: &'static str,
    pub(crate) source_provider_chain_name: &'static str,
    pub(crate) destination_provider_chain_name: &'static str,
    pub(crate) source_provider_chain_id: u8,
    pub(crate) destination_provider_chain_id: u8,
    pub(crate) source_wormhole_chain_id: u8,
    pub(crate) destination_wormhole_chain_id: u8,
    pub(crate) source_usdc_deployment_id: &'static str,
    pub(crate) source_usdc_address: &'static str,
    pub(crate) source_usdc_standard: &'static str,
    pub(crate) swift_contract: &'static str,
    pub(crate) source_token_name: &'static str,
    pub(crate) destination_token_name: &'static str,
    pub(crate) source_token_mint: &'static str,
    pub(crate) destination_token_mint: &'static str,
    pub(crate) source_swap_required: bool,
}

#[allow(clippy::too_many_lines)]
pub(crate) fn direction_facts(
    source_chain_id: &str,
    destination_chain_id: &str,
    source_token_deployment_id: &str,
    destination_token_deployment_id: &str,
) -> BridgeResult<DirectionFacts> {
    if source_chain_id == ETHEREUM_CHAIN_ID && destination_chain_id == SOLANA_CHAIN_ID {
        let asset = match (source_token_deployment_id, destination_token_deployment_id) {
            (ETHEREUM_EURC_DEPLOYMENT_ID, SOLANA_EURC_DEPLOYMENT_ID) => BridgeAsset::Eurc,
            (ETHEREUM_USDC_DEPLOYMENT_ID, SOLANA_USDC_DEPLOYMENT_ID) => BridgeAsset::Usdc,
            _ => return Err(bridge_error(BridgeErrorCode::UnsupportedRoute)),
        };
        let (
            source_token_address,
            destination_token_address,
            source_token_name,
            destination_token_name,
            source_token_mint,
            destination_token_mint,
            source_swap_required,
        ) = match asset {
            BridgeAsset::Eurc => (
                ETHEREUM_EURC_ADDRESS,
                SOLANA_EURC_ADDRESS,
                "EuroC",
                "EuroC",
                "",
                SOLANA_EURC_ADDRESS,
                true,
            ),
            BridgeAsset::Usdc => (
                ETHEREUM_USDC_ADDRESS,
                SOLANA_USDC_ADDRESS,
                "USD Coin",
                "USD Coin",
                MAYAN_USDC_MINT,
                SOLANA_USDC_ADDRESS,
                false,
            ),
        };
        return Ok(DirectionFacts {
            asset,
            bridge_capability_id: match asset {
                BridgeAsset::Eurc => "bridge-mayan-swift-v2-eurc-eth-sol",
                BridgeAsset::Usdc => "bridge-mayan-swift-v2-usdc-eth-sol",
            },
            source_chain_id: ETHEREUM_CHAIN_ID,
            destination_chain_id: SOLANA_CHAIN_ID,
            source_token_deployment_id: match asset {
                BridgeAsset::Eurc => ETHEREUM_EURC_DEPLOYMENT_ID,
                BridgeAsset::Usdc => ETHEREUM_USDC_DEPLOYMENT_ID,
            },
            destination_token_deployment_id: match asset {
                BridgeAsset::Eurc => SOLANA_EURC_DEPLOYMENT_ID,
                BridgeAsset::Usdc => SOLANA_USDC_DEPLOYMENT_ID,
            },
            source_token_address,
            destination_token_address,
            source_token_standard: "erc20",
            destination_token_standard: "spl-token",
            source_provider_chain_name: ETHEREUM_NAME,
            destination_provider_chain_name: SOLANA_NAME,
            source_provider_chain_id: 1,
            destination_provider_chain_id: 0,
            source_wormhole_chain_id: 2,
            destination_wormhole_chain_id: 1,
            source_usdc_deployment_id: ETHEREUM_USDC_DEPLOYMENT_ID,
            source_usdc_address: ETHEREUM_USDC_ADDRESS,
            source_usdc_standard: "erc20",
            swift_contract: ETHEREUM_SWIFT_CONTRACT,
            source_token_name,
            destination_token_name,
            source_token_mint,
            destination_token_mint,
            source_swap_required,
        });
    }
    if source_chain_id == SOLANA_CHAIN_ID && destination_chain_id == ETHEREUM_CHAIN_ID {
        let asset = match (source_token_deployment_id, destination_token_deployment_id) {
            (SOLANA_EURC_DEPLOYMENT_ID, ETHEREUM_EURC_DEPLOYMENT_ID) => BridgeAsset::Eurc,
            (SOLANA_USDC_DEPLOYMENT_ID, ETHEREUM_USDC_DEPLOYMENT_ID) => BridgeAsset::Usdc,
            _ => return Err(bridge_error(BridgeErrorCode::UnsupportedRoute)),
        };
        let (
            source_token_address,
            destination_token_address,
            source_token_name,
            destination_token_name,
            source_token_mint,
            destination_token_mint,
            source_swap_required,
        ) = match asset {
            BridgeAsset::Eurc => (
                SOLANA_EURC_ADDRESS,
                ETHEREUM_EURC_ADDRESS,
                "EuroC",
                "EuroC",
                SOLANA_EURC_ADDRESS,
                "",
                true,
            ),
            BridgeAsset::Usdc => (
                SOLANA_USDC_ADDRESS,
                ETHEREUM_USDC_ADDRESS,
                "USD Coin",
                "USD Coin",
                SOLANA_USDC_ADDRESS,
                MAYAN_USDC_MINT,
                false,
            ),
        };
        return Ok(DirectionFacts {
            asset,
            bridge_capability_id: match asset {
                BridgeAsset::Eurc => "bridge-mayan-swift-v2-eurc-sol-eth",
                BridgeAsset::Usdc => "bridge-mayan-swift-v2-usdc-sol-eth",
            },
            source_chain_id: SOLANA_CHAIN_ID,
            destination_chain_id: ETHEREUM_CHAIN_ID,
            source_token_deployment_id: match asset {
                BridgeAsset::Eurc => SOLANA_EURC_DEPLOYMENT_ID,
                BridgeAsset::Usdc => SOLANA_USDC_DEPLOYMENT_ID,
            },
            destination_token_deployment_id: match asset {
                BridgeAsset::Eurc => ETHEREUM_EURC_DEPLOYMENT_ID,
                BridgeAsset::Usdc => ETHEREUM_USDC_DEPLOYMENT_ID,
            },
            source_token_address,
            destination_token_address,
            source_token_standard: "spl-token",
            destination_token_standard: "erc20",
            source_provider_chain_name: SOLANA_NAME,
            destination_provider_chain_name: ETHEREUM_NAME,
            source_provider_chain_id: 0,
            destination_provider_chain_id: 1,
            source_wormhole_chain_id: 1,
            destination_wormhole_chain_id: 2,
            source_usdc_deployment_id: SOLANA_USDC_DEPLOYMENT_ID,
            source_usdc_address: SOLANA_USDC_ADDRESS,
            source_usdc_standard: "spl-token",
            swift_contract: SOLANA_SWIFT_PROGRAM,
            source_token_name,
            destination_token_name,
            source_token_mint,
            destination_token_mint,
            source_swap_required,
        });
    }
    Err(bridge_error(BridgeErrorCode::UnsupportedRoute))
}

fn catalog_token_matches(
    deployment_id: &str,
    chain_id: &str,
    address: &str,
    standard: &str,
) -> bool {
    let Some(token) = get_token_deployment(deployment_id) else {
        return false;
    };
    token.chain_id == chain_id
        && token.address.is_some_and(|candidate| {
            if chain_id == ETHEREUM_CHAIN_ID {
                candidate.eq_ignore_ascii_case(address)
            } else {
                candidate == address
            }
        })
        && token.decimals == 6
        && token.status == TokenStatus::Active
        && match standard {
            "erc20" => token.standard == TokenStandard::Erc20,
            "spl-token" => token.standard == TokenStandard::SplToken,
            _ => false,
        }
}

pub(super) fn validate_catalog_direction(facts: &DirectionFacts) -> BridgeResult<()> {
    if !catalog_token_matches(
        facts.source_token_deployment_id,
        facts.source_chain_id,
        facts.source_token_address,
        facts.source_token_standard,
    ) || !catalog_token_matches(
        facts.destination_token_deployment_id,
        facts.destination_chain_id,
        facts.destination_token_address,
        facts.destination_token_standard,
    ) || !catalog_token_matches(
        facts.source_usdc_deployment_id,
        facts.source_chain_id,
        facts.source_usdc_address,
        facts.source_usdc_standard,
    ) {
        return Err(bridge_error(BridgeErrorCode::UnsupportedRoute));
    }
    Ok(())
}
