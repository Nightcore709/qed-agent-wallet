/**
 * R17, exact arithmetic (ADR-5 decision 1): THE DIFFERENTIAL. This lane changes no figure a household in a two-decimal currency
 * sees today. For each site it changed, a frozen copy of the arithmetic as it stood on claude/r14 at 1a5a546b is kept here, inside
 * the test, and compared with the new function over generated amounts (fast-check, seeded) for INR, USD, EUR, GBP, AED, SGD, CNY,
 * CNH and HKD: equal everywhere. Where the old arithmetic already took both exponents (the rupee desk, the worst case's count) the
 * yen and the dinar are compared too.
 *
 * The frozen copies read a ratio's numerator and denominator by hand. That is what the guard forbids in production
 * (rate-arithmetic-guard.r17-arith.test.ts) and allows in a test, which must not take its answer from the code it checks.
 * foreignHeldWorst's differential is in foreign-worst-home.r17-arith.test.ts.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { cnhkView } from './cn-hk-api.ts'
import { CnhkDesk } from './cn-hk-desk.ts'
import { setHoldingsFeed } from './cn-hk-holdings.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { AppError } from './core.ts'
import { oneUnitOver } from './evidence.ts'
import { type CurrencyBalance, ensureCurrencyAccounts, priceConversion, type PriceInput, pricedTotal, spreadCost, usdCents } from './fx.ts'
import { FX_RECORDED, rateText, rateUnusable, referenceRates } from './fx-rates.ts'
import { parseGoal } from './goals.ts'
import { floorIn, fromRupeeFigure, inHomeCurrency, thresholdIn } from './home-currency.ts'
import { DEFAULT_OPENING, DEFAULT_PROFILE, getProfile } from './household.ts'
import { post } from './ledger.ts'
import type { Market } from './market.ts'
import { contradictionsOf } from './programs.ts'
import { exampleRows } from './spending-history.ts'
import { stressView } from './stress.ts'
import { makeKit } from './testkit.ts'
import type { Authority } from './types.ts'
import { translateUsd } from './us-money.ts'
import { computeReturns, portfolioOf, type RateNow } from './us-returns.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { P4 } from '../shared/cnhk/market-rules.ts'
import { codeOf, type Currency, CURRENCY_NAMES, currencyInstrument, exactMinor, minorUnit, money } from '../shared/currency.ts'
import { mulDiv, parseDec, pow10 as fixedPow10 } from '../shared/fixed.ts'
import { type GoalInputs, monthlyFor, project, type Remedies, remedies, runDates } from '../shared/goal-math.ts'
import { homeMoneyExact } from '../shared/home-money.ts'
import { type Amount, convert, divRound, parseRatio, pow10, type Rate, type Ratio, ratio } from '../shared/instrument.ts'
import { PPM } from '../shared/shock.ts'
import { zonedInstant } from '../shared/zone.ts'

type Foreign = Exclude<Currency, 'INR'>
const T = Date.parse('2026-11-25T05:00:00Z')
const DAY = 86_400_000
const SEED = 20261210
/** The nine currencies with two decimal places: every household that exists is in one of them. */
const TWO = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'CNY', 'CNH', 'HKD'] as const
const TWO_FOREIGN = TWO.filter((c) => c !== 'INR') as Foreign[]
const ALL_FOREIGN = [...TWO_FOREIGN, 'JPY', 'BHD'] as Foreign[]
const refs = referenceRates(null, T)
/** R17 G-RATES: a rupee figure in another home currency is made at THE SET IN FORCE (the ECB's of 9 Dec 2026) whatever the clock says (home-currency.ts), so those comparisons read it; `refs` above is the set in force at T, 25 Nov 2026. */
const refsNow = referenceRates(null, FX_RECORDED.observedAt)
const amount = fc.bigInt({ min: 0n, max: 10n ** 13n })
/** A market that carries a test's own reference for the dollar and the euro, so the rates vary too. R17 G-RATES2: fx-rates.ts reads a fresh set only WHOLE (four lines of one instant), so the pound and the yen come with them, at the recorded set's own figures. */
const WITH: Record<string, string> = { 'ecb:GBPINR': FX_RECORDED.rates.GBP, 'ecb:JPYINR': FX_RECORDED.rates.JPY }
const marketWith = (usd: string, eur: string): Market => ({ get: (id: string, type: string) => { const price = type !== 'reference' ? undefined : id === 'ecb:USDINR' ? usd : id === 'ecb:EURINR' ? eur : WITH[id]; return price === undefined ? undefined : { price, provider: 'test', sourceTs: T - 3_600_000 } } }) as unknown as Market
const rateTextArb = fc.tuple(fc.integer({ min: 40, max: 160 }), fc.integer({ min: 0, max: 9999 })).map(([w, f]) => `${w}.${String(f).padStart(4, '0')}`)

