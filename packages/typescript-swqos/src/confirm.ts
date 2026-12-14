import { SwqosError } from './errors.js'

/**
 * The most slots the status read that finds no transaction may follow the last
 * read that found its blockhash valid, for the missing status to show that it
 * never landed: `MAX_RECENT_BLOCKHASHES` (the roots a status cache keeps) minus
 * `MAX_PROCESSING_AGE` (the blocks a blockhash stays valid), as in the Rust
 * client.
 */
const EXPIRY_PROOF_SLOTS = 150

/** Commitment level a landing must reach. */
export type SwqosCommitment = 'processed' | 'confirmed' | 'finalized'

const COMMITMENT_RANK: Readonly<Record<SwqosCommitment, number>> = {
  processed: 0,
  confirmed: 1,
  finalized: 2,
}

function parseCommitment(value: unknown): SwqosCommitment | undefined {
  switch (value) {
    case 'processed':
    case 'confirmed':
    case 'finalized':
      return value
    default:
      return undefined
  }
}

/** Options for `swqosConfirm`. */
export interface SwqosConfirmOptions {
  /** Level the landing must reach (default `confirmed`). */
  commitment?: SwqosCommitment
  /**
   * Total time to keep reading, in milliseconds (default 90000). An expired
   * blockhash can be proven only once the finalized bank is more than 150
   * blocks past the blockhash's block, so a shorter timeout usually ends in
   * `timed_out` before expiry can be shown.
   */
  timeoutMs?: number
  /** Time between reads, in milliseconds (default 400). */
  pollIntervalMs?: number
  /**
   * Time from the first read during which a blockhash the RPC does not know is
   * not taken as expired, in milliseconds (default 5000). The RPC node can
   * trail the node the blockhash was fetched from.
   */
  initialTimeoutMs?: number
}

/** What a landing read found. */
export type SwqosLanding =
  /** The transaction landed and succeeded. */
  | {
      readonly kind: 'landed'
      /** Slot it landed in. */
      readonly slot: number
      /** Commitment it has reached. */
      readonly commitment: SwqosCommitment
    }
  /** The transaction landed and failed; its fee was charged. */
  | {
      readonly kind: 'failed'
      readonly slot: number
      readonly commitment: SwqosCommitment
      /** The transaction error as the RPC returned it. */
      readonly error: unknown
    }
  /**
   * Its blockhash expired and it never landed; it can no longer land.
   *
   * Reported only when this read never saw the transaction and, in this order:
   * a read at processed commitment found the blockhash valid, a later read
   * found it expired in the finalized bank, and the status read that follows,
   * searching transaction history, found no status. The finalized bank is
   * never abandoned and every later block is built on it, so a blockhash
   * expired there stays expired, and a landing before it is in the transaction
   * history or the RPC's recent status cache. Each read can be answered by a
   * different RPC node, so the banks must be no older than the read before,
   * and the status read at most 150 slots after the last valid read. Until
   * then the read goes on, and it ends in `timed_out` if time runs out first,
   * as it does when the blockhash is already expired when the read starts.
   *
   * This assumes the RPC node has caught up with the cluster's finalized chain.
   *
   * Never reported for a durable-nonce transaction, which can land until its
   * nonce advances; reading one ends in `timed_out` instead.
   */
  | { readonly kind: 'blockhash_expired' }
  /** Time ran out before any of the above. */
  | {
      readonly kind: 'timed_out'
      /** The slot it was seen in below the requested commitment, if any. */
      readonly seenInSlot: number | undefined
    }

/**
 * What `swqosConfirm` reads from a Solana client: the two read methods it
 * calls. `SolanaClient` of `@elsoul/erpc-sdk` satisfies it.
 */
export interface SwqosConfirmSolana {
  readonly rpc: {
    getSignatureStatuses(
      signatures: readonly string[],
      config?: { searchTransactionHistory?: boolean },
    ): { send(): Promise<unknown> }
    isBlockhashValid(
      blockhash: string,
      config?: { commitment?: SwqosCommitment },
    ): { send(): Promise<unknown> }
  }
}

/** What `swqosConfirm` needs of a `SwqosSendReceipt`. */
export interface SwqosConfirmSent {
  /** The first signature in base58. */
  readonly signature: string
  readonly transaction: {
    /** The recent blockhash in base58; the nonce value for a durable-nonce transaction. */
    readonly recentBlockhash: string
    /** Whether the transaction uses a durable nonce; its blockhash is then not read for expiry. */
    readonly usesDurableNonce: boolean
  }
}

