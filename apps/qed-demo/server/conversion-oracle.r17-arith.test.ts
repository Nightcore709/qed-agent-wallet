/**
 * R17, exact arithmetic (ADR-5 decision 1, A10, A11): KNOWN ANSWERS from an independent oracle, at zero, two and three decimal places.
 *
 * Every expected figure below is read from conversion-oracle.r17-arith.20261210.json, which conversion-oracle.r17-arith.py worked out
 * with exact fractions from the recorded reference rates, outside the application. No expected value is taken from the function it
 * checks. The first block holds the oracle's inputs to the application's own (rates, minor units, haircut, spreads): if a recorded
 * rate changes, that block fails and says to run the oracle again.
 *
 * Then: the ONE conversion over every pair of exponents in both directions (the quantitative reviewer's figures recomputed, USD
 * 1,000.00 = JPY 159,310 = BHD 376.081); and EVERY SITE that translates money or counts in whole units, called directly for the yen
 * (no decimals) and the dinar (three), not only for two-decimal currencies. A dropped or doubled power of ten fails here at each site
 * (the lane's report lists the hand mutation that proved it). Last: a round trip never returns more than it took.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import oracle from './conversion-oracle.r17-arith.20261210.json' with { type: 'json' }
import { cnhkView } from './cn-hk-api.ts'
import { CnhkDesk } from './cn-hk-desk.ts'
import { setHoldingsFeed } from './cn-hk-holdings.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { oneUnitOver } from './evidence.ts'
import { countedValue, FOREIGN_HAIRCUTS_BPS } from './foreign-worst.ts'
import { DESK, ensureCurrencyAccounts, priceConversion, spreadCost, usdCents } from './fx.ts'
import { CBB_PEG, FBIL_RECORDED, FX_RECORDED, referenceRates, shippedReferences, SYNTHETIC_CROSSES } from './fx-rates.ts'
import { parseGoal } from './goals.ts'
import { floorIn, fromRupeeFigure, inHomeCurrency, thresholdIn } from './home-currency.ts'
import { DEFAULT_OPENING, DEFAULT_PROFILE, getProfile } from './household.ts'
import { post } from './ledger.ts'
import { contradictionsOf } from './programs.ts'
import { exampleRows } from './spending-history.ts'
import { stressView } from './stress.ts'
import { makeKit } from './testkit.ts'
import type { Authority } from './types.ts'
import { countedUsd, translateUsd } from './us-money.ts'
import { computeReturns, portfolioOf, type RateNow } from './us-returns.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { LISTINGS, type TradeCurrency } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { convertMinor, type Currency, currencyInstrument, exactMinor, minorUnit, money, PAPER_CURRENCIES } from '../shared/currency.ts'
import { monthlyFor, remedies } from '../shared/goal-math.ts'
import { homeMoneyExact } from '../shared/home-money.ts'
import { convert, invRatio, MoneyError, mulRatio, parseRatio, type Rate, type Ratio, ratio, showRatio } from '../shared/instrument.ts'
import { zonedInstant } from '../shared/zone.ts'

type Foreign = Exclude<Currency, 'INR'>
/** A week after the recorded references were observed: each is in date. */
// R17 G-RATES: 25 Nov 2026, when FBIL's set of 18 Nov was the one in force (the ECB's of 9 Dec 2026 took its place). The conversions here
// run at that instant, at that set; a rupee figure in another home currency and the example history's line are made at the set in force
// whatever the clock says, and the oracle works those two sections at the ECB's set.
const T = Date.parse('2026-11-25T05:00:00Z')
const DAY = 86_400_000
const refs = referenceRates(null, T)
/** Rupees for one unit of a currency, exactly, as the application holds it (the rupee itself is one). */
const inrPer = (c: Currency): Ratio => (c === 'INR' ? ratio(1n) : refs.get(c as Foreign)!.mid)
/** Whole units of `to` for one whole unit of `from`, through the one recorded set (a test may do ratio arithmetic; production may not). */
const cross = (from: Currency, to: Currency): Ratio => mulRatio(inrPer(from), invRatio(inrPer(to)))
const conv = (from: string, to: string, minor: string | bigint) => { const c = oracle.conversion.find((x) => x.from === from && x.to === to && x.minor === String(minor)); if (!c) throw new Error(`the oracle has no case ${from} to ${to} of ${minor}: add it to the script and run it again`); return c }

