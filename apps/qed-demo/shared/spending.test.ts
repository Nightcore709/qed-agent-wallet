/** The comparison and forecast arithmetic of shared/spending.ts, on lines made by hand (the ledger reader is tested in server/spending.test.ts). */
import { describe, expect, it } from 'vitest'
import { assess, compareSpending, comparisonSpans, completeMonths, type Coverage, forecastSpending, heldOutCheck, largestCause, median, monthTotals, rangeWords, type SpendLine, variableEstimate } from './spending.ts'
import { dayStartIn } from './period.ts'

const Z = 'Asia/Kolkata'
const at = (day: string, hm = '12:00'): number => dayStartIn(day, Z) + (Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3))) * 60_000
const fmt = (v: bigint): string => `R${v < 0n ? '-' : ''}${(v < 0n ? -v : v) / 100n}.${String((v < 0n ? -v : v) % 100n).padStart(2, '0')}`
let seq = 0
const line = (day: string, paise: bigint, key = 'Shop', over: Partial<SpendLine> = {}): SpendLine => ({ id: `e${++seq}:exp:spend`, entryId: `e${seq}`, seq, at: at(day), day, kind: 'spend', what: key, payee: key, handle: null, billed: false, category: 'Spending', key, amount: paise, refund: paise < 0n, original: null, source: 'ledger', ...over })
const since = (day: string): Coverage => ({ start: at(day, '09:00'), gaps: [] })
const compare = (now: string, lines: SpendLine[], coverage: Coverage) => compareSpending({ lines, side: [], now: at(now), zone: Z, coverage, fmt })

describe('the periods', () => {
  it('the 31st is compared with the whole of a 30-day month, and says so', () => {
    const s = comparisonSpans(at('2026-12-31'), Z)
    expect(s.current).toMatchObject({ first: '2026-12-01', last: '2026-12-31' })
    expect(s.earlier).toMatchObject({ first: '2026-11-01', last: '2026-11-30' })
    expect(s.capped).toBe(true)
    const c = compare('2026-12-31', [line('2026-11-30', 100n), line('2026-12-31', 300n)], since('2026-01-01'))
    expect(c.sentence).toMatch(/in the same days of November \(1–30 November\)/)
    expect(c.earlier!.label).toBe('The same days last month, 1–30 November')
  })

  it('the 29th to 31st of March compare with the end of a 28-day February', () => {
    expect(comparisonSpans(at('2026-03-31'), Z).earlier.last).toBe('2026-02-28')
    expect(comparisonSpans(at('2028-03-31'), Z).earlier.last).toBe('2028-02-29')
    expect(comparisonSpans(at('2026-03-30'), Z).capped).toBe(true)
    expect(comparisonSpans(at('2026-03-28'), Z).capped).toBe(false)
  })

  it('on the first day of a month it is one day against one day, and January looks back to December', () => {
    const s = comparisonSpans(at('2027-01-01', '08:00'), Z)
    expect(s.current).toMatchObject({ first: '2027-01-01', last: '2027-01-01' })
    expect(s.earlier).toMatchObject({ first: '2026-12-01', last: '2026-12-01' })
    expect(s.earlier.to - s.earlier.from).toBe(86_400_000)
    const c = compare('2027-01-01', [line('2026-12-01', 500n), line('2026-12-02', 9_999n), line('2027-01-01', 800n)], since('2026-01-01'))
    expect(c.current.amount).toBe(800n)
    expect(c.earlier!.amount).toBe(500n) // the 2nd is not in "the same day"
    expect(c.sentence).toMatch(/^R3\.00 more than by this day last month/)
  })

  it('days are the household\'s, not the server\'s: just after midnight in Tokyo is already the next day', () => {
    const now = Date.parse('2026-11-30T15:30:00Z') // 00:30 on 1 December in Tokyo, still 30 November in London
    expect(comparisonSpans(now, 'Asia/Tokyo').current.first).toBe('2026-12-01')
    expect(comparisonSpans(now, 'Europe/London').current.first).toBe('2026-11-01')
  })
})

