/**
 * R17 LEDGER lane: reconciliation against an outside statement (ADR-2 decision 9, amendments A6 and A12; ADR-3 A2).
 *
 * A counterparty's statement is the evidence that the books match the world (decision 3). Its lines are stored as received
 * and matched to register movements by the outside reference (the provider's reference the register recorded at `filled`,
 * or QED's own reference the provider carried). The matcher handles what real statements do: one line settling many
 * movements (a batch), a fee the partner netted, one note covering several fills. What does not match is a break with a
 * kind, an age and a state, and a named rule (server/breaks.ts); nothing here corrects a break, and nothing here can post
 * to a household's books (the module imports no posting function: a test holds that). An operator's adjustment and the
 * named loss account (A6) need two operators (ADR-1 A5), which do not exist yet: they are named in each break's rule.
 *
 * Settling is not correcting (A12): a line that tells us an in-doubt movement went is that movement's step to `filled`,
 * with the line's reference, taken without a person; the outbox row behind it is settled by the outbox's own function.
 * Only the movement's own line settles it (the review of stage 1): a line of the statement of that household's account,
 * moving money the same way, of the same amount and instrument. A return line under its reference settles it as returned,
 * never as paid: nothing is stepped, and its own flow books the return.
 *
 * A movement is expected on its settlement day in the counterparty's own calendar (the paper desks are India's), not on the
 * day it was sent. In `paper` the statements come from the paper desks' own records (`paperRailStatement`,
 * `paperVenueStatement`), and the engine reconciles each household's paper rail and crypto desk statements of each closed
 * day once (`dailyStatements`, from server/register-tick.ts), so the whole path runs end to end today.
 */
import type { Amount } from '../shared/instrument.ts'
import type { Statement, StatementLine } from './ports/statement.ts'
import { DEFAULT_ZONE, zonedInstant, zonedParts } from '../shared/zone.ts'
import { type Break, BREAK_KINDS, type BreakKind, recordBreak, STOPS_NOTHING } from './breaks.ts'
import { AppError, type Db, j, newId, parse } from './core.ts'
import { storeMode } from './mode.ts'
import { currentState, eventsOf, legsOf, type MovementKind, type MovementRow, moveMovement, partyModel } from './movements.ts'
import { sha256hex } from './receipts.ts'
import { assetInstrumentId } from './registry.ts'
import type { ActionRow, Decision, OrderParams } from './types.ts'

export { BREAK_KINDS, type Break, type BreakKind }

// ------------------------------------------------------------------------------------------------ the Statement port, as consumed
// The ADAPTERS lane's port, merged into claude/r14 at cbb5a084 (the local copy this lane kept until then is gone). Re-exported for
// this module's callers.
export type { Statement, StatementLine }

/**
 * The outbox's two steps after a statement (server/outbox.ts on claude/r17-adapters: `settleFromStatement`, `escalateUnsettled`).
 * Until that lane merges this store has no outbox, so nothing is settled there; at the merge the default becomes those two functions.
 */
export interface OutboxSettler { settle(db: Db, provider: string, lines: readonly StatementLine[], now: number): string[]; escalate(db: Db, provider: string, coveredUntil: number, now: number): string[] }
export const NO_OUTBOX: OutboxSettler = { settle: () => [], escalate: () => [] }

// ------------------------------------------------------------------------------------------------ the counterparty's calendar