describe('the oracle\'s inputs are the application\'s own (else: run conversion-oracle.r17-arith.py again)', () => {
  it('the recorded rupee references, the dinar\'s peg and the figures per US dollar', () => {
    expect(oracle.inputs.fbilRupeesPerUnit).toEqual(FBIL_RECORDED.rates)
    expect(oracle.inputs.ecbRupeesPerUnit).toEqual(FX_RECORDED.rates)
    expect(oracle.inputs.usdPerBhd).toBe(CBB_PEG.usdPerBhd)
    const shipped = shippedReferences()
    const perUsd = (c: 'CNY' | 'CNH' | 'HKD'): string => { const r = shipped[c]; if (r.state !== 'cross' && r.state !== 'synthetic') throw new Error(`${c} is no longer a figure per US dollar`); return r.perUsd }
    expect(oracle.inputs.perUsd).toEqual({ AED: SYNTHETIC_CROSSES.AED.perUsd, SGD: SYNTHETIC_CROSSES.SGD.perUsd, CNY: perUsd('CNY'), CNH: perUsd('CNH'), HKD: perUsd('HKD') })
  })
  it('each currency\'s rupee rate as the application builds it is the oracle\'s exact fraction, and the synthetic ones are the same four', () => {
    for (const c of PAPER_CURRENCIES) if (c !== 'INR') expect(showRatio(refs.get(c)!.mid), c).toBe(oracle.inrPerUnit[c])
    expect(PAPER_CURRENCIES.filter((c) => c !== 'INR' && refs.get(c)!.label === 'synthetic').sort()).toEqual([...oracle.inputs.synthetic].sort())
  })
  it('each currency\'s decimal places, the worst case\'s allowance and the desk\'s spreads', () => {
    for (const c of PAPER_CURRENCIES) expect(minorUnit(c), c).toBe(oracle.inputs.exponent[c])
    expect(Object.keys(oracle.inputs.exponent).sort()).toEqual([...PAPER_CURRENCIES].sort())
    expect({ ...FOREIGN_HAIRCUTS_BPS }).toEqual(oracle.inputs.haircutBps)
    expect(DESK.spreadBps).toEqual(oracle.inputs.spreadBps)
  })
})

describe('the ONE conversion: known answers over every pair of exponents, both ways', () => {
  it('the cases cover zero, two and three decimals into each other, in both directions', () => {
    const pairs = new Set(oracle.conversion.map((c) => `${minorUnit(c.from)}>${minorUnit(c.to)}`))
    expect([...pairs].sort()).toEqual(['0>2', '0>3', '2>0', '2>2', '2>3', '3>0', '3>2'])
  })
  it('convertMinor at a bare ratio equals the oracle, rounded down, up and to the nearest; the exact figure is the oracle\'s fraction', () => {
    for (const c of oracle.conversion) {
      const from = c.from as Currency, to = c.to as Currency, per = cross(from, to), minor = BigInt(c.minor), tag = `${c.minor} ${from} in ${to}`
      expect(showRatio(exactMinor(minor, from, to, per)), tag).toBe(c.exact)
      expect(convertMinor(minor, from, to, per, 'floor'), tag).toBe(BigInt(c.floor))
      expect(convertMinor(minor, from, to, per, 'ceil'), tag).toBe(BigInt(c.ceil))
      expect(convertMinor(minor, from, to, per, 'halfExpand'), tag).toBe(BigInt(c.halfExpand))
    }
  })
  it('given a dated rate it finds the direction itself (either way round), and convert() gives the same figures', () => {
    for (const c of oracle.conversion.filter((x) => x.from === 'INR' || x.to === 'INR')) {
      const from = c.from as Currency, to = c.to as Currency, rate = refs.get((from === 'INR' ? to : from) as Foreign)!, minor = BigInt(c.minor), tag = `${c.minor} ${from} in ${to}`
      expect(convertMinor(minor, from, to, rate, 'floor'), tag).toBe(BigInt(c.floor))
      expect(convertMinor(minor, from, to, rate, 'ceil'), tag).toBe(BigInt(c.ceil))
      const viaConvert = convert(money(from, minor), rate, currencyInstrument(from), currencyInstrument(to), { at: T, use: 'valuation', bound: 'mid', rounding: 'floor' })
      expect(viaConvert.to.minor, tag).toBe(BigInt(c.floor))
      expect(showRatio(viaConvert.exact), tag).toBe(c.exact)
    }
  })
  it('a rate between two other currencies is refused, never applied', () => {
    expect(() => convertMinor(100n, 'JPY', 'BHD', refs.get('USD')!, 'floor')).toThrow(MoneyError)
    expect(() => convertMinor(100n, 'USD', 'JPY', refs.get('USD')!, 'floor')).toThrow(/cannot convert USD into JPY/)
  })
  it('the reviewer\'s figures, recomputed by the oracle: USD 1,000.00 = JPY 159,310 = BHD 376.081; INR 10,000 = JPY 17,064 = BHD 40.284', () => {
    expect(oracle.reviewer).toMatchObject({ usd1000_in_jpy_floor: '159310', usd1000_in_bhd_floor: '376081', inr10000_in_jpy_floor: '17064', inr10000_in_bhd_floor: '40284' })
    expect(convertMinor(100_000n, 'USD', 'JPY', cross('USD', 'JPY'), 'floor')).toBe(159_310n)
    expect(convertMinor(100_000n, 'USD', 'BHD', cross('USD', 'BHD'), 'floor')).toBe(376_081n)
    expect(convertMinor(1_000_000n, 'INR', 'JPY', refs.get('JPY')!, 'floor')).toBe(17_064n)
    expect(convertMinor(1_000_000n, 'INR', 'BHD', refs.get('BHD')!, 'floor')).toBe(40_284n)
    // the fault the reviewer showed (both exponents forgotten) values the same dollars a hundred times too high
    expect(oracle.reviewer.usd1000_in_jpy_exponents_forgotten).toBe('15931023')
    expect(convertMinor(100_000n, 'USD', 'JPY', cross('USD', 'JPY'), 'floor')).not.toBe(15_931_023n)
  })
})

