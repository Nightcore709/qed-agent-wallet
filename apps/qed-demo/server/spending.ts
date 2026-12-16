/**
 * Spending, read from the ledger (R15, lane SPENDING; the definition is docs/SPENDING.md).
 *
 * The ledger is double entry, so an expense is already counted once: it is a debit to an expense account, and what settles
 * it (repaying a card, moving money between own accounts, an investment, loan principal, money in escrow) never touches an
 * expense account. Spending in a period is therefore the net of the postings to the household's expense accounts, in the
 * household's home currency, dated by the entry's effective time. A refund or reversal is a credit to the same account and
 * is its own negative line. What the ledger cannot put in the home currency (a foreign expense paid from a foreign balance,
 * an expense in a test token) is listed apart, with the reason, never counted as zero and never at today's rate.
 *
 * Every figure the interface shows comes from `spendingView` and `spendingForecast`, which read the same lines. The books
 * are re-added before anything is shown: each expense account's lines must come to its stored balance, or nothing is.
 */
import { fromAmountText } from '../shared/amount-text.ts'
import { mulDiv, parseDec, pow10 } from '../shared/fixed.ts'
import { dayIn, dayStartIn, dayWords } from '../shared/period.ts'
import { compareSpending, completeMonths, type Comparison, type Coverage, forecastSpending, type Forecast, monthName, monthTotals, type Scheduled, type SideLine, type SpendLine } from '../shared/spending.ts'
import { zonedParts } from '../shared/zone.ts'
import { homeMoneyExact } from '../shared/home-money.ts'
import { AppError, type Db, parse } from './core.ts'
import { getProfile, householdZone } from './household.ts'
import { householdHome, withHome } from './home-currency.ts'
import { term } from './registry.ts'
import { historyPostings, historyRows, type HistoryRow } from './spending-history.ts'
import { CADENCES, subscriptions } from './subscriptions.ts'

interface Row { eid: string; seq: number; eff: number; ts: number; kind: string; memo: string; meta: string; code: string; asset: string; name: string; t: string }
interface Meta { actionId?: string; paymentId?: string; principal?: string; interest?: string; merchant?: string }
/** One (entry, expense account) with its net: a ledger entry's, or the postings a history line stands for. The one thing both are classified from. */
interface Group { eid: string; seq: number; eff: number; kind: string; memo: string; meta: Meta; code: string; asset: string; name: string; sum: bigint; source: SpendLine['source']; hist?: HistoryRow }

/** The standard chart's expense accounts by code, for history lines (server/household.ts STANDARD; spending.test.ts holds the two equal). */
export const CHART_EXPENSE: Readonly<Record<string, string>> = { 'exp:spend': 'Spending', 'exp:fees': 'Fees and charges', 'exp:interest': 'Interest paid', 'exp:stamp': 'Stamp duty' }