describe('what is on record', () => {
  it('a household opened mid-month: one bar from its opening day, no second bar and no zero for last month', () => {
    const c = compare('2026-11-20', [line('2026-11-16', 700n)], since('2026-11-14'))
    expect(c.current).toMatchObject({ amount: 700n, since: '2026-11-14' })
    expect(c.earlier).toBeNull()
    expect(c.direction).toBeNull()
    expect(c.missing).toMatch(/not on record, so there is nothing to compare/)
    expect(c.sentence).toMatch(/^R7\.00 spent from 14 November 2026, when your record begins\. The same days last month \(1–20 October\) are not on record/)
  })

  it('opened mid-way through the earlier period: still no second bar', () => {
    const c = compare('2026-11-20', [line('2026-10-18', 400n), line('2026-11-02', 100n)], since('2026-10-15'))
    expect(c.earlier).toBeNull()
    expect(c.current.amount).toBe(100n)
    expect(c.missing).toMatch(/not fully on record/)
  })

  it('opened the first day of the earlier month, any hour, counts as covering it', () => {
    expect(assess({ first: '2026-10-01', last: '2026-10-20', from: at('2026-10-01', '00:00'), to: at('2026-10-21', '00:00'), month: '2026-10' }, since('2026-10-01'), Z).state).toBe('full')
  })

  it('a gap in the earlier period: no second bar, and the gap is named', () => {
    const cov: Coverage = { start: at('2026-01-01'), gaps: [{ from: at('2026-10-05'), to: at('2026-10-09') }] }
    const c = compare('2026-11-20', [line('2026-10-03', 100n), line('2026-11-03', 100n)], cov)
    expect(c.earlier).toBeNull()
    expect(c.current.amount).toBe(100n)
    expect(c.missing).toMatch(/gap from 5 October 2026 to 9 October 2026/)
  })

  it('a real zero is shown as zero only where the record covers the period; with no record there is no figure', () => {
    const covered = compare('2026-11-20', [], since('2026-01-01'))
    expect(covered.current.amount).toBe(0n)
    expect(covered.earlier!.amount).toBe(0n)
    expect(covered.direction).toBe('same')
    const none = compare('2026-11-20', [], { start: null, gaps: [] })
    expect(none.current.amount).toBeNull()
    expect(none.earlier).toBeNull()
    expect(none.sentence).toMatch(/Nothing has been recorded/)
    const later = compare('2026-11-20', [], { start: at('2026-12-05'), gaps: [] })
    expect(later.current.amount).toBeNull()
  })

  it('the earlier period never borrows lines from outside its days', () => {
    const c = compare('2026-11-10', [line('2026-10-10', 100n), line('2026-10-11', 5_000n), line('2026-09-30', 7_000n)], since('2026-01-01'))
    expect(c.earlier!.amount).toBe(100n)
  })
})

describe('the sentence', () => {
  it('names the amount, the direction and the largest cause, from the same rows', () => {
    const lines = [line('2026-10-15', 2_000n, 'Groceries'), line('2026-11-02', 15_000n, 'Rent'), line('2026-11-03', 2_050n, 'Groceries'), line('2026-10-25', 15_000n, 'Rent')]
    const c = compare('2026-11-20', lines, since('2026-01-01'))
    // rent was paid on 25 Oct, after the 20th: so by the 20th last month only groceries were out
    expect(c.direction).toBe('more')
    expect(c.difference).toBe(15_050n)
    expect(c.cause).toEqual({ key: 'Rent', current: 15_000n, previous: 0n, currentCount: 1, previousCount: 0 })
    expect(c.sentence).toBe('R150.50 more than by this day last month, mostly Rent: R150.00 this month, none by this day last month.')
  })

  it('less, the same, and a cause that is only part of the change', () => {
    const lines = [line('2026-10-05', 9_000n, 'Phone'), line('2026-10-06', 1_000n, 'Tea'), line('2026-11-05', 2_000n, 'Tea'), line('2026-11-06', 100n, 'Phone')]
    const c = compare('2026-11-20', lines, since('2026-01-01'))
    expect(c.direction).toBe('less')
    expect(c.sentence).toBe('R79.00 less than by this day last month, mostly Phone: R1.00 this month against R90.00.')
    const same = compare('2026-11-20', [line('2026-10-05', 500n), line('2026-11-05', 500n)], since('2026-01-01'))
    expect(same.sentence).toBe('R5.00 so far this month, the same as by this day last month.')
    const part = largestCause([line('2026-11-01', 1_000n, 'A'), line('2026-11-02', 900n, 'B'), line('2026-11-03', 800n, 'C')], [], 'more')
    expect(part).toEqual({ key: 'A', current: 1_000n, previous: 0n, currentCount: 1, previousCount: 0 })
  })

  it('a refund reduces the person it came from and may be the cause of a fall', () => {
    const lines = [line('2026-10-05', 5_000n, 'Shop'), line('2026-11-05', 5_000n, 'Shop'), line('2026-11-07', -5_000n, 'Shop', { refund: true })]
    const c = compare('2026-11-20', lines, since('2026-01-01'))
    expect(c.current.amount).toBe(0n)
    expect(c.direction).toBe('less')
    expect(c.cause!.key).toBe('Shop')
    expect(c.currentLines.map((l) => l.refund)).toEqual([true, false]) // newest first, the refund its own line
  })

  it('counts what is listed apart and says so, so nothing disappears', () => {
    const c = compareSpending({ lines: [line('2026-11-05', 100n), line('2026-10-05', 100n)], side: [{ id: 's', entryId: 's', at: at('2026-11-06'), day: '2026-11-06', kind: 'loan-instalment', what: 'EMI', amount: 800n, why: 'no split', source: 'ledger' }], now: at('2026-11-20'), zone: Z, coverage: since('2026-01-01'), fmt })
    expect(c.currentSide).toHaveLength(1)
    expect(c.text).toMatch(/One item is listed apart from the total/)
  })
})