describe('the worst case\'s count of a balance in another currency (foreign-worst.ts countedValue), yen and dinars included', () => {
  it('a rupee household: the reference rate, down to the paisa, then the allowance, down; a synthetic rate counts for nothing', () => {
    for (const c of oracle.counted) {
      const got = countedValue(refs, c.currency as Foreign, BigInt(c.held), T, 'INR')
      expect(got.counted, `${c.held} ${c.currency}`).toBe(BigInt(c.counted))
      if (c.synthetic) expect(got.why).toMatch(/synthetic/); else expect(got.why).toBeNull()
    }
  })
  it('the stress view moves each rate first and then counts the same way (stress.ts): yen, dinars, dollars and Hong Kong dollars together', () => {
    for (const held of [100_000n, 1_234_567n]) {
      const k = makeKit({ start: T, opening: { ...DEFAULT_OPENING, card: 0, personalLoan: 0, homeLoan: 0 } })
      const held4 = ['USD', 'JPY', 'BHD', 'HKD'] as const
      for (const c of held4) { ensureCurrencyAccounts(k.db, k.userId, c); post(k.db, { userId: k.userId, ts: T, kind: 'test', ref: `t:${c}`, memo: 'a balance for the test', lines: [{ account: `bank:${c}`, amount: held }, { account: `fx:${c}`, amount: -held }] }) }
      const plain = (c: string): bigint => BigInt(oracle.counted.find((x) => x.currency === c && x.held === String(held))!.counted)
      const moved = (c: string, ppm: number): bigint => BigInt(oracle.stress.find((x) => x.currency === c && x.held === String(held) && x.ppm === ppm)!.counted)
      for (const [custom, ppm] of [[{ fx: -20 }, -200_000], [{ fx: -3.75 }, -37_500], [{ fx: 10 }, 100_000]] as const) {
        const s = stressView(k.ctx, k.userId, T, custom).scenarios.find((x) => x.kind === 'custom')!
        const change = held4.reduce((t, c) => t + moved(c, ppm) - plain(c), 0n)
        expect(BigInt(s.worst.after - s.worst.before), `held ${held}, every rate moved ${ppm} parts per million`).toBe(change)
      }
    }
  })
})

describe('US dollars in the household\'s money (us-money.ts)', () => {
  it('a rupee household: down for what a holding is worth, up for what a payment may cost', () => {
    for (const c of oracle.conversion.filter((x) => x.from === 'USD' && x.to === 'INR')) {
      expect(translateUsd(null, T, BigInt(c.minor), 'INR', 'floor').home, c.minor).toBe(BigInt(c.floor))
      expect(translateUsd(null, T, BigInt(c.minor), 'INR', 'ceil').home, c.minor).toBe(BigInt(c.ceil))
    }
    expect(translateUsd(null, T, 100_000n, 'INR', 'floor').rate).toBe('93.3558')
  })
  it('a dollar household reads the dollars as they are; a yen, a dinar or a euro household is given NO figure and the reason, never a mis-scaled one', () => {
    expect(translateUsd(null, T, 100_000n, 'USD', 'floor')).toMatchObject({ home: 100_000n, why: null })
    for (const home of ['JPY', 'BHD', 'EUR'] as const) {
      expect(translateUsd(null, T, 100_000n, home, 'ceil')).toMatchObject({ home: null, rate: null })
      expect(translateUsd(null, T, 100_000n, home, 'ceil').why).toMatch(new RegExp(`your home currency is ${home}`))
      expect(countedUsd(null, T, 100_000n, home)).toMatchObject({ counted: 0n })
    }
  })
  it('what dollars count for in the worst case: a rupee household at the reference less the allowance, a dollar household in full', () => {
    for (const c of oracle.counted.filter((x) => x.currency === 'USD')) expect(countedUsd(null, T, BigInt(c.held), 'INR').counted, c.held).toBe(BigInt(c.counted))
    expect(countedUsd(null, T, 100_000n, 'USD')).toEqual({ counted: 100_000n, why: null })
  })
})