/** The household's record: when its first entry was made, plus the history kept apart; and the stretches known missing (none are kept). */
export function recordCoverage(db: Db, userId: string, zone = householdZone(db, userId)): Coverage {
  const r = db.get<{ a: number | null; b: number | null }>('SELECT MIN(ts) a, MIN(effective_ts) b FROM entries WHERE user_id = ?', userId)
  const xs = [r?.a, r?.b].filter((x): x is number => typeof x === 'number')
  // history kept apart covers whole days from its first line; the example's covers the whole of the month it starts in
  for (const h of historySpans(db, userId, zone)) xs.push(h.source === 'example' ? dayStartIn(`${h.first.slice(0, 7)}-01`, zone) : dayStartIn(h.first, zone))
  // No source in this ledger records that a stretch is missing: a late bank event is posted late with its true date, not skipped.
  return { start: xs.length ? Math.min(...xs) : null, gaps: [] }
}
export function historySpans(db: Db, userId: string, zone: string): { source: 'example' | 'import'; first: string; last: string; count: number }[] {
  return db.all<{ source: 'example' | 'import'; a: number; b: number; n: number }>('SELECT source, MIN(at) a, MAX(at) b, COUNT(*) n FROM spending_history WHERE user_id = ? GROUP BY source ORDER BY source', userId)
    .map((r) => ({ source: r.source, first: dayIn(r.a, zone), last: dayIn(r.b, zone), count: r.n }))
}
/** What the total covers and from when: stated wherever it is shown, never implied. */
export function coverageLine(db: Db, userId: string, zone: string): { line: string; short: string; ledgerSince: string | null; history: ReturnType<typeof historySpans> } {
  const r = db.get<{ a: number | null; b: number | null }>('SELECT MIN(ts) a, MIN(effective_ts) b FROM entries WHERE user_id = ?', userId)
  const first = [r?.a, r?.b].filter((x): x is number => typeof x === 'number')
  const ledgerSince = first.length ? dayIn(Math.min(...first), zone) : null
  const history = historySpans(db, userId, zone)
  const parts = [ledgerSince ? `Counts what was paid through QED and your paper bank's own entries since ${dayWords(ledgerSince)}` : 'Counts what was paid through QED and your paper bank\'s own entries, none yet']
  for (const h of history) parts.push(h.source === 'example' ? `example history (practice figures, not real transactions) from ${dayWords(h.first)} to ${dayWords(h.last)}` : `earlier transactions you supplied, from ${dayWords(h.first)} to ${dayWords(h.last)}`)
  const short = `Counts QED payments and paper-bank entries from ${dayShort(ledgerSince)}${history.map((h) => (h.source === 'example' ? `; example (practice) history ${dayShort(h.first)}–${dayShort(h.last)}` : `; transactions you supplied ${dayShort(h.first)}–${dayShort(h.last)}`)).join('')}.`
  // R15-FA-11: what the total leaves out of a conversion, and how the example history works its loan interest, said where the
  // record is described (the full line and the text alternative), never on the short line under the total
  const spread = 'A currency conversion counts its fee; the spread inside its rate is not counted (a payment abroad\'s spread is inside its counted amount).'
  const interest = history.some((h) => h.source === 'example') ? ` The example history works its loan interest on the balance after each instalment, a little less than the paper bank charges${householdHome(db, userId) === 'INR' ? ` (about ${homeMoneyExact(11_500)} a month for the example figures)` : ''}.` : ''
  return { short, line: `${parts[0]}${parts.length > 1 ? `, and ${parts.slice(1).join(' and ')}` : ''}. Anything paid by other means is not counted. ${spread}${interest}`, ledgerSince, history }
}

export interface Ledgered { home: string; lines: SpendLine[]; side: SideLine[]; accounts: number; total: bigint }

