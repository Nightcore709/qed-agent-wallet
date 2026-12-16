/**
 * R15 D-265: work for a household is done in that household's own context, whoever started it. Through Engine.tick() (not a desk's own
 * tick): a rupee household and a dollar household each have a resting US limit buy that the fill gate refuses (the owner raised the floor
 * after it was placed); a rupee household has the same on the China and Hong Kong desk. Each household's note is in its own currency,
 * the tick does not throw, and no home-context fault is counted. The same with the two households' orders interleaved in one tick, and
 * with a request ticking the China and Hong Kong desk inside another household's context.
 */
import { describe, expect, it } from 'vitest'
import { createApproval } from './approvals.ts'
import { FakeClock } from './core.ts'
import { Engine } from './engine.ts'
import { createAction, getAction } from './execute.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { homeContextFaults, inHomeCurrency, inServerScope, resetHomeContextFaults } from './home-currency.ts'
import { CnhkDesk, type OrderTermsIn } from './cn-hk-desk.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { makeKit } from './testkit.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { zonedInstant } from '../shared/zone.ts'
import { approveWithPasskey } from './test-passkey.ts'
import type { OrderParams } from './types.ts'
import { asNumber } from './pg-sql.fixtures.ts'

const NY_OPEN = Date.parse('2026-11-18T16:00:00Z') // 11:00 in New York, a Wednesday
const SPY = 'xus:SPY'

