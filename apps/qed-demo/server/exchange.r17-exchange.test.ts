/**
 * R17 EXCHANGE, step 4: THE EXCHANGE FOR EVERY HOME (ADR-5 decisions 3 and 5; A3; A8's table; the lead's finding 2).
 *
 * Every expected figure is read from exchange.r17-exchange.20261210.json, which exchange.r17-exchange.py worked out with exact fractions
 * outside the application: the 55 pair spreads (the larger tier, never the sum), fourteen executable quotes in both directions for
 * homes in INR, USD, GBP, AED, HKD, BHD and JPY, and 324 round trips (none returns more than it took). Then, end to end for households
 * in several currencies: one fill, the fee in the home currency, the size stated in it, the step-up on every conversion, the floor and
 * reserve guard whenever HOME money is sold, India's remittance ceiling counted on a rupee leg whatever the home, the "more than the
 * fee" refusal, and the refusals of two foreign currencies and of the onshore against the offshore renminbi.
 *
 *   npx vitest run server/exchange.r17-exchange.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import oracle from './exchange.r17-exchange.20261210.json' with { type: 'json' }
import { createApproval, getApproval } from './approvals.ts'
import type { AppError } from './core.ts'
import { documentFormat } from './document-versions.ts'
import { bookExchange, convertExchange, exchangeFee, exchangeFill, exchangeSpread, exchangeTerms, prepareExchange, priceExchange, SPREAD_TABLE, tierOf } from './exchange.ts'
import { DESK, FX_QUOTE_TTL_MS, prepareConversion } from './fx.ts'
import { CBB_PEG, CBUAE_PEG, FX_RECORDED, HKMA_USD, RECORDED_REFERENCES, referenceRates, SYNTHETIC_CROSSES } from './fx-rates.ts'
import { householdHome } from './home-currency.ts'
import { saveProfile } from './household.ts'
import { balance, verifyLedger } from './ledger.ts'
import { pairRate } from './pair-table.ts'
import { HKD_BAND, protectiveMinor } from './protective-table.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import { type Currency, minorUnit, PAPER_CURRENCIES } from '../shared/currency.ts'
import { showRatio } from '../shared/instrument.ts'

/** A week after the recorded references were observed: each is in date. */
const T = Date.parse('2026-12-14T05:00:00Z') // R17 G-RATES: an instant at which the ECB's set of 9 Dec 2026, the one recorded set, is in force (25 Nov before, under the set it replaced)
const recorded = referenceRates(null, T)
const caught = (fn: () => unknown): AppError => { try { fn() } catch (e) { return e as AppError } throw new Error('expected a refusal') }
const kitIn = (home: Currency): Kit => makeKit({ start: T, ...(home === 'INR' ? {} : { profile: { homeCurrency: home } }) })
/**
 * Quote and book. The door (prepareExchange) asks the parts table first, as the rupee desk does, and the row `fx.exchange` is still closed
 * to every home but the rupee: it opens when the routes are wired here, after the floor lane's merge, never before. So a rupee home goes
 * the whole way (the door, the passkey, convertExchange); for another home the test takes the same terms (exchangeTerms writes nothing),
 * makes the approval of their document, and books it as convertExchange does, inside a transaction.
 */
