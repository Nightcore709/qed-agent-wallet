/**
 * R17 EXCHANGE, step 3: THE REFERENCE SET AND THE PAIR TABLE (ADR-5 decision 3 with amendments A3 and A11).
 *
 * Every expected figure is read from pair-table.r17-exchange.20261210.json, which pair-table.r17-exchange.py worked out with exact
 * fractions outside the application. The first block holds the oracle's inputs equal to the application's own. Then, for all 110
 * ordered pairs: its kind (published, a cross of two entries of one set, a chain through a fixed peg, within the Hong Kong dollar's
 * band, synthetic, or refused), its exact middle and the two ends the pegs and the band allow, each stated to NINE significant
 * figures; A11's known answers in both directions (USD 1,000.00 = JPY 159,310 = BHD 376.081) and the lead's BHD per JPY; and what is
 * refused: the onshore against the offshore renminbi, a cross of two sets (a live dollar with a recorded pound), a synthetic leg outside
 * paper, a currency with no reference, a lapsed set.
 *
 *   npx vitest run server/pair-table.r17-exchange.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import oracle from './pair-table.r17-exchange.20261210.json' with { type: 'json' }
import type { AppError } from './core.ts'
import { CBB_PEG, CBUAE_PEG, FX_RECORDED, HKMA_USD, noneRecorded, RECORDED_REFERENCES, referenceRates, SYNTHETIC_CROSSES, useRecordedReferences } from './fx-rates.ts'
import { PAIR_KINDS, pairRate, pairRefusal, SIGNIFICANT_FIGURES, sigText } from './pair-table.ts'
import { HKD_BAND } from './protective-table.ts'
import { makeKit } from './testkit.ts'
import { convertMinor, type Currency, minorUnit, PAPER_CURRENCIES } from '../shared/currency.ts'
import { mulRatio, parseRatio, showRatio } from '../shared/instrument.ts'

type Foreign = Exclude<Currency, 'INR'>
/** A week after the recorded references were observed: each is in date. */
const T = Date.parse('2026-12-14T05:00:00Z') // R17 G-RATES: an instant at which the ECB's set of 9 Dec 2026, the one recorded set, is in force (25 Nov before, under the set it replaced)
const recorded = referenceRates(null, T)
const caught = (fn: () => unknown): AppError => { try { fn() } catch (e) { return e as AppError } throw new Error('expected a refusal') }
type OraclePair = (typeof oracle.pairs)[number] & { mid?: string; midText?: string; low?: string; lowText?: string; high?: string; highText?: string; sixPlaces?: string; sixPlacesSignificant?: number }
const want = (base: string, quote: string): OraclePair => oracle.pairs.find((p) => p.base === base && p.quote === quote) as OraclePair

describe('the oracle\'s inputs are the application\'s own (else: run the oracle again)', () => {
  it('the set (the ECB\'s of 9 Dec 2026 since R17 G-RATES), the two pegs, the band, the observation within it, and the synthetic figures', () => {
    expect(oracle.inputs.fbilRupeesPerUnit).toEqual(FX_RECORDED.rates)
    expect(oracle.inputs.usdPerBhd).toBe(CBB_PEG.usdPerBhd)
    expect(oracle.inputs.aedPerUsd).toEqual({ low: CBUAE_PEG.sells, high: CBUAE_PEG.buys })
    expect(oracle.inputs.aedMiddle).toBe(SYNTHETIC_CROSSES.AED.perUsd)
    expect(oracle.inputs.hkdPerUsd).toEqual({ low: HKD_BAND.limit, high: HKD_BAND.minimum })
    expect(oracle.inputs.hkdObserved).toBe(HKMA_USD.hkdPerUsd)
    const cny = RECORDED_REFERENCES.CNY, cnh = RECORDED_REFERENCES.CNH
    expect(oracle.inputs.syntheticPerUsd).toEqual({ SGD: SYNTHETIC_CROSSES.SGD.perUsd, CNY: cny.state === 'synthetic' ? cny.perUsd : null, CNH: cnh.state === 'synthetic' ? cnh.perUsd : null })
    for (const c of PAPER_CURRENCIES) expect(oracle.inputs.exponent[c as keyof typeof oracle.inputs.exponent], c).toBe(minorUnit(c))
    expect(oracle.inputs.significantFigures).toBe(SIGNIFICANT_FIGURES)
  })
})

