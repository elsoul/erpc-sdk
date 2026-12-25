// Checks the Solana instructions of a fetched source swap.

import { SOLANA_JUPITER_V6 } from '../bridge/request'
import type { BridgeCapability, MayanSwiftV2Quote } from '../bridge/types'
import { base64Decode } from '../shared/encoding'
import { isRecord } from '../shared/values'
import { associatedTokenAddress, canonicalSolanaAddress, uint64 } from './address'
import { bytesToHex } from './encoding'
import {
  MAX_SOLANA_SWAP_ACCOUNTS,
  MAX_SOLANA_SWAP_DATA_BYTES,
  SOLANA_ANCHOR_EVENT_AUTHORITY,
  SOLANA_ASSOCIATED_TOKEN_PROGRAM,
  SOLANA_COMPUTE_BUDGET_PROGRAM,
  SOLANA_ROUTE_V2_DISCRIMINATOR,
  SOLANA_SYSTEM_PROGRAM,
  SOLANA_TOKEN_PROGRAM,
  type MayanSwiftV2LocalSourceSwapInstruction,
  type MayanSwiftV2LocalSourceSwapInstructionAccount,
} from './types'

export const decodeBase64 = (value: unknown, maximumBytes = MAX_SOLANA_SWAP_DATA_BYTES): Uint8Array => {
  if (typeof value !== 'string' || value.length > Math.ceil(maximumBytes * 4 / 3) + 4) throw new Error('base64')
  const bytes = base64Decode(value)
  if (bytes === undefined || bytes.length > maximumBytes) throw new Error('base64')
  return bytes
}

export const instructionFromRaw = (value: unknown): MayanSwiftV2LocalSourceSwapInstruction => {
  if (!isRecord(value)) throw new Error('instruction')
  if (Object.keys(value).sort().join(',') !== 'accounts,data,programId') throw new Error('instruction')
  const programId = canonicalSolanaAddress(value.programId)
  if (!Array.isArray(value.accounts) || value.accounts.length > MAX_SOLANA_SWAP_ACCOUNTS) throw new Error('instruction')
  const accounts = value.accounts.map((account) => {
    if (!isRecord(account)) throw new Error('account')
    if (Object.keys(account).sort().join(',') !== 'isSigner,isWritable,pubkey' || typeof account.isSigner !== 'boolean' || typeof account.isWritable !== 'boolean') throw new Error('account')
    return {
      pubkey: canonicalSolanaAddress(account.pubkey),
      isSigner: account.isSigner,
      isWritable: account.isWritable,
    }
  })
  const dataBase64 = value.data
  decodeBase64(dataBase64)
  return { programId, accounts, dataBase64: dataBase64 as string }
}

export const encodeInstructionData = (value: string): Uint8Array => decodeBase64(value)

const accountAt = (instruction: MayanSwiftV2LocalSourceSwapInstruction, index: number): MayanSwiftV2LocalSourceSwapInstructionAccount => {
  const value = instruction.accounts[index]
  if (!value) throw new Error('account')
  return value
}

const assertAccount = (
  account: MayanSwiftV2LocalSourceSwapInstructionAccount,
  pubkey: string,
  isSigner: boolean,
  isWritable: boolean,
): void => {
  if (account.pubkey !== pubkey || account.isSigner !== isSigner || account.isWritable !== isWritable) {
    throw new Error('account')
  }
}

export const validateComputeInstructions = (
  instructions: readonly MayanSwiftV2LocalSourceSwapInstruction[],
): void => {
  if (instructions.length > 2) throw new Error('compute')
  const tags = new Set<number>()
  for (const instruction of instructions) {
    if (instruction.programId !== SOLANA_COMPUTE_BUDGET_PROGRAM || instruction.accounts.length !== 0) throw new Error('compute')
    const data = encodeInstructionData(instruction.dataBase64)
    const tag = data[0]
    if (tag !== 2 && tag !== 3 || tags.has(tag)) throw new Error('compute')
    tags.add(tag)
    if (tag === 2) {
      if (data.length !== 5 || new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(1, true) > 1_400_000) throw new Error('compute')
    } else if (data.length !== 9 || new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(1, true) > 100_000n) {
      throw new Error('compute')
    }
  }
}