function exchange(k: Kit, sell: Currency, buy: Currency, fixed: 'sell' | 'buy', amount: string) {
  if (householdHome(k.db, k.userId) === 'INR') {
    const p = prepareExchange(k.ctx, k.userId, { sell, buy, fixed, amount })
    approveWithPasskey(k.db, k.userId, p.approvalId, k.clock.now())
    return { quote: p.quote, doc: JSON.parse(p.document) as Record<string, unknown>, approvalId: p.approvalId, fill: convertExchange(k.ctx, k.userId, p.approvalId) }
  }
  const t = exchangeTerms(k.ctx, k.userId, { sell, buy, fixed, amount }, k.clock.now())
  const a = createApproval(k.db, k.userId, { purpose: 'fx-conversion', subject: `fx:${t.quote.id}`, document: t.document, ttlMs: FX_QUOTE_TTL_MS, requiresStepUp: true }, k.clock.now())
  const booked = k.db.tx(() => bookExchange(k.ctx, k.userId, t.quote, { approvalId: a.id, now: k.clock.now() }))
  return { quote: t.quote, doc: JSON.parse(t.document) as Record<string, unknown>, approvalId: a.id, fill: exchangeFill(booked.fill, false, householdHome(k.db, k.userId)) }
}
const count = (k: Kit, table: 'approvals' | 'entries' | 'fx_fills'): number => k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${table} WHERE user_id = ?`, k.userId)!.n

describe('the oracle\'s inputs are the application\'s own (else: run the oracle again)', () => {
  it('the set, the pegs, the band, the tiers and the fee', () => {
    expect(oracle.inputs.fbilRupeesPerUnit).toEqual(FX_RECORDED.rates) // the ECB's set since R17 G-RATES (the key keeps the earlier set's name)
    expect(oracle.inputs.usdPerBhd).toBe(CBB_PEG.usdPerBhd)
    expect(oracle.inputs.aedPerUsd).toEqual({ low: CBUAE_PEG.sells, high: CBUAE_PEG.buys, mid: SYNTHETIC_CROSSES.AED.perUsd })
    expect(oracle.inputs.hkdPerUsd).toEqual({ low: HKD_BAND.limit, high: HKD_BAND.minimum, mid: HKMA_USD.hkdPerUsd })
    const cny = RECORDED_REFERENCES.CNY, cnh = RECORDED_REFERENCES.CNH
    expect(oracle.inputs.syntheticPerUsd).toEqual({ SGD: SYNTHETIC_CROSSES.SGD.perUsd, CNY: cny.state === 'synthetic' ? cny.perUsd : null, CNH: cnh.state === 'synthetic' ? cnh.perUsd : null })
    for (const c of PAPER_CURRENCIES) {
      expect(oracle.inputs.exponent[c as keyof typeof oracle.inputs.exponent], c).toBe(minorUnit(c))
      expect(oracle.inputs.tierBps[c as keyof typeof oracle.inputs.tierBps], c).toBe(tierOf(c))
      expect(BigInt(oracle.inputs.feeMinor[c as keyof typeof oracle.inputs.feeMinor]), c).toBe(exchangeFee(c))
      expect(exchangeFee(c), c).toBe(protectiveMinor('desk-fee', c))
    }
    expect(exchangeFee('INR')).toBe(DESK.feeMinor)
  })
})

describe('one spread (decision 5): the larger of the two tiers, written as a table of the 55 pairs', () => {
  it('the table has the 55 pairs, each the oracle\'s and the rule\'s, and either order reads the same entry', () => {
    expect(Object.keys(SPREAD_TABLE).length).toBe(55)
    expect(SPREAD_TABLE).toEqual(oracle.spreads)
    for (const a of PAPER_CURRENCIES) for (const b of PAPER_CURRENCIES) {
      if (a === b) continue
      expect(exchangeSpread(a, b), `${a}/${b}`).toBe(Math.max(tierOf(a), tierOf(b)))
      expect(exchangeSpread(a, b)).toBe(exchangeSpread(b, a))
    }
    // never the sum: the dollar against the dirham is 75, not 125
    expect(exchangeSpread('USD', 'AED')).toBe(75)
  })
})

describe('the price of one conversion, for every kind of home, from the oracle', () => {
  for (const q of oracle.quotes) {
    const home = q.home as Currency, other = q.other as Currency
    it(`${home} home ${q.ownerBuys ? 'buys' : 'sells'} ${other}, ${q.fixed} fixed at ${q.amount}`, () => {
      const pair = pairRate(recorded, other, home, { at: T })
      const p = priceExchange({ home, other, ownerBuys: q.ownerBuys, fixed: q.fixed as 'home' | 'other', amount: BigInt(q.amount), pair, spreadBps: exchangeSpread(home, other) })
      expect([p.homeMinor.toString(), p.otherMinor.toString(), showRatio(p.stated), showRatio(p.reference), p.spreadBps]).toEqual([q.homeMinor, q.otherMinor, q.stated, q.reference, q.spreadBps])
    })
  }
  it('every rate is stated to nine significant figures (the yen and the dinar included)', () => {
    const pair = pairRate(recorded, 'JPY', 'BHD', { at: T })
    const p = priceExchange({ home: 'BHD', other: 'JPY', ownerBuys: true, fixed: 'other', amount: 100_000n, pair, spreadBps: 75 })
    expect(p.statedText).toBe('0.00235058277') // at the ECB's set: 1.088 / (175.38 x 2.659) x 1.0075, up
    expect(p.statedText.replace('.', '').replace(/^0+/, '').length).toBe(9)
  })
  it('a round trip never returns more than it took: 324 trips, every ordered pair, three sizes, each equal to the oracle\'s', () => {
    expect(oracle.roundTrips.length).toBe(324)
    for (const t of oracle.roundTrips) {
      const home = t.home as Currency, other = t.other as Currency
      const there = priceExchange({ home, other, ownerBuys: true, fixed: 'home', amount: BigInt(t.start), pair: pairRate(recorded, other, home, { at: T }), spreadBps: exchangeSpread(home, other) })
      const back = there.otherMinor > 0n ? priceExchange({ home, other, ownerBuys: false, fixed: 'other', amount: there.otherMinor, pair: pairRate(recorded, other, home, { at: T }), spreadBps: exchangeSpread(home, other) }).homeMinor : 0n
      expect(back.toString(), `${home}->${other}->${home} of ${t.start}`).toBe(t.end)
      expect(back <= BigInt(t.start)).toBe(true)
    }
  })
})

describe('the exchange for every home, end to end (A8)', () => {
  it('a rupee home: exactly the rupee desk\'s figures for the dollar, at nine significant figures, in format 3', () => {
    const k = kitIn('INR')
    const desk = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '1000.00' })
    const mine = prepareExchange(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '1000.00' })
    expect([mine.quote.sell.minor, mine.quote.buy.minor, mine.quote.fee.minor]).toEqual([desk.quote.sell.minor, desk.quote.buy.minor, desk.quote.fee.minor])
    expect(mine.quote.sell.minor).toBe('9296112') // the oracle's; by hand at the ECB's set: 100.6385 / 1.088 x 1.005 = 92.9611145 (nine figures, up), x 1,000.00, up
    expect(mine.quote.rate.value).toBe('92.9611145')
    // every conversion asks for the step-up (A8): one line of the door, the same for every home
    expect(getApproval(k.db, k.userId, mine.approvalId)!.requires_stepup).toBe(1)
  })
  it('a dollar home buys euros: one fill, the fee and the size in dollars, the step-up, format 3, the books balanced', () => {
    const k = kitIn('USD')
    const bankBefore = balance(k.db, k.userId, 'bank')
    const { quote, fill, doc } = exchange(k, 'USD', 'EUR', 'buy', '1000.00')
    expect(documentFormat('fx-conversion', doc)).toBe(3)
    expect([quote.sell.minor, quote.buy.minor, quote.fee.minor, quote.spreadBps]).toEqual(['109344', '100000', '55', 50]) // the ECB's own figure, 1.088 dollars to the euro, x 1.005 = 1.09344; the fee of table version 2
    expect(doc).toMatchObject({ sizePaise: 109_399, sizeInstrument: 'iso4217:USD', account: { from: 'bank', to: 'bank:EUR' } })
    expect([fill.duplicate, fill.buyText, fill.feeText]).toEqual([false, 'EUR 1,000.00', 'USD 0.55'])
    expect(balance(k.db, k.userId, 'bank')).toBe(bankBefore - 109_399n)
    expect(balance(k.db, k.userId, 'bank:EUR')).toBe(100_000n)
    expect(verifyLedger(k.db, k.userId)).toEqual([])
    expect(k.db.get<{ n: number }>("SELECT COUNT(lrs_usd_text) n FROM fx_fills")!.n).toBe(0) // no rupee leg, no count
  })
  it('the door asks the parts table first, as the rupee desk does (never looser): for a household the row is closed to (here by country: the row is open to every home since the wiring, India only) nothing is opened, and an approval made some other way converts nothing', () => {
    const k = makeKit({ start: T, profile: { homeCurrency: 'USD', jurisdiction: 'US', timeZone: 'America/New_York' } })
    const [approvals, entries] = [count(k, 'approvals'), count(k, 'entries')]
    const e = caught(() => prepareExchange(k.ctx, k.userId, { sell: 'USD', buy: 'EUR', fixed: 'buy', amount: '10.00' }))
    expect([e.status, e.code]).toEqual([403, 'not_offered_here'])
    // the terms alone write nothing and open nothing
    const t = exchangeTerms(k.ctx, k.userId, { sell: 'USD', buy: 'EUR', fixed: 'buy', amount: '10.00' }, k.clock.now())
    expect([count(k, 'approvals'), count(k, 'entries')]).toEqual([approvals, entries])
    const a = createApproval(k.db, k.userId, { purpose: 'fx-conversion', subject: `fx:${t.quote.id}`, document: t.document, ttlMs: FX_QUOTE_TTL_MS, requiresStepUp: true }, k.clock.now())
    approveWithPasskey(k.db, k.userId, a.id, k.clock.now())
    const c = caught(() => convertExchange(k.ctx, k.userId, a.id))
    expect([c.status, c.code]).toEqual([403, 'not_offered_here'])
    expect([count(k, 'entries'), count(k, 'fx_fills'), balance(k.db, k.userId, 'bank:EUR')]).toEqual([entries, 0, 0n])
    // a rupee home goes the whole way, once: the same approval again returns the same fill
    const r = kitIn('INR')
    const q = exchange(r, 'INR', 'USD', 'buy', '10.00')
    expect([q.fill.duplicate, convertExchange(r.ctx, r.userId, q.approvalId).duplicate]).toEqual([false, true])
    expect(count(r, 'fx_fills')).toBe(1)
    expect(verifyLedger(r.db, r.userId)).toEqual([])
  })
  it('a dollar home that sells rupees is counted toward India\'s remittance ceiling on that rupee leg, as the desk counts it', () => {
    const k = kitIn('USD')
    exchange(k, 'USD', 'INR', 'buy', '20000.00') // buys rupees: no rupee is sold, so nothing is counted
    expect(k.db.get<{ n: number }>("SELECT COUNT(lrs_usd_text) n FROM fx_fills")!.n).toBe(0)
    const { fill } = exchange(k, 'INR', 'USD', 'sell', '10000.00') // sells rupees
    expect(k.db.get<{ t: string }>('SELECT lrs_usd_text t FROM fx_fills WHERE id = ?', fill.fillId)!.t).toBe('10756') // the dollars bought, as the desk counts: 10,000 / 92.498621 x 0.995, down
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })
  it('a pound home buys Hong Kong dollars at the band\'s dearer edge with the larger tier; a dirham home sells dollars at the peg\'s other end', () => {
    const g = kitIn('GBP')
    const hk = exchange(g, 'GBP', 'HKD', 'buy', '1000.00')
    expect([hk.quote.sell.minor, hk.quote.spreadBps, (hk.quote as unknown as { used: { end: string; kind: string } }).used]).toEqual(['9964', 75, { reference: expect.any(String), end: 'high', kind: 'band' }])
    const a = kitIn('AED')
    exchange(a, 'AED', 'USD', 'sell', '1000.00')
    const back = exchange(a, 'USD', 'AED', 'sell', '100.00')
    expect(back.quote.buy.minor).toBe('36444') // AED 364.44 for USD 100.00: 3.672 less the spread, nine figures
    expect(verifyLedger(a.db, a.userId)).toEqual([])
  })
  it('the floor and reserve guard runs whenever HOME money is sold, and not when the other currency is sold', () => {
    const k = kitIn('USD')
    exchange(k, 'USD', 'EUR', 'buy', '100.00')
    saveProfile(k.db, k.userId, { line: 100_000_000_000 }) // a floor far above the worst case
    const buy = exchangeTerms(k.ctx, k.userId, { sell: 'USD', buy: 'EUR', fixed: 'buy', amount: '10.00' }, k.clock.now())
    expect((JSON.parse(buy.document) as { acknowledged: { belowFloor: boolean } }).acknowledged.belowFloor).toBe(true)
    expect(buy.warnings.length).toBeGreaterThan(0)
    const sell = exchangeTerms(k.ctx, k.userId, { sell: 'EUR', buy: 'USD', fixed: 'sell', amount: '10.00' }, k.clock.now())
    expect((JSON.parse(sell.document) as { acknowledged: unknown }).acknowledged).toEqual({ belowFloor: false, intoReserve: false })
  })
  it('refuses: no more than the fee back; two foreign currencies; the onshore against the offshore renminbi; more than is free', () => {
    const k = kitIn('USD')
    exchange(k, 'USD', 'EUR', 'buy', '100.00')
    const terms = (raw: Record<string, unknown>) => exchangeTerms(k.ctx, k.userId, raw, k.clock.now())
    expect(caught(() => terms({ sell: 'EUR', buy: 'USD', fixed: 'sell', amount: '0.50' })).code).toBe('too_small')
    const two = caught(() => terms({ sell: 'EUR', buy: 'GBP', fixed: 'sell', amount: '10.00' }))
    expect([two.code, two.message]).toEqual(['pair_not_offered', 'The exchange changes your home currency, USD, and one other currency. To change EUR into GBP, change EUR into USD first: QED never routes a conversion through a third currency for you.'])
    expect(caught(() => terms({ sell: 'EUR', buy: 'USD', fixed: 'sell', amount: '5000.00' })).code).toBe('insufficient_funds')
    const c = kitIn('CNY')
    expect(caught(() => exchangeTerms(c.ctx, c.userId, { sell: 'CNY', buy: 'CNH', fixed: 'sell', amount: '10.00' }, c.clock.now())).code).toBe('onshore_offshore')
  })
})
