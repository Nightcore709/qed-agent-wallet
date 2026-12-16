/**
 * Spending: one definition, and what is read from it (R15, lane SPENDING). Pure functions, no database: the server
 * (server/spending.ts) turns ledger entries into `SpendLine`s once, and everything below reads those same lines, so the
 * total, both bars, the sentence, the list of transactions behind them, the forecast and its history cannot disagree.
 * The definition and the mapping of every ledger entry kind to it are in docs/SPENDING.md.
 *
 * Money is a bigint count of the household's home currency's minor unit; nothing here rounds. A line's amount is
 * negative when it is a refund or a reversal (it reduces spending on the day it arrives and is its own line).
 */
import { dayStartIn, dayWords, nextDay } from './period.ts'
import { zonedParts } from './zone.ts'

/** One expense posting of one ledger entry, in the household's home currency. Counted once: (entry, account) is unique. */
export interface SpendLine {
  id: string
  entryId: string
  seq: number
  /** The instant the expense took effect (the entry's effective time), and its day in the household's zone. */
  at: number
  day: string
  kind: string
  what: string
  /** Who was paid (or refunded), when the entry says; else null. */
  payee: string | null
  handle: string | null
  /** Paid from a bill on record. */
  billed: boolean
  /** The account's own words: Spending, Fees and charges, Interest paid, Stamp duty. */
  category: string
  /** What the line is grouped by when the sentence names the largest cause: the payee, else the category. */
  key: string
  amount: bigint
  refund: boolean
  /** A foreign-currency expense: the amount in its own currency, beside the home amount at the rate recorded for it. */
  original: { currency: string; minor: bigint; rate?: string | null; rateDate?: string | null } | null
  /** Where the line came from: QED's own ledger, or history kept apart from it (practice 'example' history, or an 'import'). */
  source: 'ledger' | 'example' | 'import'
}

/** A thing the record holds that is NOT in the total, with the reason, so nothing disappears silently. */
export interface SideLine { id: string; entryId: string; at: number; day: string; kind: string; what: string; amount: bigint; why: string; source: 'ledger' | 'example' | 'import' }

/** Where the household's record starts and any stretch known to be missing from it. */
export interface Coverage { start: number | null; gaps: { from: number; to: number }[] }

const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const p2 = (n: number): string => String(n).padStart(2, '0')
const dim = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate()
const parts = (date: string): [number, number, number] => date.split('-').map(Number) as [number, number, number]
/** "28 November", or "1–28 November" for a run in one month, "30 Nov to 3 Dec" across two. */
export function rangeWords(first: string, last: string): string {
  const [y1, m1, d1] = parts(first), [y2, m2, d2] = parts(last)
  if (first === last) return `${d1} ${MONTH[m1 - 1]}`
  if (y1 === y2 && m1 === m2) return `${d1}–${d2} ${MONTH[m1 - 1]}`
  return `${d1} ${MONTH[m1 - 1]!.slice(0, 3)} to ${d2} ${MONTH[m2 - 1]!.slice(0, 3)}`
}
const dayShort = (date: string): string => { const [, m, d] = parts(date); return `${d} ${MONTH[m - 1]}` }
export const monthName = (ym: string): string => { const [y, m] = ym.split('-').map(Number); return `${MONTH[m! - 1]} ${y}` }
const monthOf = (day: string): string => day.slice(0, 7)

export interface Span { first: string; last: string; from: number; to: number; month: string }
/** The two periods compared: this month so far, and the same days of last month (capped at that month's length). */
export function comparisonSpans(now: number, zone: string): { current: Span; earlier: Span; capped: boolean; dayNumber: number } {
  const t = zonedParts(now, zone)
  const cFirst = `${t.y}-${p2(t.m)}-01`
  const pm = t.m === 1 ? { y: t.y - 1, m: 12 } : { y: t.y, m: t.m - 1 }
  const len = dim(pm.y, pm.m)
  const day = Math.min(t.d, len)
  const pFirst = `${pm.y}-${p2(pm.m)}-01`, pLast = `${pm.y}-${p2(pm.m)}-${p2(day)}`
  return {
    current: { first: cFirst, last: t.date, from: dayStartIn(cFirst, zone), to: dayStartIn(nextDay(t.date), zone), month: `${t.y}-${p2(t.m)}` },
    earlier: { first: pFirst, last: pLast, from: dayStartIn(pFirst, zone), to: dayStartIn(nextDay(pLast), zone), month: `${pm.y}-${p2(pm.m)}` },
    capped: t.d > len, dayNumber: t.d,
  }
}