describe('the sentence in each shape the comparison can take', () => {
  const run = (now: string, lines: SpendLine[]) => compare(now, lines, since('2026-01-01'))
  it('less, because nothing has gone to a payee yet: a fact about the rows, with last month\'s figure', () => {
    const c = run('2026-11-20', [line('2026-10-05', 9_000n, 'Course provider'), line('2026-10-06', 1_000n, 'Tea'), line('2026-11-05', 1_000n, 'Tea')])
    expect(c.sentence).toBe('R90.00 less than by this day last month, mostly because nothing has gone to Course provider yet (R90.00 by this day last month).')
  })
  it('more, a rise in a payee that was paid last month too: this month against last month', () => {
    const c = run('2026-11-20', [line('2026-10-05', 2_300n, 'Groceries'), line('2026-11-05', 4_100n, 'Groceries')])
    expect(c.sentence).toBe('R18.00 more than by this day last month, mostly Groceries: R41.00 this month against R23.00.')
  })
  it('more, a payee with nothing in the same days last month', () => {
    const c = run('2026-11-20', [line('2026-10-05', 500n, 'Tea'), line('2026-11-05', 500n, 'Tea'), line('2026-11-06', 7_000n, 'Gym')])
    expect(c.sentence).toBe('R70.00 more than by this day last month, mostly Gym: R70.00 this month, none by this day last month.')
  })
  it('a net of zero after a refund is not "nothing has gone to": it says the figures', () => {
    const c = run('2026-11-20', [line('2026-10-05', 5_000n, 'Shop'), line('2026-11-05', 5_000n, 'Shop'), line('2026-11-07', -5_000n, 'Shop', { refund: true })])
    expect(c.sentence).toBe('R50.00 less than by this day last month, mostly Shop: R0.00 this month against R50.00.')
  })
  it('nothing stands out: no cause clause at all', () => {
    const c = run('2026-11-20', [line('2026-10-02', 100n, 'A'), line('2026-10-02', 100n, 'B'), line('2026-11-02', 300n, 'A'), line('2026-11-02', 300n, 'B')])
    expect(c.sentence).toBe('R4.00 more than by this day last month.')
  })
  it('a capped month names the days compared', () => {
    const c = run('2026-12-31', [line('2026-11-10', 100n, 'Tea'), line('2026-12-10', 100n, 'Tea'), line('2026-12-11', 900n, 'Gym')])
    expect(c.sentence).toBe('R9.00 more than in the same days of November (1–30 November), mostly Gym: R9.00 this month, none in 1–30 November.')
  })
  it('last month has no data: there is nothing to compare with, and no zero is said', () => {
    const c = compare('2026-11-20', [line('2026-11-05', 700n, 'Tea')], since('2026-11-14'))
    expect(c.sentence).toBe('R7.00 spent from 14 November 2026, when your record begins. The same days last month (1–20 October) are not on record, so there is nothing to compare.')
  })
  it('never names a cause it cannot know', () => {
    const c = run('2026-11-20', [line('2026-10-05', 9_000n, 'Gym'), line('2026-11-05', 100n, 'Tea')])
    expect(c.sentence).not.toMatch(/cancel|because you|stopped|ended/i)
  })
})

