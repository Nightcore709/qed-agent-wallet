/**
 * R17, ADR-5 decision 14 (step 3): the closures made INSIDE handlers stay where they are in this step, and each has a row of the
 * parts table that describes it (`by: 'handler'`). This file proves each description: for every such row and every one of the
 * eleven home currencies it calls the real handler (or, where the handler is one exported guard, the guard), and compares open or
 * closed, the status, the code and the words with the row. The countries of a row are proved the same way, for every country a
 * household can declare. Two scans at the end hold the list complete: a refusal for a home currency or a country in a file this
 * table does not describe fails here.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { addAbroadPayee, prepareAbroad, ROUTES as ABROAD_ROUTES } from './abroad.ts'
import { unavailableKinds } from './ai.ts'
import { cnhkView } from './cn-hk-api.ts'
import { CnhkDesk, deskClosedWhy, deskOpenTo, type OrderTermsIn } from './cn-hk-desk.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { AppError } from './core.ts'
import { FX_DESK_OFFER, instrumentOffer } from './eligibility.ts'
import { prepareConversion } from './fx.ts'
import { homeOffered, homeRefusal, householdHome, INR_ONLY_REASON } from './home-currency.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { LEGAL_JURISDICTIONS } from './legal.ts'
import { proposeClaim } from './netting.ts'
import { previewAction } from './owner.ts'
import { COUNTRY_REFUSAL, PAPER, type Part, partById, PARTS, REASONS } from './parts-table.ts'
import { buildDraft, kindCatalogue, kindsOffered } from './programs.ts'
import { instruments } from './registry.ts'
import { stressView } from './stress.ts'
import { makeKit } from './testkit.ts'
import { US_HOME_REASON, usHomeOk } from './us-money.ts'
import { type Currency, marketAccessRefusal, NO_MARKET_CURRENCIES, PAPER_CURRENCIES } from '../shared/currency.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { LISTINGS, routeAccess, ROUTES as DESK_ROUTES, settlementCurrency } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { zonedInstant } from '../shared/zone.ts'
import type { Ctx } from './types.ts'

const APP = join(import.meta.dirname, '..')
const part = (id: string): Part => { const p = partById(id); if (!p) throw new Error(`no part ${id}`); return p }
const handlerParts = PARTS.filter((p) => p.by === 'handler')
/** What the row says for a home currency: open, or the refusal's status, code and words. */
const row = (p: Part, c: Currency): { open: true } | { open: false; status: number | null; code: string | null; words: string | null } => {
  const cell = p.homes[c]
  if (cell.open) return { open: true }
  const r = REASONS[cell.reason]
  return { open: false, status: r.status, code: r.code, words: r.words(c, p) }
}
/** What a handler did: nothing refused, or the refusal it threw. */
type Did = { refused: false } | { refused: true; status: number; code: string; message: string; fields?: Record<string, string> }
const did = (fn: () => unknown): Did => { try { fn(); return { refused: false } } catch (e) { if (e instanceof AppError) return { refused: true, status: e.status, code: e.code, message: e.message, ...(e.fields ? { fields: e.fields } : {}) }; throw e } }
const didAsync = async (fn: () => Promise<unknown>): Promise<Did> => { try { await fn(); return { refused: false } } catch (e) { if (e instanceof AppError) return { refused: true, status: e.status, code: e.code, message: e.message }; throw e } }

/** One paper household for each of the eleven home currencies. JPY and BHD cannot be opened, so theirs is opened and then given the currency where the code reads it. */
function households(start?: number) {
  const k = makeKit(start === undefined ? {} : { start })
  const ids = {} as Record<Currency, string>
  for (const c of PAPER_CURRENCIES) {
    if (c === 'INR') { ids[c] = k.userId; continue }
    const id = `usr_${c.toLowerCase()}`
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, c.toLowerCase(), `${c} household`, 'x', k.clock.now())
    const opening = { ...DEFAULT_OPENING, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }
    if (homeRefusal(c) === null) openHousehold(k.db, id, opening, { homeCurrency: c, line: 0 }, k.clock.now())
    else { openHousehold(k.db, id, opening, { line: 0 }, k.clock.now()); k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.homeCurrency', ?) WHERE id = ?`, c, id) }
    ids[c] = id
  }
  for (const c of PAPER_CURRENCIES) expect(householdHome(k.db, ids[c])).toBe(c)
  return { k, ids }
}
/** One rupee household for each country a household can declare. */
function countries() {
  const k = makeKit()
  const ids = {} as Record<string, string>
  for (const j of LEGAL_JURISDICTIONS) {
    const id = `usr_in_${j.toLowerCase()}`
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, `in-${j.toLowerCase()}`, `Household in ${j}`, 'x', k.clock.now())
    openHousehold(k.db, id, DEFAULT_OPENING, { jurisdiction: j }, k.clock.now())
    ids[j] = id
  }
  return { k, ids }
}
const offeredIn = (p: Part, j: string): boolean => { const c = p.modes[PAPER].countries; return c === 'all' || c.includes(j) }

