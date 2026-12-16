/**
 * R17 ACCESS (the desk's listings): `features.parts` tells what the China and Hong Kong desk closes, listing group by listing group
 * (`cnhk.listings.*`, and the mainland route), from the same rows the desk's own guard reads (server/cn-hk-desk.ts `deskOpenTo`), so a screen can hide the
 * desk's links from a household the desk refuses. The desk still refuses by itself. Three proofs: every listing the desk refuses for a household is closed in
 * that household's parts, with the desk's own words; an open one is not told; and a scan fails if the desk refuses a household by a rule the parts do not tell.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CnhkDesk, deskClosedWhy, type OrderTermsIn } from './cn-hk-desk.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { featuresOf } from './features.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { DESK_CANNOT_SIZE, partById, PARTS, partsToldTo } from './parts-table.ts'
import { makeKit } from './testkit.ts'
import { PAPER_CURRENCIES, type Currency } from '../shared/currency.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { LISTINGS, ROUTES as DESK_ROUTES, settlementCurrency } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { zonedInstant } from '../shared/zone.ts'
import { homeRefusal } from './home-currency.ts'

const APP = join(import.meta.dirname, '..')
const k = makeKit({ start: zonedInstant('2026-11-30', '10:00', ZONE) })
const ids = {} as Record<Currency, string>
for (const c of PAPER_CURRENCIES) {
  if (c === 'INR') { ids[c] = k.userId; continue }
  const id = `usr_${c.toLowerCase()}`
  k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, c.toLowerCase(), c, 'x', k.clock.now())
  const opening = { ...DEFAULT_OPENING, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }
  if (homeRefusal(c) === null) openHousehold(k.db, id, opening, { homeCurrency: c, line: 0 }, k.clock.now())
  else { openHousehold(k.db, id, opening, { line: 0 }, k.clock.now()); const p = JSON.parse(k.db.get<{ profile_json: string }>('SELECT profile_json FROM users WHERE id = ?', id)!.profile_json) as Record<string, unknown>; k.db.run('UPDATE users SET profile_json = ? WHERE id = ?', JSON.stringify({ ...p, homeCurrency: c }), id) }
  ids[c] = id
}
class Feed implements PriceFeed {
  held(): boolean { return false }
  quote(id: string, now: number): CnhkQuote | null {
    const px: Record<string, [string, string, string]> = { 'lst:XHKG:700': ['479.60', '479.80', '480.00'], 'lst:XSHG:601318': ['49.99', '50.01', '50.00'] }
    const x = px[id]; return x ? { listingId: id, bid: parsePx(x[0])!, ask: parsePx(x[1])!, last: parsePx(x[1])!, prevClose: parsePx(x[2])!, bidSize: 1_000_000n, askSize: 1_000_000n, provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } : null
  }
}
const desk = new CnhkDesk(k.db, k.clock, k.market, new Feed())
const L = (code: string) => LISTINGS.find((l) => l.code === code)!
/** One order for each group of listings the desk closes by settlement currency. */
const GROUPS: { id: string; settlement: 'CNH' | 'HKD' | 'CNY'; terms: OrderTermsIn }[] = [
  { id: 'cnhk.listings.cnh', settlement: 'CNH', terms: { route: 'northbound-shanghai', listingId: L('601318').id, side: 'buy', type: 'limit', qty: '100', limitPrice: '50.01' } },
  { id: 'cnhk.listings.hkd', settlement: 'HKD', terms: { route: 'hk-direct', listingId: L('700').id, side: 'buy', type: 'limit', qty: '100', limitPrice: '479.80' } },
  { id: 'cnhk.listings.cny', settlement: 'CNY', terms: { route: 'cn-domestic', listingId: L('600519').id, side: 'buy', type: 'limit', qty: '100', limitPrice: '1500.00' } },
]