export interface Assessment { state: 'full' | 'partial' | 'none'; since: string | null; note: string | null }
/** Whether the record covers a period: all of it, part of it (it begins inside, or has a gap), or none. */
export function assess(span: Span, cov: Coverage, zone: string): Assessment {
  const dayOf = (ms: number): string => zonedParts(ms, zone).date
  if (cov.start === null) return { state: 'none', since: null, note: 'Nothing has been recorded yet.' }
  // the record covers the whole day it begins on: a household opened at 09:00 on the 1st has spent nothing before 09:00
  const startDay = dayOf(cov.start), startFloor = dayStartIn(startDay, zone)
  if (startFloor >= span.to) return { state: 'none', since: null, note: `The record begins on ${dayWords(startDay)}, after these days.` }
  const gap = cov.gaps.find((g) => g.from < span.to && g.to > span.from)
  if (gap) return { state: 'partial', since: null, note: `The record has a gap from ${dayWords(dayOf(gap.from))} to ${dayWords(dayOf(Math.max(gap.from, gap.to - 1)))}.` }
  if (startFloor > span.from) return { state: 'partial', since: startDay, note: `The record begins on ${dayWords(startDay)}.` }
  return { state: 'full', since: null, note: null }
}

const within = (at: number, s: { from: number; to: number }): boolean => at >= s.from && at < s.to
export const sum = (xs: Iterable<{ amount: bigint }>): bigint => { let s = 0n; for (const x of xs) s += x.amount; return s }

export interface Bar { first: string; last: string; label: string; amount: bigint | null; count: number; since: string | null; note: string | null }
/** `currentCount` and `previousCount`: how many lines the group has in each period (none means nothing was paid to it, which is not the same as a net of zero). */
export interface Cause { key: string; current: bigint; previous: bigint; currentCount: number; previousCount: number }
export interface Comparison {
  current: Bar
  /** Null when the earlier period is not fully on record: there is then no second bar, and `missing` says why. */
  earlier: Bar | null
  missing: string | null
  capped: boolean
  direction: 'more' | 'less' | 'same' | null
  difference: bigint | null
  cause: Cause | null
  sentence: string
  text: string
  currentLines: SpendLine[]
  earlierLines: SpendLine[]
  currentSide: SideLine[]
  earlierSide: SideLine[]
}

/** The largest cause of the difference: the group (payee, else category) whose change is largest in the direction of the total's. */
export function largestCause(cur: SpendLine[], prev: SpendLine[], direction: 'more' | 'less'): Cause | null {
  const by = new Map<string, { c: bigint; p: bigint; cn: number; pn: number }>()
  const slot = (k: string) => by.get(k) ?? by.set(k, { c: 0n, p: 0n, cn: 0, pn: 0 }).get(k)!
  for (const l of cur) { const g = slot(l.key); g.c += l.amount; g.cn++ }
  for (const l of prev) { const g = slot(l.key); g.p += l.amount; g.pn++ }
  let best: Cause | null = null, bestMove = 0n
  for (const [key, g] of [...by].sort((a, b) => a[0].localeCompare(b[0]))) {
    const move = direction === 'more' ? g.c - g.p : g.p - g.c
    if (move > bestMove) { best = { key, current: g.c, previous: g.p, currentCount: g.cn, previousCount: g.pn }; bestMove = move }
  }
  return best
}

/**
 * The clause after "X more/less than ..." that names the biggest change, or nothing when no one change is more than half of
 * the difference. It states only what the rows hold: a sum this month against the sum then, "nothing has gone to X yet" when
 * the group has no line this month, "none ..." when it had none then. It never says why (no "because you cancelled").
 */
