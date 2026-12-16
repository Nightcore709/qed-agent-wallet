/**
 * The registry cannot drift (ADR-3 amendment A4), every adapter declares its abilities and its simulator offers exactly those (A2), and a mode selects only
 * the flavour it may (ADR-1 decisions 2 and 4, A1). The generated files are regenerated here from the modules folder and compared byte for byte.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { renderRegistries } from '../../scripts/gen-adapters.ts'
import { PORTS } from '../ports/index.ts'
import { SIMULATORS } from '../../sim/registry.generated.ts'
import { startSimHost, type SimHost } from '../../sim/host.ts'
import { HOOKS } from './hook-registry.generated.ts'
import { ADAPTERS } from './registry.generated.ts'
import { buildAdapter, FlavourRefused, selectFlavour } from './select.ts'
import { outboundFor, OutboundRefused } from './outbound.ts'
import { FLAVOURS, type AdapterContext } from './types.ts'
import { POSTMARK_TEST_TOKEN } from './postmark/index.ts'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('the registry is generated from the modules folder and cannot drift (A4)', () => {
  it('each generated file equals what the generator renders from the folders now', () => {
    for (const r of renderRegistries(APP)) {
      expect(existsSync(join(APP, r.path)), `${r.path} is missing: run npm run adapters:gen`).toBe(true)
      expect(readFileSync(join(APP, r.path), 'utf8'), `${r.path} differs from the modules folder: run npm run adapters:gen`).toBe(r.text)
    }
  })
  it('a module absent from the registry fails: a folder added without regenerating changes what is rendered', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-gen-'))
    try {
      for (const f of ['server/adapters/ecb', 'server/adapters/postmark', 'sim/ecb', 'sim/postmark']) mkdirSync(join(dir, f), { recursive: true })
      for (const f of ['server/adapters/ecb/index.ts', 'server/adapters/postmark/index.ts', 'server/adapters/postmark/hook.ts', 'sim/ecb/index.ts', 'sim/postmark/index.ts']) writeFileSync(join(dir, f), '')
      const before = renderRegistries(dir).map((r) => r.text)
      mkdirSync(join(dir, 'server/adapters/newbank'), { recursive: true }); writeFileSync(join(dir, 'server/adapters/newbank/index.ts'), '')
      const after = renderRegistries(dir).map((r) => r.text)
      expect(after[0]).not.toBe(before[0])
      expect(after[0]).toContain("'newbank': newbank")
      expect(after[1]).toBe(before[1]) // it has no webhook verifier
      expect(after[2]).toBe(before[2]) // and no simulator
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  it('refuses a folder name that is not a provider id', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-gen-'))
    try { mkdirSync(join(dir, 'server/adapters/Bad_Name'), { recursive: true }); writeFileSync(join(dir, 'server/adapters/Bad_Name/index.ts'), ''); expect(() => renderRegistries(dir)).toThrow(/not a provider id/) } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  it('the registry keys are the modules\' own ids, every adapter implements ports that exist, and every webhook verifier belongs to an adapter', () => {
    const ports = new Set(PORTS.map((p) => p.id))
    for (const [k, m] of Object.entries(ADAPTERS)) { expect(m.id).toBe(k); expect(m.ports.length).toBeGreaterThan(0); for (const p of m.ports) expect(ports.has(p), `${k}: ${p}`).toBe(true); expect(Object.keys(m.flavours).sort()).toEqual([...FLAVOURS].sort()) }
    for (const k of Object.keys(HOOKS)) expect(ADAPTERS[k], `hook ${k}`).toBeDefined()
    for (const k of Object.keys(HOOKS)) expect(ADAPTERS[k]!.abilities.webhooks, `${k} sends webhooks`).toBe(true)
    for (const [k, m] of Object.entries(ADAPTERS)) if (m.abilities.webhooks) expect(HOOKS[k], `${k} declares webhooks and needs a verifier`).toBeDefined()
  })
  it('a provider\'s base address is a constant https address in the adapter, with hosts that match it', () => {
    for (const [k, m] of Object.entries(ADAPTERS)) for (const f of ['test-environment', 'live'] as const) {
      const h = m.flavours[f]; if (!h) continue
      const u = new URL(h.baseUrl)
      expect(u.protocol, `${k} ${f}`).toBe('https:')
      expect(h.hosts, `${k} ${f}`).toContain(u.hostname)
      expect(h.baseUrl.endsWith('/')).toBe(false)
    }
    const src = readFileSync(join(APP, 'server', 'adapters', 'registry.generated.ts'), 'utf8')
    expect(src).not.toMatch(/process\.env/)
    for (const id of Object.keys(ADAPTERS)) expect(readFileSync(join(APP, 'server', 'adapters', id, 'index.ts'), 'utf8'), `${id} reads no configuration for an address`).not.toMatch(/process\.env|QED_[A-Z_]*URL/)
  })
})

describe('the simulator offers exactly the abilities its adapter declares (A2)', () => {
  it('every adapter has a simulator, and the two flag sets are equal, field by field including the pages cited', () => {
    const sims = new Map(SIMULATORS.map((s) => { const x = s(); return [x.id, x] }))
    expect([...sims.keys()].sort()).toEqual(Object.keys(ADAPTERS).sort())
    for (const [id, m] of Object.entries(ADAPTERS)) expect(sims.get(id)!.abilities, id).toEqual(m.abilities)
  })
  it('every adapter cites its pages with the day they were read, and an adapter\'s lookup exists exactly when it declares one', async () => {
    const host: SimHost = await startSimHost({ providers: SIMULATORS.map((s) => s()) })
    try {
      for (const [id, m] of Object.entries(ADAPTERS)) {
        expect(m.abilities.source.length, id).toBeGreaterThan(0)
        for (const s of m.abilities.source) { expect(s.url).toMatch(/^https:\/\//); expect(s.readOn).toMatch(/^2026-12-\d\d$/) }
        const base = `${host.origin}${m.flavours.simulator.path}`
        const inst = m.create({ baseUrl: base, secret: null, transport: outboundFor(id, 'simulator', base), now: Date.now, settings: {} })
        expect(typeof inst.lookup === 'function', `${id}: lookup flag`).toBe(m.abilities.lookupByReference)
        for (const p of m.ports) expect(inst.ports[p], `${id} implements ${p}`).toBeDefined()
      }
    } finally { await host.close() }
  })
})

describe('item 1: the fixed-host proof (ADR-1 A1, the second step)', () => {
  const sim = 'http://127.0.0.1:14510'
  const base = ADAPTERS.ecb!
  const fixed = { ...base, id: 'fixedpay', name: 'Fixedpay', proveCredential: undefined, flavours: { simulator: { path: '/fixedpay' }, 'test-environment': { baseUrl: 'https://sandbox.fixedpay.example', hosts: ['sandbox.fixedpay.example'], credential: 'required' as const, proof: 'fixed-test-host' as const }, live: { baseUrl: 'https://api.fixedpay.example', hosts: ['api.fixedpay.example'], credential: 'required' as const } } }
  const unproven = { ...fixed, id: 'unproven', flavours: { ...fixed.flavours, 'test-environment': { ...fixed.flavours['test-environment'], proof: undefined } } }
  it('a fixed-host sandbox flavour accepts a key of any format, in sandbox, and uses the test environment with it', () => {
    expect(selectFlavour(fixed, 'sandbox', { simulatorOrigin: sim, secret: 'sk_test_whatever_0123456789' })).toMatchObject({ flavour: 'test-environment', baseUrl: 'https://sandbox.fixedpay.example', secret: 'sk_test_whatever_0123456789' })
    expect(selectFlavour(fixed, 'sandbox', { simulatorOrigin: sim }).flavour).toBe('simulator') // no key: the simulator, as before
  })
  it('that key can never reach the live host: the transport allows the test origin and nothing else', async () => {
    const f = outboundFor('fixedpay', 'test-environment', 'https://sandbox.fixedpay.example', (async () => new Response('ok')) as typeof fetch)
    await expect(f('https://api.fixedpay.example/v1/charges')).rejects.toBeInstanceOf(OutboundRefused)
    await expect(f('https://sandbox.fixedpay.example.evil.example/x')).rejects.toBeInstanceOf(OutboundRefused)
    expect((await f('https://sandbox.fixedpay.example/v1/charges')).status).toBe(200)
  })
  it('a flavour with no proof at all is still refused; a key that proves live is refused even on a fixed host; a "fixed" host shared with live is no proof', () => {
    expect(() => selectFlavour(unproven, 'sandbox', { simulatorOrigin: sim, secret: 'sk_test_whatever_0123456789' })).toThrow(/neither/)
    expect(() => selectFlavour({ ...fixed, proveCredential: () => 'live' as const }, 'sandbox', { simulatorOrigin: sim, secret: 'looks-live-0123456789' })).toThrow(/proves live/)
    const shared = { ...fixed, flavours: { ...fixed.flavours, live: { ...fixed.flavours.live, hosts: ['sandbox.fixedpay.example'] } } }
    expect(() => selectFlavour(shared, 'sandbox', { simulatorOrigin: sim, secret: 'sk_test_whatever_0123456789' })).toThrow(/neither/)
  })
  it('the first step (a documented key format) and the third stay as they are: Postmark\'s test token still proves test, a live-shaped token is still refused', () => {
    expect(selectFlavour(ADAPTERS.postmark!, 'sandbox', { simulatorOrigin: sim, secret: 'POSTMARK_API_TEST' }).flavour).toBe('test-environment')
    expect(() => selectFlavour(ADAPTERS.postmark!, 'sandbox', { simulatorOrigin: sim, secret: '8c5a1f3e-1b2d-4e5f-9a0b-1c2d3e4f5a6b' })).toThrow(/proves live/)
  })
  it('no registered adapter declares a fixed-host proof on a host its live flavour shares', () => {
    for (const m of Object.values(ADAPTERS)) { const t = m.flavours['test-environment']; if (t?.proof === 'fixed-test-host') for (const h of t.hosts) expect(m.flavours.live?.hosts ?? []).not.toContain(h) }
  })
})

describe('a flavour may declare a closed SET of named constant origins', () => {
  const AUTH = 'https://auth.bank.example', API = 'https://api.bank.example', DATA = 'https://data.bank.example'
  const calls: string[] = []
  const answer = (map: Record<string, Response | (() => Response)>): typeof fetch => (async (u: Parameters<typeof fetch>[0]) => { const url = String(u); calls.push(url); const x = map[url]; if (!x) return new Response('ok'); return typeof x === 'function' ? x() : x }) as typeof fetch
  it('a call to an origin outside the set is refused BEFORE connecting; each declared origin works', async () => {
    calls.length = 0
    const f = outboundFor('bank', 'live', API, answer({}), [AUTH, DATA])
    for (const ok of [`${API}/v1/x`, `${AUTH}/oauth/token`, `${DATA}/v2/corporate-actions`]) expect((await f(ok)).status).toBe(200)
    expect(calls).toHaveLength(3)
    calls.length = 0
    for (const bad of ['https://evil.example/x', 'https://auth.bank.example.evil.example/x', 'http://auth.bank.example/x', 'https://bank.example/x']) await expect(f(bad), bad).rejects.toBeInstanceOf(OutboundRefused)
    expect(calls).toEqual([]) // nothing was connected to
  })
  it('a redirect between declared origins is followed for a read and re-checked at every hop; to an undeclared origin, for a changing call, or in a loop, it is refused', async () => {
    const redirect = (to: string, status = 302) => () => new Response(null, { status, headers: { location: to } })
    calls.length = 0
    const f = outboundFor('bank', 'live', API, answer({ [`${API}/a`]: redirect(`${AUTH}/b`), [`${AUTH}/b`]: redirect('https://evil.example/c'), [`${API}/ok`]: redirect(`${DATA}/d`), [`${API}/loop`]: redirect(`${API}/loop`) }), [AUTH, DATA])
    expect((await f(`${API}/ok`)).status).toBe(200)
    expect(calls).toEqual([`${API}/ok`, `${DATA}/d`])
    calls.length = 0
    await expect(f(`${API}/a`)).rejects.toBeInstanceOf(OutboundRefused) // declared -> declared -> undeclared: the third hop is refused
    expect(calls).toEqual([`${API}/a`, `${AUTH}/b`]) // evil.example was never connected to
    await expect(f(`${API}/loop`)).rejects.toBeInstanceOf(OutboundRefused)
    await expect(f(`${API}/ok`, { method: 'POST', body: '{}' })).rejects.toBeInstanceOf(OutboundRefused) // a money call is never re-sent to another place
  })
  it('a hosted flavour\'s named origins are https, and every one\'s host is in its `hosts` (the egress door\'s per-mode set)', () => {
    for (const m of Object.values(ADAPTERS)) for (const f of ['test-environment', 'live'] as const) for (const [name, o] of Object.entries(m.flavours[f]?.origins ?? {})) { expect(new URL(o).protocol, `${m.id} ${f} ${name}`).toBe('https:'); expect(m.flavours[f]!.hosts, `${m.id} ${f} ${name}`).toContain(new URL(o).hostname) }
  })
  it('select hands the set to the transport and the adapter', async () => {
    const mod = { ...ADAPTERS.ecb!, id: 'bank', flavours: { simulator: { path: '/bank' }, 'test-environment': null, live: { baseUrl: API, hosts: ['api.bank.example', 'auth.bank.example'], credential: 'none' as const, origins: { auth: AUTH } } } }
    const seen: unknown[] = []
    const { selection, instance } = buildAdapter({ ...mod, create: (ctx: AdapterContext) => { seen.push(ctx.origins); return { ports: { 'market-data': { referenceRates: async () => (await ctx.transport(`${AUTH}/x`)).status } } } } } as never, 'live', { simulatorOrigin: 'http://127.0.0.1:1', base: answer({}) })
    expect(selection.origins).toEqual({ auth: AUTH })
    expect(seen).toEqual([{ auth: AUTH }])
    expect(await (instance.ports['market-data'] as { referenceRates(): Promise<number> }).referenceRates()).toBe(200)
  })
})

describe('the transport (the one local function the egress door replaces)', () => {
  it('reaches only its flavour\'s origin: another host, another port, a credential in the address, and a redirect are refused', async () => {
    const host = await startSimHost({ providers: SIMULATORS.map((s) => s()) })
    try {
      const f = outboundFor('ecb', 'simulator', host.urlOf('ecb'))
      await expect(f('http://127.0.0.1:9/x')).rejects.toBeInstanceOf(OutboundRefused)
      await expect(f('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml')).rejects.toBeInstanceOf(OutboundRefused)
      await expect(f(`http://user:pw@127.0.0.1:${host.port}/ecb/x`)).rejects.toBeInstanceOf(OutboundRefused)
      expect((await f(`${host.urlOf('ecb')}/stats/eurofxref/eurofxref-daily.xml`)).status).toBe(200)
      host.provider('ecb')
    } finally { await host.close() }
  })
  it('a simulator flavour must be on loopback and a hosted one on https', () => {
    expect(() => outboundFor('ecb', 'simulator', 'http://example.com')).toThrow(OutboundRefused)
    expect(() => outboundFor('ecb', 'live', 'http://www.ecb.europa.eu')).toThrow(OutboundRefused)
    expect(() => outboundFor('ecb', 'live', 'https://www.ecb.europa.eu')).not.toThrow()
  })
})

describe('which flavour a mode may use (ADR-1 decisions 2 and 4)', () => {
  const sim = 'http://127.0.0.1:14510'
  const pm = ADAPTERS.postmark!, ecb = ADAPTERS.ecb!
  const LIVE_TOKEN = '8c5a1f3e-1b2d-4e5f-9a0b-1c2d3e4f5a6b'
  it('paper: the simulator only; a live credential is refused, not ignored; a public file is the real one only when asked for by name', () => {
    expect(selectFlavour(pm, 'paper', { simulatorOrigin: sim })).toMatchObject({ flavour: 'simulator', baseUrl: `${sim}/postmark` })
    expect(selectFlavour(pm, 'paper', { simulatorOrigin: sim, secret: POSTMARK_TEST_TOKEN })).toMatchObject({ flavour: 'simulator', secret: null })
    expect(() => selectFlavour(pm, 'paper', { simulatorOrigin: sim, secret: LIVE_TOKEN })).toThrow(FlavourRefused)
    expect(selectFlavour(ecb, 'paper', { simulatorOrigin: sim }).flavour).toBe('simulator')
    expect(selectFlavour(ecb, 'paper', { simulatorOrigin: sim, realPublicData: true })).toMatchObject({ flavour: 'live', baseUrl: 'https://www.ecb.europa.eu' })
    expect(selectFlavour(pm, 'paper', { simulatorOrigin: sim, realPublicData: true }).flavour).toBe('simulator') // a credentialed service is never "public data"
  })
  it('sandbox: the test environment only with a credential that PROVES test; no key means the simulator (said); live or unproven is refused', () => {
    expect(selectFlavour(pm, 'sandbox', { simulatorOrigin: sim, secret: POSTMARK_TEST_TOKEN })).toMatchObject({ flavour: 'test-environment', baseUrl: 'https://api.postmarkapp.com', secret: POSTMARK_TEST_TOKEN })
    const none = selectFlavour(pm, 'sandbox', { simulatorOrigin: sim })
    expect(none.flavour).toBe('simulator'); expect(none.note).toMatch(/no test-environment key/)
    expect(() => selectFlavour(pm, 'sandbox', { simulatorOrigin: sim, secret: LIVE_TOKEN })).toThrow(/proves live/)
    expect(() => selectFlavour(pm, 'sandbox', { simulatorOrigin: sim, secret: 'looks-like-nothing-1' })).toThrow(/neither/)
    expect(() => selectFlavour(ecb, 'sandbox', { simulatorOrigin: sim, secret: 'anything-at-all-123' })).toThrow(FlavourRefused) // a public file takes no credential: one given is unproven
  })
  it('live: the live service with a credential that proves live; a test token or none is refused; a provider with no live service is closed', () => {
    expect(selectFlavour(pm, 'live', { simulatorOrigin: sim, secret: LIVE_TOKEN })).toMatchObject({ flavour: 'live', baseUrl: 'https://api.postmarkapp.com' })
    expect(() => selectFlavour(pm, 'live', { simulatorOrigin: sim, secret: POSTMARK_TEST_TOKEN })).toThrow(FlavourRefused)
    expect(() => selectFlavour(pm, 'live', { simulatorOrigin: sim })).toThrow(/needs a credential/)
    expect(selectFlavour(ecb, 'live', { simulatorOrigin: sim })).toMatchObject({ flavour: 'live' })
    expect(() => selectFlavour({ ...pm, flavours: { ...pm.flavours, live: null } }, 'live', { simulatorOrigin: sim, secret: LIVE_TOKEN })).toThrow(/closed in live mode/)
  })
  it('the instance is built over the one transport: in paper it can reach the simulator and nothing else', async () => {
    const { instance } = buildAdapter(ecb, 'paper', { simulatorOrigin: sim })
    expect(instance.ports['market-data']).toBeDefined()
    const host = await startSimHost({ providers: SIMULATORS.map((s) => s()) })
    try {
      const b = buildAdapter(ecb, 'paper', { simulatorOrigin: host.origin })
      expect((await (b.instance.ports['market-data'] as { referenceRates(): Promise<{ date: string }> }).referenceRates()).date).toBe('2026-01-02')
    } finally { await host.close() }
  })
})
