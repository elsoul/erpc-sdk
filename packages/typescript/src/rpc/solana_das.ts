// The calls of erpc.solana.das: their parameters and results.

import type { RpcMethodSpec } from './types'

export interface AssetRequest {
  readonly id: string
  readonly displayOptions?: Readonly<Record<string, boolean>>
}

export interface AssetBatchRequest {
  readonly ids: readonly string[]
  readonly displayOptions?: Readonly<Record<string, boolean>>
}

export interface AssetListRequest {
  readonly cursor?: string
  readonly limit?: number
  readonly page?: number
  readonly [key: string]: unknown
}

export type IndexedAsset = Readonly<Record<string, unknown>>
export type IndexedAssetProof = Readonly<Record<string, unknown>>

export interface IndexedAssetList<TItem = IndexedAsset> {
  readonly cursor?: string
  readonly items: readonly TItem[]
  readonly limit?: number
  readonly page?: number
  readonly total?: number
  readonly [key: string]: unknown
}

export interface SolanaDasSchema {
  readonly getAsset: RpcMethodSpec<AssetRequest, IndexedAsset | null>
  readonly getAssetBatch: RpcMethodSpec<
    AssetBatchRequest,
    readonly (IndexedAsset | null)[]
  >
  readonly getAssetProof: RpcMethodSpec<AssetRequest, IndexedAssetProof | null>
  readonly getAssetProofBatch: RpcMethodSpec<
    AssetBatchRequest,
    readonly (IndexedAssetProof | null)[]
  >
  readonly getAssetsByAuthority: RpcMethodSpec<
    AssetListRequest & { readonly authorityAddress: string },
    IndexedAssetList
  >
  readonly getAssetsByCreator: RpcMethodSpec<
    AssetListRequest & {
      readonly creatorAddress: string
      readonly onlyVerified?: boolean
    },
    IndexedAssetList
  >
  readonly getAssetsByGroup: RpcMethodSpec<
    AssetListRequest & {
      readonly groupKey: string
      readonly groupValue: string
    },
    IndexedAssetList
  >
  readonly getAssetsByOwner: RpcMethodSpec<
    AssetListRequest & { readonly ownerAddress: string },
    IndexedAssetList
  >
  readonly getNftEditions: RpcMethodSpec<
    AssetListRequest & { readonly mint: string },
    Readonly<Record<string, unknown>>
  >
  readonly getSignaturesForAsset: RpcMethodSpec<
    AssetListRequest & { readonly id: string },
    Readonly<Record<string, unknown>>
  >
  readonly getTokenAccounts: RpcMethodSpec<
    AssetListRequest,
    Readonly<Record<string, unknown>>
  >
  readonly getTokensByDelegate: RpcMethodSpec<
    AssetListRequest & { readonly delegate: string },
    Readonly<Record<string, unknown>>
  >
  readonly getTokensByOwner: RpcMethodSpec<
    AssetListRequest & { readonly owner: string },
    Readonly<Record<string, unknown>>
  >
  readonly searchAssets: RpcMethodSpec<AssetListRequest, IndexedAssetList>
}