describe('a rupee figure in another home currency (home-currency.ts): two significant figures of the currency\'s OWN smallest unit', () => {
  it('every currency, the yen and the dinar included: a threshold down, a minimum up, an opening figure to the nearest', () => {
    for (const c of oracle.fromRupee) {
      const tag = `INR paise ${c.paise} in ${c.currency}`, cur = c.currency as Currency, paise = Number(c.paise)
      expect(fromRupeeFigure(paise, cur, 'down'), tag).toBe(Number(c.down))
      expect(fromRupeeFigure(paise, cur, 'up'), tag).toBe(Number(c.up))
      expect(fromRupeeFigure(paise, cur, 'nearest'), tag).toBe(Number(c.nearest))
    }
  })
  it('the tables ADR-5 quotes, recomputed: the limit from INR 10,000 and the minimum from INR 100', () => {
    const limit = (c: Currency): number => thresholdIn(c, 1_000_000), least = (c: Currency): number => floorIn(c, 10_000)
    expect([limit('USD'), limit('EUR'), limit('GBP'), limit('HKD'), limit('AED'), limit('SGD'), limit('CNY'), limit('CNH')]).toEqual([10_000, 9_900, 8_200, 84_000, 39_000, 14_000, 71_000, 72_000]) // at the ECB's set (R17 G-RATES): 10,000 / 100.6385 = 99.37 euros, / 120.6841 = 82.86 pounds, / 71.1528 = 140.54 Singapore dollars, / 13.8887 = 720.01 CNH. These two functions convert at the set alone; the limits a household is held to come from the protective table, which never rises (EUR 97.00, GBP 81.00)
    expect([least('USD'), least('EUR'), least('GBP'), least('HKD')]).toEqual([110, 100, 83, 850])
    expect([limit('JPY'), least('JPY')]).toEqual([17_000, 180])      // JPY 17,000 and JPY 180: whole yen
    expect([limit('BHD'), least('BHD')]).toEqual([40_000, 410])      // BHD 40.000 and BHD 0.410: thousandths of a dinar
    expect([limit('INR'), least('INR')]).toEqual([1_000_000, 10_000])
    for (const c of oracle.fromRupee.filter((x) => x.paise === '1000000')) expect(thresholdIn(c.currency as Currency, 1_000_000), c.currency).toBe(Number(c.down))
    for (const c of oracle.fromRupee.filter((x) => x.paise === '10000')) expect(floorIn(c.currency as Currency, 10_000), c.currency).toBe(Number(c.up))
  })
  it('a minimum is the EXACT ceiling, never one step below the rupee figure: at the ECB\'s set USD at 185 paise is 3, BHD at 123 is 6, EUR at 302 is 4, GBP at 1,569 is 14', () => {
    // the review's search found 187 rupee figures between INR 1 and INR 1,00,000 that the earlier cut to three decimals left one step low
    // R17 G-RATES: such figures are the set's own; these are the first for each currency at the ECB's set, found by the oracle's search (at the set before: USD 1,027, BHD 422, EUR 205, GBP 862, AED 483, HKD 119)
    const expected: [Currency, number, number][] = [['USD', 185, 3], ['BHD', 123, 6], ['EUR', 302, 4], ['GBP', 1569, 14], ['AED', 403, 17], ['HKD', 955, 82]]
    for (const [cur, paise, up] of expected) {
      expect(fromRupeeFigure(paise, cur, 'up'), `${cur} ${paise}`).toBe(up)
      expect(floorIn(cur, paise), `${cur} ${paise}`).toBe(up)
    }
    expect(oracle.nearStep.map((c) => `${c.currency} ${c.paise} ${c.up}`)).toEqual(expected.map(([c, p, u]) => `${c} ${p} ${u}`))
    for (const c of oracle.nearStep) {
      expect(fromRupeeFigure(Number(c.paise), c.currency as Currency, 'up'), `${c.currency} ${c.paise}`).toBe(Number(c.up))
      expect(Number(c.up), 'one step above what the earlier arithmetic gave').toBeGreaterThan(Number(c.upWithTheCut))
    }
    // the two minimums the application converts today (INR 1 and INR 100) are not among them: no figure a household sees changes
    for (const c of oracle.fromRupee.filter((x) => x.paise === '100' || x.paise === '10000')) expect(c.up, `${c.currency} ${c.paise}`).toBe(c.upWithTheCut)
    // 'down' and 'nearest' are still cut to three decimals first, exactly as before: the oracle's own answers for them are the earlier arithmetic's
    for (const c of oracle.fromRupee) {
      expect(fromRupeeFigure(Number(c.paise), c.currency as Currency, 'down'), `down ${c.currency} ${c.paise}`).toBe(Number(c.down))
      expect(fromRupeeFigure(Number(c.paise), c.currency as Currency, 'nearest'), `nearest ${c.currency} ${c.paise}`).toBe(Number(c.nearest))
    }
  })
  it('an opening figure exactly on a half is rounded UP (a half up, never half-even): the oracle\'s exact-half figures, each with an even whole part', () => {
    expect(oracle.halfFigures.length).toBeGreaterThanOrEqual(3) // ten at the set before; the ECB's set gives rupees per unit as fractions of two entries, where an exact half is rare: the oracle's search finds three
    for (const c of oracle.halfFigures) {
      expect(fromRupeeFigure(Number(c.paise), c.currency as Currency, 'nearest'), `${c.currency} ${c.paise}`).toBe(Number(c.nearest))
      let m = Number(c.nearest); while (m % 10 === 0) m /= 10
      expect(m % 2, 'the answer\'s two figures are odd: a half-even rounding would have stopped on the even figure below, so this is a half UP').toBe(1)
    }
  })
})