describe('the forecast arithmetic', () => {
  it('counts only months the record covers whole', () => {
    expect(completeMonths(at('2026-11-20'), Z, since('2026-08-01'))).toEqual(['2026-10', '2026-09', '2026-08'])
    expect(completeMonths(at('2026-11-20'), Z, since('2026-08-02'))).toEqual(['2026-10', '2026-09'])
    expect(completeMonths(at('2026-11-20'), Z, { start: at('2026-01-01'), gaps: [{ from: at('2026-09-10'), to: at('2026-09-12') }] })).toEqual(['2026-10'])
    expect(completeMonths(at('2026-11-20'), Z, { start: null, gaps: [] })).toEqual([])
  })

  it('median, range and the estimate need three months', () => {
    expect(median([5n, 1n, 9n, 3n])).toBe(4n)
    expect(variableEstimate([100n, 200n])).toBeNull()
    expect(variableEstimate([100n, 900n, 300n])).toEqual({ low: 100n, mid: 300n, high: 900n, months: 3 })
    expect(variableEstimate([1n, 2n, 3n, 4n, 5n, 6n, 100n])!.months).toBe(6)
  })

  it('the held-out check predicts each month from the months before it only', () => {
    const h = [10n, 20n, 30n, 100n, 20n].map((v, i) => ({ month: `2026-0${i + 1}`, scheduled: 0n, variable: v }))
    const c = heldOutCheck(h)!
    // month 4 (100): method = median(10,20,30)=20, baseline = 30; month 5 (20): method = median(10,20,30,100)=25, baseline = 100
    expect(c.rows).toEqual([{ month: '2026-04', actual: 100n, method: 20n, baseline: 30n }, { month: '2026-05', actual: 20n, method: 25n, baseline: 100n }])
    expect(c.methodError).toBe((80n + 5n) / 2n)
    expect(c.baselineError).toBe((70n + 80n) / 2n)
    expect(c.better).toBe('method')
    expect(heldOutCheck(h.slice(0, 3))).toBeNull()
  })

  it('splits history into scheduled and everyday spending', () => {
    const t = monthTotals([line('2026-10-02', 1_000n, 'Rent', { billed: true }), line('2026-10-09', 300n), line('2026-09-09', 50n)], ['2026-09', '2026-10'], (l) => l.billed)
    expect(t).toEqual([{ month: '2026-09', scheduled: 0n, variable: 50n }, { month: '2026-10', scheduled: 1_000n, variable: 300n }])
  })

  it('with thin history it uses commitments alone and does not invent a range', () => {
    const f = forecastSpending({ now: at('2026-11-20'), zone: Z, history: [{ month: '2026-10', scheduled: 100n, variable: 40n }], scheduled: [{ kind: 'bill', label: 'Rent', at: at('2026-12-05'), day: '2026-12-05', amount: 1_000n, note: null }], outside: [{ label: 'Loan principal', amount: 700n }], nextMonth: '2026-12', fmt })
    expect(f.basis).toBe('commitments-only')
    expect(f.variable).toBeNull()
    expect(f.total).toEqual({ low: 1_000n, high: 1_000n })
    expect(f.text).toMatch(/only 1 full month is on record and it takes 3/)
    expect(f.text).toMatch(/Loan principal of R7\.00 falls due too: it is money you owe back, not spending/)
    expect(f.changed).toMatch(/R9\.00 more than October 2026 \(R1\.00\)/)
  })
})

describe('words', () => {
  it('writes a run of days', () => {
    expect(rangeWords('2026-11-01', '2026-11-20')).toBe('1–20 November')
    expect(rangeWords('2026-11-05', '2026-11-05')).toBe('5 November')
    expect(rangeWords('2026-11-30', '2026-12-03')).toBe('30 Nov to 3 Dec')
  })
})