export function causeClause(c: Cause | null, direction: 'more' | 'less', size: bigint, then: string, fmt: (minor: bigint) => string): string {
  if (!c) return ''
  const move = direction === 'more' ? c.current - c.previous : c.previous - c.current
  if (move * 2n <= size) return ''
  if (direction === 'less' && c.currentCount === 0) return `, mostly because nothing has gone to ${c.key} yet (${fmt(c.previous)} ${then})`
  if (c.previousCount === 0) return `, mostly ${c.key}: ${fmt(c.current)} this month, none ${then}`
  return `, mostly ${c.key}: ${fmt(c.current)} this month against ${fmt(c.previous)}`
}

export function compareSpending(input: { lines: SpendLine[]; side: SideLine[]; now: number; zone: string; coverage: Coverage; fmt: (minor: bigint) => string }): Comparison {
  const { now, zone, coverage, fmt } = input
  const { current, earlier, capped } = comparisonSpans(now, zone)
  const ca = assess(current, coverage, zone), ea = assess(earlier, coverage, zone)
  const currentLines = input.lines.filter((l) => within(l.at, current)).sort(newestFirst)
  const earlierLines = input.lines.filter((l) => within(l.at, earlier)).sort(newestFirst)
  const currentSide = input.side.filter((l) => within(l.at, current)).sort((a, b) => b.at - a.at)
  const earlierSide = input.side.filter((l) => within(l.at, earlier)).sort((a, b) => b.at - a.at)

  const curWords = rangeWords(current.first, current.last), earWords = rangeWords(earlier.first, earlier.last)
  const curBar: Bar = { first: current.first, last: current.last, label: `This month so far, ${curWords}`, amount: ca.state === 'none' ? null : sum(currentLines), count: currentLines.length, since: ca.since, note: ca.note }
  const earBar: Bar = { first: earlier.first, last: earlier.last, label: `The same days last month, ${earWords}`, amount: ea.state === 'full' ? sum(earlierLines) : null, count: earlierLines.length, since: ea.since, note: ea.note }

  const out: Comparison = { current: curBar, earlier: ea.state === 'full' && ca.state !== 'none' ? earBar : null, missing: null, capped, direction: null, difference: null, cause: null, sentence: '', text: '', currentLines, earlierLines, currentSide, earlierSide }
  const sideNote = currentSide.length ? ` ${currentSide.length === 1 ? 'One item is' : `${currentSide.length} items are`} listed apart from the total, with the reason.` : ''
  const counted = curBar.since ? ` Counted from ${dayWords(curBar.since)}, when your record begins.` : ''
  const headline = curBar.amount === null ? 'Nothing has been recorded yet, so there is no spending figure.' : curBar.since ? `${fmt(curBar.amount)} spent from ${dayWords(curBar.since)}, when your record begins.` : `${fmt(curBar.amount)} spent so far this month (${curWords}).`

  if (ca.state === 'none') {
    out.missing = ca.note
    out.sentence = headline
    out.text = headline
    return out
  }
  if (!out.earlier) {
    const why = ea.state === 'none' ? `The same days last month (${earWords}) are not on record, so there is nothing to compare.` : `${ea.note ?? ''} The same days last month (${earWords}) are not fully on record, so they are not compared and no figure is shown for them.`
    out.missing = why.trim()
    out.sentence = `${headline} ${out.missing}`
    out.text = `${out.sentence}${sideNote}`
    return out
  }
  const diff = curBar.amount! - earBar.amount!
  out.difference = diff
  out.direction = diff > 0n ? 'more' : diff < 0n ? 'less' : 'same'
  const when = capped ? `in the same days of ${MONTH[parts(earlier.first)[1] - 1]} (${earWords})` : 'by this day last month'
  if (out.direction === 'same') {
    out.sentence = `${fmt(curBar.amount!)} so far this month, the same as ${when}.`
  } else {
    out.cause = largestCause(currentLines, earlierLines, out.direction)
    const size = out.direction === 'more' ? diff : -diff
    out.sentence = `${fmt(size)} ${out.direction} than ${when}${causeClause(out.cause, out.direction, size, capped ? `in ${earWords}` : 'by this day last month', fmt)}.`
  }
  out.text = `This month so far (${curWords}): ${fmt(curBar.amount!)}. The same days last month (${earWords}): ${fmt(earBar.amount!)}. ${out.sentence}${counted}${sideNote}`
  return out
}