// ================================================================================================ frozen arithmetic (claude/r14 at 1a5a546b)

/** server/home-currency.ts fromRupeeFigure. */
function frozenFromRupeeFigure(paise: number, currency: Currency, mode: 'nearest' | 'down' | 'up'): number {
  if (currency === 'INR' || paise <= 0) return paise
  const r = referenceRates(null, FX_RECORDED.observedAt).get(currency)!.mid
  const exact = Number(divRound(BigInt(paise) * r.d * 1000n, r.n, 'trunc')) / 1000 // minor units, three decimals of one
  const digits = Math.floor(Math.log10(Math.max(exact, 1))) + 1
  const step = 10 ** Math.max(0, digits - 2)
  return Math.max(mode === 'down' ? 0 : 1, (mode === 'down' ? Math.floor : mode === 'up' ? Math.ceil : Math.round)(exact / step) * step)
}
/** server/us-money.ts translateUsd (a rupee household) and fourPlaces. */
const frozenTranslateUsd = (cents: bigint, r: Rate, mode: 'floor' | 'ceil'): bigint => divRound(cents * r.mid.n, r.mid.d, mode)
const frozenFourPlaces = (r: Ratio): string => { const t = divRound(r.n * 10_000n, r.d, 'floor'); const s = t.toString().padStart(5, '0'); return `${s.slice(0, -4)}.${s.slice(-4)}` }
/** server/fx.ts priceConversion. */
function frozenPriceConversion(p: PriceInput): { sell: bigint; buy: bigint; rate: string; micro: bigint } {
  const ownerBuysForeign = p.sell === 'INR'
  const foreign = (ownerBuysForeign ? p.buy : p.sell) as Foreign
  const eF = minorUnit(foreign), eI = minorUnit('INR')
  const m = p.reference.mid
  const factor = BigInt(10_000 + (ownerBuysForeign ? p.spreadBps : -p.spreadBps))
  const micro = divRound(m.n * factor * 1_000_000n, m.d * 10_000n, ownerBuysForeign ? 'ceil' : 'floor')
  if (micro <= 0n) throw new AppError(409, 'rate_too_small', `The ${foreign} rate is too small to state to six places.`)
  const den = 1_000_000n * pow10(eF)
  let fx: bigint, inr: bigint
  if (p.fixed === (ownerBuysForeign ? 'buy' : 'sell')) {
    fx = p.amount
    inr = divRound(fx * micro * pow10(eI), den, ownerBuysForeign ? 'ceil' : 'floor')
  } else {
    inr = p.amount
    fx = divRound(inr * den, micro * pow10(eI), ownerBuysForeign ? 'floor' : 'ceil')
  }
  const s = micro.toString().padStart(7, '0')
  return { sell: ownerBuysForeign ? inr : fx, buy: ownerBuysForeign ? fx : inr, rate: `${s.slice(0, -6)}.${s.slice(-6)}`, micro }
}
/** server/fx.ts spreadCost. */
function frozenSpreadCost(rupees: bigint, foreignMinor: bigint, foreign: Foreign, mid: Ratio): bigint {
  const den = mid.d * pow10(minorUnit(foreign))
  const atMid = foreignMinor * mid.n * pow10(minorUnit('INR'))
  const diff = rupees * den - atMid
  return divRound(diff < 0n ? -diff : diff, den, 'halfExpand')
}
/** server/fx.ts usdCents (its arithmetic; the rate rule is not this test's subject). */
function frozenUsdCents(a: Amount, r: Map<Foreign, Rate>): bigint {
  const c = codeOf(a)
  if (c === 'USD') return a.minor
  const x = r.get(c as Foreign)!, usd = r.get('USD')!
  return divRound(a.minor * x.mid.n * usd.mid.d * pow10(minorUnit('USD')), x.mid.d * usd.mid.n * pow10(minorUnit(c)), 'ceil')
}
/** server/fx.ts pricedTotal: each line's exact figure, and the sum rounded once. */
function frozenPricedTotal(balances: readonly CurrencyBalance[], rates: Map<Foreign, Rate>, at: number): { total: bigint; exact: { n: string; d: string }[] } {
  let n = 0n, d = 1n
  const exact: { n: string; d: string }[] = []
  for (const b of balances) {
    if (b.currency === 'INR') { exact.push({ n: b.balance.minor.toString(), d: '1' }); n += b.balance.minor * d; continue }
    const conv = convert(b.balance, rates.get(b.currency as Foreign)!, currencyInstrument(b.currency), currencyInstrument('INR'), { at, use: 'valuation', bound: 'mid', rounding: 'halfExpand' })
    exact.push({ n: conv.exact.n.toString(), d: conv.exact.d.toString() })
    n = n * conv.exact.d + conv.exact.n * d
    d = d * conv.exact.d
  }
  return { total: divRound(n, d, 'halfExpand'), exact }
}
/** server/foreign-worst.ts countedValue, with a rate the caller has already found usable. */
/** R17 G-RATES (14 Dec): the measured haircut of each currency, typed here (not read from the code), in place of the single 10%. */
const MEASURED_BPS: Partial<Record<Foreign, bigint>> = { USD: 1200n, HKD: 1200n, BHD: 1200n, GBP: 1900n, EUR: 2100n, JPY: 2500n }
const frozenCounted = (c: Foreign, held: bigint, mid: Ratio): bigint => (divRound(held * mid.n * pow10(minorUnit('INR')), mid.d * pow10(minorUnit(c)), 'floor') * (10_000n - MEASURED_BPS[c]!)) / 10_000n
/** server/cn-hk-desk.ts homeSize and server/cn-hk-api.ts a holding's home value. */
const frozenHomeSize = (minor: bigint, r: Rate): bigint => divRound(minor * r.mid.n, r.mid.d, 'ceil')
const frozenHomeValue = (native: bigint, r: Rate): bigint => (native * r.mid.n) / r.mid.d
/** server/us-returns.ts: the value now in rupees, the rate paid, a dividend. */
const frozenValueInr = (value: bigint, mid: Ratio): bigint => divRound(value * mid.n, mid.d, 'floor')
const frozenRateText = (inr: bigint, usd: bigint): string => { const s = divRound(inr * 10_000n, usd, 'halfExpand').toString().padStart(5, '0'); return `${s.slice(0, -4)}.${s.slice(-4)}` }
const frozenDividend = (held: bigint, per: Ratio): bigint => divRound(held * per.n * 100n, per.d, 'halfExpand')
/** server/programs.ts whole. */
const frozenWhole = (paise: number): number => Math.round(paise / 100) * 100
/** shared/goal-math.ts monthlyFor and remedies, with the hundred written in as it was (project and runDates are unchanged and imported). */
const RUPEE = 100
const upToRupee = (paise: number): number => Math.ceil(paise / RUPEE) * RUPEE
const nextDay = (date: string): string => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
function least(lo: number, hi: number, ok: (rupees: number) => boolean): number {
  while (lo < hi) { const mid = Math.floor((lo + hi) / 2); if (ok(mid)) hi = mid; else lo = mid + 1 }
  return hi
}
function frozenMonthlyFor(i: Omit<GoalInputs, 'monthly'>): number | null {
  const need = i.target - i.balance
  if (need <= 0) return 0
  const open = i.runs.filter((r) => r.amount === undefined).length
  if (open === 0) return project({ ...i, monthly: 0 }).onTrack ? 0 : null
  const hi = upToRupee(Math.ceil(need / open)) / RUPEE
  return least(0, hi, (r) => project({ ...i, monthly: r * RUPEE }).onTrack) * RUPEE
}
function frozenRemedies(i: GoalInputs): Remedies {
  if (project(i).onTrack) return { more: null, later: null, now: null }
  const need = i.target - i.balance
  const open = i.runs.some((r) => r.amount === undefined)
  const extra = open ? least(1, upToRupee(need) / RUPEE, (r) => project({ ...i, monthly: i.monthly + r * RUPEE }).onTrack) * RUPEE : null
  const now = least(1, upToRupee(need) / RUPEE, (r) => project({ ...i, balance: i.balance + r * RUPEE }).onTrack) * RUPEE
  let later: Remedies['later'] = null
  const after = runDates(i.day, nextDay(i.date), i.latest)
  for (let k = 0; k < after.length; k++) {
    const date = after[k]!
    if (project({ ...i, date, runs: [...i.runs, ...after.slice(0, k + 1).map((d) => ({ date: d }))] }).onTrack) { later = { date }; break }
  }
  return { more: extra === null ? null : { extra, monthly: i.monthly + extra }, later, now: { amount: now } }
}

