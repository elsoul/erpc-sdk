import { afterEach, describe, expect, it, vi } from 'vitest'
import { SWQOS_TIP_RECIPIENTS, tipRecipient } from '../src/index.js'
import { pickTipRecipient } from '../src/tip.js'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('tipRecipient', () => {
  it('returns an account from the list', () => {
    for (let call = 0; call < 50; call += 1) {
      expect(SWQOS_TIP_RECIPIENTS).toContain(tipRecipient())
    }
  })

  it('draws again on every call', () => {
    const draws = vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.99)

    const first = tipRecipient()
    const second = tipRecipient()

    expect(draws).toHaveBeenCalledTimes(2)
    expect(first).not.toBe(second)
  })

  it('can pick every account in the list', () => {
    const count = SWQOS_TIP_RECIPIENTS.length
    const picked = new Set<string>()
    for (let draw = 0; draw < count; draw += 1) {
      picked.add(pickTipRecipient(() => draw / count))
    }

    expect([...picked].sort()).toEqual([...SWQOS_TIP_RECIPIENTS].sort())
  })

  it('keeps the list and its picks the same when a caller tries to change the list', () => {
    const before = [...SWQOS_TIP_RECIPIENTS]
    const list = SWQOS_TIP_RECIPIENTS as string[]

    expect(() => list.push('11111111111111111111111111111111')).toThrow(TypeError)
    expect(() => {
      list[0] = '11111111111111111111111111111111'
    }).toThrow(TypeError)
    expect(() => list.pop()).toThrow(TypeError)

    expect(SWQOS_TIP_RECIPIENTS).toEqual(before)
    for (let draw = 0; draw < before.length; draw += 1) {
      expect(before).toContain(pickTipRecipient(() => draw / before.length))
    }
  })
})
