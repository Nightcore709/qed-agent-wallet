/**
 * R17 G-RATES, item 1 (the owner's decision of 14 Dec 2026; ADR-5 A12): ONE reference set prices every conversion and every rupee
 * figure, and it is the European Central Bank's euro foreign exchange reference rates, recorded as the earlier set was: one file
 * of one date (9 Dec 2026), its figures typed here from the file, its hashes kept. FBIL's rates of 18 Nov 2026 price and show nothing
 * from the ECB set's observation on; they stay readable for an instant before it (old records). No rate is fetched: the figures
 * below are typed from the ECB's file `eurofxref-hist.csv` (row 2026-12-09), read by the quantitative research on 10 Dec 2026.
 */
import { describe, expect, it } from 'vitest'
import { CBB_PEG, EURO_REF_RECORDED, FBIL_RECORDED, FX_RECORDED, HKMA_USD, RECORDED_SETS, recordedSetAt, referenceRates, REFERENCE_SET_SINCE, SYNTHETIC_CROSSES } from './fx-rates.ts'
import { pairRate } from './pair-table.ts'
import { cmpRatio, parseRatio, ratio, type Ratio } from '../shared/instrument.ts'

// The ECB's row of 9 Dec 2026, units of each currency for ONE euro, typed from the file (not read from the code).
const ROW = { USD: '1.088', JPY: '175.38', GBP: '0.8339', INR: '100.6385' } as const
const perEur = (c: keyof typeof ROW): Ratio => parseRatio(ROW[c])
/** Rupees for one unit of `c`: the rupee's entry divided by the currency's, exactly. */
const rupees = (c: 'USD' | 'JPY' | 'GBP'): Ratio => ratio(perEur('INR').n * perEur(c).d, perEur('INR').d * perEur(c).n)
const same = (a: Ratio, b: Ratio): boolean => cmpRatio(a, b) === 0
const AT = EURO_REF_RECORDED.observedAt
const NOW = Date.parse('2026-12-14T08:30:00Z')

describe('the one recorded set is the ECB\'s file of 9 Dec 2026', () => {
  it('records the file\'s own figures, its date, where it was read and its hashes', () => {
    expect(EURO_REF_RECORDED.perEur).toEqual(ROW)
    expect(EURO_REF_RECORDED.fileDate).toBe('2026-12-09')
    expect(EURO_REF_RECORDED.zipSha256).toBe('f2369ec0c2d1c44bc8196161123a43e313bfffddf22c9947e44bf3780df512aa')
    expect(EURO_REF_RECORDED.csvSha256).toBe('e2a34792eabfa897d6024e36a3ce796d8910c5685ae7a6a7233947fac74a91f0')
    expect(new Date(AT).toISOString().slice(0, 10)).toBe('2026-12-09')
    expect(REFERENCE_SET_SINCE).toBe('2026-12-14')
  })

  it('prices the euro at the published figure and the dollar, the pound and the yen at the cross of two entries of that one file, exactly', () => {
    const r = referenceRates(null, NOW)
    expect(same(r.get('EUR')!.mid, perEur('INR'))).toBe(true)
    for (const c of ['USD', 'GBP', 'JPY'] as const) expect(same(r.get(c)!.mid, rupees(c)), c).toBe(true)
    // the figures a person would check by hand: 100.6385 / 1.088 = 92.498621..., / 0.8339 = 120.684135..., / 175.38 = 0.573831...
    expect(Number(r.get('USD')!.mid.n) / Number(r.get('USD')!.mid.d)).toBeCloseTo(92.498621, 5)
    expect(Number(r.get('GBP')!.mid.n) / Number(r.get('GBP')!.mid.d)).toBeCloseTo(120.684135, 5)
    expect(Number(r.get('JPY')!.mid.n) / Number(r.get('JPY')!.mid.d)).toBeCloseTo(0.573831, 5)
  })

  it('names the ECB wherever the source is stated, and never FBIL', () => {
    const r = referenceRates(null, NOW)
    for (const [c, rate] of r) {
      expect(rate.source, c).not.toMatch(/FBIL|Reserve Bank of India|RBI/)
      expect(rate.source, c).toMatch(/European Central Bank/)
      expect(rate.observedAt, c).toBeLessThanOrEqual(AT)
    }
    expect(FX_RECORDED.source).toMatch(/European Central Bank euro foreign exchange reference rates of 9 Dec 2026/)
    // the ECB's terms: cited, and QED's own calculation said to be QED's
    expect(r.get('USD')!.source).toMatch(/QED's own calculation/)
  })

  it('the pairs the ECB\'s set cannot give keep the rule they had, on the set\'s dollar: the dinar by its fixed peg; the dirham, the Singapore dollar and both renminbi synthetic; the Hong Kong dollar by the HKMA\'s figure', () => {
    const r = referenceRates(null, NOW), usd = rupees('USD')
    const times = (a: Ratio, b: Ratio): Ratio => ratio(a.n * b.n, a.d * b.d), over = (a: Ratio, b: Ratio): Ratio => ratio(a.n * b.d, a.d * b.n)
    expect(same(r.get('BHD')!.mid, times(usd, parseRatio(CBB_PEG.usdPerBhd)))).toBe(true)
    expect(r.get('BHD')!.label).toBe('historical')
    expect(same(r.get('AED')!.mid, over(usd, parseRatio(SYNTHETIC_CROSSES.AED.perUsd)))).toBe(true)
    expect(same(r.get('SGD')!.mid, over(usd, parseRatio(SYNTHETIC_CROSSES.SGD.perUsd)))).toBe(true)
    for (const c of ['AED', 'SGD', 'CNY', 'CNH'] as const) expect(r.get(c)!.label, c).toBe('synthetic')
    expect(same(r.get('HKD')!.mid, over(usd, parseRatio(HKMA_USD.hkdPerUsd)))).toBe(true)
    expect(r.get('HKD')!.label).toBe('historical')
  })

  it('one set at an instant: FBIL\'s rates of 18 Nov price nothing from the ECB set\'s observation on, and stay readable before it', () => {
    expect(RECORDED_SETS.map((s) => s.publisher)).toEqual(['FBIL', 'European Central Bank'])
    expect(recordedSetAt(AT)).toBe(FX_RECORDED)
    expect(recordedSetAt(NOW)).toBe(FX_RECORDED)
    expect(recordedSetAt(AT - 1)).toBe(FBIL_RECORDED)
    const old = referenceRates(null, AT - 1)
    expect(same(old.get('USD')!.mid, parseRatio('93.3558'))).toBe(true)
    expect(old.get('USD')!.source).toMatch(/FBIL/)
    // and never a mix: at one instant every root entry carries one set's observation
    for (const at of [AT - 1, AT, NOW]) expect(new Set((['USD', 'EUR', 'GBP', 'JPY'] as const).map((c) => referenceRates(null, at).get(c)!.observedAt)).size, String(at)).toBe(1)
  })

  it('a pair of two entries is the ECB\'s own published figure again: one euro is 1.088 US dollars', () => {
    const p = pairRate(referenceRates(null, NOW), 'EUR', 'USD', { at: NOW })
    expect(same(p.mid, parseRatio('1.088'))).toBe(true)
    expect(p.set).toMatch(/European Central Bank/)
  })
})