export type SwqosConfirmErrorKind = 'rpc' | 'unexpected_response'

const NEXT_STEP_RPC = 'Check the RPC endpoint and API key, then read the status again.'
const NEXT_STEP_UNEXPECTED = 'Check that the endpoint is a Solana JSON-RPC endpoint.'

/** The landing status could not be read; the read ended. */
export class SwqosConfirmError extends SwqosError {
  declare readonly stage: 'confirm'
  declare readonly kind: SwqosConfirmErrorKind
  /** For `unexpected_response`: the RPC method whose result was not understood. */
  readonly method: string | undefined

  constructor(
    failure: { kind: SwqosConfirmErrorKind; message: string; nextStep: string; method?: string },
    cause?: unknown,
  ) {
    super({ stage: 'confirm', ...failure })
    this.method = failure.method
    if (cause !== undefined) this.cause = cause
  }
}

function rpcError(reason: string, cause?: unknown): SwqosConfirmError {
  return new SwqosConfirmError(
    {
      kind: 'rpc',
      message: `the landing status could not be read: ${reason}. ${NEXT_STEP_RPC}`,
      nextStep: NEXT_STEP_RPC,
    },
    cause,
  )
}

function unexpectedResponse(method: string): SwqosConfirmError {
  return new SwqosConfirmError({
    kind: 'unexpected_response',
    message: `the RPC returned an unexpected ${method} result. ${NEXT_STEP_UNEXPECTED}`,
    nextStep: NEXT_STEP_UNEXPECTED,
    method,
  })
}

type Status =
  /** No status, read from the bank at `slot`. */
  | { readonly kind: 'unknown'; readonly slot: number }
  | {
      readonly kind: 'seen'
      readonly slot: number
      readonly commitment: SwqosCommitment
      readonly error: unknown
    }

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSlot(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * Whether reads that found the blockhash valid at processed commitment in the
 * bank at `validAt`, then expired in the finalized bank at `finalizedAt`, and
 * then, searching transaction history, no status for the transaction in the
 * bank at `statusAt`, show that it never landed and can no longer land. Each
 * read can be answered by a different RPC node, so the banks must be in that
 * order, and the status read at most `EXPIRY_PROOF_SLOTS` after the valid read.
 */
function provesExpiry(validAt: number, finalizedAt: number, statusAt: number): boolean {
  return (
    finalizedAt >= validAt && finalizedAt <= statusAt && statusAt <= validAt + EXPIRY_PROOF_SLOTS
  )
}

/**
 * The landing `status` reports once it has reached `wanted`; a status below
 * `wanted` is kept in `seen.slot`.
 */
function settle(
  status: Status,
  wanted: SwqosCommitment,
  seen: { slot: number | undefined },
): SwqosLanding | undefined {
  if (status.kind === 'unknown') return undefined
  if (COMMITMENT_RANK[status.commitment] < COMMITMENT_RANK[wanted]) {
    seen.slot = status.slot
    return undefined
  }
  const { slot, commitment, error } = status
  return error === undefined
    ? { kind: 'landed', slot, commitment }
    : { kind: 'failed', slot, commitment, error }
}

async function read(request: () => { send(): Promise<unknown> }): Promise<unknown> {
  try {
    return await request().send()
  } catch (error) {
    throw rpcError(error instanceof Error ? error.message : String(error), error)
  }
}

/** The status of `signature`, searching transaction history when `history` is set. */
async function readStatus(
  solana: SwqosConfirmSolana,
  signature: string,
  history: boolean,
): Promise<Status> {
  const method = 'getSignatureStatuses'
  const result = await read(() =>
    solana.rpc.getSignatureStatuses([signature], { searchTransactionHistory: history }),
  )
  const values = isRecord(result) ? result['value'] : undefined
  const status: unknown = Array.isArray(values) ? values[0] : undefined
  if (status === undefined) throw unexpectedResponse(method)
  if (status === null) {
    const context = isRecord(result) ? result['context'] : undefined
    const slot = isRecord(context) ? context['slot'] : undefined
    if (!isSlot(slot)) throw unexpectedResponse(method)
    return { kind: 'unknown', slot }
  }
  if (!isRecord(status) || !isSlot(status['slot'])) throw unexpectedResponse(method)
  const commitment = parseCommitment(status['confirmationStatus'])
  if (commitment === undefined) throw unexpectedResponse(method)
  const error = status['err']
  return {
    kind: 'seen',
    slot: status['slot'],
    commitment,
    error: error === null ? undefined : error,
  }
}

/** Whether `blockhash` is valid in the bank at `commitment`, and the slot of that bank. */
async function readBlockhashValid(
  solana: SwqosConfirmSolana,
  blockhash: string,
  commitment: SwqosCommitment,
): Promise<{ valid: boolean; slot: number }> {
  const result = await read(() => solana.rpc.isBlockhashValid(blockhash, { commitment }))
  const context = isRecord(result) ? result['context'] : undefined
  const slot = isRecord(context) ? context['slot'] : undefined
  const valid = isRecord(result) ? result['value'] : undefined
  if (!isSlot(slot) || typeof valid !== 'boolean') {
    throw rpcError('the RPC returned an invalid isBlockhashValid result')
  }
  return { valid, slot }
}

function duration(value: unknown, name: string, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`${name} must be a number of milliseconds, zero or more`)
  }
  return value
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