describe('the rows that describe a handler are the ones this file proves', () => {
  it('every handler row is proved below, by name', () => {
    expect(handlerParts.map((p) => p.id)).toEqual([
      'household.home-currency',
      'programs.kind.invest', 'programs.kind.sweep', 'programs.kind.swp', 'programs.kind.paydown', 'programs.kind.bills', 'programs.kind.exit', 'programs.kind.floor', 'programs.kind.rebalance', 'programs.kind.split', 'programs.kind.goal',
      'actions.order.funds', 'actions.order.government-securities', 'actions.order.shares', 'actions.order.coins', 'actions.order.us-shares', 'actions.order.in-cny-cnh-hkd',
      'actions.pay.india-rails', 'cnhk.listings.cnh', 'cnhk.listings.cny', 'cnhk.listings.hkd', 'cnhk.mainland-route', 'ask.order', 'lab.stress-test', 'desk.netting-books',
    ])
  })
})

describe('household.home-currency: set-up refuses a currency that cannot be a home currency', () => {
  const p = part('household.home-currency')
  it.each(PAPER_CURRENCIES)('%s: the guard and the real set-up agree with the row', (c) => {
    const says = row(p, c)
    expect(homeRefusal(c) === null).toBe(says.open)
    expect(homeOffered().includes(c)).toBe(says.open)
    const k = makeKit({ user: false })
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_new', 'new', 'New', 'x', k.clock.now())
    const got = did(() => openHousehold(k.db, 'usr_new', DEFAULT_OPENING, { homeCurrency: c }, k.clock.now()))
    if (says.open) { expect(got).toEqual({ refused: false }); expect(householdHome(k.db, 'usr_new')).toBe(c) }
    else {
      expect(got).toMatchObject({ refused: true, status: says.status, code: says.code, fields: { homeCurrency: says.words } })
      expect(says.words).toBe(homeRefusal(c))
      expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM entries WHERE user_id = ?', 'usr_new')!.n).toBe(0)
    }
  })
  it('today that closes the yen and the dinar, and nothing else', () => {
    expect(PAPER_CURRENCIES.filter((c) => !p.homes[c].open)).toEqual(['JPY', 'BHD'])
  })
})

describe('programs.kind.*: an instruction of a kind is drafted only by a household the row is open to', () => {
  const { k, ids } = households()
  const kinds = PARTS.filter((p) => p.instructionKind !== undefined)
  it('there is a row for every kind in the catalogue, in its order', () => {
    expect(kinds.map((p) => p.instructionKind)).toEqual(kindCatalogue().map((x) => x.kind))
  })
  it.each(PAPER_CURRENCIES)('%s: buildDraft refuses exactly the kinds the table closes, in the table\'s words; the chooser lists exactly the open ones', (c) => {
    for (const p of kinds) {
      const says = row(p, c)
      const got = did(() => buildDraft(k.ctx, ids[c], p.instructionKind!, {}, {}, k.clock.now()))
      // an open kind goes on to its own checks (these empty details are refused there, for another reason)
      if (says.open) expect([p.id, got.refused && got.code === 'rupees_only']).toEqual([p.id, false])
      else expect([p.id, got]).toEqual([p.id, { refused: true, status: says.status, code: says.code, message: says.words }])
    }
    expect(kindsOffered(c).kinds.map((x) => x.kind as string)).toEqual(kinds.filter((p) => p.homes[c].open).map((p) => p.instructionKind))
  })
})

describe('ask.order and the kinds: Ask is told the same closures, in the same words', () => {
  const kinds = PARTS.filter((p) => p.instructionKind !== undefined), ask = part('ask.order')
  it.each(PAPER_CURRENCIES)('%s: what Ask may not propose is what the table closes', (c) => {
    const closed = [...kinds.filter((p) => !p.homes[c].open).map((p) => ({ kind: p.instructionKind!, reason: (row(p, c) as { words: string }).words })), ...(ask.homes[c].open ? [] : [{ kind: 'order', reason: (row(ask, c) as { words: string }).words }])]
    expect(unavailableKinds(c)).toEqual(closed)
  })
})