// ================================================================================================ the comparisons

/**
 * R17 (review, 10 Dec 2026): a MINIMUM ('up') is now the exact ceiling. The earlier arithmetic cut the figure to three decimals of a
 * smallest unit first, which left 187 figures between INR 1 and INR 1,00,000 one step BELOW the rupee figure. So: where the frozen
 * answer was already at or above the exact worth the new answer is IDENTICAL; where it was below, the new answer is higher and not
 * below the exact worth. 'down' and 'nearest' are identical everywhere.
 */
function sameOrRaised(paise: number, c: Currency, m: 'nearest' | 'down' | 'up', got: number): void {
  const frozen = frozenFromRupeeFigure(paise, c, m)
  if (m !== 'up' || paise <= 0 || c === 'INR') { expect(got, `${paise} in ${c}, ${m}`).toBe(frozen); return }
  const exact = exactMinor(BigInt(paise), 'INR', c, refsNow.get(c as Exclude<Currency, 'INR'>)!)
  const low = BigInt(frozen) * exact.d < exact.n
  if (!low) expect(got, `${paise} in ${c}, up`).toBe(frozen)
  else { expect(got, `${paise} in ${c}, up: the earlier figure was below the exact worth`).toBeGreaterThan(frozen); expect(BigInt(got) * exact.d >= exact.n, `${paise} in ${c}, up: never lower in value`).toBe(true) }
}