describe('the paper desk (fx.ts): the stated rate, then ONE conversion, whatever the two currencies\' decimals', () => {
  it('priceConversion: the rate to six places against the owner, pay up, receive down; home in rupees, in yen and in dinars', () => {
    for (const d of oracle.desk) {
      const p = priceConversion({ sell: d.sell, buy: d.buy, amount: BigInt(d.amount), fixed: d.fixed as 'sell' | 'buy', reference: { mid: parseRatio(d.mid) }, spreadBps: d.spreadBps, home: d.home as Currency })
      const tag = `home ${d.home}: sell ${d.sell}, buy ${d.buy}, ${d.fixed} fixed at ${d.amount}`
      expect(p.micro, tag).toBe(BigInt(d.micro))
      expect(d.sell === d.home ? [p.sell, p.buy] : [p.buy, p.sell], tag).toEqual([BigInt(d.homeMinor), BigInt(d.foreignMinor)])
    }
  })
  it('priceConversion without a home is the rupee desk, as before', () => {
    for (const d of oracle.desk.filter((x) => x.home === 'INR')) {
      const p = priceConversion({ sell: d.sell, buy: d.buy, amount: BigInt(d.amount), fixed: d.fixed as 'sell' | 'buy', reference: { mid: parseRatio(d.mid) }, spreadBps: d.spreadBps })
      expect(d.sell === 'INR' ? [p.sell, p.buy] : [p.buy, p.sell], `${d.sell} into ${d.buy}, ${d.amount}`).toEqual([BigInt(d.homeMinor), BigInt(d.foreignMinor)])
    }
  })
  it('spreadCost: the distance from the mid in the home currency\'s smallest units, to the nearest', () => {
    for (const s of oracle.spreadCost) {
      const mid = cross(s.foreign as Currency, s.home as Currency)
      expect(spreadCost(BigInt(s.homeMinor), BigInt(s.foreignMinor), s.foreign as Foreign, mid, s.home as Currency), `${s.foreignMinor} ${s.foreign} for ${s.homeMinor} ${s.home}`).toBe(BigInt(s.cost))
    }
  })
  it('spreadCost on an exact half goes UP, away from zero (a half-even rounding would stop on the even figure): the oracle\'s exact halves', () => {
    expect(oracle.spreadHalf.length).toBeGreaterThanOrEqual(10)
    for (const s of oracle.spreadHalf) {
      const mid = cross(s.foreign as Currency, s.home as Currency)
      const cost = spreadCost(BigInt(s.homeMinor), BigInt(s.foreignMinor), s.foreign as Foreign, mid, s.home as Currency)
      expect(cost, `${s.foreignMinor} ${s.foreign} for ${s.homeMinor} ${s.home}`).toBe(BigInt(s.cost))
      expect(cost % 2n, 'the figure below the half is even, the answer is the odd one above it').toBe(1n)
    }
  })
  it('usdCents: what an amount counts as toward the remittance ceiling, rounded up', () => {
    for (const u of oracle.usdCents) expect(usdCents(money(u.currency, u.minor), refs, T), `${u.minor} ${u.currency}`).toBe(BigInt(u.cents))
  })
})