const newestFirst = (a: SpendLine, b: SpendLine): number => b.at - a.at || b.seq - a.seq || (a.id < b.id ? 1 : -1)

// ------------------------------------------------------------------------------------------------ the forecast (secondary)

export interface Scheduled { kind: 'bill' | 'instalment' | 'subscription'; label: string; at: number; day: string; amount: bigint; note: string | null }
export interface MonthTotal { month: string; scheduled: bigint; variable: bigint }

/** The calendar months before the current one that the record covers whole, latest first, at most `limit`. */
export function completeMonths(now: number, zone: string, cov: Coverage, limit = 12): string[] {
  const t = zonedParts(now, zone)
  let y = t.y, m = t.m
  const out: string[] = []
  while (out.length < limit) {
    m -= 1
    if (m === 0) { m = 12; y -= 1 }
    const first = `${y}-${p2(m)}-01`
    const next = m === 12 ? `${y + 1}-01-01` : `${y}-${p2(m + 1)}-01`
    const span: Span = { first, last: first, from: dayStartIn(first, zone), to: dayStartIn(next, zone), month: `${y}-${p2(m)}` }
    if (assess(span, cov, zone).state !== 'full') break
    out.push(span.month)
  }
  return out
}

/** Each month's spending split into scheduled-type lines (bills, instalments, subscriptions) and the rest (variable). */
export function monthTotals(lines: SpendLine[], months: string[], isScheduled: (l: SpendLine) => boolean): MonthTotal[] {
  const by = new Map(months.map((m) => [m, { month: m, scheduled: 0n, variable: 0n }]))
  for (const l of lines) {
    const t = by.get(monthOf(l.day))
    if (!t) continue
    if (isScheduled(l)) t.scheduled += l.amount; else t.variable += l.amount
  }
  return [...by.values()].sort((a, b) => a.month.localeCompare(b.month))
}

