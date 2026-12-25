//! Bounds what a source swap can do, whatever its route is: the least USDC against an independent
//! price, and what a Solana wallet must still hold at the end of the transaction.

use serde_json::Value;

use super::{
    address::{associated_token_address, canonical_solana_address, local_uint64},
    encoding::{bytes_to_hex, local_error, write_u64_le},
    evidence_rpc::safe_json_u64,
    solana_message_instructions::{account, wrap_in_cpi_proxy},
    source_swap_check_instructions::read_u64_le,
    types::{
        ETHEREUM_PRICE_MAX_AGE_SECONDS, MayanSwiftV2LocalSourceSwapInstruction,
        PRICE_ALLOWANCE_BPS, SOLANA_ACCOUNT_READ_BYTES, SOLANA_EURC_PRICE_ACCOUNT,
        SOLANA_EURC_PRICE_FEED, SOLANA_LAMPORT_BUDGET, SOLANA_LIGHTHOUSE_PROGRAM,
        SOLANA_PRICE_MAX_AGE_SECONDS, SOLANA_PYTH_RECEIVER_PROGRAM, SOLANA_ROUTE_PROGRAMS,
        SOLANA_SYSTEM_PROGRAM, SOLANA_TOKEN_PROGRAM,
    },
};
use crate::{
    bridge::{
        BridgeError, BridgeErrorCode, BridgeResult, DirectionFacts, MayanSwiftV2Quote, refusal,
    },
    shared::encoding::{decode_base58, decode_base64, encode_base64, is_hex_text},
};

/// Refuses a quote whose least USDC is too far below the price: an order is sure of no more.
pub(super) fn check_minimum(
    quote: &MayanSwiftV2Quote,
    minimum_intermediate_amount: &str,
    price: u64,
) -> BridgeResult<()> {
    let amount =
        |value: &str| local_uint64(value, true, BridgeErrorCode::LocalBuildInvalid).map(u128::from);
    let share = (10_000 - PRICE_ALLOWANCE_BPS).saturating_sub(quote.slippage_bps);
    // The left side has 104 bits at most. A right side that does not fit into 128 bits is larger.
    let least = amount(minimum_intermediate_amount)? * 100_000_000 * 10_000;
    let wanted = (amount(&quote.amount_in)? * u128::from(price)).checked_mul(u128::from(share));
    if wanted.is_none_or(|wanted| least < wanted) {
        return Err(refusal("minimum-too-low"));
    }
    Ok(())
}

fn no_price() -> BridgeError {
    refusal("price-unavailable")
}

/// A price in US dollars, with eight decimals. It is of no use when it is too old.
fn fresh_price(
    value: i64,
    published_at: i64,
    now_seconds: u64,
    maximum_age_seconds: u64,
) -> BridgeResult<u64> {
    let oldest = now_seconds.saturating_sub(maximum_age_seconds);
    if !u64::try_from(published_at).is_ok_and(|time| time >= oldest) {
        return Err(no_price());
    }
    let price = u64::try_from(value).ok().filter(|price| *price > 0);
    price.ok_or_else(no_price)
}

/// Reads the answer of `latestRoundData()`: the price is its second word, the time its fourth.
pub(super) fn read_chainlink_price(answer: &Value, now_seconds: u64) -> BridgeResult<u64> {
    let answer = answer
        .as_str()
        .filter(|answer| is_hex_text(answer, 320))
        .ok_or_else(no_price)?;
    // Both fit into 63 bits. A negative number does not.
    let word = |index: usize| {
        i64::from_str_radix(&answer[2 + index * 64..66 + index * 64], 16).map_err(|_| no_price())
    };
    fresh_price(
        word(1)?,
        word(3)?,
        now_seconds,
        ETHEREUM_PRICE_MAX_AGE_SECONDS,
    )
}

/// The start of an account on Solana.
pub(super) struct AccountStart {
    data: Vec<u8>,
    owner: String,
    executable: bool,
    lamports: u64,
}

/// What the node says about each address: `None` when there is no account.
pub(super) type AccountStarts = Vec<(String, Option<AccountStart>)>;

