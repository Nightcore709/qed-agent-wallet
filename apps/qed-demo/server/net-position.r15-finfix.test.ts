/**
 * R15-FA-07: the net position ("What you have less what you owe") counts tax collected at source beside tax deducted at
 * source, and foreign balances and money on its way abroad at the dated reference rate, rounded once through the one
 * cross-currency total (fx.ts pricedTotal); a balance with no usable rate is listed as held and not counted, with the reason,
 * and the total says so in one line. The worst case keeps counting such a balance as nothing. The reviewer's own tests are
 * in positions.r15-review.test.ts. SYNTHETIC inputs only.
 */
import { describe, expect, it } from 'vitest'
import { ensureCurrencyAccounts, pricedTotal } from './fx.ts'
import { FBIL_RECORDED, FX_RECORDED, referenceRates } from './fx-rates.ts'
import { ensureAccount, post } from './ledger.ts'
import { overview, worstCase } from './valuation.ts'
import { makeKit, type Kit } from './testkit.ts'
import { haveTotal, oweTotal } from '../src/lib/sheet.ts'
import { money } from '../shared/currency.ts'

let seq = 0
const move = (k: Kit, lines: { account: string; amount: bigint }[]) => post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'test', ref: `fa07:${seq++}`, memo: 'synthetic', lines })
/** A kit whose clock is after the recorded reference rates were observed (18 Nov 2026, 07:30 UTC). */
const after = () => makeKit({ start: FX_RECORDED.observedAt + 3_600_000 })

