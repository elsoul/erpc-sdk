// Bounds what a source swap can do, whatever its route is: the least USDC against an independent
// price, and what a Solana wallet must still hold at the end of the transaction.

import type { BridgeCapability, MayanSwiftV2Quote } from '../bridge/types'
import { base58Decode, base58Encode, base64Encode } from '../shared/encoding'
import { isRecord } from '../shared/values'
import { associatedTokenAddress, canonicalSolanaAddress, uint64 } from './address'
import { bytesToHex } from './encoding'
import { writeUint64Le } from './order'
import { Refusal } from './refusal'
import { wrapInCpiProxy } from './solana_message'
import { decodeBase64 } from './source_swap_check'
import {
  ETHEREUM_PRICE_MAX_AGE_SECONDS,
  PRICE_ALLOWANCE_BPS,
  SOLANA_ACCOUNT_READ_BYTES,
  SOLANA_EURC_PRICE_ACCOUNT,
  SOLANA_EURC_PRICE_FEED,
  SOLANA_LAMPORT_BUDGET,
  SOLANA_LIGHTHOUSE_PROGRAM,
  SOLANA_PRICE_MAX_AGE_SECONDS,
  SOLANA_PYTH_RECEIVER_PROGRAM,
  SOLANA_ROUTE_PROGRAMS,
  SOLANA_SYSTEM_PROGRAM,
  SOLANA_TOKEN_PROGRAM,
  type MayanSwiftV2LocalSourceSwapInstruction,
} from './types'

/** Refuses a quote whose least USDC is too far below the price: an order is sure of no more. */
export const checkMinimum = (
  quote: MayanSwiftV2Quote,
  minimumIntermediateAmount: string,
  price: bigint,
): void => {
  const share = 10_000n - BigInt(quote.slippageBps) - PRICE_ALLOWANCE_BPS
  const wanted = uint64(quote.amountIn, true) * price * share
  if (uint64(minimumIntermediateAmount, true) * 100_000_000n * 10_000n < wanted) throw new Refusal('minimum-too-low')
}

/** A price in US dollars, with eight decimals. It is of no use when it is too old. */
const freshPrice = (value: bigint, publishedAt: bigint, maximumAgeSeconds: number): bigint => {
  const oldest = Math.floor(Date.now() / 1000) - maximumAgeSeconds
  if (value <= 0n || publishedAt < BigInt(oldest)) throw new Refusal('price-unavailable')
  return value
}

/** Reads the answer of `latestRoundData()`: the price is its second word, the time its fourth. */
export const readChainlinkPrice = (answer: unknown): bigint => {
  if (typeof answer !== 'string' || !/^0x[0-9a-fA-F]{320}$/u.test(answer)) throw new Refusal('price-unavailable')
  const word = (index: number): bigint => BigInt(`0x${answer.slice(2 + index * 64, 66 + index * 64)}`)
  const [value, publishedAt] = [word(1), word(3)]
  // Both fit into 63 bits. A negative price does not.
  if (value >> 63n !== 0n || publishedAt >> 63n !== 0n) throw new Refusal('price-unavailable')
  return freshPrice(value, publishedAt, ETHEREUM_PRICE_MAX_AGE_SECONDS)
}

/** The start of an account on Solana, or `null` when there is none at its address. */
interface AccountStart {
  readonly data: Uint8Array
  readonly owner: string
  readonly executable: boolean
  readonly lamports: bigint
}
export type AccountStarts = ReadonlyMap<string, AccountStart | null>

/** The accounts to read for a swap: the wallet, its two token accounts, the price, and the route. */
export const swapReadAddresses = (
  route: BridgeCapability,
  wallet: string,
  swap: MayanSwiftV2LocalSourceSwapInstruction,
): readonly string[] => [...new Set([
  wallet,
  associatedTokenAddress(wallet, route.sourceTokenAddress, false),
  associatedTokenAddress(wallet, route.sourceUsdcAddress, false),
  SOLANA_EURC_PRICE_ACCOUNT,
  ...swap.accounts.map((account) => account.pubkey),
])]

const readAccountStart = (value: unknown): AccountStart | null => {
  if (value === null) return null
  if (
    !isRecord(value) || !Array.isArray(value.data) || value.data.length !== 2 || value.data[1] !== 'base64' ||
    typeof value.executable !== 'boolean' ||
    typeof value.lamports !== 'number' || !Number.isSafeInteger(value.lamports) || value.lamports < 0
  ) throw new Error('account')
  return {
    data: decodeBase64(value.data[0], SOLANA_ACCOUNT_READ_BYTES),
    owner: canonicalSolanaAddress(value.owner),
    executable: value.executable,
    lamports: BigInt(value.lamports),
  }
}

export const readAccountStarts = (addresses: readonly string[], values: readonly unknown[]): AccountStarts =>
  new Map(addresses.map((address, index) => [address, readAccountStart(values[index])]))

const viewOf = (data: Uint8Array): DataView => new DataView(data.buffer, data.byteOffset, data.byteLength)