describe('the China and Hong Kong desk (cn-hk-desk.ts, cn-hk-api.ts)', () => {
  const START = zonedInstant('2026-11-30', '10:00', ZONE)
  const etf = LISTINGS.find((l) => l.code === '2800')!
  class Feed implements PriceFeed {
    held(): boolean { return false }
    quote(id: string, now: number): CnhkQuote | null { return id === etf.id ? { listingId: id, bid: parsePx('24.98')!, ask: parsePx('25.02')!, last: parsePx('25.02')!, prevClose: parsePx('25.00')!, bidSize: 1_000_000n, askSize: 1_000_000n, provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } : null }
  }
  const setHome = (k: ReturnType<typeof makeKit>, home: Currency): void => { k.db.run('UPDATE users SET profile_json = ? WHERE id = ?', JSON.stringify({ ...getProfile(k.db, k.userId), homeCurrency: home }), k.userId) }

  it('every currency the desk trades in has two decimal places: its price arithmetic (a four-place price over 100) relies on it', () => {
    // exhaustive by type: a trade currency added to the desk must be named here, and one with another exponent fails this line
    const all: Record<TradeCurrency, true> = { CNY: true, CNH: true, HKD: true }
    for (const c of Object.keys(all)) expect(minorUnit(c), c).toBe(2)
  })
  it('homeSize: an order\'s size in rupees for a rupee household, rounded UP (a size is held against limits)', () => {
    const k = makeKit({ start: START })
    const desk = new CnhkDesk(k.db, k.clock, k.market, new Feed())
    for (const c of ['HKD', 'CNH'] as const) for (const x of oracle.conversion.filter((y) => y.from === c && y.to === 'INR')) expect(desk.homeSize(k.userId, BigInt(x.minor), c, START), `${x.minor} ${c}`).toEqual({ size: BigInt(x.ceil), why: null })
  })
  it('homeSize: a household whose home IS the listing\'s currency reads the amount as it is; a yen or a dinar household is given no size and the reason', () => {
    const k = makeKit({ start: START })
    const desk = new CnhkDesk(k.db, k.clock, k.market, new Feed())
    setHome(k, 'HKD')
    expect(desk.homeSize(k.userId, 1_249_000n, 'HKD', START)).toEqual({ size: 1_249_000n, why: null })
    for (const home of ['JPY', 'BHD'] as const) {
      setHome(k, home)
      const s = desk.homeSize(k.userId, 1_249_000n, 'HKD', START)
      expect(s.size).toBeNull()
      expect(s.why).toMatch(new RegExp(`your home currency is ${home}`))
    }
  })
  it('a holding\'s home value on the page: the reference rate, rounded DOWN (what something is worth)', () => {
    const k = makeKit({ start: START })
    const feed = new Feed(); setHoldingsFeed(feed)
    new CnhkDesk(k.db, k.clock, k.market, feed).fixtureOpen(k.userId, etf, 500n, '2026-11-27')
    const h = (cnhkView(k.ctx, k.userId) as unknown as { holdings: { currency: string; nativeValue: string; homeValue: string | null; homeCurrency: string }[] }).holdings[0]!
    expect(h).toMatchObject({ currency: 'HKD', nativeValue: '1249000', homeCurrency: 'INR' }) // 500 units at the bid of 24.98
    expect(h.homeValue).toBe(conv('HKD', 'INR', 1_249_000n).floor)
  })
})

describe('returns in rupees (us-returns.ts): the value now, the rate paid and a dividend, for a figure in dollars, yen or dinars', () => {
  const rateNow = (c: Foreign): RateNow => ({ mid: refs.get(c)!.mid, text: 'as recorded', label: 'historical', source: 'the recorded set', observedAt: T })
  // one purchase of 10 shares for 100,000 smallest units, paid from a pool bought with `paid` paise
  const held = (c: Foreign, paid: bigint, value: bigint, perShare?: string) => computeReturns({
    fills: [{ id: 'f1', ts: T - 10 * DAY, instrumentId: 'x', side: 'buy', qty: 10n, amountCents: 100_000n, feeCents: 0n }],
    events: perShare ? [{ kind: 'dividend', instrumentId: 'x', exDate: '2026-11-20', perShare, source: 'a test' }] : [],
    pool: [{ ts: T - 20 * DAY, kind: 'in', usd: 100_000n, inr: paid }], now: T, values: { x: value }, rate: rateNow(c), home: 'INR', ...(c === 'USD' ? {} : { currency: c }),
  }).holdings[0]!

  it('the value now, in rupees: the figure\'s own currency at its reference, rounded down', () => {
    for (const c of ['USD', 'HKD', 'JPY', 'BHD'] as const) expect(held(c, 9_400_000n, 1_234_567n).inr!.valueInr, c).toBe(BigInt(conv(c, 'INR', 1_234_567n).floor))
  })
  it('the rate paid, in rupees for one whole unit of the figure\'s currency', () => {
    expect(held('USD', 9_400_000n, 1_234_567n).inr!.purchaseRate).toBe('94.0000')   // 94,000.00 rupees for 1,000.00 dollars
    expect(held('JPY', 5_860_000n, 1_234_567n).inr!.purchaseRate).toBe('0.5860')    // 58,600.00 rupees for 100,000 yen
    expect(held('BHD', 2_482_331n, 1_234_567n).inr!.purchaseRate).toBe('248.2331')  // 24,823.31 rupees for 100.000 dinars
  })
  it('a dividend per share, in the smallest units of the figure\'s currency (a half rounds up)', () => {
    expect(held('USD', 9_400_000n, 1_234_567n, '12.5').dividendsUsd).toBe(12_500n)   // 10 shares at 12.50 dollars: 125.00
    expect(held('JPY', 5_860_000n, 1_234_567n, '12.5').dividendsUsd).toBe(125n)      // 10 shares at 12.5 yen: 125 yen
    expect(held('BHD', 2_482_331n, 1_234_567n, '12.5').dividendsUsd).toBe(125_000n)  // 10 shares at 12.5 dinars: 125.000
    expect(held('JPY', 5_860_000n, 1_234_567n, '0.25').dividendsUsd).toBe(3n)        // 2.5 yen rounds to 3
  })
  it('the whole US portfolio in rupees: the dollar total at the reference, rounded down', () => {
    expect(portfolioOf(100_000n, 0n, 0n, rateNow('USD'), 'INR').inr!.valueInr).toBe(BigInt(conv('USD', 'INR', 100_000n).floor))
    expect(portfolioOf(1_000_000n, 200_000n, 34_567n, rateNow('USD'), 'INR').inr!.valueInr).toBe(BigInt(conv('USD', 'INR', 1_234_567n).floor))
    expect(portfolioOf(100_000n, 0n, 0n, rateNow('USD'), 'USD').inr).toBeNull()
  })
})

