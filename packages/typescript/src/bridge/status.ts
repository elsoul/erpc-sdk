// The request for a status, and its answer.

import { deepFreeze, isRecord } from '../shared/values'
import { fail, type BridgeErrorCode } from './errors'
import { exactObjectKeys } from './quote'
import {
  ETHEREUM_CHAIN_ID,
  EVM_HASH,
  requireRecord,
  requireString,
  SOLANA_CHAIN_ID,
} from './request'
import { objectValue } from './strict_json'
import type { MayanSwiftV2Status, ProviderResponse } from './types'
import { decodeBase58 } from './wire'

const boundedProviderString = (
  value: unknown,
  code: BridgeErrorCode,
  maximum = 1024,
): string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum) fail(code)
  return value as string
}

const statusRequestSnapshot = (
  value: unknown,
): { readonly sourceChainId: string; readonly sourceTransactionHash: string } => {
  const request = requireRecord(value, 'BRIDGE_INVALID_ARGUMENT')
  exactObjectKeys(request, ['sourceChainId', 'sourceTransactionHash'], 'BRIDGE_INVALID_ARGUMENT')
  return {
    sourceChainId: requireString(request.sourceChainId, 'BRIDGE_INVALID_ARGUMENT'),
    sourceTransactionHash: requireString(request.sourceTransactionHash, 'BRIDGE_INVALID_ARGUMENT'),
  }
}

export const normalizeStatusRequest = (
  value: unknown,
): { readonly sourceChainId: string; readonly sourceTransactionHash: string } => {
  const request = statusRequestSnapshot(value)
  if (request.sourceChainId === ETHEREUM_CHAIN_ID) {
    if (!EVM_HASH.test(request.sourceTransactionHash)) fail('BRIDGE_INVALID_ARGUMENT')
    return {
      sourceChainId: request.sourceChainId,
      sourceTransactionHash: request.sourceTransactionHash.toLowerCase(),
    }
  }
  if (request.sourceChainId === SOLANA_CHAIN_ID) {
    decodeBase58(request.sourceTransactionHash, 64, 'BRIDGE_INVALID_ARGUMENT')
    return request
  }
  return fail('BRIDGE_UNSUPPORTED_ROUTE')
}

export const statusFromResponse = (
  response: ProviderResponse,
  request: { readonly sourceChainId: string; readonly sourceTransactionHash: string },
): MayanSwiftV2Status => {
  if (!isRecord(response.root.value)) fail('BRIDGE_PROVIDER_INVALID_RESPONSE')
  const providerClientStatus = boundedProviderString(
    objectValue(response.root, 'clientStatus'),
    'BRIDGE_PROVIDER_INVALID_RESPONSE',
    128,
  )
  const providerStatusValue = objectValue(response.root, 'status')
  if (
    providerStatusValue !== null &&
    providerStatusValue !== undefined &&
    (typeof providerStatusValue !== 'string' || providerStatusValue.length > 1024)
  ) {
    fail('BRIDGE_PROVIDER_INVALID_RESPONSE')
  }
  const providerStatus =
    providerStatusValue === undefined ? null : providerStatusValue as string | null
  const state = providerClientStatus === 'INPROGRESS'
    ? 'in-progress'
    : providerClientStatus === 'COMPLETED'
      ? 'completed'
      : providerClientStatus === 'REFUNDED'
        ? 'refunded'
        : 'unknown'
  return deepFreeze({
    statusKind: 'mayan-explorer-index' as const,
    providerId: 'mayan-swift-v2' as const,
    sourceChainId: request.sourceChainId,
    sourceTransactionHash: request.sourceTransactionHash,
    state: state as 'in-progress' | 'completed' | 'refunded' | 'unknown',
    providerClientStatus,
    providerStatus,
    statusVerification: 'provider-indexed-not-locally-verified' as const,
    rawProviderStatusJson: response.text,
  })
}
