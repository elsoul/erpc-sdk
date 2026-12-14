import type { SwqosFailure } from './errors.js'
import type { SwqosProvider, SwqosRegion } from './generated/swqos.js'

export type NativeFailure = SwqosFailure & { readonly ok: false }

export interface NativeIdentity {
  readonly publicKey: string
  connect(options: NativeConnectOptions): Promise<NativeConnected | NativeFailure>
}

export interface NativeConnectOptions {
  regions?: SwqosRegion[]
  nearest?: number
  endpoints?: Partial<Record<SwqosRegion, string>>
  connectTimeoutMs?: number
  sendTimeoutMs?: number
  provider?: SwqosProvider
}

export interface NativeConnected {
  readonly ok: true
  readonly client: NativeSwqos
}

export interface NativeConnectionDetails {
  region: SwqosRegion
  address: string
  handshakeMs: number
  rttMs: number
  serverIdentity?: string | null
  open: boolean
}

export interface NativeWarningDetails {
  kind: string
  region?: SwqosRegion | null
  reason?: string | null
}

export interface NativeCheckedDetails {
  format: string
  size: number
  signatureCount: number
  signature: string
  recentBlockhash: string
  usesDurableNonce: boolean
}

export interface NativeSwqos {
  readonly identity: string
  readonly provider: SwqosProvider
  connections(): NativeConnectionDetails[]
  warnings(): NativeWarningDetails[]
  send(bytes: Buffer): Promise<{ readonly ok: true; readonly receipt: NativeReceipt } | NativeFailure>
  close(): Promise<void>
}

export interface NativeReceipt {
  readonly signature: string
  readonly region: SwqosRegion
  readonly size: number
  readonly handedOffAtMs: number
  readonly transaction: NativeCheckedDetails
  acknowledged(): Promise<{ readonly ok: true } | NativeFailure>
}

export type NativeIdentityOutcome =
  | { readonly ok: true; readonly identity: NativeIdentity }
  | NativeFailure

export interface NativeConstants {
  regions: { name: string; code: string }[]
  providers: string[]
  defaultProvider: string
  dataAsOf: string
  maxStreamBytes: number
  maxConcurrentStreams: number
  connectionsPerMinute: number
}

export interface NativeFakeEntryOptions {
  allowlist?: Buffer[]
  alpn?: Buffer
  maxUniStreams?: number
  verifyDelayMs?: number
  rejectReason?: string
  certificateKey?: Buffer
}

/** The stand-in entry in the addon built with `--features test-entry`. */
export interface NativeFakeEntry {
  address(): string
  serverIdentity(): string
  clientCertificateChecks(): number
  connections(): number
  closed(): number
  streams(): Buffer[]
  serverNames(): string[]
  closeAllConnections(): void
  dropIncomingDatagrams(): void
  rejectEveryIdentity(): void
  stopRejectingIdentities(): void
  stop(): void
}

/** The exports of the addon. */
export interface NativeModule {
  constants(): NativeConstants
  identityFromEnv(name: string): NativeIdentityOutcome
  identityFromFile(path: string): NativeIdentityOutcome
  identityFromJson(json: string): NativeIdentityOutcome
  identityFromKeypairBytes(bytes: Buffer): NativeIdentityOutcome
  identityFromSeed(seed: Buffer): NativeIdentityOutcome
  missingIdentity(): NativeFailure
  checkTransaction(
    bytes: Buffer,
  ): { readonly ok: true; readonly transaction: NativeCheckedDetails } | NativeFailure
  clientCertificateDer(publicKey: Buffer): Buffer | null | undefined
  certificatePublicKey(certificate: Buffer): Buffer | null | undefined
  // Present only in the addon built with `--features test-entry`.
  fakeEntryStart?(options: NativeFakeEntryOptions): NativeFakeEntry
  generatedServerName?(): string
  generatedAlpn?(): Buffer
}
