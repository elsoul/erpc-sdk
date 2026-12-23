import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../src/config'
import { ErpcConfigError } from '../src/errors'

describe('the settings of a client', () => {
  it('reads each hosted endpoint from the setting of its own name', () => {
    const names = [
      'endpoint',
      'avalancheEndpoint',
      'arbitrumEndpoint',
      'baseEndpoint',
      'bscEndpoint',
      'arcEndpoint',
      'hyperliquidEndpoint',
      'kaiaEndpoint',
      'monadEndpoint',
      'optimismEndpoint',
      'polygonEndpoint',
      'soneiumEndpoint',
      'robinhoodEndpoint',
      'nearEndpoint',
      'tronEndpoint',
      'suiEndpoint',
      'accountEndpoint',
      'userEndpoint',
    ] as const
    const urlOf = (name: string) => `https://${name.toLowerCase()}.example/root`
    const resolved = resolveConfig({
      apiKey: 'test-key',
      ...Object.fromEntries(names.map((name) => [name, urlOf(name)])),
    })
    for (const name of names) expect(resolved[name].href, name).toBe(urlOf(name))
  })

  it('takes a WebSocket URL only for the chains that have subscriptions', () => {
    const own = { httpUrl: 'https://node.example/rpc', webSocketUrl: 'wss://node.example/socket' }
    for (const name of ['solanaRpc', 'ethereumRpc', 'avalancheCRpc', 'baseRpc'] as const) {
      expect(resolveConfig({ [name]: own })[name]?.webSocketUrl?.href, name).toBe(own.webSocketUrl)
    }
    for (const name of [
      'arbitrumRpc',
      'bitcoinRpc',
      'bscRpc',
      'arcRpc',
      'hyperliquidRpc',
      'kaiaRpc',
      'monadRpc',
      'optimismRpc',
      'polygonRpc',
      'soneiumRpc',
      'robinhoodRpc',
      'nearRpc',
      'tronRpc',
      'tronHttp',
    ]) {
      expect(() => resolveConfig({ [name]: own }), name).toThrow(ErpcConfigError)
    }
  })
})