describe('R15-FA-07: foreign money and tax collected at source in the net position', () => {
  it('USD 100.00 bought for its rupee value at the recorded rate lowers the net position by no more than the rounding', () => {
    const k = after()
    ensureCurrencyAccounts(k.db, k.userId, 'USD')
    const refs = referenceRates(k.market, k.clock.now())
    const value = pricedTotal([{ currency: 'USD', name: 'US dollar', minorUnit: 2, account: 'bank:USD', balance: money('USD', 10_000n), available: money('USD', 10_000n) }], refs, k.clock.now()).total!.minor
    const before = overview(k.db, k.market, k.userId, k.clock.now()).netWorth
    move(k, [{ account: 'bank', amount: -value }, { account: 'fx:INR', amount: value }, { account: 'bank:USD', amount: 10_000n }, { account: 'fx:USD', amount: -10_000n }])
    const o = overview(k.db, k.market, k.userId, k.clock.now())
    expect(o.netWorth).toBe(before)
    expect(o.foreign.counted).toBe(Number(value))
    expect(o.foreign.lines[0]).toMatchObject({ currency: 'USD', counted: Number(value), why: null })
    expect(o.foreign.leftOut).toBeNull()
  })
  it('money on its way abroad (xb:USD) counts with the balance, at the same rate', () => {
    const k = after()
    ensureCurrencyAccounts(k.db, k.userId, 'USD')
    move(k, [{ account: 'bank:USD', amount: 6_000n }, { account: 'fx:USD', amount: -6_000n }])
    const one = overview(k.db, k.market, k.userId, k.clock.now()).foreign.counted
    move(k, [{ account: 'bank:USD', amount: -2_000n }, { account: 'xb:USD', amount: 2_000n }])
    expect(overview(k.db, k.market, k.userId, k.clock.now()).foreign.counted).toBe(one)
  })
  it('several currencies are rounded once, as the cross-currency total rounds them', () => {
    const k = after()
    for (const c of ['USD', 'EUR', 'JPY'] as const) ensureCurrencyAccounts(k.db, k.userId, c)
    const held = { USD: 1n, EUR: 1n, JPY: 1n }
    for (const [c, n] of Object.entries(held)) move(k, [{ account: `bank:${c}`, amount: n }, { account: `fx:${c}`, amount: -n }])
    const refs = referenceRates(k.market, k.clock.now())
    const once = pricedTotal((['USD', 'EUR', 'JPY'] as const).map((c) => ({ currency: c, name: c, minorUnit: 0, account: `bank:${c}`, balance: money(c, 1n), available: money(c, 1n) })), refs, k.clock.now()).total!.minor
    expect(overview(k.db, k.market, k.userId, k.clock.now()).foreign.counted).toBe(Number(once))
  })
  it('a CNY balance with no published rate (none recorded, or only a synthetic one) is listed as held and not counted, with the reason; the total says it leaves it out; the worst case counts it as nothing', () => {
    const k = after()
    ensureCurrencyAccounts(k.db, k.userId, 'CNY')
    const before = overview(k.db, k.market, k.userId, k.clock.now()).netWorth
    move(k, [{ account: 'bank:CNY', amount: 100_000n }, { account: 'fx:CNY', amount: -100_000n }])
    const o = overview(k.db, k.market, k.userId, k.clock.now())
    expect(o.netWorth).toBe(before)
    expect(o.foreign.lines).toEqual([expect.objectContaining({ currency: 'CNY', counted: null, why: expect.stringMatching(/no reference rate|synthetic/) })])
    expect(o.foreign.leftOut).toBe('Leaves out CNY held: it has no usable reference rate.')
    expect(worstCase(k.db, k.market, k.userId, k.clock.now()).foreign).toBe(0)
  })
  it('before a rate was observed it is not used (no look-ahead): the dollars are listed as not counted, and the line says so', () => {
    const k = makeKit({ start: FBIL_RECORDED.observedAt - 60_000 }) // before the FIRST recorded set was observed: nothing is in force yet (an instant before the ECB's set reads the set before it)
    ensureCurrencyAccounts(k.db, k.userId, 'USD')
    move(k, [{ account: 'bank:USD', amount: 10_000n }, { account: 'fx:USD', amount: -10_000n }])
    const o = overview(k.db, k.market, k.userId, k.clock.now())
    expect(o.foreign).toMatchObject({ counted: 0, leftOut: 'Leaves out USD held: it has no usable reference rate.' })
  })
  it('tax collected at source counts as tax deducted at source does, and the sheet\'s parts add up to the net position', () => {
    const k = after()
    ensureAccount(k.db, k.userId, 'tcs', 'asset', 'INR', 'Tax collected at source (a credit against your tax)', true)
    ensureCurrencyAccounts(k.db, k.userId, 'USD')
    const before = overview(k.db, k.market, k.userId, k.clock.now()).netWorth
    move(k, [{ account: 'bank', amount: -500_000n }, { account: 'tcs', amount: 500_000n }])
    move(k, [{ account: 'bank:USD', amount: 10_000n }, { account: 'fx:USD', amount: -10_000n }])
    const o = overview(k.db, k.market, k.userId, k.clock.now())
    expect(o.taxCollected).toBe(500_000)
    expect(o.netWorth).toBe(before + o.foreign.counted)
    expect(haveTotal(o) - oweTotal(o)).toBe(o.netWorth)
  })
})

describe('one rate-usability rule (fx-rates.ts rateUnusable)', () => {
  it('refuses a missing rate, one filed for another currency, one from the future, a synthetic one unless allowed, and one past its validity', async () => {
    const { rateUnusable, referenceRates } = await import('./fx-rates.ts')
    const at = FX_RECORDED.observedAt + 60_000
    const usd = referenceRates(null, at).get('USD')!
    expect(rateUnusable(usd, 'USD', at)).toBeNull()
    expect(rateUnusable(undefined, 'USD', at)).toMatch(/no reference rate/)
    expect(rateUnusable(usd, 'EUR', at)).toMatch(/another currency/)
    expect(rateUnusable(usd, 'USD', usd.observedAt - 1)).toMatch(/observed after/)
    expect(rateUnusable(usd, 'USD', usd.validUntil + 1)).toMatch(/out of date/)
    const synth = { ...usd, label: 'synthetic' as const }
    expect(rateUnusable(synth, 'USD', at)).toMatch(/synthetic/)
    expect(rateUnusable(synth, 'USD', at, { synthetic: 'allow' })).toBeNull()
  })
})