describe('the desk\'s listing closures are told through features.parts, from the rows the desk reads', () => {
  it('every listing the desk refuses a household for its home currency is closed in that household\'s parts, in the desk\'s own words', () => {
    let refused = 0
    for (const c of PAPER_CURRENCIES) {
      const told = featuresOf(c).parts
      for (const g of GROUPS) {
        const sheet = desk.prepare(ids[c], g.terms, false)
        if (sheet.refusal?.code === 'home-currency') {
          refused++
          expect(told.closed[g.id], `${c} ${g.id}`).toBe('home-currency')
          expect(told.words[g.id], `${c} ${g.id}`).toBe(sheet.refusal.text)
          expect(told.words[g.id]).toBe(deskClosedWhy(c, g.settlement))
        } else expect(told.closed[g.id], `${c} ${g.id}: open for the household, so not told closed`).toBeUndefined()
      }
    }
    expect(refused).toBeGreaterThan(20)
  })
  it('an open group is not told closed: the rupee household, and a household of the group\'s own currency', () => {
    expect(Object.keys(featuresOf('INR').parts.closed).filter((i) => i.startsWith('cnhk.listings.'))).toEqual([])
    expect(featuresOf('HKD').parts.closed['cnhk.listings.hkd']).toBeUndefined()
    expect(featuresOf('HKD').parts.closed['cnhk.listings.cnh']).toBe('home-currency')
    expect(featuresOf('CNH').parts.closed['cnhk.listings.cnh']).toBeUndefined()
    expect(featuresOf('CNH').parts.closed['cnhk.listings.hkd']).toBe('home-currency')
    expect(featuresOf('USD').parts.closed['cnhk.listings.cny']).toBe('home-currency')
  })
  it('the mainland route is closed to every household, and told so in the desk\'s own words', () => {
    for (const c of PAPER_CURRENCIES) {
      const told = partsToldTo(c)
      expect(told.closed['cnhk.mainland-route'], c).toBe('route-not-allowed')
      expect(told.words['cnhk.mainland-route']).toBe(DESK_ROUTES['cn-domestic'].refusal)
    }
    expect(desk.prepare(ids.INR, GROUPS[2]!.terms, false).refusal?.code).toBe('route-not-allowed')
  })
  it('every listing the desk has settles in a group that is told', () => {
    const primary = (mic: string) => (mic === 'XSHG' ? 'northbound-shanghai' : mic === 'XSHE' ? 'northbound-shenzhen' : 'hk-direct')
    const told = new Set(GROUPS.map((g) => g.settlement))
    for (const l of LISTINGS) expect(told.has(settlementCurrency(l, primary(l.mic)) as 'CNH' | 'HKD' | 'CNY'), l.code).toBe(true)
    for (const g of GROUPS) expect(partById(g.id)!.settlement).toBe(g.settlement)
  })
  it('the words are the row\'s: closed by default, and decided by the guard the desk calls (an edit of the row is what both follow)', () => {
    const p = partById('cnhk.listings.hkd')! as unknown as { homes: Record<string, unknown> }
    const was = p.homes
    p.homes = { ...was, EUR: { open: true } }
    try {
      // the row opened to the euro opens nothing until the desk can size an order for it: the desk refuses in its sizing words, and the parts tell exactly that
      const told = partsToldTo('EUR'), sheet = desk.prepare(ids.EUR, GROUPS[1]!.terms, false)
      expect([sheet.refusal?.code, sheet.refusal?.text]).toEqual(['home-currency', DESK_CANNOT_SIZE('HKD', 'EUR')])
      expect([told.closed['cnhk.listings.hkd'], told.words['cnhk.listings.hkd']]).toEqual(['home-currency', DESK_CANNOT_SIZE('HKD', 'EUR')])
    } finally { p.homes = was }
    expect(partsToldTo('EUR').closed['cnhk.listings.hkd']).toBe('home-currency')
  })
})

describe('a scan: the desk refuses a household by no rule the parts do not tell', () => {
  const code = readFileSync(join(APP, 'server', 'cn-hk-desk.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  it('every refusal code the desk makes is either one the parts tell, or named here as about the order and not the household', () => {
    const made = [...new Set([...code.matchAll(/\brefuse\('([a-z-]+)'/g)].map((m) => m[1]!))].sort()
    // told through the parts: home-currency (cnhk.listings.*); route-not-allowed comes from routeAccess (shared/cnhk/identity.ts) and is told by cnhk.mainland-route
    const toldCodes = new Set(PARTS.filter((p) => p.id.startsWith('cnhk.')).flatMap((p) => PAPER_CURRENCIES.flatMap((c) => { const x = partsToldTo(c).closed[p.id]; return x ? [x] : [] })))
    expect([...toldCodes].sort()).toEqual(['home-currency', 'route-not-allowed'])
    // R17 (the floor lane, P5): `reserve` is added. Old: 11 codes. New: 12. Reason: a bank-paid buy is held to what must stay in the bank, as the floor is, by the household's own figures (not a part the household is told it lacks)
    const ABOUT_THE_ORDER: Record<string, string> = {
      'approval-lapsed': 'the approval of this order', 'calendar-ends': 'the market calendar', floor: 'the household\'s own floor, by its figures', reserve: 'the household\'s own bank reserve, by its figures', 'household-paused': 'the household\'s own pause',
      'insufficient-buying-power': 'the balance', 'insufficient-sellable': 'the holding', invalid: 'the terms typed', 'market-closed': 'the session', 'over-cap': 'the size', 'price-limit': 'the price', 'quota-exhausted': 'the day\'s quota',
    }
    expect(made.filter((c) => !toldCodes.has(c)).sort()).toEqual(Object.keys(ABOUT_THE_ORDER).sort())
    expect(made.filter((c) => toldCodes.has(c))).toEqual(['home-currency'])
    // the household-by-currency guard the desk calls is the one the rows read
    expect(code).toMatch(/deskOpenTo\(homeNow, c\)/)
    expect(code.match(/householdHome\(/g)!.length).toBeGreaterThan(0)
  })
  it('the desk\'s refusal by the household\'s currency is made in one place, and by the guard that reads the rows', () => {
    expect(code.match(/refuse\('home-currency'/g)).toHaveLength(1)
    // the second place the desk says home-currency is the sizing refusal (rate.why of homeSize): its words and its guard are the parts' (deskSizesIn, DESK_SIZING_WORDS)
    expect(code).toMatch(/!deskSizesIn\(c, home\)\) return \{ size: null, why: DESK_SIZING_WORDS\(c, home\)/)
    expect(code).not.toMatch(/home !== 'INR'/)
    expect(code).toMatch(/export const deskOpenTo = [^\n]*listingOpenTo\(/)
  })
})