/** Every expense line of the household, once, and what is listed apart. Throws when the ledger's lines do not add up to the books. */
export function readSpending(db: Db, userId: string, zone = householdZone(db, userId)): Ledgered {
  const home = householdHome(db, userId)
  const rows = db.all<Row>(
    `SELECT e.id eid, e.seq, e.effective_ts eff, e.ts, e.kind, e.memo, e.meta_json meta, a.code, a.asset_id asset, a.name, p.amount_text t
       FROM postings p JOIN entries e ON e.id = p.entry_id JOIN accounts a ON a.id = p.account_id
      WHERE e.user_id = ? AND a.kind = 'expense' ORDER BY e.effective_ts, e.seq, a.code`, userId)
  // one (entry, account) is one line: its postings are added, so a refund inside the same entry nets against its purchase there and nowhere else
  const grouped = new Map<string, Group>()
  for (const r of rows) {
    const k = `${r.eid}\u0000${r.code}`
    const g = grouped.get(k)
    const v = fromAmountText(r.t, `a posting to ${r.code}`)
    if (g) g.sum += v; else grouped.set(k, { eid: r.eid, seq: r.seq, eff: r.eff, kind: r.kind, memo: r.memo, meta: parse<Meta>(r.meta, {}), code: r.code, asset: r.asset, name: r.name, sum: v, source: 'ledger' })
  }
  // history kept apart, put through the same classification: each line becomes the postings the ledger would have held, and what lands on an expense account is spending
  const hist: Group[] = [], histSide: SideLine[] = []
  for (const h of historyRows(db, userId)) {
    const { postings, unsplit } = historyPostings(h)
    const id = h.id
    if (unsplit) { histSide.push({ id: `${id}:instalment`, entryId: id, at: h.at, day: dayIn(h.at, zone), kind: h.kind, what: h.label, amount: h.amount, why: 'The record does not say how much of this instalment is interest and how much is principal. Principal is not spending and the split is not guessed, so none of it is in the total.', source: h.source }); continue }
    for (const p of postings) {
      if (!p.code.startsWith('exp:')) continue
      hist.push({ eid: id, seq: 0, eff: h.at, kind: h.kind, memo: h.label, meta: {}, code: p.code, asset: h.currency, name: CHART_EXPENSE[p.code] ?? p.code, sum: p.amount, source: h.source, hist: h })
    }
  }
  const actionCache = new Map<string, { payeeName?: string; payeeHandle?: string; billId?: string } | null>()
  const action = (id: string | undefined) => {
    if (!id) return null
    if (!actionCache.has(id)) actionCache.set(id, (() => { const a = db.get<{ p: string }>('SELECT params_json p FROM actions WHERE id = ? AND user_id = ?', id, userId); return a ? parse(a.p, {}) : null })())
    return actionCache.get(id)!
  }
  const lines: SpendLine[] = [], side: SideLine[] = [...histSide]
  const byAccount = new Map<string, bigint>()
  for (const g of [...grouped.values(), ...hist]) {
    if (g.source === 'ledger' && g.asset === home) byAccount.set(g.code, (byAccount.get(g.code) ?? 0n) + g.sum)
    if (g.sum === 0n) continue
    const at = g.eff, day = dayIn(at, zone)
    const asideBase = { id: `${g.eid}:${g.code}`, entryId: g.eid, at, day, kind: g.kind, what: g.memo, source: g.source }
    let amount = g.sum, original: SpendLine['original'] = null, payeeName: string | null = g.hist?.payee ?? null, handle: string | null = null
    const a = action(g.meta.actionId)
    if (a?.payeeName) { payeeName = a.payeeName; handle = a.payeeHandle ?? null }
    // R17 K-EXAMPLE: spending on the card names the shop its record names (the card issuer's line), as a payment names its payee
    else if (!payeeName && g.meta.merchant) payeeName = g.meta.merchant
    if (g.asset !== home) {
      // an expense in another currency counts at the rate recorded for that payment, never at today's: the payment's own record of what left the household
      const xb = g.source === 'ledger' && g.code.startsWith('exp:abroad:') && g.meta.paymentId ? db.get<{ currency: string; amount_text: string; debit_text: string; funded_from: string; payee: string }>('SELECT x.currency, x.amount_text, x.debit_text, x.funded_from, y.name payee FROM xb_payments x JOIN xb_payees y ON y.id = x.payee_id WHERE x.id = ? AND x.user_id = ?', g.meta.paymentId, userId) : undefined
      if (!xb) { side.push({ ...asideBase, amount: g.sum, why: `Paid in ${g.asset} (${g.name}), which has no ${home} value on record, so it is not in the total.` }); continue }
      if (xb.funded_from !== home || BigInt(xb.amount_text) !== g.sum) { side.push({ ...asideBase, amount: g.sum, why: `Paid from a ${xb.currency} balance: no ${home} amount was recorded for this payment, and today's rate is not used, so it is not in the total.` }); continue }
      amount = BigInt(xb.debit_text); original = { currency: xb.currency, minor: g.sum }; payeeName = xb.payee
    } else if (g.hist?.kind === 'foreign-purchase' && g.hist.originalCurrency && g.hist.original !== null) {
      // the history line holds the home amount at its dated rate, and the original beside it
      original = { currency: g.hist.originalCurrency, minor: g.hist.original, rate: g.hist.rate, rateDate: g.hist.rateDate }
    }
    lines.push({
      id: asideBase.id, entryId: g.eid, seq: g.seq, at, day, kind: g.kind, what: g.memo, payee: payeeName, handle, billed: !!a?.billId, category: g.name,
      key: payeeName ?? g.name, amount, refund: amount < 0n, original, source: g.source,
    })
  }
  // a loan instalment whose record does not hold the interest and principal: never counted, never guessed, shown apart
  for (const e of db.all<{ id: string; eff: number; memo: string; meta: string; kind: string; bank: string | null }>(
    `SELECT e.id, e.effective_ts eff, e.memo, e.meta_json meta, e.kind, (SELECT amount_sum(p.amount_text) FROM postings p JOIN accounts a ON a.id = p.account_id WHERE p.entry_id = e.id AND a.code = 'bank') bank
       FROM entries e WHERE e.user_id = ? AND e.kind = 'loan-instalment' AND NOT EXISTS (SELECT 1 FROM postings p JOIN accounts a ON a.id = p.account_id WHERE p.entry_id = e.id AND a.kind = 'expense')`, userId)) {
    const m = parse<Meta>(e.meta, {})
    if (m.interest !== undefined && m.principal !== undefined) continue // a recorded split with no interest part: all principal, not spending
    side.push({ id: `${e.id}:instalment`, entryId: e.id, at: e.eff, day: dayIn(e.eff, zone), kind: e.kind, what: e.memo, amount: e.bank === null ? 0n : -fromAmountText(e.bank, 'a loan instalment'), why: 'The record does not say how much of this instalment is interest and how much is principal. Principal is not spending and the split is not guessed, so none of it is in the total.', source: 'ledger' })
  }
  // the books are re-added before anything is shown
  const stored = db.all<{ code: string; t: string }>(`SELECT a.code, b.amount_text t FROM accounts a JOIN balances b ON b.account_id = a.id WHERE a.user_id = ? AND a.kind = 'expense' AND a.asset_id = ?`, userId, home)
  for (const s of stored) {
    const have = fromAmountText(s.t, `the balance of ${s.code}`), got = byAccount.get(s.code) ?? 0n
    if (have !== got) throw new AppError(500, 'ledger_broken', `Spending does not add up: the lines of ${s.code} come to ${got} and the ledger holds ${have}. Nothing is shown as if it did.`)
  }
  let total = 0n
  for (const l of lines) total += l.amount
  return { home, lines, side: side.sort((a, b) => a.at - b.at), accounts: stored.length, total }
}