export const validateAtaSetup = (
  instructions: readonly MayanSwiftV2LocalSourceSwapInstruction[],
  swapperAddress: string,
  stateAddress: string,
  sourceUsdcAddress: string,
): void => {
  if (instructions.length === 0 || instructions.length > 2) throw new Error('setup')
  const tokenProgram = SOLANA_TOKEN_PROGRAM
  const owners = new Set<string>()
  for (const instruction of instructions) {
    if (instruction.programId !== SOLANA_ASSOCIATED_TOKEN_PROGRAM || instruction.accounts.length !== 6) throw new Error('setup')
    const payer = accountAt(instruction, 0)
    assertAccount(payer, swapperAddress, true, true)
    const owner = accountAt(instruction, 2).pubkey
    if (owner !== swapperAddress && owner !== stateAddress) throw new Error('setup')
    if (owners.has(owner)) throw new Error('setup')
    owners.add(owner)
    const expectedAta = associatedTokenAddress(owner, sourceUsdcAddress, owner === stateAddress)
    assertAccount(accountAt(instruction, 2), owner, false, false)
    assertAccount(accountAt(instruction, 1), expectedAta, false, true)
    assertAccount(accountAt(instruction, 3), sourceUsdcAddress, false, false)
    assertAccount(accountAt(instruction, 4), SOLANA_SYSTEM_PROGRAM, false, false)
    assertAccount(accountAt(instruction, 5), tokenProgram, false, false)
    const data = encodeInstructionData(instruction.dataBase64)
    if (data.length !== 0 && (data.length !== 1 || data[0] !== 1)) throw new Error('setup')
  }
  if (!owners.has(stateAddress)) throw new Error('setup')
}

/**
 * Checks what an order depends on: who signs, how much EURC goes from which account, and where the
 * USDC arrives. The pools between them are the provider's choice. The order's own minimum and the
 * comparisons at the end of the transaction bound what a route can do.
 */
export const validateJupiterInstruction = (
  instruction: MayanSwiftV2LocalSourceSwapInstruction,
  route: BridgeCapability,
  quote: MayanSwiftV2Quote,
  stateTokenAccount: string,
  swapperAddress: string,
  minimumIntermediateAmount: string,
): void => {
  if (instruction.programId !== SOLANA_JUPITER_V6) throw new Error('jupiter')
  const head: readonly (readonly [string, boolean, boolean])[] = [
    [swapperAddress, true, false],
    [associatedTokenAddress(swapperAddress, route.sourceTokenAddress, false), false, true],
    [associatedTokenAddress(swapperAddress, route.sourceUsdcAddress, false), false, true],
    [route.sourceTokenAddress, false, false],
    [route.sourceUsdcAddress, false, false],
    [SOLANA_TOKEN_PROGRAM, false, false],
    [SOLANA_TOKEN_PROGRAM, false, false],
    [stateTokenAccount, false, true],
    [SOLANA_ANCHOR_EVENT_AUTHORITY, false, false],
    [SOLANA_JUPITER_V6, false, false],
  ]
  for (const [index, [pubkey, isSigner, isWritable]] of head.entries()) {
    assertAccount(accountAt(instruction, index), pubkey, isSigner, isWritable)
  }
  if (instruction.accounts.slice(head.length).some((account) => account.isSigner)) throw new Error('jupiter')
  const data = encodeInstructionData(instruction.dataBase64)
  if (data.length < 34 || bytesToHex(data.slice(0, 8)) !== SOLANA_ROUTE_V2_DISCRIMINATOR) throw new Error('jupiter')
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const inputAmount = view.getBigUint64(8, true)
  const quotedOutput = view.getBigUint64(16, true)
  const slippageBps = view.getUint16(24, true)
  // Two fees, of two bytes each: of the platform, and on a better price than the quoted one.
  const routeFees = view.getUint32(26, true)
  if (inputAmount !== uint64(quote.amountIn, true) || quotedOutput < uint64(minimumIntermediateAmount, true) || routeFees !== 0 || slippageBps > 10_000) throw new Error('jupiter')
}