fn find<'a>(accounts: &'a AccountStarts, wanted: &str) -> Option<&'a AccountStart> {
    let (_, account) = accounts.iter().find(|(address, _)| address == wanted)?;
    account.as_ref()
}

/// The accounts of the wallet for the source token and for USDC.
fn token_accounts(facts: &DirectionFacts, wallet: &str) -> BridgeResult<(String, String)> {
    let of =
        |mint| associated_token_address(wallet, mint, false, BridgeErrorCode::LocalBuildInvalid);
    Ok((
        of(facts.source_token_address)?,
        of(facts.source_usdc_address)?,
    ))
}

/// The accounts to read for a swap: the wallet, its two token accounts, the price, and the route.
pub(super) fn swap_read_addresses(
    facts: &DirectionFacts,
    wallet: &str,
    swap: &MayanSwiftV2LocalSourceSwapInstruction,
) -> BridgeResult<Vec<String>> {
    let (source_account, usdc_account) = token_accounts(facts, wallet)?;
    let mut addresses: Vec<String> = Vec::new();
    for address in [
        wallet,
        &source_account,
        &usdc_account,
        SOLANA_EURC_PRICE_ACCOUNT,
    ]
    .into_iter()
    .chain(swap.accounts.iter().map(|account| account.pubkey.as_str()))
    {
        if !addresses.iter().any(|known| known == address) {
            addresses.push(address.to_owned());
        }
    }
    Ok(addresses)
}

fn read_account_start(value: &Value) -> BridgeResult<Option<AccountStart>> {
    if value.is_null() {
        return Ok(None);
    }
    let invalid = || local_error(BridgeErrorCode::SourceRpcInvalidResponse);
    let Some([Value::String(text), Value::String(encoding)]) = value
        .get("data")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
    else {
        return Err(invalid());
    };
    let data = if text.is_empty() {
        Vec::new()
    } else {
        decode_base64(text).map_err(|()| invalid())?
    };
    if encoding != "base64" || data.len() > SOLANA_ACCOUNT_READ_BYTES {
        return Err(invalid());
    }
    let owner = value
        .get("owner")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    Ok(Some(AccountStart {
        data,
        owner: canonical_solana_address(owner, BridgeErrorCode::SourceRpcInvalidResponse)?,
        executable: value
            .get("executable")
            .and_then(Value::as_bool)
            .ok_or_else(invalid)?,
        lamports: safe_json_u64(value.get("lamports"))?,
    }))
}

pub(super) fn read_account_starts(
    addresses: Vec<String>,
    values: &[Value],
) -> BridgeResult<AccountStarts> {
    let accounts = addresses.into_iter().zip(values);
    accounts
        .map(|(address, value)| Ok((address, read_account_start(value)?)))
        .collect()
}

/// Reads a `PriceUpdateV2` account of Pyth: checked in full, for EURC / USD, with eight decimals.
pub(super) fn read_pyth_price(accounts: &AccountStarts, now_seconds: u64) -> BridgeResult<u64> {
    let AccountStart { data, .. } = find(accounts, SOLANA_EURC_PRICE_ACCOUNT)
        .filter(|account| {
            account.owner == SOLANA_PYTH_RECEIVER_PROGRAM && account.data.len() >= 101
        })
        .ok_or_else(no_price)?;
    if bytes_to_hex(&data[..8]) != "22f123639d7ef4cd"
        || data[40] != 1
        || bytes_to_hex(&data[41..73]) != SOLANA_EURC_PRICE_FEED
        || data[89..93] != (-8_i32).to_le_bytes()
    {
        return Err(no_price());
    }
    let number = |start: usize| {
        let bytes = data[start..start + 8].try_into();
        bytes.map(i64::from_le_bytes).map_err(|_| no_price())
    };
    fresh_price(
        number(73)?,
        number(93)?,
        now_seconds,
        SOLANA_PRICE_MAX_AGE_SECONDS,
    )
}

