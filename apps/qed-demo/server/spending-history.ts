/**
 * Spending history kept apart from the ledger (R15, lane SPENDING; schema v11 part (c), table spending_history).
 *
 * These are dated lines that came from OUTSIDE QED's own execution: the practice history generated when a paper household is
 * opened with the example figures (source 'example'), or earlier transactions an owner supplies (source 'import'; no screen
 * for it is built, see docs/SPENDING.md). A row NEVER posts to the ledger and nothing here writes to a balance, a hold, a
 * limit, the planner, a certificate or a receipt: the only readers are the spending comparison, its list and the forecast
 * (server/spending.ts), which put each row through the same classification as a ledger entry by turning it into the postings
 * the ledger would have held (`historyPostings`). Every place that shows one says where it came from.
 */
import { fromAmountText, toAmountText } from '../shared/amount-text.ts'
import { convertMinor, minorUnit } from '../shared/currency.ts'
import { mulDiv, parseDec, pow10 } from '../shared/fixed.ts'
import { ratio } from '../shared/instrument.ts'
import { dayIn, dayStartIn } from '../shared/period.ts'
import { zonedParts } from '../shared/zone.ts'
import { AppError, type Db } from './core.ts'
import { defaultsFor, getProfile, homeCurrencyOf, type OpeningBalances, type Profile, setupExample, zoneOf } from './household.ts'
import { homeBasis } from './home-currency.ts'
import { term } from './registry.ts'

export const HISTORY_KINDS = ['card-purchase', 'card-repayment', 'payment', 'refund', 'own-transfer', 'loan-instalment', 'fee', 'foreign-purchase', 'income'] as const
export type HistoryKind = (typeof HISTORY_KINDS)[number]
export type HistorySource = 'example' | 'import'

/** One history line. `amount` is a positive count of `currency`'s minor unit; the kind says which way it moved. */
export interface HistoryRow {
  id: string; userId: string; at: number; kind: HistoryKind; amount: bigint; currency: string; label: string; payee: string | null
  /** The account the line concerns (a ledger account code: bank, card, fd, loan:personal, loan:home). */
  account: string
  /** An own-account transfer's destination. */
  toAccount: string | null
  /** A loan instalment's parts, both or neither. */
  principal: bigint | null; interest: bigint | null
  /** A foreign-currency purchase: what was paid in its own currency, and the rate (home units per one original unit) with the day it is dated. */
  originalCurrency: string | null; original: bigint | null; rate: string | null; rateDate: string | null
  source: HistorySource; reference: string
}
interface DbRow { id: string; user_id: string; at: number; kind: HistoryKind; amount_text: string; currency: string; label: string; payee: string | null; account: string; to_account: string | null; principal_text: string | null; interest_text: string | null; original_currency: string | null; original_text: string | null; rate_text: string | null; rate_date: string | null; source: HistorySource; reference: string }

const fromRow = (r: DbRow): HistoryRow => ({
  id: r.id, userId: r.user_id, at: r.at, kind: r.kind, amount: fromAmountText(r.amount_text, 'a history amount'), currency: r.currency, label: r.label, payee: r.payee, account: r.account, toAccount: r.to_account,
  principal: r.principal_text === null ? null : fromAmountText(r.principal_text, 'a history principal'), interest: r.interest_text === null ? null : fromAmountText(r.interest_text, 'a history interest'),
  originalCurrency: r.original_currency, original: r.original_text === null ? null : fromAmountText(r.original_text, 'a history original amount'), rate: r.rate_text, rateDate: r.rate_date, source: r.source, reference: r.reference,
})

export function historyRows(db: Db, userId: string): HistoryRow[] {
  return db.all<DbRow>('SELECT * FROM spending_history WHERE user_id = ? ORDER BY at, id', userId).map(fromRow)
}

const ACCOUNTS: ReadonlySet<string> = new Set(['bank', 'card', 'fd', 'loan:personal', 'loan:home'])
const bad = (m: string): AppError => new AppError(400, 'invalid', m)

