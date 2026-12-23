// The results of NEAR calls, and the checks that read them from JSON.

import { ErpcInvalidResponseError } from '../errors'

export const U64_MAX = 18_446_744_073_709_551_615n

export class NearJsonNumber {
  readonly value: string

  constructor(value: string) {
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(value)) {
      throw new ErpcInvalidResponseError()
    }
    this.value = value
    Object.freeze(this)
  }

  toString(): string { return this.value }
}

export type NearJsonPrimitive = boolean | null | string | NearJsonNumber
export type NearJsonValue =
  | NearJsonPrimitive
  | readonly NearJsonValue[]
  | { readonly [key: string]: NearJsonValue }

export interface NearSyncInfo {
  readonly latestBlockHash: string
  readonly latestBlockHeight: bigint
  readonly latestBlockTime: string
  readonly latestStateRoot: string
  readonly syncing: boolean
  readonly additional: Readonly<Record<string, NearJsonValue>>
}

export interface NearNodeVersion {
  readonly version: string
  readonly build: string
  readonly rustcVersion?: string
  readonly additional: Readonly<Record<string, NearJsonValue>>
}

export interface NearStatus {
  readonly chainId: string
  readonly genesisHash: string
  readonly latestProtocolVersion: bigint
  readonly protocolVersion: bigint
  readonly syncInfo: NearSyncInfo
  readonly version: NearNodeVersion
  readonly additional: Readonly<Record<string, NearJsonValue>>
}

export interface NearBlockHeader {
  readonly hash: string
  readonly height: bigint
  readonly prevHash: string
  readonly timestamp: bigint
  readonly timestampNanosec: string
  readonly gasPrice: string
  readonly totalSupply: string
  readonly additional: Readonly<Record<string, NearJsonValue>>
}

export interface NearBlockView {
  readonly author: string
  readonly header: NearBlockHeader
  readonly chunks: readonly NearJsonValue[]
  readonly additional: Readonly<Record<string, NearJsonValue>>
}

export interface NearAccountView {
  readonly amount: string
  readonly locked: string
  readonly codeHash: string
  readonly storageUsage: bigint
  readonly storagePaidAt?: bigint
  readonly blockHeight: bigint
  readonly blockHash: string
  readonly state?: string
  readonly bootstrapNonce?: bigint
  readonly globalContractAccountId?: string
  readonly globalContractHash?: string
  readonly additional: Readonly<Record<string, NearJsonValue>>
}

const invalid = (): ErpcInvalidResponseError => new ErpcInvalidResponseError()

const freezeValue = (value: NearJsonValue): NearJsonValue => {
  if (value instanceof NearJsonNumber || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    value.forEach((item) => freezeValue(item))
    return Object.freeze(value)
  }
  for (const item of Object.values(value)) freezeValue(item)
  return Object.freeze(value)
}

const objectValue = (value: NearJsonValue): Record<string, NearJsonValue> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || value instanceof NearJsonNumber) throw invalid()
  return value as Record<string, NearJsonValue>
}

const stringValue = (value: NearJsonValue | undefined): string => {
  if (typeof value !== 'string') throw invalid()
  return value
}

const booleanValue = (value: NearJsonValue | undefined): boolean => {
  if (typeof value !== 'boolean') throw invalid()
  return value
}

const bigintValue = (value: NearJsonValue | undefined): bigint => {
  if (!(value instanceof NearJsonNumber) || !/^(?:0|[1-9]\d*)$/u.test(value.value)) throw invalid()
  const result = BigInt(value.value)
  if (result > U64_MAX) throw invalid()
  return result
}

const optionalBigint = (object: Record<string, NearJsonValue>, key: string): bigint | undefined =>
  Object.prototype.hasOwnProperty.call(object, key)
    ? object[key] === null ? undefined : bigintValue(object[key])
    : undefined

