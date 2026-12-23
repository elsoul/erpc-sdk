import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { swqosConfirm, type SwqosConfirmOptions, type SwqosConfirmSolana } from '../src/confirm.js'

/**
 * Reads the landing of a transaction that no RPC node has seen, whose
 * blockhash stays valid, and returns when each read was made.
 */
async function readTimes(
  options?: SwqosConfirmOptions,
): Promise<{ landing: unknown; status: number[]; blockhash: number[] }> {
  const started = performance.now()
  const status: number[] = []
  const blockhash: number[] = []
  const solana: SwqosConfirmSolana = {
    rpc: {
      getSignatureStatuses: () => ({
        send: async () => {
          status.push(performance.now() - started)
          return { context: { slot: 500 }, value: [null] }
        },
      }),
      isBlockhashValid: () => ({
        send: async () => {
          blockhash.push(performance.now() - started)
          return { context: { slot: 500 }, value: true }
        },
      }),
    },
  }
  const sent = {
    signature: 'Signature',
    transaction: { recentBlockhash: 'Blockhash', usesDurableNonce: false },
  }
  const pending = swqosConfirm(solana, sent, options)
  await vi.runAllTimersAsync()
  return { landing: await pending, status, blockhash }
}

/** What applies when a program leaves an option out. No type shows these values. */
describe('default confirm options', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('reads every 400 milliseconds for 90 seconds', async () => {
    const { landing, status } = await readTimes()
    expect(landing).toEqual({ kind: 'timed_out', seenInSlot: undefined })
    expect(status).toEqual(Array.from({ length: 225 }, (_, read) => read * 400))
    expect((await readTimes({ pollIntervalMs: 89_999 })).status).toEqual([0, 89_999])
    expect((await readTimes({ pollIntervalMs: 90_000 })).status).toEqual([0])
  })

  it('asks whether the blockhash is still valid from 5 seconds on', async () => {
    expect((await readTimes({ pollIntervalMs: 5_000 })).blockhash[0]).toBe(5_000)
    expect((await readTimes({ pollIntervalMs: 4_999 })).blockhash[0]).toBe(9_998)
  })
})
