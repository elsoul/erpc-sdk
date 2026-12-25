// Makes the Solana instructions of an order, and compiles them into a v0 message.

import { SOLANA_SWIFT_PROGRAM } from '../bridge/request'
import type { BridgeCapability, MayanSwiftV2Quote } from '../bridge/types'
import { base58Decode, base64Encode } from '../shared/encoding'
import {
  associatedTokenAddress,
  canonicalSolanaAddress,
  nativeAddressBytes,
  uint64,
} from './address'
import { concatBytes, hexToBytes } from './encoding'
import { swiftRandom, writeUint16Le, writeUint64Le, zero32 } from './order'
import { Refusal } from './refusal'
import { encodeInstructionData } from './source_swap_check'
import {
  MAX_LOOKUP_TABLES,
  MAX_SOLANA_TRANSACTION_BYTES,
  SOLANA_ASSOCIATED_TOKEN_PROGRAM,
  SOLANA_COMPUTE_BUDGET_PROGRAM,
  SOLANA_CPI_PROXY_PROGRAM,
  SOLANA_FEE_MANAGER_PROGRAM,
  SOLANA_INIT_ORDER_DISCRIMINATOR,
  SOLANA_SYSTEM_PROGRAM,
  SOLANA_SYSVAR_RENT,
  SOLANA_TOKEN_PROGRAM,
  type MayanSwiftV2LocalSourceSwapInstruction,
} from './types'

export const wrapInCpiProxy = (
  instruction: MayanSwiftV2LocalSourceSwapInstruction,
): MayanSwiftV2LocalSourceSwapInstruction => ({
  programId: SOLANA_CPI_PROXY_PROGRAM,
  accounts: [
    { pubkey: instruction.programId, isSigner: false, isWritable: false },
    ...instruction.accounts,
  ],
  dataBase64: instruction.dataBase64,
})

export const makeAtaInstruction = (
  swapperAddress: string,
  owner: string,
  mint: string,
  allowOwnerOffCurve: boolean,
): MayanSwiftV2LocalSourceSwapInstruction => ({
  programId: SOLANA_ASSOCIATED_TOKEN_PROGRAM,
  accounts: [
    { pubkey: swapperAddress, isSigner: true, isWritable: true },
    { pubkey: associatedTokenAddress(owner, mint, allowOwnerOffCurve), isSigner: false, isWritable: true },
    { pubkey: owner, isSigner: false, isWritable: false },
    { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: SOLANA_SYSTEM_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: SOLANA_TOKEN_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: SOLANA_SYSVAR_RENT, isSigner: false, isWritable: false },
  ],
  dataBase64: 'AQ==',
})

export const makeSplTransferInstruction = (
  source: string,
  destination: string,
  owner: string,
  amount: bigint,
): MayanSwiftV2LocalSourceSwapInstruction => ({
  programId: SOLANA_TOKEN_PROGRAM,
  accounts: [
    { pubkey: source, isSigner: false, isWritable: true },
    { pubkey: destination, isSigner: false, isWritable: true },
    { pubkey: owner, isSigner: true, isWritable: false },
  ],
  dataBase64: base64Encode(Uint8Array.from([3, ...writeUint64Le(amount)])),
})

export const makeComputeUnitPriceInstruction = (
  microLamports: bigint,
): MayanSwiftV2LocalSourceSwapInstruction => ({
  programId: SOLANA_COMPUTE_BUDGET_PROGRAM,
  accounts: [],
  dataBase64: base64Encode(Uint8Array.from([3, ...writeUint64Le(microLamports)])),
})

