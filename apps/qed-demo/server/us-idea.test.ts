/**
 * An idea is worked out in rupees (R15): a US share or ETF is priced and bought in US dollars, so Grow's idea tester neither offers one
 * nor tests one. Found on 28 Nov: the reader accepted xus:SPY, titled it "₹10,000 into SPDR S&P 500 ETF Trust", and its order choice would
 * have sent that 1,000,000 as US cents, ten thousand dollars. A seeded fault for each: the instrument listed, the instrument tested.
 */
import { describe, expect, it } from 'vitest'
import { investigate, readWithAnswers } from './ideas.ts'
import { makeKit } from './testkit.ts'

describe('ideas and US shares', () => {
  it('the tester does not offer a US name as something an idea can buy', () => {
    const k = makeKit()
    const r = readWithAnswers(k.ctx, k.userId, '₹10,000 into the SPDR S&P 500 ETF Trust once', { cadence: 'once' }, k.clock.now())
    expect(r.reading.plan.instrumentId).not.toMatch(/^xus:/)
  })
  it('an idea that names a US share by id is not tested as that share: the reader will not take it, so nothing is sized in rupees for a dollar name', async () => {
    const k = makeKit()
    const i = await investigate(k.ctx, k.userId, '₹10,000 into the SPDR S&P 500 ETF Trust once', { cadence: 'once', instrumentId: 'xus:SPY' }, k.clock.now())
    expect(i.instrument.id).not.toMatch(/^xus:/)
    expect(i.title).not.toMatch(/SPDR/)
    expect(i.choices.filter((c) => c.allowed).map((c) => c.label).join(' ')).not.toMatch(/SPDR/)
  })
})
