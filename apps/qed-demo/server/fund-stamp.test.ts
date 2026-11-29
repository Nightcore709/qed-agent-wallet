/**
 * One figure for a fund purchase's stamp duty (R15, after R15-FA-34): valuation.ts fundStamp, which buyAtRisk calls and the idea
 * tester calls, and one smallest fund purchase, owner.ts MIN_FUND_PURCHASE. Pinned: buyAtRisk returns exactly what it returned before
 * fundStamp was taken out of it (figures recorded from the earlier code, 29 Nov 02:36), the ₹20,001 part among them.
 */
import { describe, expect, it } from 'vitest'
import { buildOrder, MIN_FUND_PURCHASE, previewAction } from './owner.ts'
import { balance } from './ledger.ts'
import { settle } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { instrument } from './registry.ts'
import { makeKit } from './testkit.ts'
import { buyAtRisk, fundStamp } from './valuation.ts'

const BEFORE: Record<string, [string, string, string]> = {"amfi:120716 10000":["2512","15","2497"],"amfi:120716 333400":["83374","31","83343"],"amfi:120716 2000100":["500111","114","499997"],"amfi:120716 5000000":["1250198","264","1249934"],"amfi:120716 99999999":["25003761","5014","24998747"],"amfi:119788 10000":["1630","1","1629"],"amfi:119788 333400":["54326","17","54309"],"amfi:119788 2000100":["325900","100","325800"],"amfi:119788 5000000":["814710","250","814460"],"amfi:119788 99999999":["16294186","5000","16289186"]}

describe('the stamp and the smallest fund purchase are one figure each', () => {
  it('buyAtRisk returns what it returned before, for funds with and without a NAV', () => {
    const k = makeKit()
    k.nav('amfi:120716', '2026-11-17', '123.4567')
    for (const [key, want] of Object.entries(BEFORE)) {
      const [id, a] = key.split(' ') as [string, string]
      const r = buyAtRisk(k.db, k.ctx.market, instrument(k.db, id)!, BigInt(a))
      expect([key, String(r.atRisk), String(r.charges), String(r.afterLimit)]).toEqual([key, ...want])
    }
  })
  it('fundStamp is ceil(amount x 5 / 100005) paise: a ₹20,001 part pays 100 paise, not 101', () => {
    const k = makeKit()
    for (const a of [10_000n, 333_400n, 2_000_100n, 5_000_000n, 99_999_999n]) expect(fundStamp(k.db, a)).toBe((a * 5n + 100_004n) / 100_005n)
    expect(fundStamp(k.db, 2_000_100n)).toBe(100n)
  })
  it('the smallest fund purchase is ₹100, and buildOrder refuses a paisa less, not the amount itself', async () => {
    expect(MIN_FUND_PURCHASE).toBe(10_000)
    const k = makeKit()
    k.nav('amfi:120716', '2026-11-17', '123.4567')
    const order = (amount: number) => buildOrder(k.ctx, k.userId, { kind: 'order', instrumentId: 'amfi:120716', side: 'buy', amount }, k.clock.now())
    await expect(order(MIN_FUND_PURCHASE - 1)).rejects.toThrow(/at least ₹100/)
    await order(MIN_FUND_PURCHASE).then(() => undefined, (e: Error) => expect(e.message).not.toMatch(/at least ₹100/))
  })
  it('the fund desk charges, and the ledger records, the stamp the manual sheet showed: fundStamp half, for ₹2,100.00 and ₹20,001.00', async () => {
    for (const amount of [210_000, 2_000_100]) {
      const k = makeKit() // Wednesday 18 Nov, 10:30 IST
      k.nav('amfi:120716', '2026-11-17', '178.8713')
      const shown = (await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'amfi:120716', side: 'buy', type: 'nav', amount })).lines.find((l) => l.label === 'Stamp duty')!.value
      const before = BigInt(balance(k.db, k.userId, 'exp:stamp'))
      k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-mf', economicId: `stamp-${amount}`, params: { instrumentId: 'amfi:120716', side: 'buy', type: 'nav', amount: String(amount), purpose: 'manual' } satisfies OrderParams })
      await settle(k)
      k.clock.advance(12 * 3600_000)
      k.nav('amfi:120716', '2026-11-18', '180.0000')
      await settle(k)
      const charged = BigInt(balance(k.db, k.userId, 'exp:stamp')) - before
      const one = fundStamp(k.db, BigInt(amount), 'half')
      expect([amount, charged]).toEqual([amount, one])
      expect([amount, shown.replace(/\s/g, '')]).toEqual([amount, `₹${(Number(one) / 100).toFixed(2)}`])
    }
  }, 60_000)
})