/** Refuse a row that is not whole: what an import would also be held to. Returns the row as it will be stored. */
export function checkHistoryRow(r: Omit<HistoryRow, 'id'>): void {
  if (!HISTORY_KINDS.includes(r.kind)) throw bad(`"${r.kind}" is not a kind of history line.`)
  if (r.amount <= 0n) throw bad('A history line is a positive amount; its kind says which way it moved.')
  if (!/^[A-Z]{3}$/.test(r.currency)) throw bad('A history line names its currency.')
  if (!r.label.trim()) throw bad('A history line has a label.')
  if (!Number.isSafeInteger(r.at)) throw bad('A history line has a date.')
  if (!ACCOUNTS.has(r.account)) throw bad(`"${r.account}" is not one of the household's accounts.`)
  if (r.kind === 'own-transfer' && (!r.toAccount || !ACCOUNTS.has(r.toAccount) || r.toAccount === r.account)) throw bad('A transfer between your own accounts names both, and they differ.')
  if ((r.principal === null) !== (r.interest === null)) throw bad('A loan instalment gives its principal and its interest together, or neither.')
  if (r.principal !== null && r.interest !== null && (r.principal < 0n || r.interest < 0n || r.principal + r.interest !== r.amount)) throw bad('A loan instalment\'s principal and interest must add up to the instalment.')
  if (r.kind === 'loan-instalment' && !r.account.startsWith('loan:')) throw bad('A loan instalment is on a loan account.')
  if (r.kind === 'foreign-purchase' && (!r.originalCurrency || r.original === null || r.original <= 0n || !r.rate || !/^\d{4}-\d{2}-\d{2}$/.test(r.rateDate ?? ''))) throw bad('A foreign-currency purchase gives its original currency and amount, the rate and the day the rate is dated.')
}