const dayShort = (d: string | null): string => (d ? dayWords(d).replace(/ \d{4}$/, '').replace(/ ([A-Z][a-z]{2})[a-z]+$/, ' $1') : 'the start')
const money = (home: string) => (v: bigint): string => homeMoneyExact(v, home as never)
const text = (v: bigint): string => v.toString()

const wireLine = (l: SpendLine) => ({ id: l.id, at: l.at, day: l.day, kind: l.kind, what: l.what, category: l.category, payee: l.payee, amount: text(l.amount), refund: l.refund, source: l.source, original: l.original ? { currency: l.original.currency, minor: text(l.original.minor), rate: l.original.rate ?? null, rateDate: l.original.rateDate ?? null } : null })
const wireSide = (l: SideLine) => ({ id: l.id, at: l.at, day: l.day, what: l.what, amount: text(l.amount), why: l.why, source: l.source })
const wireBar = (b: Comparison['current']) => ({ first: b.first, last: b.last, label: b.label, amount: b.amount === null ? null : text(b.amount), count: b.count, since: b.since, note: b.note })

/** The glance: this month so far against the same days last month, one sentence, and the transactions behind both bars. */
export function spendingView(db: Db, userId: string, now: number) {
  return withHome(db, userId, () => {
    const zone = householdZone(db, userId)
    const book = readSpending(db, userId, zone)
    const c = compareSpending({ lines: book.lines, side: book.side, now, zone, coverage: recordCoverage(db, userId, zone), fmt: money(book.home) })
    const cov = coverageLine(db, userId, zone)
    return {
      coverage: cov,
      home: book.home, zone, today: c.current.last, asOf: now,
      current: wireBar(c.current), earlier: c.earlier ? wireBar(c.earlier) : null, missing: c.missing, capped: c.capped,
      direction: c.direction, difference: c.difference === null ? null : text(c.difference),
      cause: c.cause ? { key: c.cause.key, current: text(c.cause.current), previous: text(c.cause.previous) } : null,
      sentence: c.sentence, text: `${c.text} ${cov.line}`,
      // QED holds no budget the owner entered: a spending figure in the profile is a planning assumption, not a budget, and is not shown as one
      budget: null,
      lines: { current: c.currentLines.map(wireLine), earlier: c.earlierLines.map(wireLine) },
      outside: { current: c.currentSide.map(wireSide), earlier: c.earlierSide.map(wireSide) },
      notCounted: book.side.length,
      reconciled: { accounts: book.accounts, total: text(book.total) },
      source: 'The household ledger: the postings to its expense accounts, once each, in its home currency, dated by when each took effect.',
    }
  })
}