/** Reads a `PriceUpdateV2` account of Pyth: checked in full, for EURC / USD, with eight decimals. */
export const readPythPrice = (accounts: AccountStarts): bigint => {
  const account = accounts.get(SOLANA_EURC_PRICE_ACCOUNT)
  if (!account || account.owner !== SOLANA_PYTH_RECEIVER_PROGRAM || account.data.length < 101) throw new Refusal('price-unavailable')
  const { data } = account
  const view = viewOf(data)
  if (
    bytesToHex(data.slice(0, 8)) !== '22f123639d7ef4cd' || data[40] !== 1 ||
    bytesToHex(data.slice(41, 73)) !== SOLANA_EURC_PRICE_FEED || view.getInt32(89, true) !== -8
  ) throw new Refusal('price-unavailable')
  return freshPrice(view.getBigInt64(73, true), view.getBigInt64(93, true), SOLANA_PRICE_MAX_AGE_SECONDS)
}

const readTokenAmount = (account: AccountStart | null | undefined, mint: string, wallet: string): bigint => {
  if (!account) return 0n
  const { data, owner } = account
  if (
    owner !== SOLANA_TOKEN_PROGRAM || data.length !== 165 ||
    base58Encode(data.slice(0, 32)) !== mint || base58Encode(data.slice(32, 64)) !== wallet || data[108] !== 1
  ) throw new Refusal('wallet-not-supported')
  const view = viewOf(data)
  // The comparisons at the end would fail for a delegate or a close authority.
  if (view.getUint32(72, true) !== 0 || view.getUint32(129, true) !== 0) throw new Refusal('wallet-not-supported')
  return view.getBigUint64(64, true)
}

const contains = (data: Uint8Array, part: Uint8Array): boolean => {
  for (let start = 0; start + part.length <= data.length; start += 1) {
    if (part.every((byte, index) => byte === data[start + index])) return true
  }
  return false
}

/** What the wallet holds before the swap. */
export interface WalletBefore {
  readonly lamports: bigint
  readonly sourceAmount: bigint
  readonly usdcAmount: bigint
}

/**
 * Checks the accounts of a route, and reads what the wallet holds. The programs of a route get
 * the wallet's signature. So a route may name only the reviewed programs, and no other account
 * of the wallet: no comparison at the end would see what happens there.
 */
export const readWallet = (
  route: BridgeCapability,
  wallet: string,
  amountIn: bigint,
  accounts: AccountStarts,
): WalletBefore => {
  const sourceAccount = associatedTokenAddress(wallet, route.sourceTokenAddress, false)
  const usdcAccount = associatedTokenAddress(wallet, route.sourceUsdcAddress, false)
  const walletBytes = base58Decode(wallet)
  for (const [address, account] of accounts) {
    if (account === null || address === wallet || address === sourceAccount || address === usdcAccount) continue
    const allowed = account.executable
      ? SOLANA_ROUTE_PROGRAMS.includes(address)
      : !contains(account.data, walletBytes)
    if (!allowed) throw new Refusal('route-not-supported')
  }
  const own = accounts.get(wallet)
  if (!own) throw new Refusal('insufficient-balance')
  if (own.owner !== SOLANA_SYSTEM_PROGRAM || own.data.length !== 0) throw new Refusal('wallet-not-supported')
  const sourceAmount = readTokenAmount(accounts.get(sourceAccount), route.sourceTokenAddress, wallet)
  const usdcAmount = readTokenAmount(accounts.get(usdcAccount), route.sourceUsdcAddress, wallet)
  if (sourceAmount < amountIn) throw new Refusal('insufficient-balance')
  return { lamports: own.lamports, sourceAmount, usdcAmount }
}

/**
 * The last instructions of the transaction. They only compare. The whole transaction fails when
 * the wallet then holds less than it should, when somebody else owns, may spend from or may close
 * one of its two token accounts, or when the wallet is no plain account any more.
 */
export const makeWalletChecks = (
  route: BridgeCapability,
  wallet: string,
  before: WalletBefore,
  amountIn: bigint,
): readonly MayanSwiftV2LocalSourceSwapInstruction[] => {
  const compare = (account: string, data: readonly number[]): MayanSwiftV2LocalSourceSwapInstruction => wrapInCpiProxy({
    programId: SOLANA_LIGHTHOUSE_PROGRAM,
    accounts: [{ pubkey: account, isSigner: false, isWritable: false }],
    dataBase64: base64Encode(Uint8Array.from(data)),
  })
  // Four facts: the amount or more, no delegate, no close authority, and the owner of its address.
  const holds = (mint: string, amount: bigint) =>
    compare(associatedTokenAddress(wallet, mint, false), [10, 0, 4, 2, ...writeUint64Le(amount), 4, 3, 0, 0, 7, 0, 0, 8])
  const lamports = before.lamports > SOLANA_LAMPORT_BUDGET ? before.lamports - SOLANA_LAMPORT_BUDGET : 0n
  return [
    holds(route.sourceTokenAddress, before.sourceAmount - amountIn),
    holds(route.sourceUsdcAddress, before.usdcAmount),
    // Three facts: the lamports or more, no data, and the System program as the owner.
    compare(wallet, [6, 0, 3, 0, ...writeUint64Le(lamports), 4, 1, ...writeUint64Le(0n), 0, 3, 0, 0]),
  ]
}
