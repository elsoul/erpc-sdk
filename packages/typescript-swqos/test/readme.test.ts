import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const file = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

describe('the README tip example', () => {
  // `tsc --noEmit` (the `check` script) type-checks examples/, so a README
  // that carries the file as it is carries code that compiles.
  it('is the file that `check` type-checks', () => {
    const example = file('examples/swqos_tip.ts')

    expect(file('README.md')).toContain(`\`\`\`ts\n${example}\`\`\`\n`)
  })
})