const optionalString = (object: Record<string, NearJsonValue>, key: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(object, key)
    ? object[key] === null ? undefined : stringValue(object[key])
    : undefined

const requiredJson = (object: Record<string, NearJsonValue>, key: string): NearJsonValue => {
  const value = object[key]
  if (value === undefined) throw invalid()
  return value
}

const additional = (
  object: Record<string, NearJsonValue>,
  known: readonly string[],
): Readonly<Record<string, NearJsonValue>> => {
  const result: Record<string, NearJsonValue> = {}
  for (const [key, value] of Object.entries(object)) {
    if (known.includes(key)) continue
    Object.defineProperty(result, key, {
      configurable: true,
      enumerable: true,
      value: freezeValue(value),
      writable: true,
    })
  }
  return Object.freeze(result)
}

const decodeSyncInfo = (value: NearJsonValue): NearSyncInfo => {
  const object = objectValue(value)
  return Object.freeze({
    latestBlockHash: stringValue(object.latest_block_hash),
    latestBlockHeight: bigintValue(object.latest_block_height),
    latestBlockTime: stringValue(object.latest_block_time),
    latestStateRoot: stringValue(object.latest_state_root),
    syncing: booleanValue(object.syncing),
    additional: additional(object, [
      'latest_block_hash', 'latest_block_height', 'latest_block_time',
      'latest_state_root', 'syncing',
    ]),
  })
}

const decodeNodeVersion = (value: NearJsonValue): NearNodeVersion => {
  const object = objectValue(value)
  const rustcVersion = optionalString(object, 'rustc_version')
  return Object.freeze({
    version: stringValue(object.version),
    build: stringValue(object.build),
    ...(rustcVersion === undefined ? {} : { rustcVersion }),
    additional: additional(object, ['version', 'build', 'rustc_version']),
  })
}

export const decodeStatus = (value: NearJsonValue): NearStatus => {
  const object = objectValue(value)
  return Object.freeze({
    chainId: stringValue(object.chain_id),
    genesisHash: stringValue(object.genesis_hash),
    latestProtocolVersion: bigintValue(object.latest_protocol_version),
    protocolVersion: bigintValue(object.protocol_version),
    syncInfo: decodeSyncInfo(requiredJson(object, 'sync_info')),
    version: decodeNodeVersion(requiredJson(object, 'version')),
    additional: additional(object, [
      'chain_id', 'genesis_hash', 'latest_protocol_version',
      'protocol_version', 'sync_info', 'version',
    ]),
  })
}

const decodeHeader = (value: NearJsonValue): NearBlockHeader => {
  const object = objectValue(value)
  return Object.freeze({
    hash: stringValue(object.hash),
    height: bigintValue(object.height),
    prevHash: stringValue(object.prev_hash),
    timestamp: bigintValue(object.timestamp),
    timestampNanosec: stringValue(object.timestamp_nanosec),
    gasPrice: stringValue(object.gas_price),
    totalSupply: stringValue(object.total_supply),
    additional: additional(object, [
      'hash', 'height', 'prev_hash', 'timestamp', 'timestamp_nanosec',
      'gas_price', 'total_supply',
    ]),
  })
}

export const decodeBlock = (value: NearJsonValue): NearBlockView => {
  const object = objectValue(value)
  if (!Array.isArray(object.chunks)) throw invalid()
  return Object.freeze({
    author: stringValue(object.author),
    header: decodeHeader(requiredJson(object, 'header')),
    chunks: Object.freeze(object.chunks.map((item) => freezeValue(item))),
    additional: additional(object, ['author', 'header', 'chunks']),
  })
}

export const decodeAccount = (value: NearJsonValue): NearAccountView => {
  const object = objectValue(value)
  const storagePaidAt = optionalBigint(object, 'storage_paid_at')
  const state = optionalString(object, 'state')
  const bootstrapNonce = optionalBigint(object, 'bootstrap_nonce')
  const globalContractAccountId = optionalString(object, 'global_contract_account_id')
  const globalContractHash = optionalString(object, 'global_contract_hash')
  return Object.freeze({
    amount: stringValue(object.amount),
    locked: stringValue(object.locked),
    codeHash: stringValue(object.code_hash),
    storageUsage: bigintValue(object.storage_usage),
    ...(storagePaidAt === undefined ? {} : { storagePaidAt }),
    blockHeight: bigintValue(object.block_height),
    blockHash: stringValue(object.block_hash),
    ...(state === undefined ? {} : { state }),
    ...(bootstrapNonce === undefined ? {} : { bootstrapNonce }),
    ...(globalContractAccountId === undefined ? {} : { globalContractAccountId }),
    ...(globalContractHash === undefined ? {} : { globalContractHash }),
    additional: additional(object, [
      'amount', 'locked', 'code_hash', 'storage_usage', 'storage_paid_at',
      'block_height', 'block_hash', 'state', 'bootstrap_nonce',
      'global_contract_account_id', 'global_contract_hash',
    ]),
  })
}