describe('all 110 ordered pairs: the kind, the exact middle and ends, each stated to nine significant figures', () => {
  it('the kinds are the oracle\'s: 8 published, 12 crosses of one set, 22 chained through a fixed peg, 14 within the band, 52 synthetic, 2 refused', () => {
    expect(oracle.counts).toEqual({ published: 8, cross: 12, peg: 22, band: 14, synthetic: 52, refused: 2 })
    expect([...PAIR_KINDS].sort()).toEqual(['band', 'cross', 'peg', 'published', 'synthetic'])
    expect(oracle.pairs.length).toBe(110)
  })
  for (const base of PAPER_CURRENCIES) {
    it(`${base} against each other currency`, () => {
      for (const quote of PAPER_CURRENCIES) {
        if (quote === base) continue
        const o = want(base, quote)
        if (o.kind === 'refused') { expect(pairRefusal(recorded, base, quote, { at: T }), `${base}/${quote}`).toMatchObject({ code: 'onshore_offshore' }); continue }
        const p = pairRate(recorded, base, quote, { at: T })
        expect(p.kind, `${base}/${quote}`).toBe(o.kind)
        expect([showRatio(p.mid), showRatio(p.low), showRatio(p.high)], `${base}/${quote} exact`).toEqual([o.mid, o.low, o.high])
        expect([p.midText, p.lowText, p.highText], `${base}/${quote} stated`).toEqual([o.midText, o.lowText, o.highText])
      }
    })
  }
  it('each direction is the other\'s inverse exactly where nothing is a band (a sanity check; it proves nothing about dates)', () => {
    for (const a of PAPER_CURRENCIES) for (const b of PAPER_CURRENCIES) {
      if (a === b || want(a, b).kind === 'refused') continue
      expect(showRatio(mulRatio(pairRate(recorded, a, b, { at: T }).mid, pairRate(recorded, b, a, { at: T }).mid)), `${a}/${b}`).toBe('1')
    }
  })
  it('the ends hold the middle: low <= mid <= high, and a published or crossed pair has one figure', () => {
    for (const a of PAPER_CURRENCIES) for (const b of PAPER_CURRENCIES) {
      if (a === b || want(a, b).kind === 'refused') continue
      const p = pairRate(recorded, a, b, { at: T })
      expect(Number(p.lowText) <= Number(p.midText) && Number(p.midText) <= Number(p.highText), `${a}/${b}`).toBe(true)
      if (p.kind === 'published' || p.kind === 'cross' || (p.kind === 'peg' && a !== 'AED' && b !== 'AED')) expect(showRatio(p.low), `${a}/${b}`).toBe(showRatio(p.high))
    }
  })
})

