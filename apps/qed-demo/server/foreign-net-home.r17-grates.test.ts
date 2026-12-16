/**
 * R17 G-RATES (walk faults W-17 and W-17b, 14 Dec 2026): in a dollar or a Hong Kong dollar home, money just bought in another currency
 * vanished: the net position said "Leaves out EUR held: it has no usable reference rate" seconds after the exchange had priced that euro,
 * net worth fell by the whole amount, and My accounts listed no balance. With one reference set every currency a household holds has a
 * rate into its home: the net position counts it at the pair's reference (the same pair table the exchange prices from), and My accounts
 * lists it. THE WORST CASE IS NOT LOOSENED: for a home that is not the rupee it still counts such money for nothing (ADR-5 A2).
 */
import { describe, expect, it } from 'vitest'
import { exchangeDeskView } from './exchange.ts'
import { ensureCurrencyAccounts } from './fx.ts'
import { foreignHeldWorst } from './foreign-worst.ts'
import { post } from './ledger.ts'
import { makeKit } from './testkit.ts'
import { foreignInNet, overview, worstCase } from './valuation.ts'
import type { Currency } from '../shared/currency.ts'

type Kit = ReturnType<typeof makeKit>
const NOW = Date.parse('2026-12-14T08:30:00Z')
const kitIn = (home: Currency): Kit => makeKit({ start: NOW, profile: { homeCurrency: home } })
let n = 0
const hold = (k: Kit, c: Exclude<Currency, 'INR'>, minor: bigint): void => {
  ensureCurrencyAccounts(k.db, k.userId, c)
  post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'test', ref: `fn:${n++}`, memo: 'a balance for the test', lines: [{ account: `bank:${c}`, amount: minor }, { account: `fx:${c}`, amount: -minor }] })
}

describe('money in another currency in the net position of a home that is not the rupee', () => {
  it('a dollar home\'s euros count at the ECB\'s own figure, 1.088 dollars to the euro, rounded down; nothing is left out', () => {
    const k = kitIn('USD')
    const before = overview(k.db, k.market, k.userId, NOW).netWorth
    hold(k, 'EUR', 5_000n)
    const f = foreignInNet(k.db, k.market, k.userId, NOW)
    expect(f.counted).toBe(5_440) // EUR 50.00 x 1.088 = USD 54.40
    expect(f.leftOut).toBeNull()
    expect(f.lines).toEqual([expect.objectContaining({ currency: 'EUR', heldText: 'EUR 50.00', counted: 5_440, rate: '1.08800000', why: null })])
    expect(f.lines[0]!.source).toMatch(/European Central Bank/)
    expect(overview(k.db, k.market, k.userId, NOW).netWorth).toBe(before + 5_440)
  })
  it('a Hong Kong dollar home\'s US dollars count at the reference inside the band (7.8455), and its pounds at the cross of the one set', () => {
    const k = kitIn('HKD')
    hold(k, 'USD', 10_000n); hold(k, 'GBP', 10_000n)
    const f = foreignInNet(k.db, k.market, k.userId, NOW)
    const usd = f.lines.find((l) => l.currency === 'USD')!, gbp = f.lines.find((l) => l.currency === 'GBP')!
    expect(usd.counted).toBe(78_455)                                   // USD 100.00 x 7.8455
    // GBP 100.00 in Hong Kong dollars: (100.6385 / 0.8339) / (100.6385 / 1.088 / 7.8455) = 1.088 x 7.8455 / 0.8339 = 10.23612...: HKD 1,023.61
    expect(gbp.counted).toBe(Number((10_000n * 1088n * 78455n) / (8339n * 1000n)))
    expect(gbp.counted).toBe(102_361)
    expect(f.counted).toBe(78_455 + 102_361)
    expect(f.leftOut).toBeNull()
  })
  it('a rate that is only synthetic is still left out, with the reason, as for a rupee home', () => {
    const k = kitIn('USD')
    hold(k, 'SGD', 10_000n)
    const f = foreignInNet(k.db, k.market, k.userId, NOW)
    expect(f.counted).toBe(0)
    expect(f.lines[0]).toMatchObject({ currency: 'SGD', counted: null })
    expect(f.lines[0]!.why).toMatch(/synthetic/)
    expect(f.leftOut).toBe('Leaves out SGD held: it has no usable reference rate.')
  })
  it('the worst case is not loosened: it still counts such money for nothing (ADR-5 A2)', () => {
    const k = kitIn('USD')
    const before = worstCase(k.db, k.market, k.userId, NOW).gHat
    hold(k, 'EUR', 5_000n)
    expect(foreignHeldWorst(k.db, k.market, k.userId, NOW).total).toBe(0n)
    expect(worstCase(k.db, k.market, k.userId, NOW).gHat).toBe(before)
  })
  it('a rupee home is unchanged: the same figures as the cross-currency total gives', () => {
    const k = kitIn('INR')
    hold(k, 'USD', 100_000n)
    expect(foreignInNet(k.db, k.market, k.userId, NOW).counted).toBe(9_249_862) // 1,000.00 x 100.6385 / 1.088, as before this change
  })
})

describe('My accounts lists what a household of another home holds in each currency (the exchange desk\'s entry)', () => {
  it('a dollar home with euros: the balance, what it is worth in dollars at the reference, and the rate', () => {
    const k = kitIn('USD')
    hold(k, 'EUR', 5_000n)
    const v = exchangeDeskView(k.ctx, k.userId) as { held: { currency: string; name: string; text: string; valueText: string | null; rateText: string | null; why: string | null }[]; heldLeftOut: string | null }
    expect(v.held).toEqual([{ currency: 'EUR', name: 'Euro', text: 'EUR 50.00', valueText: 'USD 54.40', rateText: '1.08800000', why: null }])
    expect(v.heldLeftOut).toBeNull()
  })
  it('none held: an empty list', () => {
    expect((exchangeDeskView(kitIn('USD').ctx, kitIn('USD').userId) as { held: unknown[] }).held).toEqual([])
  })
})
