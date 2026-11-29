/**
 * One rule for sale proceeds on their way, in every currency (recv:<currency>): counted with the currency's balance by the one rate rule,
 * rupees floored then the haircut floored; a synthetic or unusable rate adds nothing and is listed. Money on its way abroad (xb:<currency>)
 * is not counted and is named in the worst case's note, one line per currency with the amount.
 */
import { describe, expect, it } from 'vitest'
import { ensureCurrencyAccounts } from './fx.ts'
import { referenceRates } from './fx-rates.ts'
import { foreignHeldWorst, FOREIGN_HAIRCUT_BPS } from './foreign-worst.ts'
import { ensureAccount, post } from './ledger.ts'
import { makeKit } from './testkit.ts'
import { worstCase } from './valuation.ts'

describe('sale proceeds on their way and money on its way abroad, in the worst case', () => {
  const k = makeKit({ start: Date.parse('2026-11-30T05:00:00Z') })
  const now = k.clock.now()
  type C = 'USD' | 'HKD' | 'CNH'
  const put = (c: C, bank: bigint, recv: bigint, xb: bigint): void => {
    ensureCurrencyAccounts(k.db, k.userId, c)
    ensureAccount(k.db, k.userId, `recv:${c}`, 'asset', c, `${c} from a sale, on their way`, true)
    post(k.db, { userId: k.userId, ts: now, kind: 'fixture', ref: `fixture:worst:${c}`, memo: `Test balances in ${c}`, meta: { fixture: true }, lines: [{ account: `bank:${c}`, amount: bank }, { account: `recv:${c}`, amount: recv }, { account: `xb:${c}`, amount: xb }, { account: `fx:${c}`, amount: -(bank + recv + xb) }] })
  }
  put('USD', 100_000n, 50_000n, 7_000n); put('HKD', 200_000n, 80_000n, 0n); put('CNH', 300_000n, 120_000n, 9_000n)
  const rates = referenceRates(k.market, now)
  /** The rule written out independently: rupees (paise) = held x rupees per unit, floored; then the haircut, floored. */
  const counted = (c: C, held: bigint): bigint => { const m = rates.get(c)!.mid; return (((held * m.n) / m.d) * BigInt(10_000 - FOREIGN_HAIRCUT_BPS)) / 10_000n }
  it('counts USD and HKD proceeds with their balances, and CNH (synthetic rate) adds nothing and is listed', () => {
    const fw = foreignHeldWorst(k.db, k.market, k.userId, now)
    const line = (c: string) => fw.lines.find((l) => l.currency === c)!
    expect(line('USD')).toMatchObject({ balance: 150_000n, counted: counted('USD', 150_000n).toString(), why: null })
    expect(line('HKD')).toMatchObject({ balance: 280_000n, counted: counted('HKD', 280_000n).toString(), why: null })
    expect(line('CNH')).toMatchObject({ balance: 420_000n, counted: '0' })
    expect(line('CNH').why).toMatch(/synthetic/)
    expect(fw.total).toBe(counted('USD', 150_000n) + counted('HKD', 280_000n))
    expect(rates.get('CNH')!.label).toBe('synthetic')
  })
  it('money on its way abroad is not counted and is named, one line per currency with its amount', () => {
    const fw = foreignHeldWorst(k.db, k.market, k.userId, now)
    expect(fw.abroad).toEqual([{ currency: 'USD', amount: 7_000n }, { currency: 'CNH', amount: 9_000n }])
    const w = worstCase(k.db, k.market, k.userId, now)
    const parts = w.parts.filter((p) => /on its way abroad/.test(p.label))
    expect(parts.map((p) => [p.label, p.amount])).toEqual([['Money on its way abroad in USD: not counted', 0], ['Money on its way abroad in CNH: not counted', 0]])
    expect(parts[0]!.note).toMatch(/USD 70\.00/)
    expect(parts[1]!.note).toMatch(/CNH 90\.00/)
    expect(w.foreign).toBe(Number(counted('USD', 150_000n) + counted('HKD', 280_000n))) // none of the abroad money is in the figure
  })
})
