/**
 * R17 G-FX (14 Dec), walk fault W-19: a conversion approved with the passkey was missing from Activity, and a search for "USD" found
 * nothing. Activity now lists each conversion the server reads (server/fx.ts conversionsForActivity): by you, completed, one figure on
 * the bank account with the fee named, its receipt, found by search and by the "Orders and conversions" filter.
 *
 *   npx vitest run src/screens/activity-conversions.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import type { PassbookLine } from '../lib/types.ts'
import { type ActivityConversion, matches, matchesQuery, NO_FILTER, stateText, summarise, toEvents } from './Activity.tsx'

const T = Date.parse('2026-12-14T08:31:00Z')
const conversion = (o: Partial<ActivityConversion> = {}): ActivityConversion => ({
  id: 'fxf_1', ts: T, what: 'Changed rupees into USD 100.00 with a ₹50.00 fee', other: 'USD', otherName: 'US dollar', bankMinor: -933_821, bankText: '₹9,338.21',
  feeText: '₹50.00', rateText: '₹92.882100 per USD', receiptId: 'rcp_1', entryId: 'ent_1', ...o,
})
const statementLine = (o: Partial<PassbookLine> = {}): PassbookLine => ({
  seq: 7, ts: T, effectiveTs: T, kind: 'fx-conversion', memo: 'Changed rupees into USD 100.00 with a ₹50.00 fee at ₹92.882100 per USD (paper desk)', amount: -933_821,
  balance: 79_066_179, actor: 'you', actionId: null, receiptId: 'rcp_1', programId: null, programTitle: null, recordedLate: false, ...o,
})

describe('W-19: Activity lists each conversion with its receipt', () => {
  it('one row: by you, completed, the bank figure, the fee named, the balance it left, its receipt', () => {
    const rows = toEvents({ actions: [], runs: [], conversions: [conversion()] }, [statementLine()])
    expect(rows).toHaveLength(1)
    const e = rows[0]!
    expect(e.who).toBe('you')
    expect(e.kind).toBe('order')
    expect(e.account).toBe('bank')
    expect(e.what).toBe('Changed rupees into USD 100.00 with a ₹50.00 fee')
    expect(e.amount).toBe(-933_821)
    expect(e.moved).toBe(true)
    expect(stateText(e)).toBe('Completed')
    expect(e.detail).toContain('The amount includes the ₹50.00 fee')
    expect(e.detail).toContain('At ₹92.882100 per USD')
    expect(e.receipt).toBe(true)
    expect(e.receiptId).toBe('rcp_1')
    expect(e.to).toBe('/receipts/rcp_1')
    expect(e.after).toMatch(/after$/)
  })
  it('a search for the currency, its name or the bank figure finds it; the "Orders and conversions" filter keeps it', () => {
    const rows = toEvents({ actions: [], runs: [], conversions: [conversion()] }, [statementLine()])
    for (const q of ['USD', 'usd 100', 'US dollar', '9338.21', '₹9,338.21', 'fee']) expect(rows.filter(matchesQuery(q)), q).toHaveLength(1)
    expect(rows.filter(matches({ ...NO_FILTER, kind: 'order' }))).toHaveLength(1)
    expect(rows.filter(matches({ ...NO_FILTER, direction: 'out' }))).toHaveLength(1)
    expect(rows.filter(matches({ ...NO_FILTER, who: 'you' }))).toHaveLength(1)
  })
  it('the figures above the rows add up: one finished action of yours, money out, with a receipt', () => {
    const s = summarise(toEvents({ actions: [], runs: [], conversions: [conversion()] }, [])).bank
    expect(s.actions).toBe(1)
    expect(s.byYou).toBe(1)
    expect(s.outByYou).toBe(933_821)
    expect(s.finished).toBe(1)
    expect(s.receipts).toBe(1)
  })
  it('selling another currency for home money: money in, after the fee', () => {
    const e = toEvents({ actions: [], runs: [], conversions: [conversion({ what: 'Changed USD 200.00 into rupees with a ₹50.00 fee', bankMinor: 1_852_780, bankText: '₹18,527.80' })] }, [])[0]!
    expect(e.amount).toBe(1_852_780)
    expect(e.detail).toContain('The amount is after the ₹50.00 fee')
    expect(e.after).toBe('')
  })
  it('a conversion made before receipts were issued for it is still listed, and links to the desk\'s list', () => {
    const e = toEvents({ actions: [], runs: [], conversions: [conversion({ receiptId: null })] }, [])[0]!
    expect(e.receipt).toBe(false)
    expect(e.to).toBe('/accounts#currencies')
  })
})
