// Checks the Solana instructions of a fetched source swap.

import type { MayanSwiftV2Quote } from '../bridge/types'
import { associatedTokenAddress, canonicalSolanaAddress, uint64 } from './address'
import { bytesToHex } from './encoding'
import { rawAddressEquals } from './route'
import {
  MAX_SOLANA_SWAP_ACCOUNTS,
  MAX_SOLANA_SWAP_DATA_BYTES,
  SOLANA_ANCHOR_EVENT_AUTHORITY,
  SOLANA_ASSOCIATED_TOKEN_PROGRAM,
  SOLANA_COMPUTE_BUDGET_PROGRAM,
  SOLANA_JUPITER_V6,
  SOLANA_RAYDIUM_CLMM_POOL,
  SOLANA_RAYDIUM_CLMM_PROGRAM,
  SOLANA_ROUTE_V2_DISCRIMINATOR,
  SOLANA_ROUTE_V2_RAYDIUM_TAIL,
  SOLANA_ROUTE_V2_WHIRLPOOL_TAIL,
  SOLANA_SYSTEM_PROGRAM,
  SOLANA_TOKEN_PROGRAM,
  SOLANA_WHIRLPOOL_POOL,
  SOLANA_WHIRLPOOL_PROGRAM,
  type LocalCapability,
  type MayanSwiftV2LocalSourceSwapInstruction,
  type MayanSwiftV2LocalSourceSwapInstructionAccount,
} from './types'

export const base64Decode = (value: unknown, maximumBytes = MAX_SOLANA_SWAP_DATA_BYTES): Uint8Array => {
  if (typeof value !== 'string' || value.length > Math.ceil(maximumBytes * 4 / 3) + 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)) throw new Error('base64')
  const bytes = Uint8Array.from(Buffer.from(value, 'base64'))
  if (bytes.length > maximumBytes || Buffer.from(bytes).toString('base64') !== value) throw new Error('base64')
  return bytes
}

export const instructionFromRaw = (value: unknown): MayanSwiftV2LocalSourceSwapInstruction => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('instruction')
  const source = value as Record<string, unknown>
  if (Object.keys(source).sort().join(',') !== 'accounts,data,programId') throw new Error('instruction')
  const programId = canonicalSolanaAddress(source.programId)
  if (!Array.isArray(source.accounts) || source.accounts.length > MAX_SOLANA_SWAP_ACCOUNTS) throw new Error('instruction')
  const accounts = source.accounts.map((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('account')
    const account = entry as Record<string, unknown>
    if (Object.keys(account).sort().join(',') !== 'isSigner,isWritable,pubkey' || typeof account.isSigner !== 'boolean' || typeof account.isWritable !== 'boolean') throw new Error('account')
    return {
      pubkey: canonicalSolanaAddress(account.pubkey),
      isSigner: account.isSigner,
      isWritable: account.isWritable,
    }
  })
  const dataBase64 = source.data
  base64Decode(dataBase64)
  return { programId, accounts, dataBase64: dataBase64 as string }
}

export const encodeInstructionData = (value: string): Uint8Array => base64Decode(value)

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