describe('home-currency.ts fromRupeeFigure, thresholdIn, floorIn', () => {
  const mode = fc.constantFrom('down', 'up', 'nearest') as fc.Arbitrary<'down' | 'up' | 'nearest'>
  const cur = fc.constantFrom(...TWO)
  it('any rupee figure up to the largest a profile accepts (100,000,000,000 paise), in every two-decimal currency and every mode', () => {
    fc.assert(fc.property(cur, mode, fc.oneof(fc.integer({ min: -5, max: 30_000 }), fc.integer({ min: 1, max: 100_000_000_000 })), (c, m, paise) => {
      sameOrRaised(paise, c, m, fromRupeeFigure(paise, c, m))
    }), { seed: SEED, numRuns: 6000 })
  })
  it('figures that land on and beside a step of two significant figures, and where the number of digits changes', () => {
    // the result is m × 10^k for a two-digit m: take such a figure in the currency, step a few smallest units either side, and come back to paise
    const near = fc.tuple(fc.constantFrom(...TWO_FOREIGN), mode, fc.integer({ min: 1, max: 100 }), fc.integer({ min: 0, max: 7 }), fc.integer({ min: -3, max: 3 }), fc.integer({ min: -2, max: 2 }))
    fc.assert(fc.property(near, ([c, m, lead, k, off, jitter]) => {
      const r = refsNow.get(c)!.mid, target = BigInt(lead) * 10n ** BigInt(k) + BigInt(off)
      const paise = Number((target * r.n) / r.d) + jitter // rupee paise for `target` smallest units, give or take
      if (paise > 0) sameOrRaised(paise, c, m, fromRupeeFigure(paise, c, m))
    }), { seed: SEED, numRuns: 6000 })
  })
  it('the thresholds and minimums the application converts today, each currency', () => {
    for (const c of TWO) for (const paise of [100, 10_000, 1_000_000, ...Object.values(DEFAULT_OPENING), DEFAULT_PROFILE.income, DEFAULT_PROFILE.spending, DEFAULT_PROFILE.line, DEFAULT_PROFILE.personalLoanEmi, DEFAULT_PROFILE.homeLoanEmi, DEFAULT_PROFILE.newPayeeHoldAbove]) {
      expect(thresholdIn(c, paise), `${c} ${paise} down`).toBe(frozenFromRupeeFigure(paise, c, 'down'))
      sameOrRaised(paise, c, 'up', floorIn(c, paise))
      expect(fromRupeeFigure(paise, c, 'nearest'), `${c} ${paise} nearest`).toBe(frozenFromRupeeFigure(paise, c, 'nearest'))
    }
  })
})

