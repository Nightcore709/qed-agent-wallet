/**
 * R17 EXCHANGE, the quantitative review's F6 and F7 (11 Dec).
 *
 * F6: the signing sheet showed the reference's middle and the spread (0.75%), but a household other than the rupee's is priced at the
 * END of the band or peg against it. The sheet now shows the end used and the FULL cost from the reference, in percent and in the
 * household's own money, and the fill records the same figure (a pound home buying Hong Kong dollars sees about 1.99%, shown rounded up as 2.00%).
 * F7: a size above Number.MAX_SAFE_INTEGER minor units is refused at the request boundary (the document's `sizePaise` is a number).
 *
 *   npx vitest run server/exchange-sheet.r17-exchange.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import { createApproval } from './approvals.ts'
import type { AppError } from './core.ts'
import { bookExchange, costFromReference, exchangeFill, exchangeTerms } from './exchange.ts'
import { convertApproved, FX_QUOTE_TTL_MS, prepareConversion } from './fx.ts'
import { householdHome } from './home-currency.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import { type Currency } from '../shared/currency.ts'
import { parseRatio } from '../shared/instrument.ts'

const T = Date.parse('2026-11-25T05:00:00Z')
const kitIn = (home: Currency): Kit => makeKit({ start: T, ...(home === 'INR' ? {} : { profile: { homeCurrency: home } }) })
const caught = (fn: () => unknown): AppError => { try { fn() } catch (e) { return e as AppError } throw new Error('expected a refusal') }
const line = (lines: { label: string; value: string; note?: string }[], label: string) => lines.find((l) => l.label === label)

function sellAndFill(k: Kit, sell: Currency, buy: Currency, fixed: 'sell' | 'buy', amount: string) {
  const t = exchangeTerms(k.ctx, k.userId, { sell, buy, fixed, amount }, k.clock.now())
  const a = createApproval(k.db, k.userId, { purpose: 'fx-conversion', subject: `fx:${t.quote.id}`, document: t.document, ttlMs: FX_QUOTE_TTL_MS, requiresStepUp: true }, k.clock.now())
  const booked = k.db.tx(() => bookExchange(k.ctx, k.userId, t.quote, { approvalId: a.id, now: k.clock.now() }))
  return { t, fill: exchangeFill(booked.fill, false, householdHome(k.db, k.userId)) }
}

describe('F6: the sheet shows the end used and the full cost from the reference', () => {
  it('a pound home buying Hong Kong dollars sees about 1.99%, shown rounded up as 2.00%, the end used, and the cost in pounds', () => {
    const k = kitIn('GBP')
    const { t, fill } = sellAndFill(k, 'GBP', 'HKD', 'buy', '1000.00')
    const cost = line(t.lines, 'Cost from the reference')!
    // exactly 1.9904% of the reference's worth (192.34 of 9,663.66 minor units): shown rounded UP to the hundredth, so 2.00%, never 1.99%
    expect(cost.value).toBe('2.00% (GBP 1.93)') // 192.34 minor units of cost, rounded UP in money too (never 1.92)
    const end = line(t.lines, 'Reference end used')!
    expect(end.value).toMatch(/^GBP [\d.]+ per HKD$/)
    expect(end.note).toMatch(/top of the band|dearer end|against you/i)
    // the fill's recorded cost equals the sheet's: the same money, the same percent
    expect(cost.value).toBe(`${fill.costPercentText} (${fill.spreadText})`)
    expect(fill.spreadText).toMatch(/^GBP /)
  })
  it('a rupee home prices at the middle: no end line, and its cost is the spread (0.50% for the dollar)', () => {
    const k = kitIn('INR')
    const t = exchangeTerms(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '100.00' }, k.clock.now())
    expect(line(t.lines, 'Reference end used')).toBeUndefined()
    expect(line(t.lines, 'Cost from the reference')!.value).toMatch(/^0\.5\d% \(₹/)
  })
  it('the percent is never understated: it is rounded up to the hundredth', () => {
    const k = kitIn('GBP')
    const { t, fill } = sellAndFill(k, 'GBP', 'HKD', 'buy', '1000.00')
    const exactSell = BigInt(t.quote.sell.minor)
    expect(exactSell).toBeGreaterThan(0n)
    expect(fill.costPercentText).toBe('2.00%') // exactly 1.9904%: rounded up, never 1.99%
    expect(fill.spreadText).toBe('GBP 1.93')
  })
})

describe('FIX-X (11 Dec): the rupee desk\'s own sheet has the same lines as every other home\'s', () => {
  // PARITY's finding: POST /api/fx/quote sends a rupee home to the rupee desk (server/fx.ts prepareConversion), whose sheet had no
  // "Cost from the reference", the figure a person compares. The exchange's sheet has it for every home; no rupee home is shown that one.
  const LINES = ['Rate', 'Reference', 'Spread', 'Cost from the reference', 'Fee', 'You pay', 'You receive', 'Quote expires']
  it('rupees into dollars: the line directly after Spread, its percent rounded up, its money what the fill records', () => {
    const k = kitIn('INR')
    const p = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '100.00' })
    expect(p.lines.map((l) => l.label)).toEqual([...LINES, 'Liberalised Remittance Scheme'])
    const exact = costFromReference(BigInt(p.quote.sell.minor), BigInt(p.quote.buy.minor), 'USD', 'INR', parseRatio(p.quote.reference.mid))
    approveWithPasskey(k.db, k.userId, p.approvalId, k.clock.now())
    const f = convertApproved(k.ctx, k.userId, p.approvalId)
    expect(line(p.lines, 'Cost from the reference')!.value).toBe(`${exact.percentText} (${f.spreadText})`)
    expect(f.spreadText).toMatch(/^₹\d/)
  })
  it('dollars back into rupees: the same lines (no scheme line: no rupee is sold), the same figure as the fill', () => {
    const k = kitIn('INR')
    const first = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '100.00' })
    approveWithPasskey(k.db, k.userId, first.approvalId, k.clock.now())
    convertApproved(k.ctx, k.userId, first.approvalId)
    const p = prepareConversion(k.ctx, k.userId, { sell: 'USD', buy: 'INR', fixed: 'sell', amount: '50.00' })
    expect(p.lines.map((l) => l.label)).toEqual(LINES)
    const exact = costFromReference(BigInt(p.quote.buy.minor), BigInt(p.quote.sell.minor), 'USD', 'INR', parseRatio(p.quote.reference.mid))
    approveWithPasskey(k.db, k.userId, p.approvalId, k.clock.now())
    const f = convertApproved(k.ctx, k.userId, p.approvalId)
    expect(line(p.lines, 'Cost from the reference')!.value).toBe(`${exact.percentText} (${f.spreadText})`)
  })
  it('every home reads the same lines: the exchange\'s, less "Reference end used" where the rupee desk prices from the middle', () => {
    for (const home of ['USD', 'GBP', 'HKD', 'AED'] as const) {
      const k = kitIn(home)
      const t = exchangeTerms(k.ctx, k.userId, { sell: home, buy: home === 'GBP' ? 'JPY' : home === 'USD' ? 'EUR' : 'USD', fixed: 'sell', amount: '100.00' }, k.clock.now())
      expect([home, t.lines.map((l) => l.label).filter((l) => l !== 'Reference end used')]).toEqual([home, LINES])
    }
  })
})

describe('F7: a size above 2^53 minor units is refused at the request boundary', () => {
  it('refuses the amount before anything else is worked out or written', () => {
    for (const home of ['GBP', 'INR'] as const) {
      const k = kitIn(home)
      const before = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM approvals')!.n
      const e = caught(() => exchangeTerms(k.ctx, k.userId, home === 'INR' ? { sell: 'INR', buy: 'USD', fixed: 'sell', amount: '90071992547409.92' } : { sell: 'GBP', buy: 'USD', fixed: 'sell', amount: '90071992547409.92' }, k.clock.now()))
      expect([e.status, e.code], home).toEqual([400, 'invalid'])
      expect(e.message).toMatch(/too large|larger than/i)
      expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM approvals')!.n).toBe(before)
    }
  })
  it('the largest safe size still gets as far as the balance check', () => {
    const k = kitIn('GBP')
    const e = caught(() => exchangeTerms(k.ctx, k.userId, { sell: 'GBP', buy: 'USD', fixed: 'sell', amount: '90071992547300.00' }, k.clock.now()))
    expect(e.code).toBe('insufficient_funds')
  })
})

describe('F7 on the rupee desk (server/fx.ts prepareConversion): the same refusal at its request boundary', () => {
  it('an amount above 2^53 minor units is refused before a quote or an approval; the largest safe one gets as far as the balance check', () => {
    const k = kitIn('INR')
    const before = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM approvals')!.n
    const e = caught(() => prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'sell', amount: '90071992547409.92' }))
    expect([e.status, e.code]).toEqual([400, 'invalid'])
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM approvals')!.n).toBe(before)
    expect(caught(() => prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'sell', amount: '90071992547300.00' })).code).toBe('insufficient_funds')
    // the DERIVED signed size is refused too: buying USD 90,071,992,547,409.91 costs far more than 2^53 paise
    const d = caught(() => prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '90071992547409.91' }))
    expect([d.status, d.code]).toEqual([400, 'invalid'])
  })
})