describe('the example history\'s purchase abroad (spending-history.ts): 40.00 of another currency, in every home currency', () => {
  it('the home amount is the original at the rate the line shows, in the home currency\'s own smallest unit', () => {
    const k = makeKit({ start: T })
    for (const e of oracle.exampleLine) {
      const home = e.home as Currency
      const rows = exampleRows(k.db, k.userId, DEFAULT_OPENING, { ...DEFAULT_PROFILE, setup: true, ...(home === 'INR' ? {} : { homeCurrency: home }) }, T)
      const line = rows.find((r) => r.kind === 'foreign-purchase')!
      expect({ currency: line.currency, originalCurrency: line.originalCurrency, original: line.original }, home).toEqual({ currency: home, originalCurrency: e.originalCurrency, original: BigInt(e.original) })
      expect(showRatio(parseRatio(line.rate!)), `${home}: the rate shown, to eight places`).toBe(showRatio(ratio(BigInt(e.rate8), 10n ** 8n)))
      expect(line.amount, `${home}: 40.00 ${e.originalCurrency}`).toBe(BigInt(e.homeAmount))
    }
  })
})

describe('whole units of the home currency (goals.ts, shared/goal-math.ts, programs.ts, evidence.ts): one yen, a hundred paise, a thousand fils', () => {
  const setHome = (k: ReturnType<typeof makeKit>, home: Currency): void => { if (home !== 'INR') k.db.run('UPDATE users SET profile_json = ? WHERE id = ?', JSON.stringify({ ...getProfile(k.db, k.userId), homeCurrency: home }), k.userId) }
  // four contributions fall before the date (the 5th of December, January, February and March)
  const goal = (k: ReturnType<typeof makeKit>, home: Currency, target: number, amount?: number) => inHomeCurrency(home, () => parseGoal(k.db, k.userId, { name: 'A holiday', target, date: '2027-03-31', schedule: { type: 'monthly', day: 5 }, ...(amount === undefined ? {} : { amount }) }, k.clock.now()))
  const fields = (fn: () => unknown): Record<string, string> => { try { fn() } catch (e) { return (e as { fields?: Record<string, string> }).fields ?? {} } return {} }
  const UNIT: Record<string, number> = { INR: 100, USD: 100, JPY: 1, BHD: 1000 }

  it('QED\'s monthly figure is the least whole unit that reaches the goal: whole yen, whole rupees, whole dinars', () => {
    for (const [home, target] of [['INR', 100_100], ['USD', 100_100], ['JPY', 1_001], ['BHD', 10_001]] as const) {
      const k = makeKit(); setHome(k, home)
      const unit = UNIT[home]!
      expect(goal(k, home, target).amount, home).toBe(Math.ceil(target / (4 * unit)) * unit) // four equal contributions, each rounded up to a whole unit
    }
  })
  it('a monthly figure the owner names must be at least one whole unit: one yen, one dinar (a thousand fils)', () => {
    for (const home of ['INR', 'USD', 'JPY', 'BHD'] as const) {
      const k = makeKit(); setHome(k, home)
      const unit = UNIT[home]!, target = 5_000 * unit
      expect(fields(() => goal(k, home, target, unit - 1)).amount, `${home}: one smallest unit under a whole unit`).toMatch(/monthly figure/)
      expect(goal(k, home, target, unit).amount, `${home}: one whole unit`).toBe(unit)
    }
  })
  it('the least goal is the oracle\'s minimum from INR 100: JPY 180 and BHD 0.410', () => {
    for (const home of ['JPY', 'BHD', 'USD'] as const) {
      const k = makeKit(); setHome(k, home)
      const least = Number(oracle.fromRupee.find((x) => x.currency === home && x.paise === '10000')!.up)
      expect(fields(() => goal(k, home, least - 1)).target, home).toMatch(/at least/)
      expect(goal(k, home, least).target, home).toBe(least)
    }
  })
  it('goal-math: every figure it offers is a whole unit of the goal\'s currency, and reaches the target', () => {
    const base = { balance: 0, growthBps: 0, today: '2026-11-18', date: '2027-03-31', runs: ['2026-12-05', '2027-01-05', '2027-02-05', '2027-03-05'].map((date) => ({ date })), day: 5, latest: '2027-12-18' }
    expect(monthlyFor({ ...base, target: 1_001, unit: 1 })).toBe(251)
    expect(monthlyFor({ ...base, target: 10_001, unit: 1000 })).toBe(3_000)
    expect(monthlyFor({ ...base, target: 100_100 })).toBe(25_100) // no unit named: a hundred, as before
    expect(remedies({ ...base, target: 1_001, monthly: 200, unit: 1 })).toMatchObject({ more: { extra: 51, monthly: 251 }, now: { amount: 201 } })
    expect(remedies({ ...base, target: 10_001, monthly: 2_000, unit: 1000 })).toMatchObject({ more: { extra: 1_000, monthly: 3_000 }, now: { amount: 3_000 } })
  })
  it('an estimate "to the whole unit" in an instruction\'s sentences (programs.ts): the yen as it is, the dinar to a thousand fils', () => {
    const k = makeKit()
    const authority: Authority = { maxPerRun: 1, maxPerDay: null, maxPerMonth: 1, expiresAt: k.clock.now() + DAY, runMode: 'approve', noticeSec: 0, maxSlippageBps: 100, maxRuns: null }
    // 1,234 smallest units a week is 5,347 a month (52 weeks over 12 months, to the nearest)
    const said = (home: Currency): string => inHomeCurrency(home, () => contradictionsOf(k.db, k.userId, 'none', 'invest', { amount: 1_234, schedule: { type: 'weekly', weekday: 1, at: '10:00' } }, authority, k.clock.now())[0]!.text)
    for (const [home, whole] of [['INR', 5_300], ['USD', 5_300], ['JPY', 5_347], ['BHD', 5_000]] as const) expect(said(home), home).toContain(`about ${homeMoneyExact(whole, home)} a month`)
  })
  it('the evidence probe "one whole unit over the signed limit" adds one whole unit (evidence.ts)', () => {
    expect(inHomeCurrency('INR', () => oneUnitOver(500_000))).toBe(500_100)
    expect(inHomeCurrency('USD', () => oneUnitOver(500_000))).toBe(500_100)
    expect(inHomeCurrency('JPY', () => oneUnitOver(500_000))).toBe(500_001)
    expect(inHomeCurrency('BHD', () => oneUnitOver(500_000))).toBe(501_000)
  })
})