export const median = (xs: bigint[]): bigint => {
  const s = [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const n = s.length
  if (n === 0) throw new RangeError('median of nothing')
  return n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2n
}
export const MIN_MONTHS = 3
export const WINDOW = 6
/** The estimate of variable spending for the month after `history`: the median of the last up to six months, with their lowest and highest. */
export function variableEstimate(history: bigint[]): { low: bigint; mid: bigint; high: bigint; months: number } | null {
  if (history.length < MIN_MONTHS) return null
  const w = history.slice(-WINDOW)
  return { low: w.reduce((a, b) => (b < a ? b : a)), mid: median(w), high: w.reduce((a, b) => (b > a ? b : a)), months: w.length }
}

export interface HeldOut { months: number; methodError: bigint; baselineError: bigint; better: 'method' | 'baseline' | 'tie'; rows: { month: string; actual: bigint; method: bigint; baseline: bigint }[] }
/**
 * Held-out check: for each month with at least three before it, predict it from the months before it only, with the method
 * (median of the last up to six) and with the simple baseline (the previous month carried forward), and compare each
 * with what was recorded. Mean absolute error, rounded down to the minor unit. Null when no month has three before it.
 */
export function heldOutCheck(history: MonthTotal[]): HeldOut | null {
  const rows: HeldOut['rows'] = []
  for (let i = MIN_MONTHS; i < history.length; i++) {
    const past = history.slice(0, i).map((h) => h.variable)
    rows.push({ month: history[i]!.month, actual: history[i]!.variable, method: variableEstimate(past)!.mid, baseline: past[past.length - 1]! })
  }
  if (!rows.length) return null
  const abs = (x: bigint): bigint => (x < 0n ? -x : x)
  const mean = (f: (r: HeldOut['rows'][number]) => bigint): bigint => rows.reduce((s, r) => s + abs(f(r)), 0n) / BigInt(rows.length)
  const methodError = mean((r) => r.method - r.actual), baselineError = mean((r) => r.baseline - r.actual)
  return { months: rows.length, methodError, baselineError, better: methodError < baselineError ? 'method' : methodError > baselineError ? 'baseline' : 'tie', rows }
}

export interface Forecast {
  month: string
  label: string
  basis: 'history' | 'commitments-only'
  scheduled: { total: bigint; items: Scheduled[] }
  /** What the record holds as the principal of loan instalments due: money, but not spending, so never in a total. */
  outside: { label: string; amount: bigint }[]
  variable: { low: bigint; mid: bigint; high: bigint; months: number; method: string } | null
  total: { low: bigint; high: bigint }
  lastMonth: MonthTotal | null
  history: MonthTotal[]
  check: HeldOut | null
  sentence: string
  changed: string
  checkText: string
  text: string
}

export function forecastSpending(input: { now: number; zone: string; history: MonthTotal[]; scheduled: Scheduled[]; outside: { label: string; amount: bigint }[]; nextMonth: string; fmt: (minor: bigint) => string }): Forecast {
  const { fmt, history } = input
  const items = [...input.scheduled].sort((a, b) => a.at - b.at)
  const scheduledTotal = sum(items)
  const est = variableEstimate(history.map((h) => h.variable))
  const label = monthName(input.nextMonth)
  const last = history.length ? history[history.length - 1]! : null
  const check = heldOutCheck(history)
  const method = est ? `The middle of your everyday spending in the last ${est.months} full months (${history.slice(-est.months).map((h) => fmt(h.variable)).join(', ')}), shown with the lowest and highest of them.` : null
  const total = est ? { low: scheduledTotal + est.low, high: scheduledTotal + est.high } : { low: scheduledTotal, high: scheduledTotal }

  let sentence: string
  if (est) {
    sentence = `${label}: about ${fmt(scheduledTotal)} is scheduled, and everyday spending has been ${fmt(est.low)} to ${fmt(est.high)}, so ${fmt(total.low)} to ${fmt(total.high)} in all.`
  } else {
    const have = history.length
    sentence = `${label}: ${fmt(scheduledTotal)} is scheduled. Everyday spending is not estimated: only ${have} full ${have === 1 ? 'month is' : 'months are'} on record and it takes ${MIN_MONTHS}. Everyday spending will come on top of this.`
  }
  let changed = 'There is no full month on record to say what changed.'
  if (last) {
    const dSched = scheduledTotal - last.scheduled
    const parts: string[] = []
    parts.push(dSched === 0n ? `Scheduled costs are the same as ${monthName(last.month)} (${fmt(last.scheduled)}).` : `Scheduled costs are ${fmt(dSched < 0n ? -dSched : dSched)} ${dSched > 0n ? 'more' : 'less'} than ${monthName(last.month)} (${fmt(last.scheduled)}).`)
    if (est) {
      const dVar = est.mid - last.variable
      parts.push(dVar === 0n ? `Everyday spending is expected about the same as ${monthName(last.month)} (${fmt(last.variable)}).` : `Everyday spending is expected ${fmt(dVar < 0n ? -dVar : dVar)} ${dVar > 0n ? 'more' : 'less'} than ${monthName(last.month)} (${fmt(last.variable)}), by the middle estimate.`)
    }
    changed = parts.join(' ')
  }
  const checkText = check
    ? `Checked on ${check.months} past ${check.months === 1 ? 'month' : 'months'} the method did not see: its average miss was ${fmt(check.methodError)}; carrying last month forward missed by ${fmt(check.baselineError)}. ${check.better === 'method' ? 'The method was closer.' : check.better === 'baseline' ? 'Carrying last month forward was closer, so treat the range with care.' : 'They were equally close.'}`
    : est ? `Not checked: a check needs at least ${MIN_MONTHS + 1} full months, and ${history.length} ${history.length === 1 ? 'is' : 'are'} on record.` : 'No estimate was made, so there is nothing to check.'
  const outsideText = input.outside.length ? ` Loan principal of ${fmt(sum(input.outside))} falls due too: it is money you owe back, not spending, and is left out.` : ''
  return {
    month: input.nextMonth, label, basis: est ? 'history' : 'commitments-only', scheduled: { total: scheduledTotal, items }, outside: input.outside,
    variable: est ? { ...est, method: method! } : null, total, lastMonth: last, history, check, sentence, changed, checkText,
    text: `${sentence} ${changed} ${checkText}${outsideText}`,
  }
}
