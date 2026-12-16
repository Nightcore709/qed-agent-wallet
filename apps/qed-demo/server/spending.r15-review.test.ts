/**
 * R15 FIN-A third pass: independent review of the spending comparison's accounting (lane SPENDING; D-196, D-199;
 * shared/spending.ts, server/spending.ts, server/spending-history.ts). Same-model-family reviewer, not an external audit.
 *
 * Expected values are worked by hand in the comments (calendar spans, zone offsets, sentence amounts, held-out errors), or
 * walked here from the meaning of each history kind, written without historyPostings. A failing test is a finding, kept
 * failing. All inputs are SYNTHETIC.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { DEFAULT_OPENING, DEFAULT_PROFILE, type OpeningBalances } from './household.ts'
import { exampleRows, reconcileHistory, type HistoryRow } from './spending-history.ts'
import { makeKit } from './testkit.ts'
import { createAction, stepAction } from './execute.ts'
import { post } from './ledger.ts'
import { reconcileUser } from './recon.ts'
import { readSpending, spendingView } from './spending.ts'
import { ensureCurrencyAccounts } from './fx.ts'
import { compareSpending, comparisonSpans, forecastSpending, heldOutCheck, type MonthTotal, type SpendLine } from '../shared/spending.ts'

const fmt = (v: bigint): string => `X${v}`
let n = 0
const line = (at: number, day: string, amount: bigint, key = 'Spending'): SpendLine => ({ id: `l${++n}`, entryId: `e${n}`, seq: n, at, day, kind: 'payment-settled', what: key, payee: key === 'Spending' ? null : key, handle: null, billed: false, category: 'Spending', key, amount, refund: amount < 0n, original: null, source: 'ledger' })
const ist = (s: string): number => Date.parse(`${s.replace(' ', 'T')}:00+05:30`)

describe('2. the periods compared, at the calendar\'s edges (worked by hand)', () => {
  it('31 December against November: 1-31 Dec against 1-30 Nov, capped', () => {
    const s = comparisonSpans(ist('2026-12-31 12:00'), 'Asia/Kolkata')
    expect([s.current.first, s.current.last, s.earlier.first, s.earlier.last, s.capped]).toEqual(['2026-12-01', '2026-12-31', '2026-11-01', '2026-11-30', true])
    expect(s.earlier.from).toBe(Date.parse('2026-10-31T18:30:00Z')) // 1 Nov 00:00 IST
    expect(s.earlier.to).toBe(Date.parse('2026-11-30T18:30:00Z')) // 1 Dec 00:00 IST, exclusive
  })
  it('29 February 2028 against 1-29 January (not capped); 31 March 2027 against 1-28 February (capped)', () => {
    const leap = comparisonSpans(ist('2028-02-29 12:00'), 'Asia/Kolkata')
    expect([leap.earlier.first, leap.earlier.last, leap.capped]).toEqual(['2028-01-01', '2028-01-29', false])
    const mar = comparisonSpans(ist('2027-03-31 12:00'), 'Asia/Kolkata')
    expect([mar.earlier.last, mar.capped]).toEqual(['2027-02-28', true])
  })
  it('the first of a month compares one day with one day; 1 January reaches back into December of the year before', () => {
    const s = comparisonSpans(ist('2027-01-01 08:00'), 'Asia/Kolkata')
    expect([s.current.first, s.current.last, s.earlier.first, s.earlier.last]).toEqual(['2027-01-01', '2027-01-01', '2026-12-01', '2026-12-01'])
  })
  it('east of UTC (Auckland, UTC+13 in December): 23:59 on 30 Nov local is November, 00:00 on 1 Dec local is December', () => {
    const now = Date.parse('2026-12-14T23:00:00Z') // 15 Dec 12:00 NZDT
    const z = 'Pacific/Auckland', cov = { start: Date.parse('2026-10-01T00:00:00Z'), gaps: [] }
    const lines = [line(Date.parse('2026-11-30T10:59:00Z'), '2026-11-30', 100n), line(Date.parse('2026-11-30T11:00:00Z'), '2026-12-01', 1_000n), line(Date.parse('2026-11-15T10:59:00Z'), '2026-11-15', 10n), line(Date.parse('2026-11-15T11:00:00Z'), '2026-11-16', 5n)]
    const c = compareSpending({ lines, side: [], now, zone: z, coverage: cov, fmt })
    expect(c.current.amount).toBe(1_000n) // only the 1 Dec line
    expect(c.earlier?.amount).toBe(10n) // 1-15 Nov: the 15 Nov 23:59 line, not the 16 Nov 00:00 one, not 30 Nov
  })
  it('west of UTC (Los Angeles, UTC-8): 23:59 on 30 Nov PST is November, 00:00 on 1 Dec PST is December', () => {
    const now = Date.parse('2026-12-15T20:00:00Z') // 15 Dec 12:00 PST
    const z = 'America/Los_Angeles', cov = { start: Date.parse('2026-10-01T00:00:00Z'), gaps: [] }
    const lines = [line(Date.parse('2026-12-01T07:59:00Z'), '2026-11-30', 100n), line(Date.parse('2026-12-01T08:00:00Z'), '2026-12-01', 1_000n), line(Date.parse('2026-11-16T07:59:00Z'), '2026-11-15', 10n), line(Date.parse('2026-11-16T08:00:00Z'), '2026-11-16', 5n)]
    const c = compareSpending({ lines, side: [], now, zone: z, coverage: cov, fmt })
    expect([c.current.amount, c.earlier?.amount]).toEqual([1_000n, 10n])
  })
})

describe('2. the sentence equals an independent computation from the same rows', () => {
  const now = ist('2026-11-20 12:00'), z = 'Asia/Kolkata', full = { start: ist('2026-09-01 09:00'), gaps: [] }
  it('₹3,500.00 more, mostly the landlord (₹10,000.00 against ₹5,000.00): 5,000 of the 3,500 rise is more than half', () => {
    const lines = [line(ist('2026-11-02 10:00'), '2026-11-02', 1_000_000n, 'Landlord'), line(ist('2026-11-05 10:00'), '2026-11-05', 200_000n, 'Grocer'), line(ist('2026-10-02 10:00'), '2026-10-02', 500_000n, 'Landlord'), line(ist('2026-10-05 10:00'), '2026-10-05', 350_000n, 'Grocer')]
    const c = compareSpending({ lines, side: [], now, zone: z, coverage: full, fmt })
    expect([c.current.amount, c.earlier?.amount, c.difference, c.direction]).toEqual([1_200_000n, 850_000n, 350_000n, 'more'])
    expect(c.sentence).toBe('X350000 more than by this day last month, mostly Landlord: X1000000 this month against X500000.')
  })
  it('two causes of equal size: neither moves more than half the difference, so the sentence names no cause; the tie is still resolved to the first name in order', () => {
    const lines = [line(ist('2026-11-02 10:00'), '2026-11-02', 300n, 'A'), line(ist('2026-11-02 11:00'), '2026-11-02', 300n, 'B'), line(ist('2026-10-02 10:00'), '2026-10-02', 100n, 'A'), line(ist('2026-10-02 11:00'), '2026-10-02', 100n, 'B')]
    const c = compareSpending({ lines, side: [], now, zone: z, coverage: full, fmt })
    expect(c.sentence).toBe('X400 more than by this day last month.')
    expect([c.difference, c.cause]).toMatchObject([400n, { key: 'A', current: 300n, previous: 100n }]) // each moved 200 of the 400: not more than half
  })
  it('an incomplete earlier record gives no second bar and no zero: the record began on 10 Oct, so 1-20 Oct is not compared', () => {
    const c = compareSpending({ lines: [line(ist('2026-11-02 10:00'), '2026-11-02', 300n)], side: [], now, zone: z, coverage: { start: ist('2026-10-10 09:00'), gaps: [] }, fmt })
    expect([c.earlier, c.difference, c.direction]).toEqual([null, null, null])
    expect(c.sentence).toMatch(/not fully on record/)
  })
  it('a record that began at 09:00 on 1 Oct covers the whole of 1 Oct: the earlier period is full', () => {
    const c = compareSpending({ lines: [], side: [], now, zone: z, coverage: { start: ist('2026-10-01 09:00'), gaps: [] }, fmt })
    expect(c.earlier?.amount).toBe(0n)
  })
})

describe('4. the forecast: the held-out check against last month carried forward, recomputed by hand', () => {
  // everyday spending by month: 100, 300, 200, 400, 1000, 0, 600
  //   month 4 (400):  median of 100,300,200 = 200; baseline 200          errors 200 / 200
  //   month 5 (1000): median of 100,300,200,400 = 250; baseline 400      errors 750 / 600
  //   month 6 (0):    median of 100,300,200,400,1000 = 300; baseline 1000 errors 300 / 1000
  //   month 7 (600):  median of 100,300,200,400,1000,0 = 250; baseline 0  errors 350 / 600
  //   mean: method 1600 / 4 = 400; baseline 2400 / 4 = 600: the method was closer
  const hist: MonthTotal[] = [100, 300, 200, 400, 1000, 0, 600].map((v, i) => ({ month: `2026-0${i + 1}`, scheduled: 0n, variable: BigInt(v) }))
  it('rows, both mean errors and the verdict', () => {
    const h = heldOutCheck(hist)!
    expect(h.rows.map((r) => [r.method, r.baseline, r.actual])).toEqual([[200n, 200n, 400n], [250n, 400n, 1000n], [300n, 1000n, 0n], [250n, 0n, 600n]])
    expect([h.methodError, h.baselineError, h.better]).toEqual([400n, 600n, 'method'])
  })
  it('with two full months only, the commitments alone: the range is the scheduled total, and nothing is estimated', () => {
    const f = forecastSpending({ now: ist('2026-11-20 12:00'), zone: 'Asia/Kolkata', history: hist.slice(0, 2), scheduled: [{ kind: 'bill', label: 'Rent', at: ist('2026-12-02 10:00'), day: '2026-12-02', amount: 25_000n, note: null }], outside: [], nextMonth: '2026-12', fmt })
    expect([f.basis, f.variable, f.total.low, f.total.high]).toEqual(['commitments-only', null, 25_000n, 25_000n])
  })
})

describe('3. the example history against the opening position, for openings beyond the example (property)', () => {
  // Each history kind's effect on the five accounts, from its meaning (not from historyPostings): what a household would see.
  const effect = (r: Omit<HistoryRow, 'id'>): Record<string, bigint> => {
    const a = r.amount
    switch (r.kind) {
      case 'income': return { bank: a }
      case 'card-purchase': return { card: a } // owed on the card rises
      case 'card-repayment': return { bank: -a, card: -a }
      case 'payment': case 'foreign-purchase': case 'fee': return { [r.account]: r.account === 'card' ? a : -a }
      case 'refund': return { [r.account]: r.account === 'card' ? -a : a }
      case 'own-transfer': return { [r.account]: -a, [r.toAccount!]: a }
      case 'loan-instalment': return { bank: -a, [r.account]: -(r.principal ?? 0n) }
    }
  }
  it('whenever a history is accepted, walking it forward from its implied start closes on every opening account and never goes below zero', () => {
    const big = fc.integer({ min: 0, max: 100_000_000_000 })
    fc.assert(fc.property(big, big, big, big, big, (bank, fd, card, personalLoan, homeLoan) => {
      const opening: OpeningBalances = { bank, fd, card, personalLoan, homeLoan }
      const k = makeKit({ start: ist('2026-11-20 12:00') })
      const rows = exampleRows(k.db, k.userId, opening, DEFAULT_PROFILE, ist('2026-11-20 12:00'))
      const rec = reconcileHistory(rows.map((r) => ({ ...r, id: '' })), opening)
      if (!rec.ok) return true
      const run: Record<string, bigint> = { ...rec.starts }
      const open: Record<string, bigint> = { bank: BigInt(bank), fd: BigInt(fd), card: BigInt(card), 'loan:personal': BigInt(personalLoan), 'loan:home': BigInt(homeLoan) }
      for (const r of [...rows].sort((a, b) => a.at - b.at)) {
        for (const [code, d] of Object.entries(effect(r))) { run[code] = (run[code] ?? 0n) + d; if (run[code]! < 0n) return false }
      }
      return Object.keys(open).every((c) => run[c] === open[c]) && Object.values(rec.starts).every((v) => v >= 0n)
    }), { numRuns: 80, seed: 20261128 })
  })
  it('the example figures are accepted; with no card owed, the card purchases would have taken the card below zero, so nothing would be stored', () => {
    const k = makeKit({ start: ist('2026-11-20 12:00') })
    const rec = (opening: OpeningBalances) => reconcileHistory(exampleRows(k.db, k.userId, opening, DEFAULT_PROFILE, ist('2026-11-20 12:00')).map((r) => ({ ...r, id: '' })), opening)
    expect(rec(DEFAULT_OPENING).ok).toBe(true)
    const zero = rec({ ...DEFAULT_OPENING, card: 0, personalLoan: 0, homeLoan: 0 })
    expect([zero.ok, zero.reasons]).toEqual([false, ['card would have gone below zero']])
  })
})

describe('1. FINDING R15-FA-10: a payment the rail settled and then reversed before the engine looked is booked as spent on the reversal day', () => {
  // Paper rail, payee reverse@paper: settles ~2 s after it is sent, is reversed 60 s later. Sent at 23:59:56 IST on 31 Oct, it
  // settles at 23:59:58 on 31 Oct and is reversed at 00:00:58 on 1 Nov. The definition (docs/SPENDING.md) dates an expense
  // when it took effect and a reversal "a negative line on the day it arrives": +₹1,000 on 31 Oct and -₹1,000 on 1 Nov.
  // settlePayment books the settlement at vp.updatedAt (execute.ts:501), which the rail overwrote with the reversal time
  // (venues.ts:695), so both lines land on 1 Nov and October never shows the payment.
  it('the settlement is dated 31 Oct and the reversal 1 Nov (FAILS today: both on 1 Nov)', async () => {
    const k = makeKit({ start: ist('2026-10-31 23:59') + 56_000 })
    const a = createAction(k.ctx, { userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: 'rev-1', params: { payeeHandle: 'reverse@paper', payeeName: 'Reverse test', amount: '100000', purpose: 'spend' } as never })
    post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'payment-sent', ref: 'pay:rev-1:out', memo: 'sent', lines: [{ account: 'clear:pay', amount: 100_000n }, { account: 'bank', amount: -100_000n }] })
    k.db.run(`UPDATE actions SET state = 'working' WHERE id = ?`, a.id)
    k.venues.rail.submit({ clientRef: 'rev-1', userId: k.userId, payeeHandle: 'reverse@paper', amount: 100_000n })
    k.clock.advance(2_000); await k.venues.rail.tick() // settled at 23:59:58, 31 Oct
    k.clock.advance(60_000); await k.venues.rail.tick() // reversed at 00:00:58, 1 Nov; the engine had not looked in between
    await stepAction(k.ctx, a.id)
    reconcileUser(k.ctx, k.userId)
    const lines = readSpending(k.db, k.userId, 'Asia/Kolkata').lines.map((l) => [l.day, l.amount])
    expect(lines).toEqual([['2026-10-31', 100_000n], ['2026-11-01', -100_000n]])
  })
})

describe('5. FINDING R15-FA-11: the conversion spread is left out of the total and the owner is not told', () => {
  // A conversion of ₹8,391.75 into USD 100.00 at the desk's 83.917500 against a mid of 83.5 (50 bps) costs ₹41.75 of spread
  // and a ₹50.00 fee. The fee is counted (exp:fees). The spread is not booked as an expense (fx.ts:389), so it is not counted,
  // which docs/SPENDING.md lists as exclusion 4; but nothing the owner reads says so, while a payment abroad's spread IS in
  // its counted home amount (xb_payments.debit_text), so the two are treated differently without a word.
  it('where the total is shown, the text says the spread inside a conversion\'s rate is not counted (FAILS today)', () => {
    const k = makeKit({ start: ist('2026-11-20 10:00') })
    ensureCurrencyAccounts(k.db, k.userId, 'USD')
    post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'fx-conversion', ref: 'fx:q1', memo: 'Changed rupees into US dollars (paper)', meta: { paper: true, rate: '83.917500', spreadBps: 50, fee: '5000', reference: { mid: '167/2' } },
      lines: [{ account: 'bank', amount: -(839_175n + 5_000n) }, { account: 'fx:INR', amount: 839_175n }, { account: 'exp:fees', amount: 5_000n }, { account: 'fx:USD', amount: -10_000n }, { account: 'bank:USD', amount: 10_000n }] })
    const v = spendingView(k.db, k.userId, k.clock.now())
    expect(BigInt(v.reconciled.total)).toBe(5_000n) // the fee only, as the definition says
    expect(v.text).toMatch(/spread/i)
  })
})