/**
 * Reads whether a transaction sent through SWQoS Premium landed, until it
 * lands, fails, its blockhash expires, or `options.timeoutMs` passes.
 *
 * Only reads (`getSignatureStatuses`, `isBlockhashValid`) are made; the
 * transaction is never sent again. An RPC error ends the read with a
 * `SwqosConfirmError`. The blockhash is read only for a transaction that does
 * not use a durable nonce, only once `options.initialTimeoutMs` has passed, and
 * only while the transaction has not been seen. It counts as expired only after
 * a read at processed commitment found it valid, a later read found it expired
 * in the finalized bank, and the status read that follows, searching
 * transaction history (`searchTransactionHistory: true`), found no status, from
 * banks in that order with the status read at most 150 slots after the last
 * valid read (`blockhash_expired`). This assumes the RPC node has caught up
 * with the cluster's finalized chain. That status read needs an RPC that keeps
 * transaction history; one that does not answers it with an error, which ends
 * the read. A status it finds is reported like any other.
 */
export async function swqosConfirm(
  solana: SwqosConfirmSolana,
  sent: SwqosConfirmSent,
  options: SwqosConfirmOptions = {},
): Promise<SwqosLanding> {
  const wanted = options.commitment === undefined ? 'confirmed' : parseCommitment(options.commitment)
  if (wanted === undefined) {
    throw new TypeError("commitment must be 'processed', 'confirmed' or 'finalized'")
  }
  const timeoutMs = duration(options.timeoutMs, 'timeoutMs', 90_000)
  const pollIntervalMs = duration(options.pollIntervalMs, 'pollIntervalMs', 400)
  const initialTimeoutMs = duration(options.initialTimeoutMs, 'initialTimeoutMs', 5_000)
  const { signature } = sent
  const { recentBlockhash, usesDurableNonce } = sent.transaction

  const started = performance.now()
  const deadline = started + timeoutMs
  const seen: { slot: number | undefined } = { slot: undefined }
  let validAtSlot: number | undefined
  for (;;) {
    const landing = settle(await readStatus(solana, signature, false), wanted, seen)
    if (landing !== undefined) return landing
    if (
      seen.slot === undefined &&
      !usesDurableNonce &&
      performance.now() - started >= initialTimeoutMs
    ) {
      const processed = await readBlockhashValid(solana, recentBlockhash, 'processed')
      if (processed.valid) {
        validAtSlot = processed.slot
      } else if (validAtSlot !== undefined) {
        const finalized = await readBlockhashValid(solana, recentBlockhash, 'finalized')
        // Only a status read that can complete the proof is made.
        if (!finalized.valid && provesExpiry(validAtSlot, finalized.slot, finalized.slot)) {
          // It may have landed just before the blockhash expired, or have left
          // the RPC's recent status cache.
          const status = await readStatus(solana, signature, true)
          if (status.kind === 'unknown' && provesExpiry(validAtSlot, finalized.slot, status.slot)) {
            return { kind: 'blockhash_expired' }
          }
          const settled = settle(status, wanted, seen)
          if (settled !== undefined) return settled
        }
      }
    }
    const next = performance.now() + pollIntervalMs
    if (next >= deadline) return { kind: 'timed_out', seenInSlot: seen.slot }
    await sleep(Math.max(0, next - performance.now()))
  }
}