describe('us-money.ts translateUsd (a rupee household)', () => {
  it('any number of cents, down and up, at the recorded reference and at any dollar reference a market carries', () => {
    fc.assert(fc.property(fc.bigInt({ min: -(10n ** 13n), max: 10n ** 13n }), fc.constantFrom('floor', 'ceil') as fc.Arbitrary<'floor' | 'ceil'>, fc.option(rateTextArb, { nil: null }), (cents, mode, usd) => {
      const market = usd === null ? null : marketWith(usd, '100.0000')
      const r = referenceRates(market, T).get('USD')!
      const t = translateUsd(market, T, cents, 'INR', mode)
      expect(t.home).toBe(frozenTranslateUsd(cents, r, mode))
      expect(t.rate).toBe(frozenFourPlaces(r.mid))
    }), { seed: SEED, numRuns: 3000 })
  })
})

describe('fx.ts: the desk\'s price, the spread\'s cost, the remittance count and the total across currencies', () => {
  const mid = fc.tuple(fc.bigInt({ min: 1n, max: 999_999_999n }), fc.bigInt({ min: 1n, max: 999_999n })).map(([n, d]) => ratio(n, d))
  it('priceConversion: any reference, any spread, either side fixed, both directions; the yen and the dinar too', () => {
    fc.assert(fc.property(fc.constantFrom(...ALL_FOREIGN), mid, fc.integer({ min: 0, max: 300 }), fc.boolean(), fc.boolean(), fc.bigInt({ min: 1n, max: 10n ** 12n }), (c, m, spreadBps, buys, fixSell, amt) => {
      const input: PriceInput = { sell: buys ? 'INR' : c, buy: buys ? c : 'INR', amount: amt, fixed: fixSell ? 'sell' : 'buy', reference: { mid: m }, spreadBps }
      let old: ReturnType<typeof frozenPriceConversion> | string
      try { old = frozenPriceConversion(input) } catch (e) { old = (e as AppError).code }
      if (typeof old === 'string') { expect(() => priceConversion(input)).toThrow(/too small to state to six places/); return }
      const now = priceConversion(input)
      expect({ sell: now.sell, buy: now.buy, rate: now.rate, micro: now.micro }).toEqual(old)
      expect(priceConversion({ ...input, home: 'INR' })).toEqual(now)
    }), { seed: SEED, numRuns: 5000 })
  })
  it('spreadCost: any fill against any mid', () => {
    fc.assert(fc.property(fc.constantFrom(...ALL_FOREIGN), mid, amount, amount, (c, m, rupees, foreignMinor) => {
      expect(spreadCost(rupees, foreignMinor, c, m)).toBe(frozenSpreadCost(rupees, foreignMinor, c, m))
      expect(spreadCost(rupees, foreignMinor, c, m, 'INR')).toBe(frozenSpreadCost(rupees, foreignMinor, c, m))
    }), { seed: SEED, numRuns: 5000 })
  })
  it('usdCents: any amount of any currency, at the recorded references and with a market\'s own dollar and euro', () => {
    fc.assert(fc.property(fc.constantFrom(...ALL_FOREIGN), amount, fc.option(fc.tuple(rateTextArb, rateTextArb), { nil: null }), (c, minor, live) => {
      const r = referenceRates(live ? marketWith(live[0], live[1]) : null, T)
      expect(usdCents(money(c, minor), r, T)).toBe(frozenUsdCents(money(c, minor), r))
    }), { seed: SEED, numRuns: 4000 })
  })
  it('pricedTotal: any set of balances, each line\'s exact figure and the one rounded sum', () => {
    const published = ['USD', 'EUR', 'GBP', 'JPY', 'BHD', 'HKD', 'AED', 'CNY'] as const
    fc.assert(fc.property(amount, fc.array(fc.tuple(fc.constantFrom(...published), amount), { minLength: 0, maxLength: 6 }), (inr, held) => {
      const seen = new Set<string>()
      const balances: CurrencyBalance[] = [['INR', inr] as const, ...held.filter(([c]) => !seen.has(c) && !!seen.add(c))].map(([c, minor]) => ({ currency: c, name: CURRENCY_NAMES[c], minorUnit: minorUnit(c), account: c === 'INR' ? 'bank' : `bank:${c}`, balance: money(c, minor), available: money(c, minor) }))
      const now = pricedTotal(balances, refs, T), old = frozenPricedTotal(balances, refs, T)
      expect(now.total!.minor).toBe(old.total)
      expect(now.lines.map((l) => l.exact)).toEqual(old.exact)
    }), { seed: SEED, numRuns: 1500 })
  })
})

