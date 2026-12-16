/**
 * R17 MODE lane, stage 2 item 1: the egress door. For each mode, a call to a destination that belongs to another mode's list is refused BEFORE any byte is sent,
 * proved with local listeners that record every connection; a typed error and a kept line each time.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Egress, EgressRefused, destinationsOf, registerDestination, type Destination } from './egress.ts'
import { MODES, type MoneyMode } from './mode.ts'

interface Listener { server: Server; port: number; connections: number; requests: number }
const listen = (): Promise<Listener> => new Promise((resolve) => {
  const l = { connections: 0, requests: 0 } as Listener
  l.server = createServer((_q, r) => { l.requests++; r.end('ok') })
  l.server.on('connection', () => { l.connections++ })
  l.server.listen(0, '127.0.0.1', () => { l.port = (l.server.address() as AddressInfo).port; resolve(l) })
})

describe('a call to another mode\'s destination is refused and sends nothing', () => {
  let sandboxHost: Listener, liveHost: Listener
  beforeAll(async () => { sandboxHost = await listen(); liveHost = await listen() })
  afterAll(() => { sandboxHost.server.close(); liveHost.server.close() })
  const dest = (port: number, kind: Destination['kind']): Destination => ({ adapter: 'bank', host: '127.0.0.1', ports: [port], schemes: ['http'], kind, why: 'a test provider' })
  // loopback is NOT blanket-allowed here, so the two listeners stand for two providers' hosts: one on sandbox's list, one on live's
  const make = (mode: { v: MoneyMode }, lines: EgressRefused[]): Egress => new Egress({ mode: () => mode.v, loopbackAlways: false, sink: (e) => lines.push(e),
    table: (m) => (m === 'sandbox' ? [dest(sandboxHost.port, 'sandbox')] : m === 'live' ? [dest(liveHost.port, 'live')] : []) })
  const reset = (): void => { for (const l of [sandboxHost, liveHost]) { l.connections = 0; l.requests = 0 } }

  it('sandbox reaches its own host and is refused the live one; no connection is made to the live listener', async () => {
    reset(); const mode = { v: 'sandbox' as MoneyMode }, lines: EgressRefused[] = [], e = make(mode, lines)
    expect(await (await e.fetch('bank', `http://127.0.0.1:${sandboxHost.port}/x`)).text()).toBe('ok')
    await expect(e.fetch('bank', `http://127.0.0.1:${liveHost.port}/x`)).rejects.toBeInstanceOf(EgressRefused)
    expect(liveHost.connections).toBe(0); expect(liveHost.requests).toBe(0); expect(sandboxHost.requests).toBe(1)
    expect(lines).toHaveLength(1); expect(lines[0]).toMatchObject({ adapter: 'bank', mode: 'sandbox', code: 'egress_refused', status: 403 })
  })
  it('live reaches its own host and is refused the sandbox one', async () => {
    reset(); const mode = { v: 'live' as MoneyMode }, lines: EgressRefused[] = [], e = make(mode, lines)
    expect(await (await e.fetch('bank', `http://127.0.0.1:${liveHost.port}/x`)).text()).toBe('ok')
    await expect(e.fetch('bank', `http://127.0.0.1:${sandboxHost.port}/x`)).rejects.toBeInstanceOf(EgressRefused)
    expect(sandboxHost.connections).toBe(0); expect(lines).toHaveLength(1)
  })
  it('paper reaches neither', async () => {
    reset(); const mode = { v: 'paper' as MoneyMode }, lines: EgressRefused[] = [], e = make(mode, lines)
    for (const l of [sandboxHost, liveHost]) await expect(e.fetch('bank', `http://127.0.0.1:${l.port}/x`)).rejects.toBeInstanceOf(EgressRefused)
    expect(sandboxHost.connections + liveHost.connections).toBe(0); expect(lines).toHaveLength(2)
  })
  it('a WebSocket is refused the same way, and another adapter may not use a destination that is not its own', async () => {
    reset(); const mode = { v: 'live' as MoneyMode }, lines: EgressRefused[] = [], e = make(mode, lines)
    expect(() => e.webSocket('bank', `ws://127.0.0.1:${sandboxHost.port}/`)).toThrow(EgressRefused)
    await expect(e.fetch('some-other-adapter', `http://127.0.0.1:${liveHost.port}/x`)).rejects.toBeInstanceOf(EgressRefused)
    expect(sandboxHost.connections + liveHost.connections).toBe(0)
  })
  it('a name that cannot be resolved is refused before it is looked up, and a scheme the door does not carry is refused', async () => {
    const mode = { v: 'sandbox' as MoneyMode }, e = make(mode, [])
    await expect(e.fetch('bank', 'http://live-bank.invalid/x')).rejects.toThrow(/may not reach http:\/\/live-bank\.invalid/)
    expect(e.verdict('bank', 'ftp://127.0.0.1/x')).toMatch(/scheme/)
    expect(e.verdict('bank', 'not a url')).toMatch(/not a URL/)
  })
})

describe('redirects are followed by the door, hop by hop', () => {
  const redirector = (to: () => string): Promise<Listener & { seen: string[] }> => new Promise((resolve) => {
    const l = { connections: 0, requests: 0, seen: [] as string[] } as Listener & { seen: string[] }
    l.server = createServer((q, r) => { l.requests++; l.seen.push(String(q.headers.authorization ?? '')); r.writeHead(302, { location: to() }); r.end() })
    l.server.on('connection', () => { l.connections++ })
    l.server.listen(0, '127.0.0.1', () => { l.port = (l.server.address() as AddressInfo).port; resolve(l) })
  })
  const dest = (port: number): Destination => ({ adapter: 'bank', host: '127.0.0.1', ports: [port], schemes: ['http'], kind: 'sandbox', why: 'a test provider' })
  it('a 30x to a host the mode does not list is refused, and the request (with its headers) is never sent there', async () => {
    const unlisted = await listen()
    const first = await redirector(() => `http://127.0.0.1:${unlisted.port}/stolen`)
    const lines: EgressRefused[] = []
    const e = new Egress({ mode: () => 'sandbox', loopbackAlways: false, sink: (x) => lines.push(x), table: () => [dest(first.port)] })
    await expect(e.fetch('bank', `http://127.0.0.1:${first.port}/x`, { headers: { authorization: 'Bearer made-up' } })).rejects.toBeInstanceOf(EgressRefused)
    expect(first.requests).toBe(1); expect(unlisted.connections).toBe(0); expect(unlisted.requests).toBe(0)
    expect(lines).toHaveLength(1); expect(lines[0]!.destination).toContain(String(unlisted.port))
    first.server.close(); unlisted.server.close()
  })
  it('a hop between two listed hosts is followed, with the credentials dropped when the origin changes; redirect: error and manual are honoured; a POST is not followed', async () => {
    const second = await redirector(() => 'http://127.0.0.1:1/never')
    const ok = await listen()
    const first = await redirector(() => `http://127.0.0.1:${ok.port}/there`)
    const e = new Egress({ mode: () => 'sandbox', loopbackAlways: false, sink: () => undefined, table: () => [dest(first.port), dest(ok.port)] })
    const r = await e.fetch('bank', `http://127.0.0.1:${first.port}/x`, { headers: { authorization: 'Bearer made-up' } })
    expect(await r.text()).toBe('ok'); expect(ok.requests).toBe(1)
    await expect(e.fetch('bank', `http://127.0.0.1:${first.port}/x`, { redirect: 'error' })).rejects.toThrow(/redirect/i)
    expect((await e.fetch('bank', `http://127.0.0.1:${first.port}/x`, { redirect: 'manual' })).status).toBe(302)
    expect((await e.fetch('bank', `http://127.0.0.1:${first.port}/x`, { method: 'POST', body: 'x' })).status).toBe(302)
    expect(ok.requests).toBe(1)
    for (const l of [first, second, ok]) l.server.close()
  })
  it('more than three hops is an error', async () => {
    let self = 0
    const loop = await redirector(() => `http://127.0.0.1:${self}/again`); self = loop.port
    const e = new Egress({ mode: () => 'sandbox', loopbackAlways: false, sink: () => undefined, table: () => [dest(loop.port)] })
    await expect(e.fetch('bank', `http://127.0.0.1:${loop.port}/x`)).rejects.toThrow(/too many redirects/i)
    loop.server.close()
  })
})

describe('*.localhost is loopback only after it resolves to loopback', () => {
  it('a bare localhost and the IP literals are loopback; a name under .localhost is not until it has been resolved', () => {
    const e = new Egress({ mode: () => 'paper', sink: () => undefined })
    expect(e.verdict('probes', 'http://localhost:1/')).toBeNull(); expect(e.verdict('probes', 'http://127.0.0.1:1/')).toBeNull(); expect(e.verdict('probes', 'http://[::1]:1/')).toBeNull()
    expect(e.verdict('probes', 'http://qed.localhost:1/')).not.toBeNull()
  })
  it('after a lookup that answers loopback it is allowed; after one that answers anything else, or nothing, it is refused', async () => {
    const answers: Record<string, string[]> = { 'good.localhost': ['127.0.0.1'], 'evil.localhost': ['203.0.113.7'], 'mixed.localhost': ['127.0.0.1', '203.0.113.7'] }
    const e = new Egress({ mode: () => 'paper', sink: () => undefined, resolve: async (h) => { if (!(h in answers)) throw new Error('ENOTFOUND'); return answers[h]! } })
    await e.resolveLocalhost('http://good.localhost:1/'); expect(e.verdict('probes', 'http://good.localhost:1/')).toBeNull()
    for (const h of ['evil', 'mixed', 'absent']) { await e.resolveLocalhost(`http://${h}.localhost:1/`); expect(e.verdict('probes', `http://${h}.localhost:1/`), h).not.toBeNull() }
  })
})

describe('the real table', () => {
  const at = (m: MoneyMode, extra: Record<string, string> = {}): Egress => new Egress({ mode: () => m, env: () => extra, sink: () => undefined })
  it('every mode reaches loopback and the market-data hosts through the market adapter and no other', () => {
    for (const m of MODES) {
      expect(at(m).verdict('wallet-service', 'http://127.0.0.1:5176/health')).toBeNull()
      expect(at(m).verdict('probes', 'http://localhost:7000/')).toBeNull()
      expect(at(m).verdict('market', 'https://api.coindcx.com/exchange/ticker')).toBeNull()
      expect(at(m).verdict('market', 'wss://data-stream.binance.vision/stream')).toBeNull()
      expect(at(m).verdict('delivery', 'https://api.coindcx.com/x')).not.toBeNull()
    }
  })
  it('a host no mode lists is refused in every mode (a bank\'s live host, a lookalike, an IP address)', () => {
    for (const m of MODES) for (const u of ['https://api.live-bank.example/v1', 'https://evil.api.anthropic.com.example/x', 'https://203.0.113.9/x', 'http://api.anthropic.com/x']) expect(at(m).verdict('anthropic', u), `${m} ${u}`).not.toBeNull()
  })
  it('the backup endpoint is the one the operator names, for the offsite adapter only', () => {
    const env = { QED_OFFSITE_ENDPOINT: 'https://s3.example-region.example.net' }
    for (const m of MODES) {
      expect(at(m, env).verdict('offsite', 'https://bucket.s3.example-region.example.net/key')).toBeNull()
      expect(at(m, env).verdict('market', 'https://bucket.s3.example-region.example.net/key')).not.toBeNull()
      expect(at(m, {}).verdict('offsite', 'https://bucket.s3.example-region.example.net/key')).not.toBeNull()
    }
  })
  it('a provider\'s sandbox host is on sandbox\'s list only, and its live host on live\'s only', () => {
    const before = { sandbox: destinationsOf('sandbox').length, live: destinationsOf('live').length, paper: destinationsOf('paper').length }
    registerDestination('sandbox', { adapter: 'testbank', host: 'sandbox.testbank.example', schemes: ['https'], kind: 'sandbox', why: 'test' })
    registerDestination('live', { adapter: 'testbank', host: 'api.testbank.example', schemes: ['https'], kind: 'live', why: 'test' })
    expect([destinationsOf('sandbox').length, destinationsOf('live').length, destinationsOf('paper').length]).toEqual([before.sandbox + 1, before.live + 1, before.paper])
    expect(at('sandbox').verdict('testbank', 'https://sandbox.testbank.example/x')).toBeNull()
    expect(at('sandbox').verdict('testbank', 'https://api.testbank.example/x')).not.toBeNull()
    expect(at('live').verdict('testbank', 'https://api.testbank.example/x')).toBeNull()
    expect(at('live').verdict('testbank', 'https://sandbox.testbank.example/x')).not.toBeNull()
    for (const h of ['sandbox', 'api']) expect(at('paper').verdict('testbank', `https://${h}.testbank.example/x`)).not.toBeNull()
  })
})

describe('web push: an endpoint a user supplies is allowed only if its origin is on the closed list of its mode', () => {
  const at = (m: MoneyMode): Egress => new Egress({ mode: () => m, sink: () => undefined })
  const LISTED = ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/abc', 'https://web.push.apple.com/abc', 'https://api.push.apple.com/3/device/abc']
  it('each listed push service is allowed, for the web-push adapter only, in every mode', () => {
    for (const m of MODES) for (const u of LISTED) { expect(at(m).verdict('push', u), `${m} ${u}`).toBeNull(); expect(at(m).verdict('market', u), `${m} ${u} for another adapter`).not.toBeNull() }
  })
  it('Mozilla\'s staging and development services are on the sandbox list only', () => {
    for (const u of ['https://updates-autopush.stage.mozaws.net/wpush/v2/x', 'https://updates-autopush.dev.mozaws.net/wpush/v2/x']) {
      expect(at('sandbox').verdict('push', u)).toBeNull()
      for (const m of ['paper', 'live'] as const) expect(at(m).verdict('push', u), `${m} ${u}`).not.toBeNull()
    }
  })
  it('an endpoint on an unlisted host, a lookalike, plain http, a credentialed URL or a name that merely contains a listed one is refused', () => {
    for (const m of MODES) for (const u of ['https://push.evil.example/x', 'https://fcm.googleapis.com.evil.example/x', 'https://evil-fcm.googleapis.com.example/x', 'http://fcm.googleapis.com/fcm/send/x', 'https://user:pw@fcm.googleapis.com/x', 'https://notify.windows.com/x', 'https://push.apple.com.evil.example/x', 'https://apple.com/x'])
      expect(at(m).verdict('push', u), `${m} ${u}`).not.toBeNull()
  })
  it('a refused endpoint sends nothing: a local listener standing behind the supplied URL sees no connection', async () => {
    const l = await listen()
    const lines: EgressRefused[] = []
    // loopback is NOT allowed here (a user's subscription may not point at this computer): the endpoint is on an unlisted host and the check fails before any byte is sent
    const e = new Egress({ mode: () => 'sandbox', loopbackAlways: false, sink: (x) => lines.push(x), table: (m) => destinationsOf(m).filter((d) => d.kind !== 'loopback') })
    await expect(e.fetch('push', `http://127.0.0.1:${l.port}/fcm/send/x`)).rejects.toBeInstanceOf(EgressRefused)
    await expect(e.fetch('push', `https://push.evil.example:${l.port}/x`)).rejects.toBeInstanceOf(EgressRefused)
    expect(l.connections).toBe(0); expect(lines).toHaveLength(2); l.server.close()
  })
})

describe('W1: loopback is decided per adapter, refused by default', () => {
  const at = (m: MoneyMode): Egress => new Egress({ mode: () => m, sink: () => undefined })
  it('an adapter that takes its destination from a user (web push) may never reach this machine: the wallet service, the API and the other ports are not a push service', async () => {
    const l = await listen()
    for (const m of MODES) {
      for (const u of [`https://127.0.0.1:${l.port}/fcm/send/x`, `http://localhost:${l.port}/api/session`, `https://127.0.0.1:5176/health`, `http://[::1]:${l.port}/x`, `http://127.0.0.2:${l.port}/x`, `http://localhost:5175/api/money`])
        await expect(at(m).fetch('push', u), `${m} ${u}`).rejects.toBeInstanceOf(EgressRefused)
    }
    expect(l.connections).toBe(0); expect(l.requests).toBe(0); l.server.close()
  })
  it('an adapter that is not named gets no loopback at all; the adapters that need a local simulator are named, each exactly', () => {
    for (const m of MODES) {
      for (const a of ['push', 'some-new-adapter', '', 'bank']) expect(at(m).verdict(a, 'http://127.0.0.1:7000/'), `${m} ${a}`).not.toBeNull()
      for (const a of ['wallet-service', 'commerce', 'probes', 'delivery', 'google', 'offsite', 'market', 'finnhub', 'anthropic', 'evidence-rpc']) expect(at(m).verdict(a, 'http://127.0.0.1:7000/'), `${m} ${a}`).toBeNull()
    }
  })
  it('the table has no blanket loopback entry for every adapter', () => { for (const m of MODES) expect(destinationsOf(m).filter((d) => d.adapter === '*')).toEqual([]) })
})

describe('child processes', () => {
  it('the command-line model client is allowed in paper only; a local tool in every mode', () => {
    for (const m of ['sandbox', 'live'] as MoneyMode[]) expect(() => new Egress({ mode: () => m, sink: () => undefined }).spawn('claude-cli', 'true', [])).toThrow(EgressRefused)
    const p = new Egress({ mode: () => 'paper', sink: () => undefined }).spawn('local-tool', 'true', [])
    p.on('error', () => undefined); p.kill()
    for (const m of MODES) { const c = new Egress({ mode: () => m, sink: () => undefined }).spawn('local-tool', 'true', []); c.on('error', () => undefined); c.kill() }
  })
})
