// Reads a pool at one block, and checks that the block is fresh.

import type { RpcSendOptions } from '../rpc/types'
import { getTokenDeployment } from '../token_catalog'
import type { HttpJsonRpcTransport } from '../transport/http'
import {
  abiCall,
  addressWord,
  assertChainIdResponse,
  blockHeader,
  encodeAddressArgument,
  parseHexBytes,
  reserveWords,
  rpcRequest,
  rpcSelector,
} from './abi'
import { swapFail } from './errors'
import {
  currentClockSeconds,
  FACTORY_GET_PAIR_SELECTOR,
  PAIR_FACTORY_SELECTOR,
  PAIR_GET_RESERVES_SELECTOR,
  PAIR_TOKEN0_SELECTOR,
  PAIR_TOKEN1_SELECTOR,
} from './request'
import type { EvmState, NormalizedFreshness, NormalizedRequest } from './types'

export const assertFreshnessAtNow = (
  state: Pick<EvmState, 'initial' | 'latestAfterReads'>,
  freshness: NormalizedFreshness,
  now: bigint,
): void => {
  const initialAge = now - state.initial.timestamp
  if (
    initialAge < -BigInt(freshness.maxClockSkewSeconds) ||
    initialAge > BigInt(freshness.maxBlockAgeSeconds)
  ) {
    swapFail('SWAP_STATE_STALE')
  }
  const latestAge = now - state.latestAfterReads.timestamp
  if (
    latestAge < -BigInt(freshness.maxClockSkewSeconds) ||
    latestAge > BigInt(freshness.maxBlockAgeSeconds)
  ) {
    swapFail('SWAP_STATE_STALE')
  }
  if (
    state.latestAfterReads.number < state.initial.number ||
    state.latestAfterReads.number - state.initial.number > BigInt(freshness.maxBlockLag)
  ) {
    swapFail('SWAP_STATE_STALE')
  }
  if (
    state.latestAfterReads.number === state.initial.number &&
    state.latestAfterReads.hash !== state.initial.hash
  ) {
    swapFail('SWAP_STATE_STALE')
  }
  if (
    state.latestAfterReads.number > state.initial.number &&
    state.latestAfterReads.timestamp < state.initial.timestamp
  ) {
    swapFail('SWAP_STATE_STALE')
  }
  if (
    state.latestAfterReads.hash === state.initial.hash &&
    state.latestAfterReads.number === state.initial.number &&
    state.latestAfterReads.timestamp !== state.initial.timestamp
  ) {
    swapFail('SWAP_STATE_STALE')
  }
}

export const assertFreshness = (
  state: Pick<EvmState, 'initial' | 'latestAfterReads'>,
  freshness: NormalizedFreshness,
  clock: (() => number) | undefined,
): void => {
  assertFreshnessAtNow(
    state,
    freshness,
    BigInt(currentClockSeconds(clock)),
  )
}

export const readEvmState = async (
  transport: HttpJsonRpcTransport,
  normalized: NormalizedRequest,
  clock: (() => number) | undefined,
  options?: RpcSendOptions,
): Promise<EvmState> => {
  const { pool, dex } = normalized
  const chainId = await rpcRequest(transport, 'eth_chainId', [], options)
  assertChainIdResponse(chainId, pool.chainId)

  const initial = blockHeader(
    await rpcRequest(transport, 'eth_getBlockByNumber', ['latest', false], options),
  )
  const selector = rpcSelector(initial.hash)

  // Keep all state responses opaque until both final header checks pass. This
  // preserves stale/reorg precedence over malformed ABI data.
  const factoryCodeRaw = await rpcRequest(transport, 'eth_getCode', [
    dex.programAddress,
    selector,
  ], options)
  const poolCodeRaw = await rpcRequest(transport, 'eth_getCode', [
    pool.address,
    selector,
  ], options)
  const token0 = getTokenDeployment(pool.token0DeploymentId)
  const token1 = getTokenDeployment(pool.token1DeploymentId)
  const token0Address = token0?.address
  const token1Address = token1?.address
  if (typeof token0Address !== 'string' || typeof token1Address !== 'string') {
    swapFail('SWAP_INVALID_POOL_STATE')
  }
  const pairCallData = `${FACTORY_GET_PAIR_SELECTOR}${encodeAddressArgument(
    token0Address,
  )}${encodeAddressArgument(token1Address)}`
  const factoryPairRaw = await rpcRequest(transport, 'eth_call', [
    abiCall(dex.programAddress, pairCallData),
    selector,
  ], options)
  const pairFactoryRaw = await rpcRequest(transport, 'eth_call', [
    abiCall(pool.address, PAIR_FACTORY_SELECTOR),
    selector,
  ], options)
  const pairToken0Raw = await rpcRequest(transport, 'eth_call', [
    abiCall(pool.address, PAIR_TOKEN0_SELECTOR),
    selector,
  ], options)
  const pairToken1Raw = await rpcRequest(transport, 'eth_call', [
    abiCall(pool.address, PAIR_TOKEN1_SELECTOR),
    selector,
  ], options)
  const reservesRaw = await rpcRequest(transport, 'eth_call', [
    abiCall(pool.address, PAIR_GET_RESERVES_SELECTOR),
    selector,
  ], options)

  const latestAfterReads = blockHeader(
    await rpcRequest(transport, 'eth_getBlockByNumber', ['latest', false], options),
  )
  const reread = blockHeader(
    await rpcRequest(transport, 'eth_getBlockByNumber', [
      `0x${initial.number.toString(16)}`,
      false,
    ], options),
  )
  if (
    reread.number !== initial.number ||
    reread.hash !== initial.hash ||
    reread.timestamp !== initial.timestamp
  ) {
    swapFail('SWAP_STATE_STALE')
  }

  assertFreshness({ initial, latestAfterReads }, normalized.freshness, clock)

  const factoryCode = parseHexBytes(factoryCodeRaw)
  if (factoryCode.length <= 2) swapFail('SWAP_PROGRAM_MISMATCH')
  const poolCode = parseHexBytes(poolCodeRaw)
  if (poolCode.length <= 2) swapFail('SWAP_INVALID_POOL_STATE')

  const factoryPair = addressWord(factoryPairRaw)
  if (factoryPair !== pool.address) swapFail('SWAP_PROGRAM_MISMATCH')
  const pairFactory = addressWord(pairFactoryRaw)
  if (pairFactory !== dex.programAddress) swapFail('SWAP_PROGRAM_MISMATCH')
  const pairToken0 = addressWord(pairToken0Raw)
  const pairToken1 = addressWord(pairToken1Raw)
  if (pairToken0 !== token0Address || pairToken1 !== token1Address) {
    swapFail('SWAP_POOL_TOKEN_MISMATCH')
  }
  const reserves = reserveWords(reservesRaw)
  return { initial, latestAfterReads, reserves }
}