export const makeSwiftInitInstruction = (
  quote: MayanSwiftV2Quote,
  route: BridgeCapability,
  swapperAddress: string,
  destinationAddress: string,
  stateAddress: string,
  stateTokenAccount: string,
  minimumIntermediateAmount: string,
  cancelFee: bigint,
  refundFee: bigint,
  submitFee: bigint,
  mode: number,
  orderNonce: string,
): MayanSwiftV2LocalSourceSwapInstruction => {
  const relayerAccount = associatedTokenAddress(swapperAddress, route.sourceUsdcAddress, false)
  const data = new Uint8Array(198)
  data.set(hexToBytes(`0x${SOLANA_INIT_ORDER_DISCRIMINATOR}`), 0)
  data.set(writeUint64Le(uint64(minimumIntermediateAmount, true)), 8)
  data[16] = 0
  data.set(writeUint64Le(submitFee), 17)
  data.set(nativeAddressBytes(destinationAddress, route.destinationChainId), 25)
  data.set(writeUint16Le(route.destinationWormholeChainId), 57)
  data.set(nativeAddressBytes(route.destinationTokenAddress, route.destinationChainId), 59)
  data.set(writeUint64Le(uint64(quote.minimumAmountOut, true)), 91)
  data.set(writeUint64Le(0n), 99)
  data.set(writeUint64Le(cancelFee), 107)
  data.set(writeUint64Le(refundFee), 115)
  data.set(writeUint64Le(uint64(quote.deadline, true)), 123)
  data.set(zero32(), 131)
  data[163] = 0
  data[164] = 0
  data[165] = mode
  data.set(swiftRandom(quote.quoteId, orderNonce), 166)
  const accounts = [
    { pubkey: swapperAddress, isSigner: false, isWritable: false },
    { pubkey: swapperAddress, isSigner: true, isWritable: true },
    { pubkey: stateAddress, isSigner: false, isWritable: true },
    { pubkey: stateTokenAccount, isSigner: false, isWritable: true },
    { pubkey: relayerAccount, isSigner: false, isWritable: true },
    { pubkey: SOLANA_SWIFT_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: route.sourceUsdcAddress, isSigner: false, isWritable: false },
    { pubkey: SOLANA_FEE_MANAGER_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: SOLANA_TOKEN_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: SOLANA_SYSTEM_PROGRAM, isSigner: false, isWritable: false },
  ] as const
  return {
    programId: SOLANA_SWIFT_PROGRAM,
    accounts,
    dataBase64: base64Encode(data),
  }
}

const encodeShortVec = (value: number): Uint8Array => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff) throw new Error('shortvec')
  const bytes: number[] = []
  let current = value
  do {
    let element = current & 0x7f
    current >>>= 7
    if (current !== 0) element |= 0x80
    bytes.push(element)
  } while (current !== 0)
  return Uint8Array.from(bytes)
}

interface KeyMeta {
  signer: boolean
  writable: boolean
  invoked: boolean
}

interface CompiledInstruction {
  readonly programIdIndex: number
  readonly accountKeyIndexes: readonly number[]
  readonly data: Uint8Array
}

export interface LocalLookupTable {
  readonly address: string
  readonly addresses: readonly string[]
}

interface AddressTableLookup {
  readonly accountKey: string
  readonly writableIndexes: readonly number[]
  readonly readonlyIndexes: readonly number[]
}

