import { checkedTransaction, copyBytes, type CheckedTransaction } from './check.js'
import type { SwqosProvider, SwqosRegion } from './generated/swqos.js'
import { errorFromFailure } from './errors.js'
import { SwqosIdentity, nativeIdentity } from './identity.js'
import { native } from './native.js'
import type {
  NativeConnectOptions,
  NativeReceipt,
  NativeSwqos,
} from './native-types.js'

export interface SwqosConnectOptions {
  /** The QUIC identity. Required. */
  identity: SwqosIdentity
  /**
   * Regions to connect to, one connection each; a send goes through the first
   * live one in this order.
   */
  regions?: readonly SwqosRegion[]
  /**
   * Handshake once with every candidate region (`regions`, or every region)
   * and keep this many with the shortest handshake, fastest first.
   */
  nearest?: number
  /** Overrides the entry address of a region, as `"IP:port"`. */
  endpoints?: Readonly<Partial<Record<SwqosRegion, string>>>
  /** Time allowed for one handshake, in milliseconds (default 5000). */
  connectTimeoutMs?: number
  /** Time allowed for one send to hand its bytes to QUIC, in milliseconds (default 2000). */
  sendTimeoutMs?: number
  /** The provider (default `erpc_swqos`). */
  provider?: SwqosProvider
}

export interface SwqosConnectionInfo {
  readonly region: SwqosRegion
  /** The entry address, `"IP:port"`. */
  readonly address: string
  /** Time from the first packet until the entry confirmed the handshake. */
  readonly handshakeMs: number
  /** Round-trip estimate when the handshake completed. */
  readonly rttMs: number
  /**
   * The public key of the certificate the entry presented, in base58, when
   * readable. For diagnostics only; the SDK does not compare it with anything.
   */
  readonly serverIdentity: string | undefined
  /** Whether the connection is still open. */
  readonly open: boolean
}

/** Something worth knowing that did not stop the connection. */
export interface SwqosWarning {
  /** `region_unavailable`: a `nearest` candidate could not be connected. */
  readonly kind: string
  readonly region: SwqosRegion | undefined
  readonly reason: string | undefined
}

function count(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new TypeError(`${name} must be a whole number from 0 to 4294967295`)
  }
  return value
}

function nativeOptions(options: SwqosConnectOptions): NativeConnectOptions {
  const out: NativeConnectOptions = {}
  if (options.regions !== undefined) out.regions = [...options.regions]
  if (options.nearest !== undefined) out.nearest = count(options.nearest, 'nearest')
  if (options.endpoints !== undefined) out.endpoints = { ...options.endpoints }
  if (options.connectTimeoutMs !== undefined) {
    out.connectTimeoutMs = count(options.connectTimeoutMs, 'connectTimeoutMs')
  }
  if (options.sendTimeoutMs !== undefined) {
    out.sendTimeoutMs = count(options.sendTimeoutMs, 'sendTimeoutMs')
  }
  if (options.provider !== undefined) out.provider = options.provider
  return out
}

/**
 * What `Swqos.send` handed to QUIC. The transaction was handed over once and is
 * never sent again by the SDK.
 */
export class SwqosSendReceipt {
  readonly #native: NativeReceipt
  /** The first signature (the transaction id) in base58. */
  readonly signature: string
  /** The region the stream was written to. */
  readonly region: SwqosRegion
  /** Bytes written. */
  readonly size: number
  /** When the bytes were handed to QUIC. */
  readonly handedOffAt: Date
  /** What the pre-send check read. */
  readonly transaction: CheckedTransaction

  /** @internal Created by `Swqos.send`. */
  constructor(receipt: NativeReceipt) {
    this.#native = receipt
    this.signature = receipt.signature
    this.region = receipt.region
    this.size = receipt.size
    this.handedOffAt = new Date(receipt.handedOffAtMs)
    this.transaction = checkedTransaction(receipt.transaction)
  }

  /**
   * Resolves when the QUIC stack of whoever answered the connection has
   * acknowledged every byte; rejects with a `SwqosSendError` when the
   * connection is lost (`connection_lost`, `handedOff: true`) or the stream is
   * stopped. It does not show that the transaction landed.
   */
  async acknowledged(): Promise<void> {
    const outcome = await this.#native.acknowledged()
    if (!outcome.ok) throw errorFromFailure(outcome)
  }
}

/**
 * Connections to SWQoS Premium entries that send signed Solana transactions.
 * The SDK only carries bytes the caller already signed.
 *
 * ```ts
 * const swqos = await Swqos.connect({
 *   identity: SwqosIdentity.fromFile('~/.config/solana/erpc-swqos-identity.json'),
 *   regions: ['frankfurt', 'amsterdam'],
 * })
 * const sent = await swqos.send(signedTransactionBytes)
 * await sent.acknowledged()
 * await swqos.close()
 * ```
 */
export class Swqos {
  readonly #native: NativeSwqos

  private constructor(client: NativeSwqos) {
    this.#native = client
  }

  /**
   * Opens the connections; resolves once every named region (or every kept
   * `nearest` region) has confirmed the handshake.
   */
  static async connect(options: SwqosConnectOptions): Promise<Swqos> {
    const addon = native()
    const identity = options.identity as unknown
    if (identity === undefined) throw errorFromFailure(addon.missingIdentity())
    const handle = nativeIdentity(identity)
    if (handle === undefined) throw new TypeError('identity must be a SwqosIdentity')
    const outcome = await handle.connect(nativeOptions(options))
    if (!outcome.ok) throw errorFromFailure(outcome)
    return new Swqos(outcome.client)
  }

  /** The identity public key in base58. */
  get identity(): string {
    return this.#native.identity
  }

  /** The provider this client is connected to. */
  get provider(): SwqosProvider {
    return this.#native.provider
  }

  /** The current connections, in send order. */
  connections(): SwqosConnectionInfo[] {
    return this.#native.connections().map((connection) => ({
      region: connection.region,
      address: connection.address,
      handshakeMs: connection.handshakeMs,
      rttMs: connection.rttMs,
      serverIdentity: connection.serverIdentity ?? undefined,
      open: connection.open,
    }))
  }

  /** Warnings recorded while connecting. */
  warnings(): SwqosWarning[] {
    return this.#native.warnings().map((warning) => ({
      kind: warning.kind,
      region: warning.region ?? undefined,
      reason: warning.reason ?? undefined,
    }))
  }

  /**
   * Checks the transaction and writes it to one stream on the first open
   * connection. Resolves once the bytes are handed to QUIC. A failed send is
   * never retried automatically.
   *
   * Rejects with a `SwqosCheckError` (nothing was sent), a `SwqosConnectError`
   * (no connection could be reopened) or a `SwqosSendError`.
   */
  async send(bytes: Uint8Array): Promise<SwqosSendReceipt> {
    const outcome = await this.#native.send(copyBytes(bytes, 'the transaction'))
    if (!outcome.ok) throw errorFromFailure(outcome)
    return new SwqosSendReceipt(outcome.receipt)
  }

  /** Closes every connection. */
  async close(): Promise<void> {
    await this.#native.close()
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close()
  }
}
