import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../src/config'
import { ErpcConfigError } from '../src/errors'

const HOSTED = [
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

describe('the settings of a client', () => {
  it('reads each hosted endpoint from the setting of its own name', () => {
    const urlOf = (name: string) => `https://${name.toLowerCase()}.example/root`
    const resolved = resolveConfig({
      apiKey: 'test-key',
      ...Object.fromEntries(HOSTED.map((name) => [name, urlOf(name)])),
    })
    for (const name of HOSTED) expect(resolved[name].href, name).toBe(urlOf(name))
  })

  it('names the hosted endpoint that does not use HTTP', () => {
    for (const name of HOSTED) {
      const resolve = () => resolveConfig({ apiKey: 'test-key', [name]: 'ftp://node.example' })
      expect(resolve, name).toThrow(ErpcConfigError)
      expect(resolve, name).toThrow(new RegExp(`^${name} must (use HTTP or HTTPS|be an absolute HTTP\\(S\\) URL)$`, 'u'))
    }
  })

  it('names the part of an own endpoint that is wrong', () => {
    const httpUrl = 'https://node.example'
    const headers = { 'x-scope': 1 }
    for (const [config, message] of [
      [{ ethereumRpc: httpUrl }, 'ethereumRpc must define an HTTP(S) URL'],
      [{ kaiaRpc: httpUrl }, 'kaiaRpc must define an HTTP(S) URL'],
      [{ suiGrpcWeb: httpUrl }, 'suiGrpcWeb must define a base HTTP(S) URL'],
      [{ ethereumRpc: { httpUrl, headers } }, 'ethereumRpc headers must be string values'],
      [{ kaiaRpc: { httpUrl, headers: null } }, 'kaiaRpc headers must be string values'],
      [{ suiGrpcWeb: { baseUrl: httpUrl, headers } }, 'suiGrpcWeb headers must be string values'],
      [{ ethereumRpc: { httpUrl: 'node.example' } }, 'ethereumRpc.httpUrl URL must be an absolute HTTP(S) URL'],
      [{ ethereumRpc: { httpUrl: 5 } }, 'ethereumRpc.httpUrl URL must be an absolute HTTP(S) URL'],
      [{ ethereumRpc: { httpUrl, webSocketUrl: httpUrl } }, 'ethereumRpc.webSocketUrl URL must be an absolute WS(S) URL'],
      [{ kaiaRpc: { httpUrl: 'node.example' } }, 'kaiaRpc.httpUrl URL must be an absolute HTTP(S) URL'],
      [{ suiGrpcWeb: { baseUrl: 'node.example' } }, 'suiGrpcWeb.baseUrl URL must be an absolute HTTP(S) URL'],
    ] as const) {
      expect(() => resolveConfig(config as never), message).toThrow(new ErpcConfigError(message))
    }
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
      expect(() => resolveConfig({ [name]: own }), name)
        .toThrow(new ErpcConfigError(`${name} does not support WebSocket URLs`))
    }
  })
})