describe('the stress view (stress.ts): each rate moved, then the worst case\'s count', () => {
  it('any move of the rates, for balances in dollars, euros, pounds, Hong Kong dollars, yen and dinars', () => {
    const k = makeKit({ start: T, opening: { ...DEFAULT_OPENING, card: 0, personalLoan: 0, homeLoan: 0 } })
    const held: [Foreign, bigint][] = [['USD', 1_234_567n], ['EUR', 765_432n], ['GBP', 99n], ['HKD', 10_000_001n], ['JPY', 5_555_555n], ['BHD', 123_456n], ['AED', 1_000_000n]]
    for (const [c, minor] of held) { ensureCurrencyAccounts(k.db, k.userId, c); post(k.db, { userId: k.userId, ts: T, kind: 'test', ref: `t:${c}`, memo: 'a balance for the test', lines: [{ account: `bank:${c}`, amount: minor }, { account: `fx:${c}`, amount: -minor }] }) }
    fc.assert(fc.property(fc.integer({ min: -10_000, max: 10_000 }), (hundredths) => {
      const fx = hundredths / 100 // a percentage with at most two decimals
      const s = stressView(k.ctx, k.userId, T, { fx }).scenarios.find((x) => x.kind === 'custom')!
      const ppm = BigInt(Math.round((fx / 100) * 1_000_000))
      let change = 0n
      for (const [c, minor] of held) {
        const r = refs.get(c)!
        if (rateUnusable(r, c, T)) continue // the dirham's rate is synthetic: counted as nothing before and after
        change += frozenCounted(c, minor, { n: r.mid.n * (PPM + ppm), d: r.mid.d * PPM }) - frozenCounted(c, minor, r.mid)
      }
      expect(BigInt(s.worst.after - s.worst.before), `every rate moved ${fx}%`).toBe(change)
    }), { seed: SEED, numRuns: 60 })
  })
})

describe('the China and Hong Kong desk: an order\'s size in rupees and a holding\'s home value', () => {
  const START = zonedInstant('2026-11-30', '10:00', ZONE)
  const etf = LISTINGS.find((l) => l.code === '2800')!
  class Feed implements PriceFeed {
    bid = 249_800n
    held(): boolean { return false }
    quote(id: string, now: number): CnhkQuote | null { return id === etf.id ? { listingId: id, bid: this.bid, ask: this.bid + 400n, last: this.bid + 400n, prevClose: this.bid + 200n, bidSize: 1_000_000n, askSize: 1_000_000n, provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } : null }
  }
  it('homeSize: any amount of Hong Kong dollars or offshore renminbi, rounded up', () => {
    const k = makeKit({ start: START })
    const desk = new CnhkDesk(k.db, k.clock, k.market, new Feed())
    const r = referenceRates(k.market, START)
    fc.assert(fc.property(fc.constantFrom('HKD', 'CNH') as fc.Arbitrary<'HKD' | 'CNH'>, amount, (c, minor) => {
      expect(desk.homeSize(k.userId, minor, c, START)).toEqual({ size: frozenHomeSize(minor, r.get(c)!), why: null })
    }), { seed: SEED, numRuns: 3000 })
  })
  it('a holding\'s home value: any price, the reference rate, cut down', () => {
    const k = makeKit({ start: START })
    const feed = new Feed(); setHoldingsFeed(feed)
    new CnhkDesk(k.db, k.clock, k.market, feed).fixtureOpen(k.userId, etf, 700n, '2026-11-27')
    const r = referenceRates(k.market, START).get('HKD')!
    fc.assert(fc.property(fc.bigInt({ min: 1n, max: 9_999n * P4 }), (bid) => {
      feed.bid = bid
      const h = (cnhkView(k.ctx, k.userId) as unknown as { holdings: { nativeValue: string | null; homeValue: string | null }[] }).holdings[0]!
      expect(h.nativeValue).toBe(((700n * bid) / 100n).toString())
      expect(h.homeValue).toBe(frozenHomeValue((700n * bid) / 100n, r).toString())
    }), { seed: SEED, numRuns: 40 })
  })
})