export const validateJupiterInstruction = (
  instruction: MayanSwiftV2LocalSourceSwapInstruction,
  route: LocalCapability,
  quote: MayanSwiftV2Quote,
  stateTokenAccount: string,
  swapperAddress: string,
  minimumIntermediateAmount: string,
  sourceSwapRaw: Record<string, unknown>,
): void => {
  if (instruction.programId !== SOLANA_JUPITER_V6 || instruction.accounts.length < 8 || instruction.accounts.length > MAX_SOLANA_SWAP_ACCOUNTS) throw new Error('jupiter')
  const data = encodeInstructionData(instruction.dataBase64)
  if (bytesToHex(data.slice(0, 8)) !== SOLANA_ROUTE_V2_DISCRIMINATOR) throw new Error('jupiter')
  const quoteResponse = sourceSwapRaw.quoteResponse
  if (quoteResponse === null || typeof quoteResponse !== 'object' || Array.isArray(quoteResponse)) throw new Error('jupiter')
  const quoteResponseRaw = (quoteResponse as Record<string, unknown>).raw
  if (quoteResponseRaw === null || typeof quoteResponseRaw !== 'object' || Array.isArray(quoteResponseRaw)) throw new Error('jupiter')
  const routePlan = (quoteResponseRaw as Record<string, unknown>).routePlan
  if (!Array.isArray(routePlan) || routePlan.length !== 1) throw new Error('jupiter')
  const swapInfo = (routePlan[0] as Record<string, unknown> | undefined)?.swapInfo
  if (swapInfo === null || typeof swapInfo !== 'object' || Array.isArray(swapInfo)) throw new Error('jupiter')
  const swapInfoRecord = swapInfo as Record<string, unknown>
  const quoteResponseRecord = quoteResponse as Record<string, unknown>
  const quoteResponseRawRecord = quoteResponseRaw as Record<string, unknown>
  if (
    !rawAddressEquals(quoteResponseRecord.inputMint, route.sourceTokenAddress) ||
    !rawAddressEquals(quoteResponseRecord.outputMint, route.sourceUsdcAddress) ||
    !rawAddressEquals(quoteResponseRawRecord.inputMint, route.sourceTokenAddress) ||
    !rawAddressEquals(quoteResponseRawRecord.outputMint, route.sourceUsdcAddress) ||
    !rawAddressEquals(swapInfoRecord.inputMint, route.sourceTokenAddress) ||
    !rawAddressEquals(swapInfoRecord.outputMint, route.sourceUsdcAddress) ||
    typeof swapInfoRecord.inAmount !== 'string' ||
    typeof swapInfoRecord.outAmount !== 'string' ||
    uint64(swapInfoRecord.inAmount, true) !== uint64(quote.amountIn, true) ||
    uint64(swapInfoRecord.outAmount, true) < uint64(minimumIntermediateAmount, true)
  ) throw new Error('jupiter')
  const label = (swapInfo as Record<string, unknown>).label
  const expectedTail = label === 'Whirlpool'
    ? SOLANA_ROUTE_V2_WHIRLPOOL_TAIL
    : label === 'Raydium CLMM'
      ? SOLANA_ROUTE_V2_RAYDIUM_TAIL
      : null
  if (expectedTail === null || data.length !== 28 + expectedTail.length / 2 || bytesToHex(data.slice(28)) !== expectedTail) throw new Error('jupiter')
  const expectedAccountCount = label === 'Whirlpool' ? 22 : 25
  const expectedAccounts: readonly (readonly [string, boolean, boolean])[] = label === 'Whirlpool'
    ? [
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
        [SOLANA_WHIRLPOOL_PROGRAM, false, false],
        [SOLANA_TOKEN_PROGRAM, false, false],
        [swapperAddress, false, false],
        [SOLANA_WHIRLPOOL_POOL, false, true],
        [associatedTokenAddress(swapperAddress, route.sourceUsdcAddress, false), false, true],
        ['6i68TM44UYSawGAS4Bx1vX31Af7QNZaRNBLUbc4r8exB', false, true],
        [associatedTokenAddress(swapperAddress, route.sourceTokenAddress, false), false, true],
        ['8aq9zUXe37KLtXSaEYt7oq65oNAJiu1my2kRNMRPhTD5', false, true],
        ['7qscKXFXCd1WQinZJvSDLsGLTTEwjmd88a871pz2V3Ja', false, true],
        ['CaohZGaBaLmXyFQ4cLc83wGZTET7Mt9xMtUqR9EGaMHF', false, true],
        ['7Mr4WYMiGPAXkyt9ePsHHmV6ust3U6dHwBmyfMRiHPA7', false, true],
        ['9BjNZYSCZ3ac3XUYVKte4YYtmBGd7ATKfRshTGN99NxQ', false, false],
      ]
    : [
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
        [SOLANA_RAYDIUM_CLMM_PROGRAM, false, false],
        [swapperAddress, false, false],
        ['9iFER3bpjf1PTTCQCfTRu17EJgvsxo9pVyA9QWwEuX4x', false, false],
        [SOLANA_RAYDIUM_CLMM_POOL, false, true],
        [associatedTokenAddress(swapperAddress, route.sourceTokenAddress, false), false, true],
        [associatedTokenAddress(swapperAddress, route.sourceUsdcAddress, false), false, true],
        ['GFwsANMCPK8W3WhqTnwVP8JiwHaAr3cNDe5TJqgHHSPe', false, true],
        ['ECw2X1TYbsrqFgdiYApNpn2ggznbj8pL5tREpY9Fb8jY', false, true],
        ['2UQncszfVU7igwDiGN3jq2sUKzziLxDZqNsJEXzEob5x', false, true],
        [SOLANA_TOKEN_PROGRAM, false, false],
        ['BVvv13QAQjPYKTWrpX7wQbhBAu3pbWwTb8P9SAqgRNKQ', false, true],
        ['4HSR9WBSHgw7n5V8WGYYhLW8g92RPSrgnf2CHzbeQrrr', false, true],
        ['HssFpWsQcNbJXBro1NVWCFAYEh8jp6NJV2nyFhE1zMGj', false, true],
        ['DKcmVcrXuiF5FZre6h8GqurR2sKChUGBakxdTX7dSDw9', false, true],
        [SOLANA_JUPITER_V6, false, false],
      ]
  const expectedPool = label === 'Whirlpool' ? SOLANA_WHIRLPOOL_POOL : SOLANA_RAYDIUM_CLMM_POOL
  if (instruction.accounts.length !== expectedAccountCount || expectedAccounts.length !== instruction.accounts.length) throw new Error('jupiter')
  for (const [index, [pubkey, isSigner, isWritable]] of expectedAccounts.entries()) {
    assertAccount(accountAt(instruction, index), pubkey, isSigner, isWritable)
  }
  if (typeof swapInfoRecord.ammKey !== 'string' || swapInfoRecord.ammKey !== expectedPool) throw new Error('jupiter')
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const inputAmount = view.getBigUint64(8, true)
  const quotedOutput = view.getBigUint64(16, true)
  const slippageBps = view.getUint16(24, true)
  const platformBps = view.getUint16(26, true)
  if (inputAmount !== uint64(quote.amountIn, true) || quotedOutput < uint64(minimumIntermediateAmount, true) || platformBps !== 0 || slippageBps > 10_000) throw new Error('jupiter')
}