const DAY = 86_400_000
/** The interest a loan's next instalment will carry, as bank.ts works it out (the balance now: it falls as principal is repaid, so this is the most). */
function nextInterest(db: Db, owed: bigint, rateId: string, fallback: string): bigint {
  return mulDiv(owed, parseDec(String(term(db, rateId)?.value.apr ?? fallback), 12), pow10(12) * 12n, 'half')
}

/** What is already promised for the month after this one: bills on record, loan interest, and subscriptions found in the payment history. */
export function scheduledFor(db: Db, userId: string, now: number, zone: string): { items: Scheduled[]; outside: { label: string; amount: bigint }[]; month: string } {
  const t = zonedParts(now, zone)
  const ny = t.m === 12 ? t.y + 1 : t.y, nm = t.m === 12 ? 1 : t.m + 1
  const month = `${ny}-${String(nm).padStart(2, '0')}`
  const after = nm === 12 ? `${ny + 1}-01` : `${ny}-${String(nm + 1).padStart(2, '0')}`
  const from = dayStartIn(`${month}-01`, zone), to = dayStartIn(`${after}-01`, zone)
  const items: Scheduled[] = [], outside: { label: string; amount: bigint }[] = []
  const billHandles = new Set<string>()
  for (const b of db.all<{ amount: number; due_at: number; name: string; handle: string }>(`SELECT b.amount, b.due_at, y.name, y.handle FROM bills b JOIN payees y ON y.id = b.payee_id WHERE b.user_id = ? AND b.state IN ('due', 'scheduled') AND b.due_at >= ? AND b.due_at < ? ORDER BY b.due_at`, userId, from, to)) {
    billHandles.add(b.handle)
    items.push({ kind: 'bill', label: b.name, at: b.due_at, day: dayIn(b.due_at, zone), amount: BigInt(b.amount), note: 'A bill on record' })
  }
  const p = getProfile(db, userId)
  for (const [code, emi, rateId, fallback, label] of [['loan:personal', p.personalLoanEmi, 'rate.loan.personal', '0.14', 'Personal loan'], ['loan:home', p.homeLoanEmi, 'rate.loan.home', '0.0875', 'Home loan']] as const) {
    const owed = db.get<{ t: string }>(`SELECT b.amount_text t FROM accounts a JOIN balances b ON b.account_id = a.id WHERE a.user_id = ? AND a.code = ?`, userId, code)
    const have = owed ? -fromAmountText(owed.t, `what is owed on ${code}`) : 0n
    if (emi <= 0 || have <= 0n) continue
    const interest = nextInterest(db, have, rateId, fallback)
    const at = dayStartIn(`${month}-${String(p.emiDay).padStart(2, '0')}`, zone) + 9 * 3_600_000
    let principal = BigInt(emi) - interest
    if (principal < 0n) principal = 0n
    if (principal > have) principal = have
    if (interest > 0n) items.push({ kind: 'instalment', label: `${label}: interest part of the instalment`, at, day: dayIn(at, zone), amount: interest, note: 'Estimated from what is owed now; the real figure is a little lower as principal is repaid' })
    if (principal > 0n) outside.push({ label: `${label}: principal part of the instalment`, amount: principal })
  }
  for (const s of subscriptions(db, userId, now)) {
    if (s.review?.state === 'stopped' || billHandles.has(s.payeeHandle)) continue
    const step = (CADENCES.find((c) => c.name === s.cadence)?.days ?? 30) * DAY
    for (let at = s.nextExpected; at < to; at += step) if (at >= from) items.push({ kind: 'subscription', label: s.payeeName, at, day: dayIn(at, zone), amount: BigInt(s.amount), note: `A ${s.cadence} payment found in your history` })
  }
  return { items, outside, month }
}