describe('A11\'s known answers from the dated fixture, in both directions, and the lead\'s BHD per JPY', () => {
  const conv = (minor: bigint, a: Currency, b: Currency) => convertMinor(minor, a, b, pairRate(recorded, a, b, { at: T }).mid, 'floor').toString()
  it('USD 1,000.00 = JPY 161,194 = BHD 376.081 at the ECB\'s set (1,000 x 175.38 / 1.088 = 161,194.85; the dinar by its peg), and back', () => {
    expect([conv(100_000n, 'USD', 'JPY'), conv(100_000n, 'USD', 'BHD')]).toEqual([oracle.known.USD100000_to_JPY_floor, oracle.known.USD100000_to_BHD_floor])
    expect([oracle.known.USD100000_to_JPY_floor, oracle.known.USD100000_to_BHD_floor]).toEqual(['161194', '376081'])
    expect([conv(159_310n, 'JPY', 'USD'), conv(376_081n, 'BHD', 'USD'), conv(159_310n, 'JPY', 'BHD'), conv(376_081n, 'BHD', 'JPY')]).toEqual([oracle.known.JPY159310_to_USD_floor, oracle.known.BHD376081_to_USD_floor, oracle.known.JPY159310_to_BHD_floor, oracle.known.BHD376081_to_JPY_floor])
    expect([conv(100_000n, 'EUR', 'GBP'), conv(100_000n, 'GBP', 'EUR')]).toEqual([oracle.known.EUR100000_to_GBP_floor, oracle.known.GBP100000_to_EUR_floor])
  })
  it('BHD per JPY is stated to nine significant figures (six decimal places would give four: 0.002333)', () => {
    const p = pairRate(recorded, 'JPY', 'BHD', { at: T })
    expect(p.midText).toBe(oracle.known.BHD_per_JPY_9sf)
    expect(p.midText).toBe('0.00233308463') // (100.6385 / 175.38) / (100.6385 / 1.088 x 2.659) = 1.088 / (175.38 x 2.659)
    expect(oracle.known.BHD_per_JPY_6dp).toBe('0.002333')
    expect(pairRate(recorded, 'BHD', 'JPY', { at: T }).midText).toBe(oracle.known.JPY_per_BHD_9sf)
  })
  it('sigText states nine significant figures at every magnitude, rounding as asked', () => {
    expect(sigText(parseRatio('93.3558'), 'half')).toBe('93.3558000')
    expect(sigText(parseRatio('0.002360684644'), 'half')).toBe('0.00236068464')
    expect(sigText(parseRatio('1234567891.5'), 'half')).toBe('1234567890')
    expect(sigText(parseRatio('9.9999999996'), 'half')).toBe('10.0000000')
    expect(sigText(parseRatio('1.0000000001'), 'up')).toBe('1.00000001')
    expect(sigText(parseRatio('1.0000000009'), 'down')).toBe('1.00000000')
  })
})

describe('what the pair table refuses, by name', () => {
  it('the onshore against the offshore renminbi, both ways', () => {
    for (const [a, b] of [['CNY', 'CNH'], ['CNH', 'CNY']] as const) {
      const e = caught(() => pairRate(recorded, a, b, { at: T }))
      expect([e.status, e.code]).toEqual([409, 'onshore_offshore'])
      expect(e.message).toMatch(/onshore and the offshore renminbi are never converted into one another/)
    }
  })
  it('A11: a live dollar with a recorded pound refuses the pound against the dollar (two sets); the dollar against the rupee is priced at the live figure', () => {
    // R17 G-RATES2: referenceRates never hands out such a mix any more (a fresh day is used whole or not at all:
    // one-set.r17-grates2.test.ts), so the mix is made here by hand, and the rule refuses it exactly as before.
    const k = makeKit({ start: T })
    for (const [c, v] of Object.entries({ USD: '90.1234', EUR: '99', GBP: '120', JPY: '0.6' })) k.quote(`ecb:${c}INR`, 'reference', v)
    const refs = new Map(referenceRates(k.market, T))
    refs.set('GBP', recorded.get('GBP')!)
    // a live dollar ALONE is not a set: every entry is the recorded one, and the pound against the dollar is priced
    const alone = makeKit({ start: T })
    alone.quote('ecb:USDINR', 'reference', '90.1234')
    expect(pairRefusal(referenceRates(alone.market, T), 'GBP', 'USD', { at: T })).toBeNull()
    const e = caught(() => pairRate(refs, 'GBP', 'USD', { at: T }))
    expect([e.status, e.code]).toEqual([409, 'two_sets'])
    expect(e.message).toMatch(/never crosses two sets of reference rates/)
    expect(pairRefusal(refs, 'USD', 'GBP', { at: T })).toMatchObject({ code: 'two_sets' })
    // the dinar and the dirham are chained to the dollar entry: crossed with the recorded pound they are two sets too
    expect(pairRefusal(refs, 'BHD', 'GBP', { at: T })).toMatchObject({ code: 'two_sets' })
    expect(pairRate(refs, 'USD', 'INR', { at: T }).midText).toBe('90.1234000')
    expect(pairRate(refs, 'BHD', 'USD', { at: T }).midText).toBe('2.65900000')
  })
  it('two live entries of one set and one date are crossed (one source, one date)', () => {
    const k = makeKit({ start: T })
    k.quote('ecb:USDINR', 'reference', '90'); k.quote('ecb:EURINR', 'reference', '99'); k.quote('ecb:GBPINR', 'reference', '120'); k.quote('ecb:JPYINR', 'reference', '0.6') // R17 G-RATES2: a complete set
    expect(pairRate(referenceRates(k.market, T), 'EUR', 'USD', { at: T }).midText).toBe('1.10000000')
  })
  it('a synthetic leg is offered on paper only: refused in sandbox and in live', () => {
    for (const mode of ['sandbox', 'live'] as const) for (const [a, b] of [['INR', 'SGD'], ['USD', 'CNY'], ['CNH', 'EUR']] as const) {
      expect(pairRefusal(recorded, a, b, { at: T, mode }), `${mode} ${a}/${b}`).toMatchObject({ code: 'paper_only' })
    }
    expect(pairRate(recorded, 'INR', 'SGD', { at: T, mode: 'paper' }).kind).toBe('synthetic')
    expect(pairRate(recorded, 'USD', 'BHD', { at: T, mode: 'live' }).kind).toBe('peg') // a fixed peg is not synthetic
  })
  it('a currency with no reference recorded, the same currency twice, and a set that has lapsed', () => {
    const restore = useRecordedReferences({ HKD: noneRecorded('HKD') })
    try { expect(pairRefusal(referenceRates(null, T), 'USD', 'HKD', { at: T })).toMatchObject({ code: 'no_rate' }) } finally { restore() }
    expect(pairRefusal(recorded, 'USD', 'USD', { at: T })).toMatchObject({ code: 'same_currency' })
    const late = FX_RECORDED.observedAt + 400 * 86_400_000
    expect(pairRefusal(referenceRates(null, late), 'EUR', 'GBP', { at: late })).toMatchObject({ code: 'no_reference' })
    expect(pairRefusal(recorded, 'EUR', 'GBP', { at: FX_RECORDED.observedAt - 1 })).toMatchObject({ code: 'no_reference' })
  })
})

