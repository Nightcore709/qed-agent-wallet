/**
 * One rate-usability rule for the US dollar (R15-FA-15): for this currency, observed at or before the instant asked, not synthetic, not past its
 * validity. The reviewer's case (before the reference was observed) is in finfix.r15-review.test.ts; these are the mirrors.
 */
import { describe, expect, it } from 'vitest'
import { countedUsd, rateUnusable, translateUsd } from './us-money.ts'
import { makeKit } from './testkit.ts'

const ok = { base: 'iso4217:USD', observedAt: 1000, validUntil: 5000, label: 'historical' }
describe('the dollar rate may be used', () => {
  it('only when it is for the dollar, already observed, not synthetic and not lapsed; and says why not', () => {
    expect(rateUnusable(ok, 2000)).toBeNull()
    expect(rateUnusable({ ...ok, base: 'iso4217:CNY' }, 2000)).toMatch(/for another currency \(iso4217:CNY\)/) // a rate filed for another currency
    expect(rateUnusable(ok, 500)).toMatch(/observed after the time asked about/)
    expect(rateUnusable({ ...ok, label: 'synthetic' }, 2000)).toMatch(/synthetic/)
    expect(rateUnusable(ok, 6000)).toMatch(/out of date/)
    expect(rateUnusable(undefined, 2000)).toMatch(/no reference rate/)
  })
  it('the share and the dollars beside it are both counted or both left out: before the reference was observed neither is', () => {
    const k = makeKit({ start: Date.parse('2026-11-18T05:00:00Z') }) // the recorded reference is observed at 07:30 UTC that day
    expect(translateUsd(k.market, k.clock.now(), 10_000n, 'INR', 'floor').home).toBeNull()
    expect(countedUsd(k.market, k.clock.now(), 10_000n, 'INR').counted).toBe(0n)
    k.clock.set(Date.parse('2026-11-18T08:00:00Z'))
    expect(translateUsd(k.market, k.clock.now(), 10_000n, 'INR', 'floor').home).not.toBeNull()
  })
})
