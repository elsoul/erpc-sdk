import { ErpcConfigError } from './errors'
import { CloudCatalogClient } from './catalog'
import { CloudCreditClient } from './credit'
import type { RpcSendOptions } from './rpc/types'
import { RestTransport } from './transport/rest'
import { UsageClient } from './usage'
import { CloudResourcesClient } from './resources'
import { DEFAULT_USER_ENDPOINT } from './config'
import {
  isHttpsOrLocal,
  normalizeLegacyEndpoint,
  requireFetch,
  resolveTimeout,
} from './config/endpoints'

export interface ErpcCloudClientConfig {
  readonly accessToken: string
  readonly endpoint?: string
  readonly fetch?: typeof globalThis.fetch
  readonly headers?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
}

export interface ErpcCloudClient {
  readonly catalog: CloudCatalogClient
  readonly credit: CloudCreditClient
  readonly resources: CloudResourcesClient
  readonly usage: UsageClient
}

const cloudEndpoint = (value?: string): URL => {
  let endpoint: URL
  try {
    endpoint = new URL(value ?? DEFAULT_USER_ENDPOINT)
  } catch {
    throw new ErpcConfigError('endpoint must be an absolute HTTP(S) URL')
  }
  if (!isHttpsOrLocal(endpoint)) {
    throw new ErpcConfigError('endpoint must use HTTPS except on localhost')
  }
  return normalizeLegacyEndpoint(endpoint)
}

export const createErpcCloudClient = (
  config: ErpcCloudClientConfig,
): ErpcCloudClient => {
  const accessToken = config.accessToken.trim()
  if (!accessToken) {
    throw new ErpcConfigError('accessToken must not be empty')
  }
  const timeoutMs = resolveTimeout(config.timeoutMs)

  const transport = new RestTransport({
    apiKey: accessToken,
    endpoint: cloudEndpoint(config.endpoint),
    fetch: requireFetch(config.fetch),
    headers: config.headers ?? {},
    timeoutMs,
  })

  return {
    catalog: new CloudCatalogClient(transport),
    credit: new CloudCreditClient(transport),
    resources: new CloudResourcesClient(transport),
    usage: new UsageClient(transport),
  }
}

export type ErpcCloudRequestOptions = RpcSendOptions
