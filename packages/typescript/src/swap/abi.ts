// Reads and writes the hex words of an Ethereum call, and sends one RPC request.

import { DEX_CHAIN_IDS } from '../dex_catalog'
import type { RpcSendOptions } from '../rpc/types'
import { HEX_BYTES } from '../shared/encoding'
import { isRecord } from '../shared/values'
import type { HttpJsonRpcTransport } from '../transport/http'
import {
  executionFail,
  swapFail,
  type SwapExecutionErrorCode,
  type SwapQuoteErrorCode,
} from './errors'
import {
  HEX_QUANTITY,
  LOWERCASE_EVM_ADDRESS,
  NONNEGATIVE_DECIMAL,
  UINT112_MAX,
  UINT256_MAX,
  UINT32_MAX,
} from './request'
import type { Header, Reserves } from './types'

export const ensureUint256 = (
  value: bigint,
  code: SwapQuoteErrorCode = 'SWAP_ARITHMETIC',
): bigint => {
  if (value < 0n || value > UINT256_MAX) swapFail(code)
  return value
}

const parseHexQuantity = (
  value: unknown,
  code: SwapQuoteErrorCode = 'SWAP_INVALID_POOL_STATE',
): bigint => {
  if (typeof value !== 'string') swapFail(code)
  if (value.length > 66 || !HEX_QUANTITY.test(value)) swapFail(code)
  let parsed: bigint
  try {
    parsed = BigInt(value)
  } catch {
    swapFail(code)
  }
  return ensureUint256(parsed, code)
}

/** The hex of `value` in lower case, or undefined when it is not whole bytes or has another length. */
const hexBytes = (value: unknown, expectedBytes?: number): string | undefined =>
  typeof value === 'string' &&
  HEX_BYTES.test(value) &&
  (expectedBytes === undefined || value.length === expectedBytes * 2 + 2)
    ? value.toLowerCase()
    : undefined

export const parseHexBytes = (
  value: unknown,
  expectedBytes?: number,
  code: SwapQuoteErrorCode = 'SWAP_INVALID_POOL_STATE',
): string => hexBytes(value, expectedBytes) ?? swapFail(code)

export const parseDecimalQuantity = (
  value: unknown,
  code: SwapQuoteErrorCode = 'SWAP_INVALID_POOL_STATE',
): bigint => {
  if (typeof value !== 'string') swapFail(code)
  if (value.length > 78 || !NONNEGATIVE_DECIMAL.test(value)) swapFail(code)
  let parsed: bigint
  try {
    parsed = BigInt(value)
  } catch {
    swapFail(code)
  }
  return ensureUint256(parsed, code)
}

/** The address in a 32-byte word, or undefined when the word holds more than an address. */
const addressInWord = (word: string): string | undefined =>
  /^0x0{24}[0-9a-f]{40}$/u.test(word) ? `0x${word.slice(26)}` : undefined

export const addressWord = (value: unknown): string =>
  addressInWord(parseHexBytes(value, 32)) ?? swapFail('SWAP_INVALID_POOL_STATE')

const uintWord = (value: string, maximum: bigint = UINT256_MAX): bigint => {
  const bytes = parseHexBytes(value, 32)
  const parsed = BigInt(`0x${bytes.slice(2)}`)
  if (parsed > maximum) swapFail('SWAP_INVALID_POOL_STATE')
  return parsed
}

export const parseExecutionHexBytes = (
  value: unknown,
  expectedBytes?: number,
  code: SwapExecutionErrorCode = 'SWAP_INVALID_SIMULATION',
): string => hexBytes(value, expectedBytes) ?? executionFail(code)

export const executionAddressWord = (
  value: unknown,
  code: SwapExecutionErrorCode = 'SWAP_INVALID_SIMULATION',
): string => addressInWord(parseExecutionHexBytes(value, 32, code)) ?? executionFail(code)

export const executionUintWord = (
  value: unknown,
  code: SwapExecutionErrorCode = 'SWAP_INVALID_SIMULATION',
): bigint => {
  const bytes = parseExecutionHexBytes(value, 32, code)
  try {
    return BigInt(`0x${bytes.slice(2)}`)
  } catch {
    executionFail(code)
  }
}

export const executionUintArrayOfTwo = (
  value: unknown,
): readonly [bigint, bigint] => {
  const bytes = parseExecutionHexBytes(value)
  const payload = bytes.slice(2)
  if (payload.length % 64 !== 0 || payload.length < 256) {
    executionFail('SWAP_INVALID_SIMULATION')
  }
  const offset = BigInt(`0x${payload.slice(0, 64)}`)
  const length = BigInt(`0x${payload.slice(64, 128)}`)
  if (offset !== 0x20n || length !== 2n || payload.length !== 256) {
    executionFail('SWAP_INVALID_SIMULATION')
  }
  return [
    executionUintWord(`0x${payload.slice(128, 192)}`),
    executionUintWord(`0x${payload.slice(192, 256)}`),
  ]
}

export const reserveWords = (value: unknown): Reserves => {
  const bytes = parseHexBytes(value, 96)
  const payload = bytes.slice(2)
  const reserve0 = uintWord(`0x${payload.slice(0, 64)}`, UINT112_MAX)
  const reserve1 = uintWord(`0x${payload.slice(64, 128)}`, UINT112_MAX)
  uintWord(`0x${payload.slice(128, 192)}`, UINT32_MAX)
  return { reserve0, reserve1 }
}

export const blockHeader = (value: unknown): Header => {
  if (!isRecord(value)) swapFail('SWAP_STATE_STALE')
  return {
    number: parseHexQuantity(value.number, 'SWAP_STATE_STALE'),
    hash: parseHexBytes(value.hash, 32, 'SWAP_STATE_STALE'),
    timestamp: parseHexQuantity(value.timestamp, 'SWAP_STATE_STALE'),
  }
}

export const assertChainIdResponse = (value: unknown, chainId: string): void => {
  const network = parseHexQuantity(value, 'SWAP_CHAIN_MISMATCH')
  const expected =
    chainId === DEX_CHAIN_IDS.ethereum
      ? 1n
      : chainId === DEX_CHAIN_IDS.avalancheC
        ? 43114n
        : null
  if (expected === null || network !== expected) swapFail('SWAP_CHAIN_MISMATCH')
}

export const rpcSelector = (hash: string): Readonly<{ blockHash: string; requireCanonical: true }> => ({
  blockHash: hash,
  requireCanonical: true,
})

export const abiCall = (to: string, data: string): Readonly<{ to: string; data: string }> => ({
  to,
  data,
})

export const encodeAddressArgument = (address: string): string => {
  if (!LOWERCASE_EVM_ADDRESS.test(address)) swapFail('SWAP_INVALID_POOL_STATE')
  return address.slice(2).padStart(64, '0')
}

export const rpcRequest = async (
  transport: HttpJsonRpcTransport,
  method: string,
  params: readonly unknown[],
  options?: RpcSendOptions,
): Promise<unknown> => {
  if (options?.signal?.aborted) {
    if (options.signal.reason !== undefined) throw options.signal.reason
    throw new DOMException('The operation was aborted', 'AbortError')
  }
  return transport.request(method, params, options)
}
