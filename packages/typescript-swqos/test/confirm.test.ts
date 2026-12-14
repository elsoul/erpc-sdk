import type { SolanaClient } from '@elsoul/erpc-sdk'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import {
  SwqosConfirmError,
  swqosConfirm,
  type SwqosConfirmOptions,
  type SwqosConfirmSent,
  type SwqosConfirmSolana,
  type SwqosLanding,
} from '../src/confirm.js'
import { SwqosError } from '../src/errors.js'
import type { SwqosSendReceipt } from '../src/swqos.js'

const LEGACY_VALID: SwqosConfirmSent = {
  signature: 'LegacyValidSignature',
  transaction: { recentBlockhash: 'LegacyValidBlockhash', usesDurableNonce: false },
}
const LEGACY_DURABLE_NONCE: SwqosConfirmSent = {
  signature: 'LegacyDurableNonceSignature',
  transaction: { recentBlockhash: 'LegacyDurableNonceValue', usesDurableNonce: true },
}

/** `[context slot, value]` answers, one per read, the last one repeated. */
type Answers<T> = readonly (readonly [slot: number, value: T])[]

/**
 * A stand-in RPC for landing reads. A status read must say whether it searches
 * transaction history and a blockhash read must ask for processed or finalized
 * commitment; any other read gets an RPC error.
 */
interface LandingRpc {
  /** `getSignatureStatuses` with `searchTransactionHistory: false`. */
  statuses: Answers<unknown>
  /** `getSignatureStatuses` with `searchTransactionHistory: true`. */
  history: Answers<unknown>
  /** `isBlockhashValid` at processed commitment. */
  processed: Answers<boolean>
  /** `isBlockhashValid` at finalized commitment. */
  finalized: Answers<boolean>
}

/** An RPC that has no status for the transaction in any read. */
function withoutStatus(
  processed: Answers<boolean>,
  finalized: Answers<boolean>,
  slot: number,
): LandingRpc {
  return {
    statuses: [
      [500, null],
      [slot, null],
    ],
    history: [[slot, null]],
    processed,
    finalized,
  }
}

const SHORT_CONFIRM: SwqosConfirmOptions = {
  commitment: 'confirmed',
  timeoutMs: 300,
  pollIntervalMs: 50,
  initialTimeoutMs: 0,
}

/** Room for many polls, for a test whose outcome needs several reads. */
const SEVERAL_READS: SwqosConfirmOptions = {
  ...SHORT_CONFIRM,
  timeoutMs: 1_000,
  pollIntervalMs: 20,
}

/**
 * Reads a landing from `rpc` on a fake clock and returns it with the reads
 * made, in order: `status`, `history` (a status read that searches transaction
 * history), `processed` or `finalized` (blockhash reads at that commitment).
 */
async function confirmAgainst(
  sent: SwqosConfirmSent,
  rpc: LandingRpc,
  options: SwqosConfirmOptions,
): Promise<{ landing: SwqosLanding; reads: string[]; sendTransaction: ReturnType<typeof vi.fn> }> {
  const reads: string[] = []
  const answered = new Map<string, number>()
  const answer = <T>(read: string, answers: Answers<T>): { context: { slot: number }; value: T } => {
    const index = answered.get(read) ?? 0
    answered.set(read, index + 1)
    const [slot, value] = answers[Math.min(index, answers.length - 1)]!
    return { context: { slot }, value }
  }
  const refused = (read: string): never => {
    throw new Error(`refused read: ${read}`)
  }
  const sendTransaction = vi.fn()
  const solana = {
    rpc: {
      sendTransaction,
      getSignatureStatuses: (signatures: readonly string[], config?: { searchTransactionHistory?: boolean }) => ({
        send: async () => {
          const history = config?.searchTransactionHistory
          const read =
            history === true ? 'history' : history === false ? 'status' : 'status without a history flag'
          reads.push(read)
          if (signatures.length !== 1 || signatures[0] !== sent.signature) refused(read)
          if (history === undefined) refused(read)
          const { context, value } = answer(read, history ? rpc.history : rpc.statuses)
          return { context, value: [value] }
        },
      }),
      isBlockhashValid: (blockhash: string, config?: { commitment?: string }) => ({
        send: async () => {
          const read = config?.commitment ?? 'default'
          reads.push(read)
          if (blockhash !== sent.transaction.recentBlockhash) refused(read)
          if (read === 'processed') return answer(read, rpc.processed)
          if (read === 'finalized') return answer(read, rpc.finalized)
          return refused(read)
        },
      }),
    },
  }
  const pending = swqosConfirm(solana, sent, options)
  await vi.runAllTimersAsync()
  return { landing: await pending, reads, sendTransaction }
}