fn read_token_amount(
    account: Option<&AccountStart>,
    mint: &str,
    wallet: &[u8],
) -> BridgeResult<u64> {
    let Some(AccountStart { data, owner, .. }) = account else {
        return Ok(0);
    };
    // The comparisons at the end would fail for a delegate (at 72) or a close authority (at 129).
    if owner != SOLANA_TOKEN_PROGRAM
        || data.len() != 165
        || decode_base58(mint, 32).as_deref() != Ok(&data[..32])
        || data[32..64] != *wallet
        || data[108] != 1
        || data[72..76] != [0; 4]
        || data[129..133] != [0; 4]
    {
        return Err(refusal("wallet-not-supported"));
    }
    read_u64_le(data, 64)
}

/// What the wallet must still hold at the end, before what an order may take of its SOL.
#[derive(Clone, Copy, Debug)]
pub(super) struct WalletRest {
    lamports: u64,
    source_amount: u64,
    usdc_amount: u64,
}

/// Checks the accounts of a route, and reads what the wallet holds. The programs of a route get
/// the wallet's signature. So a route may name only the reviewed programs, and no other account
/// of the wallet: no comparison at the end would see what happens there.
pub(super) fn read_wallet(
    facts: &DirectionFacts,
    wallet: &str,
    amount_in: u64,
    accounts: &AccountStarts,
) -> BridgeResult<WalletRest> {
    let (source_account, usdc_account) = token_accounts(facts, wallet)?;
    let key =
        decode_base58(wallet, 32).map_err(|()| local_error(BridgeErrorCode::LocalBuildInvalid))?;
    for (address, account) in accounts {
        let Some(account) = account else { continue };
        if [wallet, &source_account, &usdc_account].contains(&address.as_str()) {
            continue;
        }
        let allowed = if account.executable {
            SOLANA_ROUTE_PROGRAMS.contains(&address.as_str())
        } else {
            !account.data.windows(32).any(|bytes| bytes == key)
        };
        if !allowed {
            return Err(refusal("route-not-supported"));
        }
    }
    let no_funds = || refusal("insufficient-balance");
    let own = find(accounts, wallet).ok_or_else(no_funds)?;
    if own.owner != SOLANA_SYSTEM_PROGRAM || !own.data.is_empty() {
        return Err(refusal("wallet-not-supported"));
    }
    let source = find(accounts, &source_account);
    let source_amount = read_token_amount(source, facts.source_token_address, &key)?;
    let usdc = find(accounts, &usdc_account);
    let usdc_amount = read_token_amount(usdc, facts.source_usdc_address, &key)?;
    Ok(WalletRest {
        lamports: own.lamports.saturating_sub(SOLANA_LAMPORT_BUDGET),
        source_amount: source_amount.checked_sub(amount_in).ok_or_else(no_funds)?,
        usdc_amount,
    })
}

/// The last instructions of the transaction. They only compare. The whole transaction fails when
/// the wallet then holds less than it should, when somebody else owns, may spend from or may close
/// one of its two token accounts, or when the wallet is no plain account any more.
pub(super) fn make_wallet_checks(
    facts: &DirectionFacts,
    wallet: &str,
    rest: WalletRest,
) -> BridgeResult<[MayanSwiftV2LocalSourceSwapInstruction; 3]> {
    let (source_account, usdc_account) = token_accounts(facts, wallet)?;
    let compare = |address: &str, data: &[&[u8]]| {
        wrap_in_cpi_proxy(MayanSwiftV2LocalSourceSwapInstruction {
            program_id: SOLANA_LIGHTHOUSE_PROGRAM.to_owned(),
            accounts: vec![account(address, false, false)],
            data_base64: encode_base64(&data.concat()),
        })
    };
    // Four facts: the amount or more, no delegate, no close authority, and the owner of its address.
    let holds = |address: &str, amount: u64| {
        let facts = [4, 3, 0, 0, 7, 0, 0, 8];
        compare(address, &[&[10, 0, 4, 2], &write_u64_le(amount), &facts])
    };
    // Three facts: the lamports or more, no data, and the System program as the owner.
    let lamports = write_u64_le(rest.lamports);
    let plain = [4, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0];
    Ok([
        holds(&source_account, rest.source_amount),
        holds(&usdc_account, rest.usdc_amount),
        compare(wallet, &[&[6, 0, 3, 0], &lamports, &plain]),
    ])
}