describe('actions.order.*: an order by hand, by the venue of what it names', () => {
  const { k, ids } = households()
  const orders = PARTS.filter((p) => p.venue !== undefined)
  const tradable = instruments(k.db).filter((i) => i.tradable)
  it('every venue with something to trade has a row, and every row a venue with something to trade', () => {
    expect([...new Set(tradable.map((i) => i.venue))].sort()).toEqual(orders.map((p) => p.venue!).sort())
    expect(tradable.length).toBeGreaterThan(20)
  })
  it.each(PAPER_CURRENCIES)('%s: previewing an order for each tradable instrument is refused exactly where its venue\'s row is closed, in the row\'s words', async (c) => {
    for (const i of tradable) {
      const p = orders.find((x) => x.venue === i.venue)!
      const says = row(p, c)
      const got = await didAsync(() => previewAction(k.ctx, ids[c], { kind: 'order', instrumentId: i.id, side: 'buy', amount: 500_000 }))
      if (says.open) expect([i.id, got.refused && (got.code === 'rupees_only' || got.code === 'us_home_currency')]).toEqual([i.id, false])
      else expect([i.id, got]).toEqual([i.id, { refused: true, status: says.status, code: says.code, message: says.words }])
    }
  })
  it('US shares: the one guard the three places share (owner.ts, us-order.ts, policy.ts) agrees with the row for every currency', () => {
    const p = part('actions.order.us-shares')
    for (const c of PAPER_CURRENCIES) { const says = row(p, c); expect([c, usHomeOk(c)]).toEqual([c, says.open]); if (!says.open) expect(says.words).toBe(US_HOME_REASON(c)) }
    for (const f of ['server/owner.ts', 'server/us-order.ts', 'server/policy.ts']) expect(readFileSync(join(APP, f), 'utf8'), f).toMatch(/usHomeOk\(/)
  })
  it('an order of the general ticket stated in CNY, CNH or HKD is refused for every household, whatever its home currency', async () => {
    const p = part('actions.order.in-cny-cnh-hkd')
    for (const c of PAPER_CURRENCIES) {
      const says = row(p, c)
      expect(says).toMatchObject({ open: false, status: 409, code: 'no_market_access', words: null })
      for (const stated of NO_MARKET_CURRENCIES) {
        const got = await didAsync(() => previewAction(k.ctx, ids[c], { kind: 'order', instrumentId: tradable[0]!.id, side: 'buy', amount: 500_000, currency: stated }))
        expect([c, stated, got]).toEqual([c, stated, { refused: true, status: 409, code: 'no_market_access', message: marketAccessRefusal(stated) }])
      }
    }
    // and only those three
    expect((await didAsync(() => previewAction(k.ctx, ids.INR, { kind: 'order', instrumentId: tradable[0]!.id, side: 'buy', amount: 500_000, currency: 'USD' })))).not.toMatchObject({ code: 'no_market_access' })
    expect([...NO_MARKET_CURRENCIES]).toEqual(['CNY', 'CNH', 'HKD'])
  })
})

describe('actions.pay.india-rails: India\'s rails are for a rupee household; any other has the one simulated bank transfer, and nothing is refused', () => {
  const k = makeKit()
  const p = part('actions.pay.india-rails')
  it.each(PAPER_CURRENCIES)('%s: the rail a payment goes by', (c) => {
    const says = row(p, c)
    for (const [asked, amount] of [['upi', 10_000n], ['imps', 10_000n], ['neft', 10_000n], ['rtgs', 25_000_000n]] as const) {
      const chosen = k.venues.rail.chooseRail(amount, 'someone@upi', asked, c)
      expect([asked, chosen]).toEqual([asked, says.open ? { rail: asked } : { rail: 'transfer' }])
    }
    if (!says.open) expect(says).toEqual({ open: false, status: null, code: null, words: null })
  })
})

describe('cnhk.listings.*: the China and Hong Kong desk, by the currency a listing settles in', () => {
  const at = (d: string, t: string): number => zonedInstant(d, t, ZONE)
  const { k, ids } = households(at('2026-11-30', '10:00'))
  class Feed implements PriceFeed {
    held(): boolean { return false }
    quote(id: string, now: number): CnhkQuote | null {
      const px: Record<string, [string, string, string]> = { 'lst:XHKG:700': ['479.60', '479.80', '480.00'], 'lst:XSHG:601318': ['49.99', '50.01', '50.00'] }
      const x = px[id]; return x ? { listingId: id, bid: parsePx(x[0])!, ask: parsePx(x[1])!, last: parsePx(x[1])!, prevClose: parsePx(x[2])!, bidSize: 1_000_000n, askSize: 1_000_000n, provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } : null
    }
  }
  const desk = new CnhkDesk(k.db, k.clock, k.market, new Feed())
  const L = (code: string) => LISTINGS.find((l) => l.code === code)!
  const terms: Record<'CNH' | 'HKD', OrderTermsIn> = {
    CNH: { route: 'northbound-shanghai', listingId: L('601318').id, side: 'buy', type: 'limit', qty: '100', limitPrice: '50.01' },
    HKD: { route: 'hk-direct', listingId: L('700').id, side: 'buy', type: 'limit', qty: '100', limitPrice: '479.80' },
  }
  const rows = { CNH: part('cnhk.listings.cnh'), HKD: part('cnhk.listings.hkd') }
  it('the two rows are every listing: each settles in offshore renminbi or in Hong Kong dollars by its own route', () => {
    const primary = (mic: string) => (mic === 'XSHG' ? 'northbound-shanghai' : mic === 'XSHE' ? 'northbound-shenzhen' : 'hk-direct')
    expect(new Set(LISTINGS.map((l) => settlementCurrency(l, primary(l.mic))))).toEqual(new Set(['CNH', 'HKD']))
    expect([rows.CNH.settlement, rows.HKD.settlement]).toEqual(['CNH', 'HKD'])
  })
  it.each(PAPER_CURRENCIES)('%s: the guard, the order sheet and the page agree with the rows', (c) => {
    for (const s of ['CNH', 'HKD'] as const) {
      const says = row(rows[s], c)
      expect([s, deskOpenTo(c, s)]).toEqual([s, says.open])
      // the real path: the sheet POST /api/cnhk/sheet answers, which carries a refusal inside and is not an HTTP refusal
      const sheet = desk.prepare(ids[c], terms[s], false)
      if (says.open) expect([s, sheet.refusal?.code === 'home-currency']).toEqual([s, false])
      else {
        expect([s, sheet.refusal]).toEqual([s, { code: says.code, text: says.words }])
        expect(says.words).toBe(deskClosedWhy(c, s))
        expect(says.status).toBeNull()
      }
    }
    // the page marks each listing open or closed by the same rule
    const view = cnhkView({ ...k.ctx, db: k.db } as Ctx, ids[c]) as unknown as { listings: { open: boolean; closedWhy: string | null; settlementCurrency: 'CNH' | 'HKD' }[] }
    expect(view.listings).toHaveLength(LISTINGS.length)
    for (const l of view.listings) { const says = row(rows[l.settlementCurrency], c); expect([l.open, l.closedWhy]).toEqual([says.open, says.open ? null : (says as { words: string }).words]) }
  })
})

describe('cnhk.listings.cny: a listing settled in onshore renminbi is the mainland\'s domestic route, which its own row closes to every household', () => {
  const { k, ids } = households(zonedInstant('2026-11-30', '10:00', ZONE))
  const desk = new CnhkDesk(k.db, k.clock, k.market, { held: () => false, quote: () => null })
  const p = part('cnhk.listings.cny')
  it.each(PAPER_CURRENCIES)('%s: the guard is the row, and the sheet of a domestic-route order is refused by the row first, then by the route', (c) => {
    const says = row(p, c)
    expect(deskOpenTo(c, 'CNY')).toBe(says.open)
    const sheet = desk.prepare(ids[c], { route: 'cn-domestic', listingId: LISTINGS.find((l) => l.code === '600519')!.id, side: 'buy', type: 'limit', qty: '100', limitPrice: '1500.00' }, false)
    expect(sheet.refusal?.code).toBe(says.open ? 'route-not-allowed' : 'home-currency')
    if (!says.open) expect(sheet.refusal?.text).toBe((says as { words: string }).words)
  })
  it('today it is open to the rupee and the renminbi, as the guard always said', () => {
    expect(PAPER_CURRENCIES.filter((c) => p.homes[c].open)).toEqual(['INR', 'CNY'])
  })
})

describe('cnhk.mainland-route: mainland China\'s domestic route is closed to every household', () => {
  const p = part('cnhk.mainland-route')
  it('the route\'s own rule refuses every listing, to buy and to sell, in the row\'s words; it asks nothing of the household, so the row is closed for all eleven', () => {
    for (const c of PAPER_CURRENCIES) expect(row(p, c)).toEqual({ open: false, status: null, code: 'route-not-allowed', words: DESK_ROUTES['cn-domestic'].refusal })
    for (const l of LISTINGS) for (const side of ['buy', 'sell'] as const) expect(routeAccess(l, 'cn-domestic', side)).toEqual({ ok: false, refusal: { code: 'route-not-allowed', text: DESK_ROUTES['cn-domestic'].refusal } })
    expect(routeAccess.length).toBeLessThan(6) // listing, route, side, investor, list date: no household, no currency
  })
})

describe('lab.stress-test: the stress test\'s own module refuses a household outside the rupee, behind the gate', () => {
  const { k, ids } = households()
  const p = part('lab.stress-test')
  it.each(PAPER_CURRENCIES)('%s', (c) => {
    const says = row(p, c)
    const got = did(() => stressView(k.ctx, ids[c], k.clock.now()))
    if (says.open) expect(got).toEqual({ refused: false })
    else expect(got).toEqual({ refused: true, status: says.status, code: says.code, message: says.words })
  })
})

describe('desk.netting-books: netting refuses a claim when the workspace that makes it, or the one it names, keeps its books in another currency', () => {
  const { k, ids } = households()
  const p = part('desk.netting-books')
  const who = { personId: 'p', role: 'owner' as const }
  const claim = (by: string, against: string) => did(() => proposeClaim(k.db, by, who, { counterparty: against, direction: 'owed-to-me', amountPaise: 100_000, memo: 'x' }, k.clock.now()))
  // a second rupee workspace, to be the other side of a claim
  k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_inr2', 'inr-two', 'Second rupee household', 'x', k.clock.now())
  openHousehold(k.db, 'usr_inr2', DEFAULT_OPENING, {}, k.clock.now())
  it.each(PAPER_CURRENCIES)('%s: as the one that claims, and as the one claimed against', (c) => {
    const says = row(p, c)
    const mine = claim(ids[c], 'inr-two'), theirs = claim('usr_inr2', c === 'INR' ? 'tester' : c.toLowerCase())
    if (says.open) { expect(mine.refused && mine.code === 'rupees_only').toBe(false); expect(theirs.refused && theirs.code === 'rupees_only').toBe(false) }
    else {
      expect(mine).toEqual({ refused: true, status: says.status, code: says.code, message: says.words })
      expect(theirs).toEqual({ refused: true, status: says.status, code: says.code, message: says.words })
      expect(says.words).toBe(INR_ONLY_REASON(c, 'Netting between workspaces'))
    }
  })
})

describe('the countries of a row: a handler refuses a household that lives where the row is not offered', () => {
  const { k, ids } = countries()
  const tradable = instruments(k.db).filter((i) => i.tradable)
  it('the table says of each offer what server/eligibility.ts says, and nothing more', () => {
    expect(part('fx.exchange').modes[PAPER].countries).toEqual(FX_DESK_OFFER.offeredIn)
    for (const i of tradable) expect([i.id, PARTS.find((p) => p.venue === i.venue)!.modes[PAPER].countries]).toEqual([i.id, instrumentOffer({ id: i.id, kind: i.kind, venue: i.venue, name: i.name, tradable: true }).offeredIn])
    for (const r of ABROAD_ROUTES) expect([r.id, part('abroad.pay').modes[PAPER].countries]).toEqual([r.id, r.offer.offeredIn])
    // every other row is offered in every country
    expect(PARTS.filter((p) => p.modes[PAPER].countries !== 'all').map((p) => p.id)).toEqual(['fx.exchange', 'abroad.pay', 'cards', 'actions.order.funds', 'actions.order.government-securities', 'actions.order.shares', 'actions.order.coins', 'actions.order.us-shares'])
  })
  const refusedHere = (got: Did): boolean => got.refused && got.status === COUNTRY_REFUSAL.status && got.code === COUNTRY_REFUSAL.code
  it.each(LEGAL_JURISDICTIONS)('%s: the exchange\'s quote, an order for each tradable instrument and a payment abroad', async (j) => {
    const fx = did(() => prepareConversion(k.ctx, ids[j]!, { sell: 'INR', buy: 'USD', amount: '10.00', fixed: 'buy' }))
    expect(['fx.exchange', refusedHere(fx)]).toEqual(['fx.exchange', !offeredIn(part('fx.exchange'), j)])
    if (refusedHere(fx)) expect((fx as { message: string }).message).toMatch(/^The paper FX desk is offered, on paper, only to households in India; this household is in /)
    for (const i of tradable) {
      const p = PARTS.find((x) => x.venue === i.venue)!
      const got = await didAsync(() => previewAction(k.ctx, ids[j]!, { kind: 'order', instrumentId: i.id, side: 'buy', amount: 500_000 }))
      expect([i.id, refusedHere(got)]).toEqual([i.id, !offeredIn(p, j)])
      if (refusedHere(got)) expect((got as { message: string }).message.startsWith(`${i.name} is offered, on paper, only to households in India; this household is in `)).toBe(true)
    }
    const payee = addAbroadPayee(k.db, ids[j]!, { name: 'Anita Rao', country: 'US', currency: 'USD', routing: '021000021', account: '123456789' }, k.clock.now())
    const abroad = did(() => prepareAbroad(k.ctx, ids[j]!, { payeeId: payee.id, amount: '10.00', purpose: 'family', from: 'INR' }))
    expect(['abroad.pay', refusedHere(abroad)]).toEqual(['abroad.pay', !offeredIn(part('abroad.pay'), j)])
    // adding the payee was not refused anywhere: its row is offered in every country
    expect(offeredIn(part('abroad.payees'), j)).toBe(true)
  })
})

/**
 * Source with its comments taken out, and nothing else: a `//` or a `/*` inside a string, a template or a regular expression is kept
 * (round 2: the first scan cut a line at the `//` of a URL in a string, and so hid what followed it). A single-quoted or double-quoted string
 * ends at the end of its line, so an apostrophe in the text of a screen cannot swallow the code after it.
 */
export function withoutComments(src: string): string {
  let out = '', i = 0, prev = ';'
  const n = src.length
  const expression = (from: number): { text: string; end: number } => {
    let j = from, depth = 1, text = ''
    while (j < n && depth > 0) {
      const ch = src[j]!
      if (ch === '{') depth++
      else if (ch === '}') { depth--; if (depth === 0) break }
      else if (ch === "'" || ch === '"') { let k = j + 1; while (k < n && src[k] !== ch && src[k] !== '\n') { if (src[k] === '\\') k++; k++ } text += src.slice(j, k + 1); j = k + 1; continue }
      else if (ch === '`') { let k = j + 1; while (k < n && src[k] !== '`') { if (src[k] === '\\') k++; k++ } text += src.slice(j, k + 1); j = k + 1; continue }
      text += ch; j++
    }
    return { text: `${text}}`, end: j + 1 }
  }
  while (i < n) {
    const c = src[i]!, d = src[i + 1]
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; out += ' '; continue }
    if (c === "'" || c === '"') { let j = i + 1; while (j < n && src[j] !== c && src[j] !== '\n') { if (src[j] === '\\') j++; j++ } out += src.slice(i, j + 1); i = j + 1; prev = c; continue }
    if (c === '`') {
      let j = i + 1; out += '`'
      while (j < n && src[j] !== '`') {
        if (src[j] === '\\') { out += src.slice(j, j + 2); j += 2; continue }
        if (src[j] === '$' && src[j + 1] === '{') { out += '${'; const sub = expression(j + 2); out += sub.text; j = sub.end; continue }
        out += src[j]; j++
      }
      out += '`'; i = j + 1; prev = '`'; continue
    }
    if (c === '/' && /[(,=:[!&|?{};]/.test(prev)) {
      let j = i + 1, inClass = false
      while (j < n && src[j] !== '\n') { if (src[j] === '\\') { j += 2; continue } if (src[j] === '[') inClass = true; else if (src[j] === ']') inClass = false; else if (src[j] === '/' && !inClass) break; j++ }
      out += src.slice(i, j + 1); i = j + 1; prev = '/'; continue
    }
    out += c; if (!/\s/.test(c)) prev = c; i++
  }
  return out
}

describe('the scan reads code, not comments: a // inside a string is not a comment', () => {
  it('keeps what follows a URL in a string, a template or a regular expression, and drops real comments', () => {
    expect(withoutComments("const u = 'http://x.in/a'; home === 'INR' // gone\n")).toBe("const u = 'http://x.in/a'; home === 'INR' \n")
    expect(withoutComments('const t = `see ${"//"} and // here`; if (home !== "INR") throw x /* gone */')).toBe('const t = `see ${"//"} and // here`; if (home !== "INR") throw x  ')
    expect(withoutComments("const r = /\\/\\/x/; home === 'INR'")).toBe("const r = /\\/\\/x/; home === 'INR'")
    expect(withoutComments("<p>It's a page</p>\nif (home === 'INR') hide()\n")).toContain("home === 'INR'")
  })
})

describe('the list is complete: no other file closes a part for a home currency or a country', () => {
  const sources = (dir: string): string[] => readdirSync(join(APP, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : sources(join(dir, e.name))) : /\.tsx?$/.test(e.name) && !/\.test\.|\.d\.ts$/.test(e.name) ? [join(dir, e.name)] : []))
  const code = (f: string): string => withoutComments(readFileSync(join(APP, f), 'utf8'))
  const filesWith = (re: RegExp, dirs: readonly string[] = ['server', 'shared']): string[] => dirs.flatMap(sources).filter((f) => re.test(code(f))).sort()
  /** Each file a scan finds is named here with the judgment that makes it not a closure of its own (or the row that describes it). A file not named fails the scan: give the closure a row, or say why it is none. */
  const judged = (found: string[], where: Record<string, string>): void => { expect(found).toEqual(Object.keys(where).sort()) }

  it('by name: the guards and refusals that were closures by home currency are in the files the rows name, and read their rows', () => {
    judged(filesWith(/requireRupeeHome\(|INR_ONLY_REASON\(|'rupees_only'|'us_home_currency'|usHomeOk\(|US_HOME_REASON\(|deskOpenTo\(|deskClosedWhy\(|\bHOME_KINDS\b|homeRefusal\(|homeOffered\(|requireOpen\(|requireOrderOpen\(|kindOpenTo\(|listingOpenTo\(|indiaRailsOpenTo\(|usSharesOpenTo\(/), {
      'server/fx.ts': 'the rupee desk\'s own guard (R17 EXCHANGE, 11 Dec): the row fx.exchange is open to every home, and the desk is the rupee household\'s; every other home is served by server/exchange.ts (quoteForHome, convertForHome). It is not a closure the table could hold: it makes the rupee desk unreachable by a direct call for any other home',
      'server/home-currency.ts': 'the words (INR_ONLY_REASON, requireRupeeHome: the fallback for what the table has no row for) and the set-up rule (homeOffered, homeRefusal): household.home-currency',
      'server/parts-table.ts': 'the table, and the readers of its rows',
      'server/household.ts': 'household.home-currency (validateProfile)',
      'server/api.ts': 'household.home-currency (the set-up screen\'s list and GET /api/household/defaults)',
      'server/programs.ts': 'programs.kind.* (buildDraft, kindsOffered, HOME_KINDS: all read the rows)',
      'server/owner.ts': 'actions.order.* (buildOrder reads the row of the venue)',
      'server/us-money.ts': 'actions.order.us-shares (usHomeOk reads the row; and what a US figure counts for, which is not a closure)',
      'server/us-order.ts': 'actions.order.us-shares',
      'server/policy.ts': 'actions.order.us-shares (the policy\'s own check)',
      'server/capacity.ts': 'actions.order.* (it refuses nothing itself: it words the order sheet\'s refusal, by its code, as "not open to this household here")',
      'server/cn-hk-desk.ts': 'cnhk.listings.* (deskOpenTo reads the rows)',
      'server/cn-hk-api.ts': 'cnhk.listings.* (the page marks each listing by the same guard)',
      'server/ai.ts': 'ask.order and the kinds (unavailableKinds reads the rows)',
      'server/stress.ts': 'lab.stress-test (reads its row)',
      'server/netting.ts': 'desk.netting-books (reads its row)',
      'server/venues.ts': 'actions.pay.india-rails (chooseRail reads its row)',
    })
  })
  it('a home currency compared with the rupee, or with another currency: every file that does is judged (a closure with no row fails here)', () => {
    judged(filesWith(/\b[A-Za-z]*[hH]ome[A-Za-z]*\s*(?:!==|===|!=|==)\s*'INR'|'INR'\s*(?:!==|===|!=|==)\s*[\w.]*[hH]ome/, ['server', 'shared', 'src']), {
      'server/ai.ts': 'the model\'s snapshot: wording, and the rupee amounts read out of a question. No access is decided here',
      'server/cn-hk-api.ts': 'the page\'s note on a missing reference rate: words only (the open or closed mark is deskOpenTo, which reads the rows)',
      'server/parts-table.ts': 'deskSizesIn: whom the desk can size an order for (homeSize calls it); the parts tell it with the desk\'s own words (parts-cnhk.r17-access.test.ts)',
      'server/cn-hk-returns.ts': 'valuing a holding in rupees: arithmetic, and the words that say why there is no figure',
      'server/exchange.ts': 'pricing (R17 EXCHANGE): a rupee household\'s reference is the pair\'s middle, as the rupee desk prices today (ADR-5 A3), and the money it buys counts at its haircut in the guard; any other home\'s is the end against it. It refuses nothing for a home: its door and its conversion ask the row fx.exchange (assertPart)',
      'server/fx.ts': 'the floor sentence of the one booking-time verdict (R17 EXCHANGE): which foreign-money rule it states, the rupee\'s haircut or the other homes\' nothing. Words only; no access is decided here',
      'server/features.ts': 'the session\'s legacy field `rupeeHome`: kept as it was (the differential holds it); the screens that read it (Earn, Holdings) move to the table\'s answer in a later step',
      'server/foreign-worst.ts': 'ADR-5 A2: a valuation rule (what counts toward the worst case), not a part a household may use',
      'server/home-currency.ts': 'the words and the arithmetic of the home currency (requireRupeeHome, thresholdIn, floorIn)',
      'server/household.ts': 'set-up: how a household\'s opening figures are saved',
      'server/name-check.ts': 'a sentence about which bank was asked',
      'server/policy.ts': 'what counts toward the floor (US shares count as zero for a rupee household): arithmetic of the floor, not access',
      'server/rate-announcements.ts': 'R17 G-RATES: whom the notice of the measured haircuts is written for (only a rupee household\'s foreign money counts, ADR-5 A2): words of a notice; no access is decided here',
      'server/us-money.ts': 'translating a US figure into the home currency: arithmetic',
      'server/us-order.ts': 'sizing a US order in the home currency: arithmetic',
      'server/us-returns-data.ts': 'valuing US holdings in rupees: arithmetic',
      'server/us-returns.ts': 'valuing US holdings in rupees: arithmetic',
      'server/valuation.ts': 'the words that say why there is no reference rate',
      'src/screens/ChinaHk.tsx': 'words on the desk\'s page about reaching CNH and HKD from rupees',
      'src/screens/Compose.tsx': 'startingParams: the figures a new instruction starts from. Outside the rupee its money figures start empty, so a rupee figure is never offered as another currency\'s; which kinds a household may write is the session\'s kinds (the rows)',
      'src/screens/UsReturns.tsx': 'the page\'s translation of US returns into rupees: words and figures',
    })
    judged(filesWith(/\b[A-Za-z.]*[hH]ome[A-Za-z]*\s*(?:!==|===)\s*'(?:USD|HKD|CNH|CNY|EUR|GBP|AED|SGD|JPY|BHD)'/, ['server', 'shared', 'src']), {
      'server/capacity.ts': 'which cash account pays for a US order: arithmetic',
      'server/policy.ts': 'which account pays, and the words about it (the closure itself is usHomeOk, which reads the row)',
      'server/spending-history.ts': 'the example history\'s second currency',
      'server/us-money.ts': 'translation and the cash account of a US-dollar household: arithmetic',
      'server/us-order.ts': 'the order sheet\'s lines and amounts for a US-dollar household: arithmetic and words',
      'src/screens/Holdings.tsx': 'the words that name the desk a household of that currency may use',
    })
  })
  it('a country compared, or a household\'s country asked: every file that does is judged; only an offer\'s own check and the gate refuse for it', () => {
    judged(filesWith(/jurisdictionOf\([^)]*\)\)?\s*(?:!==|===|!=|==)|(?:!==|===|!=|==)\s*jurisdictionOf\(|\.jurisdiction\s*(?:!==|===)|(?:!==|===)\s*[\w.]*[jJ]urisdiction/, ['server', 'shared', 'src']), {
      'server/household.ts': 'set-up: the country a household declares must be one of the list',
      'server/ops/claims.ts': 'the operator console: which market\'s statutory claim clocks (IN, US, UK, EU) apply to a household\'s claim, read from its country; it closes no part (R17 lead, at merge)',
      'server/risk/cert-in.ts': 'the CERT-In log-store check compares the region of the LOG STORE an operator states with India, not any household\'s country; it closes no part (R17 RISK, at merge)',
      'server/institution-setup.ts': 'whether a US business must be asked for a disclosure: not an access',
      'server/legal.ts': 'which agreement is in force: the jurisdiction research, not an access',
      'src/screens/DisputePack.tsx': 'where to escalate a dispute: words',
    })
    expect(filesWith(/assertOffered\(/)).toEqual(['server/abroad.ts', 'server/eligibility.ts', 'server/exchange.ts', 'server/fx.ts', 'server/owner.ts', 'server/parts-effect.ts'])
    for (const [f, fn] of [['server/fx.ts', 'prepareConversion'], ['server/exchange.ts', 'prepareExchange'], ['server/owner.ts', 'buildOrder'], ['server/abroad.ts', 'prepareAbroad']] as const) {
      const src = code(f)
      expect(src.match(/assertOffered\(/g), f).toHaveLength(1)
      const body = src.slice(src.indexOf(`function ${fn}(`))
      expect(body.indexOf('assertOffered('), `${f} ${fn}`).toBeGreaterThan(0)
      expect(body.slice(0, body.indexOf('assertOffered(')).includes('\nexport '), `${f}: the call is inside ${fn}`).toBe(false)
    }
    expect(filesWith(/'not_offered_here'/)).toEqual(['server/eligibility.ts', 'server/parts-table.ts'])
  })
  it('the screens: what a screen hides by the session\'s answer is judged. Each reads `features`, which the server derives from the table; the legacy `rupeeHome` is the one flag not read off a row', () => {
    judged(filesWith(/\b(?:features|f)\??\.(?:rupeeHome|rupeeInstruments|usShares|ideas|lab|closed|kinds)\b|\brupeeHome\b/, ['src', 'server']), {
      'server/api.ts': 'reads the session\'s kinds (an instruction the household may write): derived from the rows',
      'server/features.ts': 'the session\'s answer, derived from the table (and `rupeeHome`, see above)',
      'src/app/App.tsx': 'closed pages: the bounties, the wallet, the lab, an idea, the desk: by the table\'s closed areas',
      'src/lib/flows.ts': 'which flows a household is offered: by the session\'s answer',
      'src/screens/Accounts.tsx': 'hides the wallet row when the wallet is closed',
      'src/screens/Earn.tsx': 'hides freelance work and bounties: `rupeeHome` and the closed list',
      'src/screens/Evidence.tsx': 'the link to the walk-through says "an example" to a household whose home is not the rupee (`rupeeHome`), and the empty page does not name the wallet when it is closed (R17 FIX-V2, C-12): words, it refuses nothing',
      'src/screens/Holdings.tsx': 'hides funds, shares, coins, bills, the benchmark comparison (grow.compare) and the closed-note by the session\'s answer; `rupeeHome` for the closed-note',
      'src/screens/Home.tsx': 'hides the wallet when closed',
      'src/screens/Judge.tsx': 'a household whose home is not the rupee (`rupeeHome`) reads the walk-through as an example rupee household\'s, and is not shown the six steps on a wallet it is not offered (the lead\'s decision O-43; R17 FIX-V2, C-12): the wallet itself is refused by the table, not here',
      'src/screens/Pay.tsx': 'hides the wallet when closed',
      'src/screens/Protect.tsx': 'hides the wallet when closed',
      'src/screens/Safeguards.tsx': 'shows India\'s market and rail charges (the rates and rules QED relies on) only where the session\'s `rupeeInstruments` says the Indian markets are open (the lead\'s decision D-b): words, it refuses nothing',
      'src/screens/Save.tsx': 'hides the wallet aside when closed',
      'src/screens/Security.tsx': 'newPasskeyLimitWords: a new passkey\'s limit as a rupee figure only for a rupee household (`rupeeHome`), and only when the server sent no words of its own (DF-4): words, not access',
      'src/ui/closed.tsx': 'closedLink, the links every screen hides (Business\'s included) by the table\'s closed areas and the session\'s `lab` and `ideas`; marketOpen and watchOpen (the market list and the watchlist): by the session\'s `rupeeInstruments` and `usShares`',
      'src/ui/earn-directory.tsx': 'the work directory offers no form or button when the session\'s closed list holds `earn` (DF-7); a household may still read the listings',
      'src/ui/india-rules.tsx': 'one line saying India\'s rules and clock apply, to a household whose home is not the rupee (`rupeeHome`, DF-8): words only',
      'src/ui/kit.tsx': 'the session\'s type',
    })
  })
})

describe('cn-hk-desk.ts homeSize has a sentence by home currency and no row of its own: it cannot refuse anything', () => {
  it('blockerAt asks deskOpenTo (the rows) before it sizes an order, so a home currency the row closes is refused there, in the row\'s words; homeSize only words a figure', () => {
    const src = withoutComments(readFileSync(join(APP, 'server', 'cn-hk-desk.ts'), 'utf8'))
    const at = src.indexOf('blockerAt(userId: string')
    expect(at).toBeGreaterThan(0)
    const body = src.slice(at)
    expect(body.indexOf('deskOpenTo(homeNow')).toBeGreaterThan(0)
    expect(body.indexOf('deskOpenTo(homeNow')).toBeLessThan(body.indexOf('this.homeSize('))
    // the order sheet's own line (the size in the home currency) only words a figure: the sheet is refused by blockerAt, and no order is placed or filled without it
    expect(src.match(/this\.blockerAt\(/g)!.length).toBe(3)
  })
})
