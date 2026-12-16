/**
 * R17 FIX-CLAIMS, item 3 (the lead, 14 Dec 2026, from the r17-design captures): an instruction's preview said "about −₹43,986 a month
 * to spare" when the household's recorded spending, bills and instalments exceed its income. Below zero it now says that plainly, by
 * about how much, with no minus sign; at zero or more the sentence is as it was. Words only: no figure and no refusal changes.
 */
import { describe, expect, it } from 'vitest'
import { buildDraft, freeCashFlow } from './programs.ts'
import { type Kit, makeKit } from './testkit.ts'

const DAY = 86_400_000
/** ₹200 every two minutes: the schedule asks for ₹43,20,000 a month, so the monthly limit is what can leave. */
const EVERY2 = { instrumentId: 'coindcx:BTCINR', amount: 20_000, schedule: { type: 'every', minutes: 2 } }
const preview = (k: Kit, maxPerMonth: number) => buildDraft(k.ctx, k.userId, 'invest', EVERY2, { maxPerRun: 20_000, maxPerMonth, expiresAt: k.clock.now() + 30 * DAY }, k.clock.now()).analysis
const monthly = (warnings: string[]): string[] => warnings.filter((w) => /a month to spare|already exceed what comes in/.test(w))

describe('R17 FIX-CLAIMS item 3: an instruction\'s preview when nothing is left over each month', () => {
  it('recorded spending, bills and instalments above the income: said plainly, by about how much, with no minus sign', () => {
    // ₹1,20,000 a month in; ₹1,33,986 of spending and ₹30,000 of instalments out: ₹43,986 a month more goes out than comes in
    const k = makeKit({ profile: { spending: 13_398_600 } })
    k.btc(6_600_000)
    expect(freeCashFlow(k.ctx, k.userId, k.clock.now()).free).toBe(-4_398_600)
    const a = preview(k, 2_000_000)
    expect(monthly(a.warnings)).toEqual(['This can take up to ₹20,000 a month; your recorded spending, bills and instalments already exceed what comes in by about ₹43,986 a month.'])
    expect(a.warnings.filter((w) => /−₹|-₹/.test(w))).toEqual([])
  })

  it('zero or more: the sentence as it was, with the figure', () => {
    const k = makeKit()                                                  // the example household: ₹20,000 a month to spare
    k.btc(6_600_000)
    expect(monthly(preview(k, 5_000_000).warnings)).toEqual(['This can take up to ₹50,000 a month; after your recorded spending, bills and instalments you have about ₹20,000 a month to spare.'])
    const none = makeKit({ profile: { spending: 9_000_000 } })            // ₹1,20,000 in, ₹90,000 and ₹30,000 out: nothing to spare
    none.btc(6_600_000)
    expect(freeCashFlow(none.ctx, none.userId, none.clock.now()).free).toBe(0)
    expect(monthly(preview(none, 2_000_000).warnings)).toEqual(['This can take up to ₹20,000 a month; after your recorded spending, bills and instalments you have about ₹0 a month to spare.'])
  })
})