describe('us-returns.ts: the value now in rupees, the rate paid, a dividend, the whole portfolio', () => {
  const rateNow = (c: 'USD' | 'HKD' | 'CNH'): RateNow => ({ mid: refs.get(c)!.mid, text: rateText(refs.get(c)!.mid, 4), label: 'historical', source: 'the recorded set', observedAt: T })
  const figure = fc.constantFrom('USD', 'HKD', 'CNH') as fc.Arbitrary<'USD' | 'HKD' | 'CNH'>
  it('any value, any rupees paid, any dividend per share, for a figure in dollars, Hong Kong dollars or offshore renminbi', () => {
    fc.assert(fc.property(figure, fc.bigInt({ min: 1n, max: 10n ** 12n }), fc.bigInt({ min: 1n, max: 10n ** 12n }), fc.bigInt({ min: 0n, max: 10n ** 12n }), fc.bigInt({ min: 1n, max: 100_000n }), fc.integer({ min: 0, max: 99_999 }), (c, cost, paid, value, qty, divThousandths) => {
      const perShare = `${Math.floor(divThousandths / 1000)}.${String(divThousandths % 1000).padStart(3, '0')}`
      const h = computeReturns({
        fills: [{ id: 'f1', ts: T - 10 * DAY, instrumentId: 'x', side: 'buy', qty, amountCents: cost, feeCents: 0n }],
        events: [{ kind: 'dividend', instrumentId: 'x', exDate: '2026-11-20', perShare, source: 'a test' }],
        pool: [{ ts: T - 20 * DAY, kind: 'in', usd: cost, inr: paid }], now: T, values: { x: value }, rate: rateNow(c), home: 'INR', ...(c === 'USD' ? {} : { currency: c }),
      }).holdings[0]!
      expect(h.inr!.valueInr).toBe(frozenValueInr(value, refs.get(c)!.mid))
      expect(h.inr!.purchaseRate).toBe(frozenRateText(paid, cost))
      expect(h.dividendsUsd).toBe(frozenDividend(qty, parseRatio(perShare)))
    }), { seed: SEED, numRuns: 2000 })
  })
  it('portfolioOf: any dollar total', () => {
    fc.assert(fc.property(amount, amount, amount, (shares, cash, onItsWay) => {
      expect(portfolioOf(shares, cash, onItsWay, rateNow('USD'), 'INR').inr!.valueInr).toBe(frozenValueInr(shares + cash + onItsWay, refs.get('USD')!.mid))
    }), { seed: SEED, numRuns: 2000 })
  })
})

describe('the example history\'s purchase abroad (spending-history.ts)', () => {
  it('each two-decimal home currency: the amount is the old arithmetic\'s, to the smallest unit', () => {
    const k = makeKit({ start: T })
    const perUnit = (c: Currency): string => (c === 'INR' ? '1' : rateText(referenceRates(null, FX_RECORDED.observedAt).get(c)!.mid))
    for (const home of TWO) {
      const originalCurrency: Currency = home === 'USD' ? 'EUR' : 'USD'
      const rate = parseDec(perUnit(originalCurrency), 8) * fixedPow10(8) / parseDec(perUnit(home), 8)
      const old = mulDiv(40_00n, rate, fixedPow10(8), 'half')
      const line = exampleRows(k.db, k.userId, DEFAULT_OPENING, { ...DEFAULT_PROFILE, setup: true, ...(home === 'INR' ? {} : { homeCurrency: home }) }, T).find((r) => r.kind === 'foreign-purchase')!
      expect({ amount: line.amount, original: line.original, originalCurrency: line.originalCurrency }, home).toEqual({ amount: old, original: 40_00n, originalCurrency })
    }
  })
})

