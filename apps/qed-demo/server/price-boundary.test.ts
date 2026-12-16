/**
 * The price boundary (R15): every provider that can write a price is in the register with a licence, a source, a coverage and one
 * answer per use; Finnhub's conditional rights hold only on the owner's statement; a restricted or unverified right is never
 * "allowed" to a third party; an unknown provider is never permitted; and the market view, the history and the live stream carry
 * the boundary's fields. A seeded fault for each: an unregistered provider, Finnhub shown without the approval, an unverified right
 * read as permitted, a quote with no licence, and a chart with no source.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { boundaryContextFrom, envelope, registryView } from './price-boundary.ts'
import { history, marketView } from './views.ts'
import { instrument } from './registry.ts'
import { makeKit } from './testkit.ts'
import { usPriceState } from './us-prices.ts'
import { canonicalProvider, mayUse, PRICE_USES, PROVIDER_RIGHTS, providerRecord } from '../shared/price-rights.ts'
import { SOURCE } from '../src/lib/words.ts'

const SERVER = import.meta.dirname

describe('the provider register', () => {
  it('has an entry, with licence, source, coverage and every use, for each provider the server code can write a price for', () => {
    const ids = new Set<string>()
    for (const f of readdirSync(SERVER).filter((n) => n.endsWith('.ts') && !n.includes('.test.') && n !== 'testkit.ts')) {
      for (const m of readFileSync(join(SERVER, f), 'utf8').matchAll(/provider: '([a-z][a-z-]+)'/g)) ids.add(m[1]!)
    }
    for (const id of ['anthropic-sdk', 'claude-cli', 'scripted', 'none', 'injected', 'qed']) ids.delete(id) // model providers (ai.ts), not price providers
    expect([...ids].sort()).toEqual(expect.arrayContaining(['amfi', 'binance', 'coinbase', 'coindcx', 'frankfurter', 'nyfed', 'synthetic-markets']))
    for (const id of ids) expect(providerRecord(id), `${id} is a price provider with no register entry`).not.toBeNull()
    for (const id of ['finnhub', 'synthetic', 'mfapi-history', 'fbil-recorded']) expect(providerRecord(id), id).not.toBeNull()
    for (const r of Object.values(PROVIDER_RIGHTS)) {
      expect(r.licence.length, `${r.id} licence`).toBeGreaterThan(20)
      expect(r.sourceUrl.length, `${r.id} source`).toBeGreaterThan(3)
      expect(r.coverage.length, `${r.id} coverage`).toBeGreaterThan(10)
      for (const u of PRICE_USES) { expect(r.rights[u], `${r.id}.${u}`).toBeDefined(); expect(r.rights[u].basis.length).toBeGreaterThan(5) }
    }
  })
  it('names every provider the interface lists, so no listed source has no stated rights', () => {
    for (const id of Object.keys(SOURCE)) expect(providerRecord(id), `${id} is listed on Grow with no register entry`).not.toBeNull()
  })
  it('says an access to one market proves nothing for another: Finnhub\'s coverage names only US names', () => {
    expect(PROVIDER_RIGHTS.finnhub!.coverage).toMatch(/US-listed names only/)
    expect(PROVIDER_RIGHTS.finnhub!.coverage).toMatch(/nothing for any other market/)
  })
})

describe('what a provider\'s price may be used for', () => {
  it('Finnhub: no use is allowed without the owner\'s approval statement, and the storage, display and derived uses are with it', () => {
    for (const u of ['display', 'storage', 'derived'] as const) {
      expect(mayUse('finnhub', u, {}).allowed, u).toBe(false)
      expect(mayUse('finnhub', u, { approved: true }).allowed, u).toBe(true)
    }
    // an export is not established even with the approval
    expect(mayUse('finnhub', 'export', { approved: true }).allowed).toBe(false)
  })
  it('a restricted or unverified right is never allowed to a third party', () => {
    for (const r of Object.values(PROVIDER_RIGHTS)) for (const u of PRICE_USES) {
      const s = r.rights[u].status
      if (s === 'restricted' || s === 'unverified') expect(mayUse(r.id, u, {}).allowed, `${r.id}.${u} is ${s}`).toBe(false)
    }
    expect(mayUse('coindcx', 'display', {}).allowed).toBe(false)
    expect(mayUse('amfi', 'export', {}).allowed).toBe(false)
  })
  it('an unknown provider is not permitted, and says so', () => {
    const v = mayUse('some-new-feed', 'display', { approved: true, ownerReview: true })
    expect(v).toMatchObject({ allowed: false, status: 'unknown' })
    expect(v.why).toMatch(/no record of the provider/)
  })
  it('synthetic prices are generated here: allowed for every use, and labelled synthetic', () => {
    for (const u of PRICE_USES) expect(mayUse('synthetic-markets', u, {}).allowed).toBe(true)
    expect(mayUse('synthetic-markets', 'display', {}).status).toBe('none')
  })
})

describe('the envelope and the views', () => {
  it('wraps a price with provider, licence, source, source time, coverage, freshness and the per-use answers', () => {
    const k = makeKit()
    const inst = instrument(k.db, 'xus:SPY')!
    const now = k.clock.now()
    const e = envelope({ provider: 'finnhub', sourceTs: now - 5_000, recvTs: now - 2_000, precision: 's' }, inst, now, boundaryContextFrom({}))
    expect(e).toMatchObject({ provider: 'finnhub', known: true, synthetic: false, sourceTs: now - 5_000, recvTs: now - 2_000, attribution: { text: 'Market data: Finnhub' } })
    expect(e.licence).toMatch(/Finnhub terms of service/); expect(e.coverage).toMatch(/US-listed names only/); expect(e.sourceUrl).toMatch(/finnhub\.io/)
    expect(e.uses.display).toEqual({ status: 'conditional', allowed: false })
    expect(envelope({ provider: 'finnhub', sourceTs: now, recvTs: now, precision: 's' }, inst, now, boundaryContextFrom({ QED_FINNHUB_DISPLAY: 'approved' })).uses.display.allowed).toBe(true)
    const u = envelope({ provider: 'brand-new', sourceTs: null, recvTs: now, precision: 'none' }, inst, now, boundaryContextFrom({}))
    expect(u).toMatchObject({ known: false, licence: null, attribution: null }); expect(Object.values(u.uses).every((x) => !x.allowed && x.status === 'unknown')).toBe(true)
  })
  it('the market view carries the register and each quote says whether its provider is known and synthetic', () => {
    const k = makeKit()
    k.market.update({ instrumentId: 'xus:SPY', type: 'ask', price: '514.12', size: null, sourceTs: k.clock.now(), precision: 's', recvTs: k.clock.now(), provider: 'synthetic-markets' })
    k.market.update({ instrumentId: 'xus:SPY', type: 'bid', price: '514.01', size: null, sourceTs: k.clock.now(), precision: 's', recvTs: k.clock.now(), provider: 'finnhub' })
    k.market.flush()
    // a Finnhub quote with no feed status row must not crash the view: it reads Unavailable and never decides
    expect(usPriceState(k.market, 'xus:SPY', k.clock.now())).toMatchObject({ label: 'Unavailable', usable: false })
    const v = marketView(k.db, k.market, k.clock.now()) as { rights: Record<string, { licence: string; uses: Record<string, unknown> }>; instruments: { id: string; quotes: Record<string, { known: boolean; synthetic: boolean; attribution: unknown }> }[] }
    expect(Object.keys(v.rights)).toEqual(expect.arrayContaining(Object.keys(PROVIDER_RIGHTS)))
    for (const r of Object.values(v.rights)) { expect(r.licence.length).toBeGreaterThan(20); expect(Object.keys(r.uses).sort()).toEqual([...PRICE_USES].sort()) }
    const spy = v.instruments.find((i) => i.id === 'xus:SPY')!
    expect(spy.quotes.ask).toMatchObject({ known: true, synthetic: true, attribution: null })
    expect(spy.quotes.bid).toMatchObject({ known: true, synthetic: false, attribution: { url: 'https://finnhub.io' } })
    expect(registryView(boundaryContextFrom({})).finnhub!.uses.display.allowed).toBe(false)
  })
  it('a chart\'s history names the providers its points came from, with their licences', () => {
    const k = makeKit()
    // two days inside the 30-day window, counted back from now (fixed dates of 16 and 13 Nov fell out of it on 14 Dec 2026)
    const daysAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)
    k.db.run('INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, ?, ?, ?, ?)', 'amfi:120716', daysAgo(5), '100.0000', k.clock.now(), 'amfi')
    k.db.run('INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, ?, ?, ?, ?)', 'amfi:120716', daysAgo(8), '99.0000', k.clock.now(), 'mfapi-history')
    const h = history(k.db, 'amfi:120716', { days: 30 }) as { sources: string[]; providers: Record<string, { licence?: string; known?: boolean }> }
    expect(h.sources.sort()).toEqual(['amfi', 'mfapi-history'])
    expect(h.providers.amfi!.licence).toMatch(/personal and non-commercial/)
    k.db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES ('xus:SPY', 'bid', '500.00', 1, ?, 'synthetic-markets')", Date.now())
    const us = history(k.db, 'xus:SPY', { hours: 6 }) as { sources: string[] }
    expect(us.sources).toEqual(['synthetic-markets'])
    const unknown = history(k.db, 'amfi:120716', { days: 30 }) // seeded fault guard: an unregistered source would come back known:false
    expect(Object.values(unknown.providers as Record<string, { known?: boolean }>).every((p) => p.known !== false)).toBe(true)
  })
})

describe('one canonical id for every string the code writes (R15-P-3)', () => {
  it('every provider and source string a writer can write maps to a canonical id with a rights row', () => {
    const strings = new Set<string>()
    for (const f of readdirSync(SERVER).filter((n) => n.endsWith('.ts') && !n.includes('.test.') && n !== 'testkit.ts')) {
      const text = readFileSync(join(SERVER, f), 'utf8')
      for (const m of text.matchAll(/provider: '([a-z][a-z-]+)'/g)) strings.add(m[1]!)
      for (const m of text.matchAll(/INTO daily_values \(instrument_id, value_date, value, recv_ts, source\) VALUES[^\n]*?, '([a-z][a-z-]+)'\)/g)) strings.add(m[1]!)
    }
    strings.add('synthetic'); strings.add('synthetic-markets') // the constants SYNTHETIC and SYNTH_MARKETS the generators write
    for (const id of ['anthropic-sdk', 'claude-cli', 'scripted', 'none', 'injected', 'qed']) strings.delete(id)
    expect([...strings]).toEqual(expect.arrayContaining(['amfi-navall', 'mfapi-history', 'frankfurter', 'nyfed', 'coindcx']))
    for (const id of strings) expect(canonicalProvider(id), `${id}: a string the code writes with no canonical provider id`).not.toBeNull()
    expect(canonicalProvider('amfi-navall')).toBe('amfi'); expect(canonicalProvider('made-up')).toBeNull(); expect(canonicalProvider(null)).toBeNull()
    for (const r of Object.values(PROVIDER_RIGHTS)) expect(canonicalProvider(r.id)).toBe(r.id)
    expect(Object.keys(PROVIDER_RIGHTS)).toEqual(expect.arrayContaining(['fbil-recorded', 'cbb-recorded', 'hkma-recorded', 'synthetic-crosses', 'frankfurter', 'nyfed']))
  })
})
