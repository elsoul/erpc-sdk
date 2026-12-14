import { SWQOS_TIP_RECIPIENTS as GENERATED_TIP_RECIPIENTS } from './generated/swqos.js'

/**
 * The accounts a tip can go to, as base58 addresses. The list is frozen: it is
 * a copy of the generated data, so changing it does not change what
 * {@link tipRecipient} picks from.
 */
export const SWQOS_TIP_RECIPIENTS: readonly string[] = Object.freeze([...GENERATED_TIP_RECIPIENTS])

/** @internal `random` returns a number from 0 up to, not including, 1. */
export function pickTipRecipient(random: () => number): string {
  const index = Math.floor(random() * SWQOS_TIP_RECIPIENTS.length)
  return SWQOS_TIP_RECIPIENTS[index] as string
}

/**
 * Picks one tip recipient for a transaction. Each call draws again, so
 * consecutive calls spread across {@link SWQOS_TIP_RECIPIENTS}. The only goal is
 * to spread writes over the accounts, so no cryptographic randomness is
 * needed. To choose one yourself, index `SWQOS_TIP_RECIPIENTS` directly.
 *
 * ```ts
 * const to = tipRecipient()
 * ```
 */
export function tipRecipient(): string {
  return pickTipRecipient(Math.random)
}
