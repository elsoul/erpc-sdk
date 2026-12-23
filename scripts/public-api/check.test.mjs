import assert from 'node:assert/strict'
import { test } from 'node:test'

import { changes } from './check.mjs'

test('a changed type shows the line that is gone next to the new line', () => {
  const recorded = 'Client.close(): void\nClient.id: string\nTIMEOUT = 30\n'
  const current = 'Client.close(): void\nClient.id: number\nTIMEOUT = 30\nVERSION: string\n'
  assert.deepEqual(changes(recorded, current), [
    '+ Client.id: number',
    '- Client.id: string',
    '+ VERSION: string',
  ])
})