/** A counterparty's statements are dated in its own calendar: India's for the paper desks, but for the US and Hong Kong desks. */
const STATEMENT_ZONES: Readonly<Record<string, string>> = { 'paper-us-exchange': 'America/New_York', 'paper-cnhk': 'Asia/Hong_Kong' }
export const statementZone = (counterparty: string): string => STATEMENT_ZONES[counterparty] ?? DEFAULT_ZONE
/** The counterparty's calendar day of an instant. */
export const statementDate = (counterparty: string, ms: number): string => zonedParts(ms, statementZone(counterparty)).date
const shiftDay = (d: string, days: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
/** The instant a day begins in the counterparty's calendar. */
const dayStart = (counterparty: string, d: string): number => zonedInstant(d, '00:00', statementZone(counterparty))
const dayMs = (d: string): number => Date.parse(`${d}T00:00:00Z`)

// ------------------------------------------------------------------------------------------------ what the register expects to see

/** Each movement of a counterparty that should appear on its statement, and how. */
interface Expected { movement: MovementRow; ref: string | null; qedRef: string; direction: 'in' | 'out'; amount: bigint; instrument: string; date: string; economicId: string | null; batch: string | null }
/** An in-doubt movement with money in the statement's instrument, and the line that would be its own. */
interface Doubt { movement: MovementRow; direction: 'in' | 'out'; amount: bigint }

/**
 * The money a movement moved that the counterparty's statement of this instrument shows: the net of its legs in that instrument
 * at the household's holders other than the counterparty itself (a sum the venue owes is its own record, not money moved), and
 * not in transit or tax at source. Positive: money came in to the household; negative: it went out. A movement sent through a rail
 * (a payment, a fund purchase, a payment abroad) is counted up to the step that put its money in transit: that is what the rail
 * carried. Where it lands afterwards inside the household (a goal's set-aside, the fixed deposit) is not on the rail's statement.
 */
function cashMoved(db: Db, m: MovementRow, instrument: string, counterparty: string): bigint {
  let net = 0n
  for (const e of eventsOf(db, m.id)) {
    const legs = legsOf(e.legs_json)
    for (const l of legs) if (l.holder !== counterparty && !['transit', 'tax', null].includes(partyModel(l.holder)) && (assetInstrumentId(l.asset) ?? l.asset) === instrument) net += l.amount
    if (legs.some((l) => partyModel(l.holder) === 'transit' && l.amount > 0n)) break // on the rail: the rest happens inside the household
  }
  return net
}

/**
 * What a statement of `counterparty` in `instrument` from `from` to `to` should show. `household`: the statement is of that
 * household's account (only its movements are expected), or null for an account of no one household (all of them). The
 * in-doubt movements are every household's, so a line naming another household's is recognised as not this one's.
 */
function expected(db: Db, counterparty: string, instrument: string, from: string, to: string, household: string | null): { items: Expected[]; inDoubt: Doubt[]; returned: MovementRow[] } {
  const items: Expected[] = [], inDoubt: Doubt[] = [], returned: MovementRow[] = []
  // A household's statement reads that household's movements at the counterparty and every movement there whose newest step is in
  // doubt (any household's: a line under another household's in-doubt reference is that break, below). Every other movement at the
  // counterparty is skipped by the loop without effect, so the result is the same, and a statement costs its own household's
  // history, not the register's (R17, 14 Dec: reading every movement the counterparty ever had made each household's daily statement
  // cost the whole register, about 550 ms in one transaction at 1,200 households of 30 entries, holding the engine's one writer).
  // Both halves are read through an index: the register's own (user_id, source, source_key), and movement_events_in_doubt.
  const rows = household === null
    ? db.all<MovementRow>('SELECT * FROM movements WHERE counterparty = ? ORDER BY opened_ord', counterparty)
    : db.all<MovementRow>(`SELECT * FROM movements WHERE user_id = ? AND counterparty = ?
        UNION SELECT * FROM movements WHERE counterparty = ? AND id IN (SELECT e.movement_id FROM movement_events e WHERE e.state = 'in-doubt'
          AND e.ord = (SELECT MAX(x.ord) FROM movement_events x WHERE x.movement_id = e.movement_id))
        ORDER BY opened_ord`, household, counterparty, counterparty)
  for (const m of rows) {
    const ev = eventsOf(db, m.id), state = currentState(db, m.id)
    if (state === 'in-doubt') {
      const net = cashMoved(db, m, instrument, counterparty)
      if (net !== 0n) inDoubt.push({ movement: m, direction: net > 0n ? 'in' : 'out', amount: net < 0n ? -net : net })
      continue
    }
    if (household !== null && m.user_id !== household) continue
    // returned before it settled: the money never left, so no line is expected; a line for it is A6's case, named below
    if (db.get(`SELECT 1 FROM movements WHERE compensates = ? AND comp_type = 'payment-returned'`, m.id)) { returned.push(m); continue }
    // the settlement day: the booked step's effective time (the rail's settlement, the venue's fill), or the filled step's until it is booked
    const out = ev.find((e) => e.state === 'booked') ?? ev.find((e) => e.state === 'filled')
    if (!out || m.compensates) continue // a compensation is matched beside its original, below
    const date = statementDate(counterparty, out.effective_at)
    if (date < from || date > to) continue
    const ref = ev.find((e) => e.outside_ref)?.outside_ref ?? null
    const batch = parse<{ batch?: string }>(ev.find((e) => e.state === 'filled')?.detail_json, {}).batch ?? null
    const net = cashMoved(db, m, instrument, counterparty)
    if (net !== 0n) items.push({ movement: m, ref, qedRef: m.source_key, direction: net > 0n ? 'in' : 'out', amount: net < 0n ? -net : net, instrument, date, economicId: m.economic_id, batch })
    // a reversal the counterparty made shows as money coming back under the original's reference
    for (const c of db.all<MovementRow>(`SELECT * FROM movements WHERE compensates = ? AND comp_type = 'payment-reversed'`, m.id)) {
      const ce = eventsOf(db, c.id)[0]!, cdate = statementDate(counterparty, ce.effective_at)
      const back = cashMoved(db, c, instrument, counterparty)
      if (back !== 0n && cdate >= from && cdate <= to) items.push({ movement: c, ref: ref ? `${ref}:reversal` : null, qedRef: m.source_key, direction: back > 0n ? 'in' : 'out', amount: back < 0n ? -back : back, instrument, date: cdate, economicId: c.economic_id, batch: null })
    }
  }
  return { items, inDoubt, returned }
}

// ------------------------------------------------------------------------------------------------ storing what was received

function store(db: Db, counterparty: string, s: Statement, source: 'paper-desk' | 'simulator' | 'provider', now: number): string {
  const body = { counterparty, s: { ...s, opening: { ...s.opening, minor: s.opening.minor.toString() }, closing: { ...s.closing, minor: s.closing.minor.toString() }, lines: s.lines.map((l) => ({ ...l, amount: { ...l.amount, minor: l.amount.minor.toString() }, fee: l.fee ? { ...l.fee, minor: l.fee.minor.toString() } : null })) } }
  const digest = sha256hex(j(body))
  const have = db.get<{ id: string }>('SELECT id FROM outside_statements WHERE digest = ?', digest)
  if (have) return have.id
  const id = newId('stm', now)
  db.tx(() => {
  db.run(`INSERT INTO outside_statements (id, counterparty, provider_statement_id, account, period_from, period_to, instrument, exponent, opening_text, closing_text, received_at, source, digest, received_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, counterparty, s.providerStatementId, s.account, s.from, s.to, s.opening.instrument, s.opening.exponent, s.opening.minor.toString(), s.closing.minor.toString(), now, source, digest, storeMode(db))
  s.lines.forEach((l, i) => db.run(`INSERT INTO outside_statement_lines (statement_id, line_no, reference, qed_reference, batch_id, posted_on, value_date, direction, instrument, exponent, amount_text, fee_text, description, line_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, i + 1, l.reference, l.qedReference, l.batchId, l.postedOn, l.valueDate, l.direction, l.amount.instrument, l.amount.exponent, l.amount.minor.toString(), l.fee ? l.fee.minor.toString() : null, l.description, l.kind ?? 'payment'))
  })
  return id
}

// ------------------------------------------------------------------------------------------------ matching

export interface ReconResult { statementId: string; matched: number; breaks: Break[]; settledInDoubt: string[]; returnedInDoubt: string[]; outboxSettled: string[]; outboxEscalated: string[] }
/** `household`: whose account the statement is (only its in-doubt movements can be settled by it); null or absent: no one household's. */
export interface ReconOptions { now: number; source?: 'paper-desk' | 'simulator' | 'provider'; outbox?: OutboxSettler; provider?: string; lateAfterDays?: number; household?: string | null }

/** Reconcile one statement of one counterparty with the register. Stores it, matches it, records every break; corrects nothing. */
export function reconcileStatement(db: Db, counterparty: string, s: Statement, o: ReconOptions): ReconResult {
  const outbox = o.outbox ?? NO_OUTBOX, late = BigInt(o.lateAfterDays ?? 2), household = o.household ?? null, instrument = s.opening.instrument
  return db.tx(() => {
    const statementId = store(db, counterparty, s, o.source ?? 'provider', o.now)
    const { items, inDoubt, returned } = expected(db, counterparty, instrument, s.from, s.to, household)
    const here = (m: MovementRow): boolean => household === null || m.user_id === household
    const unsettled = new Set(inDoubt.filter((x) => here(x.movement))) // the in-doubt movements this statement covers
    const settledNow = new Map<string, MovementRow>() // settled by a line above: a return line under it below is named
    const taken = new Set<Expected>(), breaks: Break[] = [], settledInDoubt: string[] = [], returnedInDoubt: string[] = []
    let matched = 0
    const note = (lineNo: number, movementId: string, how: string): void => { db.tx(() => db.run('INSERT INTO recon_matches (statement_id, line_no, movement_id, how, matched_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', statementId, lineNo, movementId, how, o.now)) }
    const match = (lineNo: number, xs: Expected[], how: string): void => { for (const x of xs) { taken.add(x); note(lineNo, x.movement.id, how) } matched++ }
    s.lines.forEach((l, i) => {
      const lineNo = i + 1, amt = l.amount.minor, fee = l.fee?.minor ?? 0n, isReturn = l.kind === 'return'
      // an in-doubt movement this line names by QED's own reference (A12): settled only by its own line
      const named = l.qedReference === null ? [] : inDoubt.filter((x) => x.movement.source_key === l.qedReference)
      if (named.length) {
        const mine = named.filter((x) => here(x.movement)), x = mine[0] ?? named[0]!
        const problems: string[] = []
        if (household === null) problems.push('the statement is of an account of no one household, so it cannot say whose movement it is')
        else if (!mine.length) problems.push('the statement is of another household\'s account')
        else if (mine.length > 1) problems.push('two of the household\'s in-doubt movements carry that reference')
        if (l.direction !== (isReturn ? (x.direction === 'out' ? 'in' : 'out') : x.direction)) problems.push(`the line moves money the other way (${l.direction}${isReturn ? ', a return' : ''})`)
        if (l.amount.instrument !== instrument) problems.push('the line is in another instrument')
        if (l.amount.exponent !== s.opening.exponent) problems.push(`the line's exponent (${l.amount.exponent}) is not the statement's (${s.opening.exponent})`)
        // a fee counts toward the amount only when it is in the same instrument and exponent as the line and is not negative
        const feeOk = l.fee !== null && l.fee.instrument === l.amount.instrument && l.fee.exponent === l.amount.exponent && l.fee.minor >= 0n
        if (l.fee !== null && !feeOk) problems.push('the line\'s fee is in another instrument or exponent, or is negative')
        if (amt !== x.amount && !(feeOk && amt + fee === x.amount)) problems.push(`the line's amount (${amt}) is not the movement's (${x.amount})`)
        for (const y of named) unsettled.delete(y) // the statement has a line under its reference: if not its own, it is that break, not this one
        if (problems.length) {
          breaks.push({ kind: 'in-doubt-mismatch', movementId: x.movement.id, lineNo, asset: x.movement.asset_id, amount: amt, detail: `line ${lineNo} (${l.reference}) carries the reference of ${l.qedReference}, in doubt, but ${problems.join(' and ')}: nothing is settled` })
          return
        }
        inDoubt.splice(inDoubt.indexOf(x), 1)
        if (isReturn) {
          note(lineNo, x.movement.id, 'returned'); returnedInDoubt.push(x.movement.id); matched++
          breaks.push({ kind: 'in-doubt-returned', movementId: x.movement.id, lineNo, asset: x.movement.asset_id, amount: amt, detail: `${l.qedReference} was in doubt; the statement shows it came back (${l.reference}): settled as returned, never as paid, and booked by its own flow` })
          return
        }
        moveMovement(db, x.movement.id, { state: 'filled', at: o.now, outsideRef: l.reference, detail: { settledBy: 'statement', statement: statementId, line: lineNo } })
        settledInDoubt.push(x.movement.id); settledNow.set(l.qedReference!, x.movement)
        note(lineNo, x.movement.id, 'settled-in-doubt'); matched++
        return
      }
      // a return of a movement a line above settled: it went, and came back; its flow books the return
      const back = isReturn && l.qedReference !== null ? settledNow.get(l.qedReference) : undefined
      if (back) {
        note(lineNo, back.id, 'returned'); returnedInDoubt.push(back.id); matched++
        breaks.push({ kind: 'in-doubt-returned', movementId: back.id, lineNo, asset: back.asset_id, amount: amt, detail: `${l.qedReference} was in doubt; this statement shows it paid and then returned (${l.reference}): its own flow books the return` })
        return
      }
      const same = (x: Expected): boolean => x.direction === l.direction && x.instrument === l.amount.instrument
      const byRef = items.filter((x) => same(x) && ((x.ref !== null && x.ref === l.reference) || (l.qedReference !== null && x.qedRef === l.qedReference && x.movement.kind !== 'fill')))
      if (byRef.length) {
        const free = byRef.filter((x) => !taken.has(x))
        if (!free.length) { breaks.push({ kind: 'duplicate', movementId: byRef[0]!.movement.id, lineNo, asset: byRef[0]!.movement.asset_id, amount: amt, detail: `line ${lineNo} (${l.reference}) shows a movement already matched` }); return }
        const x = free[0]!
        if (amt === x.amount) match(lineNo, [x], 'reference')
        else if (l.fee !== null && amt + fee === x.amount) match(lineNo, [x], 'netted-fee')
        else { taken.add(x); breaks.push({ kind: 'amount', movementId: x.movement.id, lineNo, asset: x.movement.asset_id, amount: amt - x.amount, detail: `${x.qedRef}: the books moved ${x.amount}, the statement ${amt}${l.fee ? ` with a fee of ${fee}` : ''} (off by ${amt - x.amount} minor units)` }) }
        if (dayMs(l.postedOn) > dayMs(x.date) + Number(late) * 86_400_000) breaks.push({ kind: 'late', movementId: x.movement.id, lineNo, asset: x.movement.asset_id, amount: null, detail: `${x.qedRef} was booked on ${x.date} and posted by the counterparty on ${l.postedOn}` })
        return
      }
      if (l.batchId !== null) {
        const members = items.filter((x) => same(x) && !taken.has(x) && x.batch === l.batchId)
        const sum = members.reduce((t, x) => t + x.amount, 0n)
        if (members.length && (sum === amt || (l.fee !== null && sum === amt + fee))) { match(lineNo, members, 'batch'); return }
        breaks.push({ kind: 'batch-mismatch', movementId: null, lineNo, asset: null, amount: amt - sum, detail: `batch ${l.batchId}: ${members.length} movements sum to ${sum}, the line is ${amt}` })
        return
      }
      // a note covering several fills: the order's economic id, carried as QED's reference, for all of them at once
      const fills = l.qedReference === null ? [] : items.filter((x) => same(x) && !taken.has(x) && x.movement.kind === 'fill' && x.economicId === l.qedReference)
      if (fills.length) {
        const sum = fills.reduce((t, x) => t + x.amount, 0n)
        if (sum === amt || (l.fee !== null && sum === amt + fee)) { match(lineNo, fills, 'note'); return }
        breaks.push({ kind: 'note-mismatch', movementId: null, lineNo, asset: null, amount: amt - sum, detail: `the note for ${l.qedReference} covers ${fills.length} fills summing to ${sum}; the line is ${amt}` })
        return
      }
      const gone = l.qedReference === null || l.direction !== 'out' ? undefined : returned.find((m) => m.source_key === l.qedReference)
      if (gone) { breaks.push({ kind: 'succeeded-after-return', movementId: gone.id, lineNo, asset: gone.asset_id, amount: amt, detail: `${gone.source_key} was returned in the books; the statement shows it paid (${l.reference})` }); return }
      const twin = items.find((x) => same(x) && !taken.has(x) && x.amount === amt && x.date === l.postedOn)
      if (twin) { breaks.push({ kind: 'wrong-reference', movementId: twin.movement.id, lineNo, asset: twin.movement.asset_id, amount: amt, detail: `line ${lineNo} (${l.reference}) has the amount and day of ${twin.qedRef} under another reference` }); taken.add(twin); return }
      breaks.push({ kind: 'extra', movementId: null, lineNo, asset: null, amount: amt, detail: `line ${lineNo} (${l.reference}, ${l.direction} ${amt}) matches nothing in the register` })
    })
    for (const x of items) if (!taken.has(x)) breaks.push({ kind: 'missing', movementId: x.movement.id, lineNo: null, asset: x.movement.asset_id, amount: x.amount, detail: `${x.qedRef} (${x.direction} ${x.amount}, ${x.date}) is not on the statement` })
    const covered = dayStart(counterparty, shiftDay(s.to, 1)) // the statement covers until its last day ends, in the counterparty's calendar
    for (const { movement: m } of unsettled) {
      const since = db.get<{ at: number }>(`SELECT at FROM movement_events WHERE movement_id = ? AND state = 'in-doubt' ORDER BY ord DESC LIMIT 1`, m.id)!.at
      if (since < covered) breaks.push({ kind: 'in-doubt-unsettled', movementId: m.id, lineNo: null, asset: m.asset_id, amount: BigInt(m.amount_text), detail: `${m.source_key} has been in doubt since ${statementDate(counterparty, since)}; the statement to ${s.to} has no line for it` })
    }
    for (const b of breaks) recordBreak(db, counterparty, statementId, [counterparty, statementId, b.kind, b.movementId, b.lineNo], b, o.now)
    const provider = o.provider ?? counterparty
    return { statementId, matched, breaks, settledInDoubt, returnedInDoubt, outboxSettled: outbox.settle(db, provider, s.lines, o.now), outboxEscalated: outbox.escalate(db, provider, covered, o.now) }
  })
}

// ------------------------------------------------------------------------------------------------ what an old break stops (decision 9)

/**
 * The kinds a break never stops: protective sales, refunds and every movement that brings money in (decision 9; ADR-1 A5).
 * This is the break's rule only: in a sandbox or live store the money mode still closes what needs a partner, returns included
 * (server/mode.ts ledgerRefusal, through the ledger's `post`).
 */
const NEVER_STOPPED: readonly MovementKind[] = ['salary', 'savings-interest', 'coupon', 'money-in', 'escrow-earning', 'sale-settlement', 'cnhk-settlement', 'payment-returned', 'payment-reversed', 'dispute-refund', 'fund-purchase-returned', 'chain-reorg', 'opening-baseline']
/**
 * Whether an unresolved break older than `ageMs` on this counterparty stops a NEW movement of this kind: only new outgoing movements
 * with that counterparty. A sale (a protective one included), a refund and money arriving are never stopped, and a break that is no
 * money question (a late posting) stops nothing. Asked where every outgoing movement starts (`outgoingStop`, below).
 */
export function oldBreakStops(db: Pick<Db, 'get'>, counterparty: string, kind: MovementKind, side: 'buy' | 'sell' | null, now: number, ageMs: number): string | null {
  if (NEVER_STOPPED.includes(kind) || side === 'sell') return null
  const b = db.get<{ id: string; kind: string; found_at: number }>(`SELECT b.id, b.kind, b.found_at FROM recon_breaks b WHERE b.counterparty = ? AND b.found_at <= ? AND b.kind NOT IN (${STOPS_NOTHING.map(() => '?').join(', ')})
    AND NOT EXISTS (SELECT 1 FROM recon_break_events e WHERE e.break_id = b.id AND e.state IN ('settled', 'resolved')) ORDER BY b.found_at LIMIT 1`, counterparty, now - ageMs, ...STOPS_NOTHING)
  return b ? `An unresolved ${b.kind} break on ${counterparty} (${b.id}) is older than allowed: new outgoing movements on it wait until it is resolved.` : null
}

/** How old an unresolved break must be before it stops new outgoing movements with its counterparty: one statement cycle. */
export const OLD_BREAK_AGE_MS = 24 * 3600_000
const OUTGOING_WORDS: Readonly<Record<string, string>> = {
  'paper-rail': 'payments through the paper bank', 'paper-fx-desk': 'conversions at the exchange desk', 'paper-abroad': 'payments abroad',
  'paper-crypto': 'purchases at the crypto desk', 'paper-mf': 'fund purchases', 'paper-exchange': 'purchases on the exchange', 'paper-gsec': 'purchases of bills and bonds',
  'paper-us-exchange': 'purchases of US shares', 'paper-cnhk': 'purchases at the China and Hong Kong desk',
}
/**
 * The stop is OFF unless QED_BREAK_STOP=on (round 2 review M1): nothing yet marks a break resolved, so one old break would pause a rail
 * for every household for good. Turn it on only once an operator can resolve breaks (recorded in docs/handoff/R17-PRODUCTION-READINESS.md).
 */
export const outgoingStopOn = (): boolean => process.env.QED_BREAK_STOP === 'on'
/** The one question every place where an outgoing movement starts asks (decision 9): null, or the plain words that stop it. */
export function outgoingStop(db: Pick<Db, 'get'>, counterparty: string, kind: MovementKind, side: 'buy' | 'sell' | null, now: number): string | null {
  if (!outgoingStopOn()) return null
  if (oldBreakStops(db, counterparty, kind, side, now, OLD_BREAK_AGE_MS) === null) return null
  return `New ${OUTGOING_WORDS[counterparty] ?? 'movements of this kind'} are paused: QED's records and the statement for them disagree, and the difference has not been resolved. Nothing was sent or set aside. Money coming in, refunds and protective sales go on as usual.`
}
/** A desk's form of the question: refused with the plain words, before any approval is used or any money moves. */
export function assertNoOutgoingStop(db: Pick<Db, 'get'>, counterparty: string, kind: MovementKind, side: 'buy' | 'sell' | null, now: number): void {
  const why = outgoingStop(db, counterparty, kind, side, now)
  if (why) throw new AppError(409, 'outgoing_paused', why)
}
/**
 * The action engine's form (server/execute.ts plan): a named check beside the policy's own, so a refusal reads like any other.
 * A sale is never stopped: the floor and protective selling only ever sell, and an emergency stop lets only those through.
 */
export function withOutgoingStop(db: Pick<Db, 'get'>, a: Pick<ActionRow, 'kind' | 'venue' | 'params'>, d: Decision, now: number): Decision {
  if (a.kind === 'order' && (a.params as OrderParams).side === 'sell') return d
  const kind: MovementKind = a.kind === 'payment' ? 'payment' : a.venue === 'paper-mf' ? 'fund-purchase' : 'fill'
  const words = outgoingStop(db, a.venue, kind, a.kind === 'order' ? 'buy' : null, now)
  return words === null ? d : { ...d, allowed: false, needsApproval: false, checks: [...d.checks, { name: 'no-old-break-on-counterparty', ok: false, detail: words }] }
}

// ------------------------------------------------------------------------------------------------ the paper desks' statements

const amountOf = (db: Pick<Db, 'get'>, asset: string, minor: bigint): Amount => ({ instrument: assetInstrumentId(asset) ?? asset, exponent: db.get<{ scale: number }>('SELECT scale FROM assets WHERE id = ?', asset)?.scale ?? 2, minor })
/** A paper statement's own id: of one household's account when `household` is given, else of the desk's whole book. */
export const paperStatementId = (counterparty: string, asset: string, from: string, to: string, household?: string | null): string => `${counterparty}:${asset}:${from}:${to}${household ? `:${household}` : ''}`

/** The paper rail's own statement of its payments for one asset and period, from its book (pv_payments): one household's account, or all. */
export function paperRailStatement(db: Db, asset: string, from: string, to: string, household?: string | null): Statement {
  const lines: StatementLine[] = [], day = (ms: number): string => statementDate('paper-rail', ms)
  for (const p of db.all<{ client_ref: string; reference: string | null; state: string; amount: number; meta_json: string; updated_at: number; created_at: number; user_id: string }>(`SELECT p.client_ref, p.reference, p.state, p.amount, p.meta_json, p.updated_at, p.created_at, p.user_id FROM pv_payments p${household ? ' WHERE p.user_id = ?' : ''} ORDER BY p.created_at, p.id`, ...(household ? [household] : []))) { // one household's statement reads that household's payments (index pv_payments_user), not every household's (R17, 14 Dec)
    if (household && p.user_id !== household) continue
    const home = db.get<{ asset_id: string }>(`SELECT asset_id FROM accounts WHERE user_id = ? AND code = 'bank'`, p.user_id)?.asset_id
    if (home !== asset || !p.reference) continue
    const meta = parse<{ settledAt?: number }>(p.meta_json, {})
    const paidAt = typeof meta.settledAt === 'number' ? meta.settledAt : p.state === 'settled' ? p.updated_at : null
    if ((p.state === 'settled' || p.state === 'reversed') && paidAt !== null && day(paidAt) >= from && day(paidAt) <= to) {
      lines.push({ reference: p.reference, qedReference: p.client_ref, batchId: null, postedOn: day(paidAt), valueDate: day(paidAt), direction: 'out', amount: amountOf(db, asset, BigInt(p.amount)), fee: null, description: 'Payment' })
    }
    if (p.state === 'reversed' && day(p.updated_at) >= from && day(p.updated_at) <= to) {
      lines.push({ reference: `${p.reference}:reversal`, qedReference: p.client_ref, batchId: null, postedOn: day(p.updated_at), valueDate: day(p.updated_at), direction: 'in', amount: amountOf(db, asset, BigInt(p.amount)), fee: null, description: 'Payment reversed', kind: 'return' })
    }
  }
  const zero = amountOf(db, asset, 0n)
  return { providerStatementId: paperStatementId('paper-rail', asset, from, to, household), account: household ? `paper-rail:${asset}:${household}` : `paper-rail:${asset}`, from, to, opening: zero, closing: zero, lines }
}

/**
 * A paper venue's own statement of the money each fill moved, from its book (pv_fills), one line per fill: one household's account,
 * or all. Stage 1 gives it for the crypto desk, whose money moves at the fill (a buy pays its price, fee and tax; a sale is paid
 * its price less its fee and the tax withheld). A venue that pays a sale later (T+1) shows the payout on its own day: stage 2.
 */
export function paperVenueStatement(db: Db, venue: string, asset: string, from: string, to: string, household?: string | null): Statement {
  if (venue !== 'paper-crypto') throw new Error(`A paper statement of ${venue} is stage 2: its sales are paid on a later day.`)
  const lines: StatementLine[] = [], day = (ms: number): string => statementDate(venue, ms)
  for (const f of db.all<{ id: string; side: string; ts: number; amount: number; fee: number; tax: number; client_ref: string; user_id: string }>(`SELECT f.id, f.side, f.ts, f.amount, f.fee, f.tax, o.client_ref, f.user_id FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.venue = ?${household ? ' AND f.user_id = ?' : ''} ORDER BY f.ts, f.id`, venue, ...(household ? [household] : [])) /* one household's fills only (index pv_fills_user; R17, 14 Dec) */) {
    if ((household && f.user_id !== household) || day(f.ts) < from || day(f.ts) > to) continue
    const gross = BigInt(f.amount), costs = BigInt(f.fee) + BigInt(f.tax)
    lines.push({ reference: f.id, qedReference: f.client_ref, batchId: null, postedOn: day(f.ts), valueDate: day(f.ts), direction: f.side === 'buy' ? 'out' : 'in', amount: amountOf(db, asset, f.side === 'buy' ? gross + costs : gross - costs), fee: null, description: f.side === 'buy' ? 'Bought' : 'Sold' })
  }
  const zero = amountOf(db, asset, 0n)
  return { providerStatementId: paperStatementId(venue, asset, from, to, household), account: household ? `${venue}:${asset}:${household}` : `${venue}:${asset}`, from, to, opening: zero, closing: zero, lines }
}

// ------------------------------------------------------------------------------------------------ once a day (decision 9)

/** The counterparties the engine reconciles daily in paper: those whose statements are built (stage 1). */
const DAILY: readonly { counterparty: string; asset: (db: Db, household: string) => string | null; build: (db: Db, asset: string, day: string, household: string) => Statement }[] = [
  { counterparty: 'paper-rail', asset: (db, h) => db.get<{ a: string }>(`SELECT asset_id a FROM accounts WHERE user_id = ? AND code = 'bank'`, h)?.a ?? null, build: (db, a, d, h) => paperRailStatement(db, a, d, d, h) },
  { counterparty: 'paper-crypto', asset: () => 'INR', build: (db, a, d, h) => paperVenueStatement(db, 'paper-crypto', a, d, d, h) },
]
/** How long after a day ends its statements are taken: the day's late bookings are in by then. */
export const STATEMENT_GRACE_MS = 2 * 3600_000
/** How many closed days back a pass looks, so a day the engine was down for is still reconciled (a month: nothing is dropped without a word before that). */
const LOOKBACK_DAYS = 31

/**
 * Reconcile the statements of each closed day not yet reconciled: per counterparty above, per household with a step with it that
 * day or a movement with it in doubt, one statement of that household's account. At most `limit` per call (the engine's pass calls
 * it each minute), each once: a statement already stored for that household and day is not taken again.
 */
export function dailyStatements(db: Db, now: number, o: { limit?: number; reconcile?: typeof reconcileStatement } = {}): { reconciled: string[]; breaks: number; failed: { statementId: string; why: string }[] } {
  const limit = o.limit ?? 10, reconciled: string[] = [], failed: { statementId: string; why: string }[] = [], run = o.reconcile ?? reconcileStatement
  let breaks = 0
  for (const c of DAILY) {
    const open = statementDate(c.counterparty, now - STATEMENT_GRACE_MS) // the newest day not yet closed with its grace
    const doubting = db.all<{ user_id: string; id: string }>(`SELECT DISTINCT m.user_id, m.id FROM movements m JOIN movement_events e ON e.movement_id = m.id WHERE m.counterparty = ? AND e.state = 'in-doubt'`, c.counterparty)
      .filter((m) => currentState(db, m.id) === 'in-doubt').map((m) => m.user_id)
    const days = Array.from({ length: LOOKBACK_DAYS }, (_, i) => { const day = shiftDay(open, -(i + 1)); return { day, from: dayStart(c.counterparty, day), to: dayStart(c.counterparty, shiftDay(day, 1)) } })
    // R17 round I (I-ENGINE): the households with a step with this counterparty on each day looked back, read from the register ONCE
    // and put into the days by the same day boundaries. Before, one scan of the register per day (62 a call for the two
    // counterparties: 4 s, once 18 s, at 10,000 households, each minute on the engine's thread, which held its loop that long).
    const activeOn = new Map<string, Set<string>>()
    for (const s of db.all<{ user_id: string; eff: number }>('SELECT DISTINCT m.user_id, e.effective_at eff FROM movements m JOIN movement_events e ON e.movement_id = m.id WHERE m.counterparty = ? AND e.effective_at >= ? AND e.effective_at < ?', c.counterparty, days.at(-1)!.from, days[0]!.to)) {
      const d = days.find((x) => s.eff >= x.from && s.eff < x.to)
      if (d) { const set = activeOn.get(d.day) ?? new Set<string>(); set.add(s.user_id); activeOn.set(d.day, set) }
    }
    for (const { day } of days) {
      const active = [...(activeOn.get(day) ?? [])]
      for (const h of [...new Set([...active, ...doubting])].sort()) {
        if (!db.get('SELECT 1 FROM users WHERE id = ?', h)) continue // a purged household's rows (server/movements.ts pseudonymiseRegister): no account, no statement
        const asset = c.asset(db, h)
        if (asset === null || db.get('SELECT 1 FROM outside_statements WHERE provider_statement_id = ?', paperStatementId(c.counterparty, asset, day, day, h))) continue
        if (reconciled.length >= limit) return { reconciled, breaks, failed }
        // one statement that throws is named and the rest go on (it is taken again on a later pass: nothing was stored for it)
        try {
          const r = run(db, c.counterparty, c.build(db, asset, day, h), { now, source: 'paper-desk', household: h })
          reconciled.push(r.statementId); breaks += r.breaks.length
        } catch (e) { failed.push({ statementId: paperStatementId(c.counterparty, asset, day, day, h), why: e instanceof Error ? e.message : String(e) }) }
      }
    }
  }
  return { reconciled, breaks, failed }
}