/** The secondary view: what is likely to be spent next month, and what changed. */
export function spendingForecast(db: Db, userId: string, now: number) {
  return withHome(db, userId, () => {
    const zone = householdZone(db, userId)
    const book = readSpending(db, userId, zone)
    const cov = recordCoverage(db, userId, zone)
    const subs = new Set(subscriptions(db, userId, now).map((s) => s.payeeHandle))
    const scheduledType = (l: SpendLine): boolean => l.billed || l.kind === 'loan-instalment' || (l.handle !== null && subs.has(l.handle))
    const months = completeMonths(now, zone, cov).reverse()
    const sch = scheduledFor(db, userId, now, zone)
    const f: Forecast = forecastSpending({ now, zone, history: monthTotals(book.lines, months, scheduledType), scheduled: sch.items, outside: sch.outside, nextMonth: sch.month, fmt: money(book.home) })
    const w = (v: bigint) => text(v)
    return {
      home: book.home, month: f.month, label: f.label, basis: f.basis,
      scheduled: { total: w(f.scheduled.total), items: f.scheduled.items.map((i) => ({ kind: i.kind, label: i.label, day: i.day, amount: w(i.amount), note: i.note })) },
      outside: f.outside.map((o) => ({ label: o.label, amount: w(o.amount) })),
      variable: f.variable ? { low: w(f.variable.low), mid: w(f.variable.mid), high: w(f.variable.high), months: f.variable.months, method: f.variable.method } : null,
      total: { low: w(f.total.low), high: w(f.total.high) },
      lastMonth: f.lastMonth ? { month: f.lastMonth.month, label: monthName(f.lastMonth.month), scheduled: w(f.lastMonth.scheduled), variable: w(f.lastMonth.variable) } : null,
      history: f.history.map((h) => ({ month: h.month, label: monthName(h.month), scheduled: w(h.scheduled), variable: w(h.variable) })),
      check: f.check ? { months: f.check.months, methodError: w(f.check.methodError), baselineError: w(f.check.baselineError), better: f.check.better, rows: f.check.rows.map((r) => ({ month: r.month, actual: w(r.actual), method: w(r.method), baseline: w(r.baseline) })) } : null,
      coverage: coverageLine(db, userId, zone),
      sentence: f.sentence, changed: f.changed, checkText: f.checkText, text: f.text,
      scheduledNote: 'Scheduled: bills on record due next month, the interest part of loan instalments, and subscriptions found in your payment history. Everything else is everyday spending.',
    }
  })
}