describe('the label says what the rate is (decision 3), and how many significant figures its inputs carry', () => {
  it('each kind in its own words', () => {
    const lab = (a: Currency, b: Currency) => pairRate(recorded, a, b, { at: T }).label
    // R17 G-RATES: the ECB publishes against the euro, so a pair with the euro is the published figure and the rupee against the dollar is a calculation
    expect(lab('EUR', 'INR')).toMatch(/^the published figure: European Central Bank euro foreign exchange reference rates of 9 Dec 2026/)
    expect(lab('EUR', 'USD')).toMatch(/^the published figure: European Central Bank/)
    expect(lab('USD', 'INR')).toMatch(/^QED's calculation from two published figures of one set \(European Central Bank euro foreign exchange reference rates of 9 Dec 2026/)
    expect(lab('GBP', 'JPY')).toMatch(/^QED's calculation from two published figures of one set \(European Central Bank/)
    for (const [a, b] of [['USD', 'INR'], ['EUR', 'GBP'], ['HKD', 'USD'], ['SGD', 'INR']] as const) expect(lab(a, b), `${a}/${b}`).not.toMatch(/FBIL/)
    expect(lab('BHD', 'JPY')).toMatch(/^QED's calculation chaining a fixed legal peg to the US dollar/)
    expect(lab('AED', 'INR')).toMatch(/Central Bank of the UAE.*buys dirhams at 3\.673 and sells them at 3\.672/)
    expect(lab('HKD', 'USD')).toMatch(/within the Hong Kong dollar's band of 7\.75 to 7\.85 per US dollar: the reference lies within it; the rate you are given is the band's end against you, then the spread, so it can lie outside the band/)
    expect(lab('SGD', 'INR')).toMatch(/^synthetic: QED's own illustrative figure, not a published rate \(paper only\)/)
    for (const [a, b] of [['USD', 'INR'], ['EUR', 'GBP'], ['JPY', 'BHD']] as const) expect(lab(a, b)).toMatch(/its inputs carry \d+ to \d+ significant figures/)
  })
  it('the pair names the one set it comes from', () => {
    const a = pairRate(recorded, 'EUR', 'GBP', { at: T }), b = pairRate(recorded, 'JPY', 'BHD', { at: T })
    expect(a.set).toBe(b.set)
    expect(a.set).toContain(String(FX_RECORDED.observedAt))
    void (null as unknown as Foreign)
  })
})