function boot(): { e: Engine; clock: FakeClock; rupee: string; dollar: string } {
  const clock = new FakeClock(NY_OPEN)
  const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper' }, { clock, live: false })
  const rupee = 'usr_rupee', dollar = 'usr_dollar'
  for (const [id, h] of [[rupee, 'rupee'], [dollar, 'dollar']] as const) e.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, h, h, 'x', clock.now())
  openHousehold(e.db, rupee, DEFAULT_OPENING, {}, clock.now())
  openHousehold(e.db, dollar, { bank: 5_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, { homeCurrency: 'USD' }, clock.now())
  return { e, clock, rupee, dollar }
}
const px = (e: Engine, id: string, bid: string, ask: string): void => { for (const [type, price] of [['bid', bid], ['ask', ask]] as const) e.ctx.market.update({ instrumentId: id, type, price, sourceTs: e.ctx.clock.now(), precision: 'ms', recvTs: e.ctx.clock.now(), provider: 'test' }) }
const setLine = (e: Engine, userId: string, minor: number): void => { e.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', ${asNumber(minor)}) WHERE id = ?`, minor, userId) }
function limitBuy(e: Engine, userId: string, eid: string, amount: number): string {
  const params = { side: 'buy', purpose: 'manual', instrumentId: SPY, type: 'limit', amount: String(amount), limitPrice: '490.00', currency: 'USD' } as unknown as OrderParams
  // R17 (P8): signed knowingly that, counting the instalments due after the next 30 days, the purchase goes below the floor (the sheet now
  // asks it of a purchase this size); the floor these tests raise stops the fill on the first floor check, which nothing here acknowledges
  const document = JSON.stringify({ v: 1, economicId: eid, action: { kind: 'order', venue: 'paper-us-exchange', params }, acknowledged: { belowFloorWithLaterDues: true } })
  const a = createApproval(e.db, userId, { purpose: 'action', subject: `action:${eid}`, document, requiresStepUp: false }, e.ctx.clock.now())
  approveWithPasskey(e.db, userId, a.id, e.ctx.clock.now())
  return createAction(e.ctx, { userId, origin: 'owner', kind: 'order', venue: 'paper-us-exchange', economicId: eid, params, approvalId: a.id }).id
}
/** n engine ticks, the price republished before each (a price older than the desk's freshness rule is not filled on). */
const tickMany = async (e: Engine, n: number, bid = '500.00', ask = '500.05'): Promise<void> => { for (let i = 0; i < n; i++) { (e.ctx.clock as FakeClock).advance(1500); px(e, SPY, bid, ask); await e.tick() } }
const sayings = (e: Engine, id: string): string => { const a = getAction(e.db, id)!; return `${a.state} ${a.error ?? ''} ${JSON.stringify(e.db.all('SELECT state, meta_json FROM pv_orders WHERE client_ref = ?', a.economic_id))}` }
/** The note a resting order carries where its owner reads it (pv_orders.meta_json, lastNote). */
const noteOf = (e: Engine, id: string): string => (JSON.parse(e.db.get<{ m: string }>('SELECT meta_json m FROM pv_orders WHERE client_ref = ?', getAction(e.db, id)!.economic_id)!.m) as { lastNote?: string }).lastNote ?? ''
/**
 * D-265 as it is guarded after R15-FA-35 (29 Nov 2026). What the decision is about: a household's own money is never written in another
 * household's currency. A floor refusal now also names the listing's price, then and now, and a US share's price is in US dollars for
 * every household ("USD 490.00"). So the earlier "no dollar figure anywhere in a rupee household's note" is restated in two halves, and
 * a leak fails either: (1) every figure of the household's own money, clause by clause (the worst case now and then, the floor now and
 * then, the bank balance when it is named), is in its home currency; (2) outside the one clause that gives the listing's price, the
 * note holds no figure in any other currency.
 */
const PRICE_CLAUSE = /the price of .+? (?:(?:fell|rose) from USD [\d,]+\.\d\d to USD [\d,]+\.\d\d|is unchanged at USD [\d,]+\.\d\d), and /
function householdMoneyIsIn(note: string, home: 'INR' | 'USD'): void {
  const fig = `${home === 'INR' ? '₹' : 'USD '}[\\d,]+\\.\\d\\d`
  expect(note, note).toMatch(new RegExp(`your worst case is ${fig}, below your floor of ${fig}\\.`))
  expect(note, note).toMatch(new RegExp(`that worst case (?:is unchanged at ${fig}|(?:fell|rose) from ${fig} to ${fig})\\.`))
  expect(note, note).toMatch(new RegExp(`Your floor went from ${fig} to ${fig}\\.`))
  for (const clause of note.match(/Your bank balance went from .+? to .+?\.\d\d\./g) ?? []) expect(clause, note).toMatch(new RegExp(`^Your bank balance went from ${fig} to ${fig}\\.$`))
  expect(note, note).toMatch(PRICE_CLAUSE)
  expect(note.replace(PRICE_CLAUSE, ''), note).not.toMatch(home === 'INR' ? /USD ?[0-9]|\$ ?[0-9]/ : /₹/)
}

describe('Engine.tick(): each household\'s resting order is worked, and told about, in its own currency', () => {
  it('a rupee household and a dollar household with a US order the floor stops, interleaved in one tick: each note in its own currency, no throw, no fault counted', async () => {
    resetHomeContextFaults()
    const { e, rupee, dollar } = boot()
    px(e, SPY, '500.00', '500.05')
    const q = prepareConversion(e.ctx, rupee, { sell: 'INR', buy: 'USD', amount: '3000.00', fixed: 'buy' })
    approveWithPasskey(e.db, rupee, q.approvalId, e.ctx.clock.now()); convertApproved(e.ctx, rupee, q.approvalId)
    const a = limitBuy(e, rupee, 'rupee-1', 120_000), b = limitBuy(e, dollar, 'dollar-1', 120_000)
    await tickMany(e, 3)
    // the owners raise their floors so that the resting orders no longer fit; then the price reaches the limit
    setLine(e, rupee, 900_000_000); setLine(e, dollar, 90_000_000)
    await expect(tickMany(e, 12, '489.90', '490.00')).resolves.toBeUndefined()
    const r = sayings(e, a), d = sayings(e, b)
    expect(r + d).toMatch(/floor/i)
    expect(d, d.slice(0, 500)).not.toMatch(/₹/)
    // restated (householdMoneyIsIn, above): each household's own money in its own currency, clause by clause; the listing's price, in
    // the listing's currency, is the only figure that may be in another, in the note and in everything else said about the order
    householdMoneyIsIn(noteOf(e, a), 'INR'); householdMoneyIsIn(noteOf(e, b), 'USD')
    expect(r.replace(PRICE_CLAUSE, ''), r.slice(0, 700)).not.toMatch(/USD [0-9]/)
    expect(homeContextFaults()).toEqual([])
  }, 120_000)

  it('a request that ticks the desks inside a dollar household\'s context writes a rupee household\'s notes in rupees', async () => {
    resetHomeContextFaults()
    const { e, rupee } = boot()
    px(e, SPY, '500.00', '500.05')
    const q = prepareConversion(e.ctx, rupee, { sell: 'INR', buy: 'USD', amount: '3000.00', fixed: 'buy' })
    approveWithPasskey(e.db, rupee, q.approvalId, e.ctx.clock.now()); convertApproved(e.ctx, rupee, q.approvalId)
    const a = limitBuy(e, rupee, 'rupee-2', 120_000)
    await tickMany(e, 3)
    setLine(e, rupee, 900_000_000)
    ;(e.ctx.clock as FakeClock).advance(1500); px(e, SPY, '489.90', '490.00')
    await inHomeCurrency('USD', () => e.ctx.venues.usExchange!.tick()) // what a dollar household's request that ticks a desk does
    await tickMany(e, 6, '489.90', '490.00')
    const r = sayings(e, a)
    expect(r).toMatch(/floor/i)
    householdMoneyIsIn(noteOf(e, a), 'INR') // restated: see householdMoneyIsIn, above
    expect(r.replace(PRICE_CLAUSE, ''), r.slice(0, 700)).not.toMatch(/USD [0-9]/)
    expect(homeContextFaults()).toEqual([])
  }, 120_000)
})

describe('the restated guard still fails on a leak', () => {
  const good = 'Not filled now: with this order counted as filled, your worst case is ₹5,19,718.66, below your floor of ₹90,00,000.00. Since this order was placed, the price of SPDR S&P 500 ETF Trust (paper, US) fell from USD 500.05 to USD 490.00, and that worst case is unchanged at ₹5,19,718.66. Your floor went from ₹3,00,000.00 to ₹90,00,000.00. It keeps resting and fills when the worst case is back at or above the floor, or ends as its terms say.'
  it('a rupee household\'s note with its money in rupees and the listing\'s price in dollars passes', () => { householdMoneyIsIn(good, 'INR') })
  for (const [what, leak] of [
    ['the worst case now in dollars', good.replace('your worst case is ₹5,19,718.66', 'your worst case is USD 6,254.00')],
    ['the floor now in dollars', good.replace('below your floor of ₹90,00,000.00', 'below your floor of USD 108,303.00')],
    ['the worst case then in dollars', good.replace('is unchanged at ₹5,19,718.66', 'is unchanged at USD 6,254.00')],
    ['the floor then in dollars', good.replace('went from ₹3,00,000.00', 'went from USD 3,610.00')],
    ['a bank balance in dollars', good.replace(' It keeps resting', ' Your bank balance went from USD 9,000.00 to USD 8,000.00. It keeps resting')],
    ['a dollar figure anywhere else', good.replace(' It keeps resting', ' It needs USD 1,200.00. It keeps resting')],
    ['a dollar-sign figure anywhere else', good.replace(' It keeps resting', ' It needs $1,200.00. It keeps resting')],
  ] as const) it(`${what}: fails`, () => { expect(leak).not.toBe(good); expect(() => householdMoneyIsIn(leak, 'INR')).toThrow() })
  it('a dollar household\'s note reads dollars throughout; one rupee figure in it fails', () => {
    const usd = good.replace(/₹([\d,]+\.\d\d)/g, 'USD $1')
    householdMoneyIsIn(usd, 'USD')
    expect(() => householdMoneyIsIn(usd.replace('your worst case is USD 5,19,718.66', 'your worst case is ₹5,19,718.66'), 'USD')).toThrow()
  })
})

describe('the China and Hong Kong desk: its tick works each household in that household\'s own context', () => {
  class Feed implements PriceFeed {
    q: CnhkQuote | null = null
    private readonly now: () => number
    constructor(now: () => number) { this.now = now }
    set(bid: string, ask: string): void { const l = LISTINGS.find((x) => x.code === '2800')!; this.q = { listingId: l.id, bid: parsePx(bid)!, ask: parsePx(ask)!, last: parsePx(ask)!, prevClose: parsePx('25.00')!, bidSize: 100_000n, askSize: 100_000n, provider: CNHK_PROVIDER, sourceTs: this.now(), recvTs: this.now() } }
    quote(): CnhkQuote | null { return this.q ? { ...this.q, recvTs: this.now(), sourceTs: this.now() } : null }
    held(): boolean { return false }
  }
  it('GET /api/cnhk by a dollar household (the desk\'s tick inside its request scope and context), and the desk\'s own timer: a rupee household\'s order is told in rupees, nothing throws, no fault is counted', async () => {
    resetHomeContextFaults()
    const k = makeKit({ start: zonedInstant('2026-11-30', '10:00', ZONE), profile: { spending: 0, line: 30_000_000 } })
    const feed = new Feed(() => k.clock.now()); const desk = new CnhkDesk(k.db, k.clock, k.market, feed)
    feed.set('25.00', '25.02')
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'HKD', amount: '20000.00', fixed: 'buy' }); approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    const t: OrderTermsIn = { route: 'hk-direct', listingId: LISTINGS.find((x) => x.code === '2800')!.id, side: 'buy', type: 'limit', qty: '500', limitPrice: '25.00' }
    const sheet = desk.prepare(k.userId, t)
    if (sheet.refusal) throw new Error(`${sheet.refusal.code}: ${sheet.refusal.text}`)
    approveWithPasskey(k.db, k.userId, sheet.approval!.id, k.clock.now())
    const o = desk.place(k.userId, sheet.approval!.id)
    k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', 79_000_000) WHERE id = ?`, k.userId)
    feed.set('24.98', '25.00'); k.clock.advance(5000)
    await inServerScope('request', 'GET /api/cnhk', () => inHomeCurrency('USD', () => desk.tick())) // a dollar household opens the page
    const note = JSON.stringify(k.db.get('SELECT * FROM pv_orders WHERE client_ref = ?', o.clientRef))
    expect(note).toMatch(/floor/)
    expect(note, note.slice(0, 500)).not.toMatch(/USD [0-9]|US\$/)
    expect(homeContextFaults()).toEqual([])
    // the desk's own five-second timer (api.ts) has a scope and no household: each household's part is wrapped, so it neither throws nor is counted
    k.clock.advance(5000); feed.set('24.98', '25.00')
    await inServerScope('run', 'the China and Hong Kong desk timer', () => desk.tick())
    expect(homeContextFaults()).toEqual([])
  }, 60_000)
})