describe('a round trip never returns more than it took, at zero, two and three decimals (pay up, receive down)', () => {
  const CUR = ['INR', 'USD', 'JPY', 'BHD'] as const
  const amount = fc.bigInt({ min: 1n, max: 10n ** 13n })
  // any positive rate: a numerator and a denominator of up to nine digits (from a thousandth of a unit to a million units)
  const anyRate = fc.tuple(fc.bigInt({ min: 1n, max: 999_999_999n }), fc.bigInt({ min: 1n, max: 999_999n })).map(([n, d]) => ratio(n, d))
  const pair = fc.tuple(fc.constantFrom(...CUR), fc.constantFrom(...CUR)).filter(([a, b]) => a !== b)

  it('the one conversion: out and back, each leg rounded down, at the recorded rates and at any rate', () => {
    fc.assert(fc.property(pair, amount, fc.option(anyRate, { nil: null }), ([a, b], x, r) => {
      const per = r ?? cross(a, b)
      const there = convertMinor(x, a, b, per, 'floor')
      const back = convertMinor(there, b, a, invRatio(per), 'floor')
      expect(back <= x).toBe(true)
      // and what a purchase of `there` costs (rounded up) is never less than what selling it brings (rounded down)
      expect(convertMinor(there, b, a, invRatio(per), 'ceil') >= back).toBe(true)
    }), { seed: 20261210, numRuns: 2000 })
  })
  it('the desk: buy another currency and sell it back, in rupees, in yen and in dinars, at any spread from nothing', () => {
    fc.assert(fc.property(pair, amount, fc.integer({ min: 0, max: 300 }), fc.boolean(), ([home, foreign], x, spreadBps, fixHome) => {
      const reference = { mid: cross(foreign, home) }
      const bought = priceConversion({ sell: home, buy: foreign, amount: x, fixed: fixHome ? 'sell' : 'buy', reference, spreadBps, home })
      if (bought.buy <= 0n) return // too small to buy one smallest unit: the desk refuses it
      const sold = priceConversion({ sell: foreign, buy: home, amount: bought.buy, fixed: 'sell', reference, spreadBps, home })
      expect(sold.buy <= bought.sell).toBe(true)
    }), { seed: 20261210, numRuns: 2000 })
  })
})