/** Store one row. Idempotent on (user, source, reference). Writes only to spending_history. */
export function addHistoryRow(db: Db, r: Omit<HistoryRow, 'id'>, now: number): boolean {
  checkHistoryRow(r)
  const id = `sph_${r.source}_${r.userId}_${r.reference}`
  return db.run(
    `INSERT INTO spending_history (id, user_id, at, kind, amount_text, currency, label, payee, account, to_account, principal_text, interest_text, original_currency, original_text, rate_text, rate_date, source, reference, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    id, r.userId, r.at, r.kind, toAmountText(r.amount), r.currency, r.label, r.payee, r.account, r.toAccount, r.principal === null ? null : toAmountText(r.principal), r.interest === null ? null : toAmountText(r.interest),
    r.originalCurrency, r.original === null ? null : toAmountText(r.original), r.rate, r.rateDate, r.source, r.reference, now).changes > 0
}

/** Remove one source's history for a workspace, in one step. Returns how many lines went. Nothing else is touched. */
export function removeHistory(db: Db, userId: string, source: HistorySource): number {
  return db.run('DELETE FROM spending_history WHERE user_id = ? AND source = ?', userId, source).changes
}

export interface Posting { code: string; amount: bigint }
/**
 * The postings the ledger would have held for a history line (signed: a debit is positive), in the household's chart of
 * accounts. This is the whole of how a line is classified: spending is what lands on an `exp:` account; a card repayment, an
 * own-account transfer, a loan's principal and money in land on assets and liabilities and are not spending.
 * `unsplit`: a loan instalment whose record does not hold its parts, so none of it is counted.
 */
export function historyPostings(r: HistoryRow): { postings: Posting[]; unsplit: boolean } {
  const a = r.amount
  switch (r.kind) {
    case 'income': return { postings: [{ code: 'bank', amount: a }, { code: 'inc:other', amount: -a }], unsplit: false }
    case 'card-purchase': return { postings: [{ code: 'exp:spend', amount: a }, { code: 'card', amount: -a }], unsplit: false }
    case 'card-repayment': return { postings: [{ code: 'card', amount: a }, { code: 'bank', amount: -a }], unsplit: false }
    case 'payment': case 'foreign-purchase': return { postings: [{ code: 'exp:spend', amount: a }, { code: r.account, amount: -a }], unsplit: false }
    case 'refund': return { postings: [{ code: r.account, amount: a }, { code: 'exp:spend', amount: -a }], unsplit: false }
    case 'fee': return { postings: [{ code: 'exp:fees', amount: a }, { code: r.account, amount: -a }], unsplit: false }
    case 'own-transfer': return { postings: [{ code: r.toAccount!, amount: a }, { code: r.account, amount: -a }], unsplit: false }
    case 'loan-instalment':
      if (r.principal === null || r.interest === null) return { postings: [{ code: r.account, amount: a }, { code: 'bank', amount: -a }], unsplit: true }
      return { postings: [{ code: r.account, amount: r.principal }, ...(r.interest > 0n ? [{ code: 'exp:interest', amount: r.interest }] : []), { code: 'bank', amount: -a }], unsplit: false }
  }
}

// ------------------------------------------------------------------------------------------------ the example history

const LIABILITY: ReadonlySet<string> = new Set(['card', 'loan:personal', 'loan:home'])
export interface Reconciliation {
  ok: boolean
  /** What each account held at the start of the history, the opening position less what the history moved. */
  starts: Record<string, bigint>
  /** The lowest each account reached on the way; none is below zero when ok. */
  lows: Record<string, bigint>
  reasons: string[]
}
/**
 * Walk the history's own postings forward from the position it implies at its start and check it closes on the opening
 * position, never going below zero on the way: the bank balance after the last line equals the opening bank balance, card
 * purchases less repayments equal the opening card balance less its starting balance, and the loans' principal parts take
 * each loan to its opening balance. Pure; the generator refuses to store a history that does not reconcile.
 */
export function reconcileHistory(rows: HistoryRow[], opening: OpeningBalances): Reconciliation {
  const open: Record<string, bigint> = { bank: BigInt(opening.bank), card: BigInt(opening.card), fd: BigInt(opening.fd), 'loan:personal': BigInt(opening.personalLoan), 'loan:home': BigInt(opening.homeLoan) }
  const sorted = [...rows].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
  const moved: Record<string, bigint> = { bank: 0n, card: 0n, fd: 0n, 'loan:personal': 0n, 'loan:home': 0n }
  const natural = (code: string, v: bigint): bigint => (LIABILITY.has(code) ? -v : v)
  for (const r of sorted) for (const p of historyPostings(r).postings) if (p.code in moved) moved[p.code]! += natural(p.code, p.amount)
  const starts: Record<string, bigint> = {}, lows: Record<string, bigint> = {}, reasons: string[] = []
  const run: Record<string, bigint> = {}
  for (const k of Object.keys(open)) { starts[k] = open[k]! - moved[k]!; run[k] = starts[k]!; lows[k] = starts[k]! }
  for (const r of sorted) for (const p of historyPostings(r).postings) if (p.code in run) { run[p.code]! += natural(p.code, p.amount); if (run[p.code]! < lows[p.code]!) lows[p.code] = run[p.code]! }
  for (const k of Object.keys(open)) {
    if (run[k] !== open[k]) reasons.push(`${k} closes at ${run[k]} and the opening position holds ${open[k]}`)
    if (lows[k]! < 0n) reasons.push(`${k} would have gone below zero`)
  }
  return { ok: reasons.length === 0, starts, lows, reasons }
}

/** A scaled integer as decimal text without trailing zeros: 8350000000 at 8 places is "83.5". */
export const decimalText = (v: bigint, places: number): string => { const s = v.toString().padStart(places + 1, '0'); const w = s.slice(0, -places), f = s.slice(-places).replace(/0+$/, ''); return f ? `${w}.${f}` : w }
const pct = (x: bigint, bp: number): bigint => (x * BigInt(bp)) / 10_000n
/** Whether the figures a household is opened with are the example's, to the unit (the only ones the example history is made for). */
export function isExampleFigures(opening: OpeningBalances, profile: Partial<Profile>, home: ReturnType<typeof homeCurrencyOf>): boolean {
  const d = defaultsFor(home)
  // R17 J-POLISH: the example's figures with its fixed deposit (set-up's "Use the example figures", household.ts setupExample) or without it
  const withFd = setupExample(home)
  const same = (Object.keys(d.opening) as (keyof OpeningBalances)[]).every((k) => opening[k] === d.opening[k] || (k === 'fd' && opening.fd === withFd.fd))
  const prof = (['income', 'spending', 'line', 'personalLoanEmi', 'homeLoanEmi', 'incomeDay', 'emiDay'] as const).every((k) => profile[k] === undefined || profile[k] === d.profile[k])
  return same && prof
}

/** The deterministic example rows for a household opened at `now`: the months before it and the days of its own month before it. Not stored. */
export function exampleRows(db: Db, userId: string, opening: OpeningBalances, profile: Profile, now: number): Omit<HistoryRow, 'id'>[] {
  const zone = zoneOf(profile), home = homeCurrencyOf(profile)
  const t = zonedParts(now, zone)
  const S = BigInt(profile.spending), I = BigInt(profile.income)
  const rows: Omit<HistoryRow, 'id'>[] = []
  const add = (ym: string, day: number, hm: string, kind: HistoryKind, ref: string, amount: bigint, label: string, extra: Partial<HistoryRow> = {}) => {
    const len = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0)).getUTCDate()
    const date = `${ym}-${String(Math.min(day, len)).padStart(2, '0')}`
    const [h, m] = hm.split(':').map(Number)
    const at = dayStartIn(date, zone) + (h! * 60 + m!) * 60_000
    if (at >= now || amount <= 0n) return // the history ends where the household opens
    rows.push({ userId, at, kind, amount, currency: home, label, payee: null, account: 'bank', toAccount: null, principal: null, interest: null, originalCurrency: null, original: null, rate: null, rateDate: null, source: 'example', reference: `${ym}:${ref}`, ...extra })
  }
  const months = [2, 1, 0].map((back) => { const i = t.y * 12 + (t.m - 1) - back; return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}` })
  months.forEach((ym, i) => {
    add(ym, profile.incomeDay, '09:30', 'income', 'salary', I, 'Salary (example history)')
    add(ym, 2, '10:00', 'payment', 'rent', pct(S, 4000), 'Rent', { payee: 'Landlord' })
    add(ym, 3, '11:00', 'own-transfer', 'fd-out', i === 0 ? pct(I, 400) : 0n, 'From your fixed deposit to the bank account', { account: 'fd', toAccount: 'bank' })
    add(ym, 4, '10:30', 'fee', 'fee', pct(S, 30), 'Card annual fee, charged to the bank account')
    add(ym, 6, '17:00', 'payment', 'groc1', pct(S, 800), 'Groceries', { payee: 'Fresh Mart' })
    add(ym, 8, '20:00', 'card-purchase', 'card1', pct(S, 300), 'Cinema, on the card', { payee: 'Cinema', account: 'card' })
    add(ym, 10, '12:00', 'payment', 'power', pct(S, 500), 'Electricity and water', { payee: 'Power and Water' })
    add(ym, 13, '17:00', 'payment', 'groc2', pct(S, 700), 'Groceries', { payee: 'Fresh Mart' })
    if (i < 2) add(ym, 14, '15:00', 'refund', 'refund', pct(S, 150), 'Refund for returned groceries', { payee: 'Fresh Mart' })
    if (i === 1) {
      const b = homeBasis('USD')
      const perUnit = (c: string): string => (c === 'INR' ? '1' : homeBasis(c as 'USD')!.rupeesPerUnit)
      const originalCurrency = home === 'USD' ? 'EUR' : 'USD'
      const orig = 40n * pow10(minorUnit(originalCurrency)) // 40.00 of the other currency, in its own smallest units
      const rate = parseDec(perUnit(originalCurrency), 8) * pow10(8) / parseDec(perUnit(home), 8)
      // R17: the home amount is the original at the rate the line shows (home units for one original unit, eight places), by the one
      // conversion (shared/currency.ts convertMinor), which takes both currencies' decimal places itself; a bare multiplication made a
      // yen household's line a hundred times too large. To the nearest: an example line, labelled so, where nothing is decided
      const homeAmount = convertMinor(orig, originalCurrency, home, ratio(rate, pow10(8)), 'halfExpand')
      const obs = new Date((b?.observedAt ?? now) + 19_800_000).toISOString().slice(0, 10)
      add(ym, 16, '21:00', 'foreign-purchase', 'abroad', homeAmount, `Online course, paid in ${originalCurrency}`, { payee: 'Course provider', originalCurrency, original: orig, rate: decimalText(rate, 8), rateDate: obs })
    }
    add(ym, 19, '19:00', 'card-purchase', 'card2', pct(S, 600), 'Online store, on the card', { payee: 'Online store', account: 'card' })
    add(ym, 21, '17:30', 'payment', 'groc3', pct(S, 900), 'Groceries', { payee: 'Fresh Mart' })
    add(ym, 25, '10:00', 'card-repayment', 'card-pay', pct(S, 900), 'Paid the card', { account: 'card' })
  })
  // loan instalments on the profile's day: amount is the profile's figure; the split is worked backwards from the opening balance, interest on the balance after each instalment
  for (const [code, emi, balance, rateId, fallback, label] of [['loan:personal', profile.personalLoanEmi, opening.personalLoan, 'rate.loan.personal', '0.14', 'Personal loan'], ['loan:home', profile.homeLoanEmi, opening.homeLoan, 'rate.loan.home', '0.0875', 'Home loan']] as const) {
    if (emi <= 0 || balance <= 0) continue
    const rate = parseDec(String(term(db, rateId)?.value.apr ?? fallback), 12)
    const due = months.map((ym) => { const date = `${ym}-${String(profile.emiDay).padStart(2, '0')}`; return { ym, at: dayStartIn(date, zone) + 9 * 3_600_000 } }).filter((x) => x.at < now)
    let after = BigInt(balance)
    for (let k = due.length - 1; k >= 0; k--) {
      const interestRaw = mulDiv(after, rate, pow10(12) * 12n, 'half'), E = BigInt(emi)
      const interest = interestRaw > E ? E : interestRaw
      const principal = E - interest
      rows.push({ userId, at: due[k]!.at, kind: 'loan-instalment', amount: E, currency: home, label: `${label} instalment (example history)`, payee: null, account: code, toAccount: null, principal, interest, originalCurrency: null, original: null, rate: null, rateDate: null, source: 'example', reference: `${due[k]!.ym}:${code}` })
      after += principal
    }
  }
  return rows.sort((a, b) => a.at - b.at)
}

/**
 * Generate and store the example history for a household just opened with the example figures. Refuses figures that are not the
 * example's; stores nothing, and says so, when the history would not reconcile with the opening position. The function the
 * demo-account seeding calls (through POST /api/household with `exampleHistory: true`).
 */
export function generateExampleHistory(db: Db, userId: string, opening: OpeningBalances, now: number): { stored: number; reconciliation: Reconciliation; first: string | null; last: string | null } {
  const profile = getProfile(db, userId)
  if (!isExampleFigures(opening, profile, homeCurrencyOf(profile))) throw new AppError(409, 'not_example', 'Example history is made for the example figures only; a household opened with its own figures has none.')
  const rows = exampleRows(db, userId, opening, profile, now)
  const withIds = rows.map((r) => ({ ...r, id: '' }))
  const rec = reconcileHistory(withIds, opening)
  if (!rec.ok || rows.length === 0) return { stored: 0, reconciliation: rec, first: null, last: null }
  let stored = 0
  for (const r of rows) if (addHistoryRow(db, r, now)) stored++
  return { stored, reconciliation: rec, first: dayIn(rows[0]!.at, zoneOf(profile)), last: dayIn(rows[rows.length - 1]!.at, zoneOf(profile)) }
}
