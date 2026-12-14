import { describe, expect, it } from 'vitest'
import {
  SWQOS_CONNECTIONS_PER_MINUTE,
  SWQOS_DATA_AS_OF,
  SWQOS_DEFAULT_PROVIDER,
  SWQOS_MAX_CONCURRENT_STREAMS,
  SWQOS_MAX_STREAM_BYTES,
  SWQOS_PROVIDERS,
  SWQOS_REGIONS,
  SWQOS_REGION_CODES,
} from '../src/index.js'
import { SWQOS_TIP_RECIPIENTS } from '../src/generated/swqos.js'
import { native } from '../src/native.js'

describe('the generated data', () => {
  it('equals what the Rust client returns at run time', () => {
    const rust = native().constants()
    expect({
      regions: [...SWQOS_REGIONS],
      codes: SWQOS_REGION_CODES,
      providers: [...SWQOS_PROVIDERS],
      defaultProvider: SWQOS_DEFAULT_PROVIDER,
      dataAsOf: SWQOS_DATA_AS_OF,
      maxStreamBytes: SWQOS_MAX_STREAM_BYTES,
      maxConcurrentStreams: SWQOS_MAX_CONCURRENT_STREAMS,
      connectionsPerMinute: SWQOS_CONNECTIONS_PER_MINUTE,
    }).toEqual({
      regions: rust.regions.map((region) => region.name),
      codes: Object.fromEntries(rust.regions.map((region) => [region.name, region.code])),
      providers: rust.providers,
      defaultProvider: rust.defaultProvider,
      dataAsOf: rust.dataAsOf,
      maxStreamBytes: rust.maxStreamBytes,
      maxConcurrentStreams: rust.maxConcurrentStreams,
      connectionsPerMinute: rust.connectionsPerMinute,
    })
  })

  it('refuses writes to the public tables and leaves them as they were', () => {
    const rust = native().constants()
    const tipRecipients = [...SWQOS_TIP_RECIPIENTS]
    const lists = [SWQOS_PROVIDERS, SWQOS_REGIONS, SWQOS_TIP_RECIPIENTS] as unknown as string[][]
    for (const list of lists) {
      expect(() => {
        list[0] = 'changed'
      }).toThrow(TypeError)
      expect(() => list.push('added')).toThrow(TypeError)
    }
    const codes = SWQOS_REGION_CODES as Record<string, string>
    expect(() => {
      codes['frankfurt'] = 'changed'
    }).toThrow(TypeError)
    expect(() => {
      codes['added'] = 'added'
    }).toThrow(TypeError)
    expect({
      regions: [...SWQOS_REGIONS],
      codes: SWQOS_REGION_CODES,
      providers: [...SWQOS_PROVIDERS],
      tipRecipients: [...SWQOS_TIP_RECIPIENTS],
    }).toEqual({
      regions: rust.regions.map((region) => region.name),
      codes: Object.fromEntries(rust.regions.map((region) => [region.name, region.code])),
      providers: rust.providers,
      tipRecipients,
    })
  })
})