export const compileSolanaV0 = (
  payer: string,
  recentBlockhash: string,
  instructions: readonly MayanSwiftV2LocalSourceSwapInstruction[],
  lookupTables: readonly LocalLookupTable[],
): { readonly transactionBase64: string; readonly lookupTableLookups: readonly AddressTableLookup[] } => {
  const keyMeta = new Map<string, KeyMeta>()
  const getOrInsert = (address: string): KeyMeta => {
    const existing = keyMeta.get(address)
    if (existing) return existing
    const value = { signer: false, writable: false, invoked: false }
    keyMeta.set(address, value)
    return value
  }
  const payerMeta = getOrInsert(payer)
  payerMeta.signer = true
  payerMeta.writable = true
  for (const instruction of instructions) {
    getOrInsert(instruction.programId).invoked = true
    for (const account of instruction.accounts) {
      const meta = getOrInsert(account.pubkey)
      meta.signer ||= account.isSigner
      meta.writable ||= account.isWritable
    }
  }
  const lookupTableLookups: AddressTableLookup[] = []
  const writableLookupKeys: string[] = []
  const readonlyLookupKeys: string[] = []
  for (const table of lookupTables) {
    const writableIndexes: number[] = []
    const readonlyIndexes: number[] = []
    for (const [address, meta] of [...keyMeta.entries()]) {
      if (meta.signer || meta.invoked || !meta.writable) continue
      const index = table.addresses.indexOf(address)
      if (index >= 0) {
        if (index > 255) throw new Error('ALT index')
        writableIndexes.push(index)
        writableLookupKeys.push(address)
        keyMeta.delete(address)
      }
    }
    for (const [address, meta] of [...keyMeta.entries()]) {
      if (meta.signer || meta.invoked || meta.writable) continue
      const index = table.addresses.indexOf(address)
      if (index >= 0) {
        if (index > 255) throw new Error('ALT index')
        readonlyIndexes.push(index)
        readonlyLookupKeys.push(address)
        keyMeta.delete(address)
      }
    }
    if (writableIndexes.length > 0 || readonlyIndexes.length > 0) {
      lookupTableLookups.push({ accountKey: table.address, writableIndexes, readonlyIndexes })
    }
  }
  if (keyMeta.size > 256 || lookupTableLookups.length > MAX_LOOKUP_TABLES) throw new Error('account keys')
  const entries = [...keyMeta.entries()]
  const writableSigners = entries.filter(([, meta]) => meta.signer && meta.writable)
  const readonlySigners = entries.filter(([, meta]) => meta.signer && !meta.writable)
  const writableNonSigners = entries.filter(([, meta]) => !meta.signer && meta.writable)
  const readonlyNonSigners = entries.filter(([, meta]) => !meta.signer && !meta.writable)
  if (writableSigners.length !== 1 || readonlySigners.length !== 0 || writableSigners[0]?.[0] !== payer) throw new Error('payer')
  const staticKeys = [
    ...writableSigners.map(([address]) => address),
    ...readonlySigners.map(([address]) => address),
    ...writableNonSigners.map(([address]) => address),
    ...readonlyNonSigners.map(([address]) => address),
  ]
  const allKeys = [...staticKeys, ...writableLookupKeys, ...readonlyLookupKeys]
  if (allKeys.length > 256) throw new Error('account index')
  const keyIndexes = new Map(allKeys.map((address, index) => [address, index]))
  const compiled = instructions.map((instruction): CompiledInstruction => {
    const programIdIndex = keyIndexes.get(instruction.programId)
    if (programIdIndex === undefined) throw new Error('program index')
    const accountKeyIndexes = instruction.accounts.map((account) => {
      const index = keyIndexes.get(account.pubkey)
      if (index === undefined) throw new Error('account index')
      return index
    })
    return { programIdIndex, accountKeyIndexes, data: encodeInstructionData(instruction.dataBase64) }
  })
  const header = Uint8Array.from([
    writableSigners.length + readonlySigners.length,
    readonlySigners.length,
    readonlyNonSigners.length,
  ])
  const compiledInstructionBytes = concatBytes(
    encodeShortVec(compiled.length),
    ...compiled.map((instruction) => concatBytes(
      Uint8Array.from([instruction.programIdIndex]),
      encodeShortVec(instruction.accountKeyIndexes.length),
      Uint8Array.from(instruction.accountKeyIndexes),
      encodeShortVec(instruction.data.length),
      instruction.data,
    )),
  )
  const lookupBytes = concatBytes(
    encodeShortVec(lookupTableLookups.length),
    ...lookupTableLookups.map((lookup) => concatBytes(
      base58Decode(lookup.accountKey),
      encodeShortVec(lookup.writableIndexes.length),
      Uint8Array.from(lookup.writableIndexes),
      encodeShortVec(lookup.readonlyIndexes.length),
      Uint8Array.from(lookup.readonlyIndexes),
    )),
  )
  const message = concatBytes(
    Uint8Array.from([0x80]),
    header,
    encodeShortVec(staticKeys.length),
    ...staticKeys.map((address) => base58Decode(address)),
    base58Decode(canonicalSolanaAddress(recentBlockhash)),
    compiledInstructionBytes,
    lookupBytes,
  )
  const requiredSignatures = writableSigners.length + readonlySigners.length
  const transaction = concatBytes(
    encodeShortVec(requiredSignatures),
    new Uint8Array(requiredSignatures * 64),
    message,
  )
  if (transaction.length > MAX_SOLANA_TRANSACTION_BYTES) throw new Refusal('transaction-too-large')
  return {
    transactionBase64: base64Encode(transaction),
    lookupTableLookups,
  }
}