describe('whole units in a two-decimal currency: a hundred smallest units, as before', () => {
  it('programs.ts: "about so much a month" is rounded to the hundred', () => {
    const k = makeKit()
    const authority: Authority = { maxPerRun: 1, maxPerDay: null, maxPerMonth: 1, expiresAt: k.clock.now() + DAY, runMode: 'approve', noticeSec: 0, maxSlippageBps: 100, maxRuns: null }
    fc.assert(fc.property(fc.constantFrom(...TWO), fc.integer({ min: 2, max: 5_000_000_00 }), fc.constantFrom({ type: 'weekly', weekday: 1, at: '10:00' }, { type: 'daily', at: '10:00' }, { type: 'monthly', day: 5, at: '10:00' }), (home, amt, schedule) => {
      const perMonth = Math.round((schedule.type === 'weekly' ? 52 / 12 : schedule.type === 'daily' ? 365 / 12 : 1) * amt)
      const said = inHomeCurrency(home, () => contradictionsOf(k.db, k.userId, 'none', 'invest', { amount: amt, schedule }, authority, k.clock.now())[0]!.text)
      expect(said).toContain(`about ${homeMoneyExact(frozenWhole(perMonth), home)} a month`)
    }), { seed: SEED, numRuns: 1500 })
  })
  it('goal-math: with no unit named, and with a hundred named, every figure is the one it gave before', () => {
    const goalArb = fc.record({ target: fc.integer({ min: 10_000, max: 5_000_000_00 }), balance: fc.integer({ min: 0, max: 1_000_000_00 }), monthly: fc.integer({ min: 0, max: 500_000_00 }), growthBps: fc.constantFrom(0, 0, 400, 1500), runs: fc.integer({ min: 0, max: 14 }) })
    fc.assert(fc.property(goalArb, (g) => {
      const dates = Array.from({ length: g.runs }, (_, i) => { const m = 11 + i; return `${2026 + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}-05` })
      const i: GoalInputs = { target: g.target, balance: g.balance, monthly: g.monthly, growthBps: g.growthBps, today: '2026-11-18', date: dates.length ? `${dates[dates.length - 1]!.slice(0, 8)}28` : '2026-12-28', runs: dates.map((date) => ({ date })), day: 5, latest: '2027-12-18' }
      const { monthly: _m, ...rest } = i
      expect(monthlyFor(rest)).toBe(frozenMonthlyFor(rest))
      expect(monthlyFor({ ...rest, unit: 100 })).toBe(frozenMonthlyFor(rest))
      expect(remedies(i)).toEqual(frozenRemedies(i))
      expect(remedies({ ...i, unit: 100 })).toEqual(frozenRemedies(i))
    }), { seed: SEED, numRuns: 400 })
  })
  it('goals.ts: the least monthly figure a person may name is 100 smallest units, and QED\'s own figure is a whole hundred', () => {
    for (const home of TWO) {
      const k = makeKit()
      if (home !== 'INR') k.db.run('UPDATE users SET profile_json = ? WHERE id = ?', JSON.stringify({ ...getProfile(k.db, k.userId), homeCurrency: home }), k.userId)
      const goal = (amt?: number) => inHomeCurrency(home, () => parseGoal(k.db, k.userId, { name: 'A holiday', target: 1_234_567, date: '2027-03-31', schedule: { type: 'monthly', day: 5 }, ...(amt === undefined ? {} : { amount: amt }) }, k.clock.now()))
      expect(() => goal(99), home).toThrow(/Some values need attention/)
      expect(goal(100).amount, home).toBe(100)
      expect(goal().amount, home).toBe(Math.ceil(1_234_567 / 400) * 100) // four contributions, each up to the hundred
    }
  })
  it('evidence.ts: one unit over a limit is 100 smallest units over', () => {
    for (const home of TWO) expect(inHomeCurrency(home, () => oneUnitOver(123_456)), home).toBe(123_556)
  })
})