function count(reads: readonly string[], read: string): number {
  return reads.filter((made) => made === read).length
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('swqosConfirm', () => {
  it('confirm_reports_landed_failed_and_timed_out', async () => {
    const options: SwqosConfirmOptions = {
      timeoutMs: 300,
      pollIntervalMs: 50,
      initialTimeoutMs: 100,
    }
    const cases: [unknown, SwqosLanding][] = [
      [
        { slot: 410, confirmations: 3, err: null, confirmationStatus: 'confirmed' },
        { kind: 'landed', slot: 410, commitment: 'confirmed' },
      ],
      [
        {
          slot: 411,
          confirmations: null,
          err: { InstructionError: [0, 'Custom'] },
          confirmationStatus: 'finalized',
        },
        {
          kind: 'failed',
          slot: 411,
          commitment: 'finalized',
          error: { InstructionError: [0, 'Custom'] },
        },
      ],
      [
        { slot: 412, confirmations: 0, err: null, confirmationStatus: 'processed' },
        { kind: 'timed_out', seenInSlot: 412 },
      ],
      [null, { kind: 'timed_out', seenInSlot: undefined }],
    ]
    for (const [status, expected] of cases) {
      const rpc: LandingRpc = {
        statuses: [[500, status]],
        history: [[500, status]],
        processed: [[500, true]],
        finalized: [[500, true]],
      }
      const { landing, sendTransaction } = await confirmAgainst(LEGACY_VALID, rpc, options)
      expect(landing).toStrictEqual(expected)
      expect(sendTransaction).not.toHaveBeenCalled()
    }
  })

  it('a_blockhash_known_only_at_processed_is_not_reported_expired', async () => {
    const rpc = withoutStatus([[500, true]], [[500, false]], 500)
    const { landing } = await confirmAgainst(LEGACY_VALID, rpc, SHORT_CONFIRM)
    expect(landing).toStrictEqual({ kind: 'timed_out', seenInSlot: undefined })
  })

  it('a_durable_nonce_transaction_is_never_reported_expired', async () => {
    const rpc = withoutStatus(
      [
        [500, true],
        [650, false],
      ],
      [[610, false]],
      650,
    )
    const { landing, reads } = await confirmAgainst(LEGACY_DURABLE_NONCE, rpc, SHORT_CONFIRM)
    expect(landing).toStrictEqual({ kind: 'timed_out', seenInSlot: undefined })
    expect(reads.every((read) => read === 'status')).toBe(true)
  })

  it('a_blockhash_already_expired_at_the_first_read_is_not_reported_expired', async () => {
    // A transaction that landed long ago has left the RPC's recent status
    // cache, and its blockhash has expired since.
    const rpc = withoutStatus([[500, false]], [[500, false]], 500)
    const { landing, reads } = await confirmAgainst(LEGACY_VALID, rpc, SHORT_CONFIRM)
    expect(landing).toStrictEqual({ kind: 'timed_out', seenInSlot: undefined })
    expect(count(reads, 'processed')).toBeGreaterThan(0)
    expect(count(reads, 'history')).toBe(0)
  })

  it('a_blockhash_seen_valid_and_then_expired_is_reported_expired', async () => {
    const options: SwqosConfirmOptions = {
      commitment: 'confirmed',
      timeoutMs: 10_000,
      pollIntervalMs: 10,
      initialTimeoutMs: 300,
    }
    const started = performance.now()
    // Found valid at processed in slot 500, then expired at processed and in
    // the finalized bank at slot 610, and the history read 150 slots after the
    // valid read still finds no status.
    const rpc = withoutStatus(
      [
        [500, true],
        [649, false],
      ],
      [[610, false]],
      650,
    )
    const { landing, reads } = await confirmAgainst(LEGACY_VALID, rpc, options)
    expect(landing).toStrictEqual({ kind: 'blockhash_expired' })
    expect(performance.now() - started).toBeGreaterThanOrEqual(300)
    expect([count(reads, 'processed'), count(reads, 'finalized'), count(reads, 'history')]).toEqual([
      2, 1, 1,
    ])
    expect(reads.slice(-6)).toEqual([
      'status',
      'processed',
      'status',
      'processed',
      'finalized',
      'history',
    ])
  })

  it('a_status_read_more_than_150_slots_after_the_valid_read_is_not_reported_expired', async () => {
    // A transaction that landed just after slot 500 may have left the status
    // cache by slot 651.
    const options: SwqosConfirmOptions = { ...SHORT_CONFIRM, timeoutMs: 2_000, pollIntervalMs: 20 }
    const rpc = withoutStatus(
      [
        [500, true],
        [651, false],
      ],
      [[610, false]],
      651,
    )
    const { landing, reads } = await confirmAgainst(LEGACY_VALID, rpc, options)
    expect(landing).toStrictEqual({ kind: 'timed_out', seenInSlot: undefined })
    expect(count(reads, 'history')).toBeGreaterThanOrEqual(2)
  })

  /**
   * Reads a landing from an RPC that finds the blockhash valid at processed in
   * the bank at slot 500 once, then expired in the finalized bank at
   * `slots[0]`, and answers the status reads from then on, the history reads
   * among them, from the bank at `slots[1]`.
   */
  async function confirmWithValidReadAt500(slots: readonly [number, number]): Promise<SwqosLanding> {
    const options: SwqosConfirmOptions = { ...SHORT_CONFIRM, timeoutMs: 1_000, pollIntervalMs: 20 }
    const rpc = withoutStatus(
      [
        [500, true],
        [slots[1], false],
      ],
      [[slots[0], false]],
      slots[1],
    )
    const { landing, reads } = await confirmAgainst(LEGACY_VALID, rpc, options)
    expect(count(reads, 'finalized')).toBeGreaterThanOrEqual(2)
    return landing
  }

  it('an_expired_read_from_a_bank_older_than_the_valid_read_is_not_reported_expired', async () => {
    // A finalized bank behind the one that found the blockhash valid may not
    // know it yet.
    const landing = await confirmWithValidReadAt500([499, 500])
    expect(landing).toStrictEqual({ kind: 'timed_out', seenInSlot: undefined })
  })

  it('a_status_read_from_a_bank_older_than_the_expired_read_is_not_reported_expired', async () => {
    // A landing in slot 600 is not in the bank at slot 599.
    const landing = await confirmWithValidReadAt500([600, 599])
    expect(landing).toStrictEqual({ kind: 'timed_out', seenInSlot: undefined })
  })

  it('a_status_read_from_a_bank_older_than_the_valid_read_is_not_reported_expired', async () => {
    // A landing in slot 500 is not in the bank at slot 499.
    const landing = await confirmWithValidReadAt500([500, 499])
    expect(landing).toStrictEqual({ kind: 'timed_out', seenInSlot: undefined })
  })

  it('a_transaction_seen_once_is_never_reported_expired', async () => {
    // Seen at processed in slot 501, on a branch the RPC node later left.
    const rpc: LandingRpc = {
      ...withoutStatus(
        [
          [500, true],
          [502, false],
        ],
        [[502, false]],
        502,
      ),
      statuses: [
        [500, null],
        [501, { slot: 501, confirmations: 0, err: null, confirmationStatus: 'processed' }],
        [502, null],
      ],
    }
    const { landing, reads } = await confirmAgainst(LEGACY_VALID, rpc, SEVERAL_READS)
    expect(landing).toStrictEqual({ kind: 'timed_out', seenInSlot: 501 })
    // Status reads went on after the one that saw it.
    expect(count(reads, 'status')).toBeGreaterThanOrEqual(3)
  })

  it('a_blockhash_expired_only_at_processed_is_not_reported_expired', async () => {
    // The processed bank may sit on a branch that the cluster abandons; the
    // finalized bank at slot 610 still finds the blockhash valid.
    const rpc = withoutStatus(
      [
        [500, true],
        [640, false],
      ],
      [[610, true]],
      650,
    )
    const { landing, reads } = await confirmAgainst(LEGACY_VALID, rpc, SEVERAL_READS)
    expect(landing).toStrictEqual({ kind: 'timed_out', seenInSlot: undefined })
    expect(count(reads, 'finalized')).toBeGreaterThan(0)
    expect(count(reads, 'history')).toBe(0)
  })

  it('a_landing_found_only_in_transaction_history_is_reported_landed', async () => {
    // The status reads without history miss a transaction rooted in slot 600;
    // the history read finds it.
    const rpc: LandingRpc = {
      ...withoutStatus(
        [
          [500, true],
          [640, false],
        ],
        [[610, false]],
        650,
      ),
      history: [
        [650, { slot: 600, confirmations: null, err: null, confirmationStatus: 'finalized' }],
      ],
    }
    const { landing } = await confirmAgainst(LEGACY_VALID, rpc, { ...SEVERAL_READS, timeoutMs: 10_000 })
    expect(landing).toStrictEqual({ kind: 'landed', slot: 600, commitment: 'finalized' })
  })
})

describe('swqosConfirm errors and options', () => {
  const answersFor = (read: () => Promise<unknown>): SwqosConfirmSolana => ({
    rpc: {
      getSignatureStatuses: () => ({ send: read }),
      isBlockhashValid: () => ({ send: read }),
    },
  })

  it('an RPC failure ends the read with a SwqosConfirmError of kind rpc', async () => {
    const failure = new Error('ERPC request failed with HTTP 500')
    const send = vi.fn(() => Promise.reject(failure))
    const error = await swqosConfirm(answersFor(send), LEGACY_VALID, SHORT_CONFIRM).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(SwqosConfirmError)
    expect(error).toBeInstanceOf(SwqosError)
    const confirm = error as SwqosConfirmError
    expect([confirm.stage, confirm.kind, confirm.cause]).toEqual(['confirm', 'rpc', failure])
    expect(confirm.nextStep).toBe('Check the RPC endpoint and API key, then read the status again.')
    expect(confirm.message).toBe(
      'the landing status could not be read: ERPC request failed with HTTP 500. ' + confirm.nextStep,
    )
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('a status result without a value ends the read with kind unexpected_response', async () => {
    const error = await swqosConfirm(
      answersFor(() => Promise.resolve({ context: { slot: 500 } })),
      LEGACY_VALID,
      SHORT_CONFIRM,
    ).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(SwqosConfirmError)
    const confirm = error as SwqosConfirmError
    expect([confirm.kind, confirm.method]).toEqual(['unexpected_response', 'getSignatureStatuses'])
    expect(confirm.nextStep).toBe('Check that the endpoint is a Solana JSON-RPC endpoint.')
    expect(confirm.message).toBe(
      'the RPC returned an unexpected getSignatureStatuses result. ' + confirm.nextStep,
    )
  })

  it('an option that is not a duration or a commitment is refused before any read', async () => {
    const send = vi.fn(() => Promise.resolve(null))
    const solana = answersFor(send)
    const refused: SwqosConfirmOptions[] = [
      { timeoutMs: -1 },
      { pollIntervalMs: Number.NaN },
      { initialTimeoutMs: Number.POSITIVE_INFINITY },
      { commitment: 'rooted' as never },
    ]
    for (const options of refused) {
      await expect(swqosConfirm(solana, LEGACY_VALID, options)).rejects.toBeInstanceOf(TypeError)
    }
    expect(send).not.toHaveBeenCalled()
  })

  it('SolanaClient of @elsoul/erpc-sdk and SwqosSendReceipt satisfy the structural types', () => {
    expectTypeOf<SolanaClient>().toExtend<SwqosConfirmSolana>()
    expectTypeOf<SwqosSendReceipt>().toExtend<SwqosConfirmSent>()
  })
})
