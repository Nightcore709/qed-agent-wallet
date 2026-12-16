/**
 * Authority enforcement. Every action passes decide() immediately before it is submitted to a venue. The decision is
 * a pure function of recorded state: the program's signed authority, the ledger, recorded prices and their age.
 * No model output and nothing the interface claims is an input here.
 */
import { approvalLapsed, LAPSED_TEXT, type Approval } from './approvals.ts'
import { actionMatchesDocument, type ApprovalForProof, approvalProof, approvalProofById, programAuthorityProof } from './approval-proof.ts'
import { mandateVerdict } from './commerce-mandate.ts'
import { simServices } from './commerce-sim.ts'
import { type Db, parse, whenIst } from './core.ts'
import { tryReadApprovalDocument } from './document-versions.ts'
import { repeatOf, repeatWords } from './duplicates.ts'
import { getProfile } from './household.ts'
import { available, balance } from './ledger.ts'
import { dayStart, HORIZON_DAYS, monthStart, programUsage, runsCounted, runUsage, staysLiquid } from './liquidity.ts'
import { freshness } from './market.ts'
import { holdFor, isThirdParty, payeeByHandle } from './new-payee.ts'
import { riskChecks } from './risk/assess.ts' // R17 RISK hook
import { type Instrument, instrument, US_CURATED_IDS } from './registry.ts'
import { householdHome } from './home-currency.ts'
import { countedUsd, translateUsd, US_HAIRCUT_WORDS, US_HOME_REASON, usCashAccount, usHomeOk } from './us-money.ts'
import { isUsVenue, US_ORDER_CAP_CENTS } from './us-equities.ts'
import { usPriceState } from './us-prices.ts'
import { type Currency, currencyInstrument, money as moneyOfCur, moneyText as curText } from '../shared/currency.ts'
import type { ActionRow, Authority, Check, Ctx, Decision, OrderParams, PaymentParams } from './types.ts'
import { billCounted, buyAtRisk, type DueLater, dueLater, limitFor, worstCase } from './valuation.ts'
import { mulDiv, notional, parsePrice, priceToNumber } from '../shared/fixed.ts'
import { homeMoneyMinor, homeUnits } from '../shared/home-money.ts'
import { dayText, istDay } from '../shared/day-text.ts'
import { closedText, DATA_LABEL, isSecurity, sessionOf } from './securities.ts'
import { payoutAt } from './withdrawal.ts'
import { authorityOrNull, readAuthority, tryReadAuthority } from './document-versions.ts' // R17 EXCHANGE (review M2): the one door for an authority
import { FIGURES_NOT_EXACT, figuresExact } from './exact-figures.ts'

const big = (s: string | undefined): bigint => BigInt(s ?? '0')
/** A sum in the text of a check, always to the paisa, through the one formatter (shared/money.ts). */

/** Rupee size of an order for caps and funds checks: the stated amount, or quantity at the current ask (buy) or bid (sell). */
export function orderSize(ctx: Ctx, inst: Instrument, p: OrderParams, home: Currency = 'INR'): bigint | null {
  // a US order's size in the household's home currency at the reference rate, rounded up (an upper bound); null when no usable rate
  if (isUsVenue(inst)) {
    const cents = usCents(ctx, inst, p)
    return cents === null ? null : translateUsd(ctx.market, ctx.clock.now(), cents, home, 'ceil').home
  }
  if (p.amount) return big(p.amount)
  if (p.swpPaise) return big(p.swpPaise)
  const type = inst.kind === 'mutual_fund' ? 'nav' : p.side === 'buy' ? 'ask' : 'bid'
  const t = ctx.market.get(inst.id, type)
  if (!t || !p.qty) return null
  return notional(big(p.qty), inst.baseScale, parsePrice(t.price), inst.quoteScale, 'up')
}

/** A US order's size in US cents: the amount stated, or the quantity at the ask (buy) or the bid (sell). */
export function usCents(ctx: Ctx, inst: Instrument, p: OrderParams): bigint | null {
  if (p.amount) return big(p.amount)
  const t = ctx.market.get(inst.id, p.side === 'buy' ? 'ask' : 'bid')
  if (!t || !p.qty) return null
  return notional(big(p.qty), inst.baseScale, parsePrice(t.price), inst.quoteScale, 'up')
}

/** Compare an INR price with an independent source converted through USDT/INR. Returns the divergence in basis points. */
export function crossCheck(ctx: Ctx, inst: Instrument, now: number): { ok: boolean; available: boolean; divergenceBps: number | null; detail: string } {
  const cc = inst.meta.crossCheck
  if (!cc) return { ok: true, available: false, divergenceBps: null, detail: 'No independent price is configured for this instrument.' }
  const refInst = instrument(ctx.db, cc.instrumentId)
  const viaInst = cc.via ? instrument(ctx.db, cc.via) : undefined
  const mid = (i: Instrument): number | null => {
    const b = ctx.market.get(i.id, 'bid'), a = ctx.market.get(i.id, 'ask')
    if (!b || !a || freshness(b, i, now).stale || freshness(a, i, now).stale) return null
    return (priceToNumber(parsePrice(b.price)) + priceToNumber(parsePrice(a.price))) / 2
  }
  const own = mid(inst), ref = refInst ? mid(refInst) : null, via = viaInst ? mid(viaInst) : 1
  if (own === null) return { ok: false, available: false, divergenceBps: null, detail: 'This instrument has no fresh two-sided price.' }
  if (ref === null || via === null) return { ok: false, available: false, divergenceBps: null, detail: `The independent price (${refInst?.name ?? cc.instrumentId}${viaInst ? ` converted through ${viaInst.name}` : ''}) is not fresh.` }
  const implied = ref * via
  const div = Math.abs(own - implied) / implied * 10_000
  // Two prices this function works out (midpoints, one of them converted), set side by side: both to the paisa.
  const priceText = (v: number): string => `₹${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  return { ok: div <= cc.maxDivergenceBps, available: true, divergenceBps: Math.round(div), detail: `${priceText(own)} here against ${priceText(implied)} from ${refInst?.name ?? cc.instrumentId}${viaInst ? ` converted through ${viaInst.name}` : ''}: ${(div / 100).toFixed(2)}% apart; the limit is ${+(cc.maxDivergenceBps / 100).toFixed(2)}%.` }
}

export { programUsage }

export interface ApprovalRow { id: string; user_id: string; purpose: string; subject: string; doc_hash: string; expires_at: number; confirmed_at: number | null; consumed_at: number | null; cancelled_at: number | null; method: string | null }
/**
 * Whether an approval is in force for this subject. R15 (review F-1): also that it is proven by passkey signatures over its
 * exact terms (server/approval-proof.ts), whatever the row says; and, for an owner's order or payment (`acting`), that what
 * is about to be sent is what the approved document says.
 */
export function approvalState(db: Db, userId: string, approvalId: string | null, subject: string, now: number, acting?: { kind: string; venue: string; params: unknown; economic_id: string }): { ok: boolean; detail: string; row?: ApprovalRow } {
  if (!approvalId) return { ok: false, detail: 'No approval is attached.' }
  const a = db.get<ApprovalRow>('SELECT id, user_id, purpose, subject, doc_hash, expires_at, confirmed_at, consumed_at, cancelled_at, method FROM approvals WHERE id = ?', approvalId)
  if (!a || a.user_id !== userId) return { ok: false, detail: 'The approval does not exist for this owner.' }
  if (a.subject !== subject) return { ok: false, detail: 'The approval was given for something else.', row: a }
  if (a.cancelled_at) return { ok: false, detail: 'The approval was withdrawn.', row: a }
  if (!a.confirmed_at) return { ok: false, detail: 'The approval has not been confirmed.', row: a }
  if (a.confirmed_at > a.expires_at) return { ok: false, detail: 'The approval was confirmed after it expired.', row: a }
  if (approvalLapsed(a, now)) return { ok: false, detail: LAPSED_TEXT, row: a }
  const full = db.get<ApprovalForProof>('SELECT * FROM approvals WHERE id = ?', approvalId)!
  const proof = approvalProof(db, full)
  if (!proof.ok) return { ok: false, detail: proof.detail, row: a }
  if (acting && !actionMatchesDocument(full.document, acting)) return { ok: false, detail: 'What is about to be sent is not what the approved document says. Nothing is sent on it.', row: a }
  return { ok: true, detail: `Confirmed by ${a.method ?? 'the owner'}; document ${a.doc_hash.slice(0, 12)}…`, row: a }
}

const ago = (ms: number): string => (ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 3_600_000 ? `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s` : `${(ms / 3_600_000).toFixed(1)} hours`)
const qtyText = (atoms: bigint, inst: Instrument): string => `${(Number(atoms) / 10 ** inst.baseScale).toLocaleString('en-IN', { maximumFractionDigits: inst.baseScale })} ${inst.kind === 'mutual_fund' ? 'units' : inst.base_asset}`

/**
 * R15-FA-35 (the mandate: "If the state changes, the refusal must identify what changed."). What a later refusal on the floor names: the
 * price a buyer pays and the household's worst case, floor and bank balance as they stood, in minor units as decimal text. Kept in the
 * action's own stored decision (actions.policy_json, key `floor`): when an owner's approved action is recorded (execute.ts createAction)
 * and when it is decided (decide, below; `after` is the worst case with the action counted in). Only words read these: no check, no
 * verdict, no receipt. A record without them reads the sentence it read before.
 */
export interface FloorSeen { at: number; price?: string; worst: string; line: string; bank: string; after?: string }
export type Decided = Decision & { floor?: FloorSeen }
/** The figures kept in a stored decision, or undefined when it has none it can rely on (a record made before they were kept). */
export function floorSeenOf(policy: unknown): FloorSeen | undefined {
  const f = (policy as { floor?: Record<string, unknown> } | null | undefined)?.floor
  if (!f || typeof f !== 'object') return undefined
  const minor = (v: unknown): v is string => typeof v === 'string' && /^-?\d+$/.test(v)
  if (!minor(f.worst) || !minor(f.line) || !minor(f.bank)) return undefined
  return { at: Number(f.at) || 0, ...(typeof f.price === 'string' && /^\d+(\.\d+)?$/.test(f.price) ? { price: f.price } : {}), worst: f.worst, line: f.line, bank: f.bank, ...(minor(f.after) ? { after: f.after } : {}) }
}
/** Words and the figures kept for them never decide anything: if working them out fails, the sentence reads as it did before. */
const unlessItThrows = <T>(f: () => T, otherwise: T): T => { try { return f() } catch { return otherwise } }
const seenNow = (w: { gHat: number; line: number; cash: number }, now: number, price: string | undefined, after?: bigint): FloorSeen => ({ at: now, ...(price ? { price } : {}), worst: String(BigInt(w.gHat)), line: String(BigInt(w.line)), bank: String(BigInt(w.cash)), ...(after === undefined ? {} : { after: String(after) }) })
/** The price a buyer pays now: what sellers ask, or a fund's latest NAV. */
const buyPrice = (market: Ctx['market'], inst: Instrument): string | undefined => market.get(inst.id, inst.kind === 'mutual_fund' ? 'nav' : 'ask')?.price
/** The figures as they stand for an action that is being recorded: read by createAction, in the household's own context. */
export function floorSeen(db: Db, market: Ctx['market'], userId: string, kind: string, params: unknown, now: number): FloorSeen {
  const p = kind === 'order' ? (params as OrderParams) : null
  const inst = p && p.side === 'buy' ? instrument(db, p.instrumentId) : undefined
  return seenNow(worstCase(db, market, userId, now, undefined, getProfile(db, userId)), now, inst ? buyPrice(market, inst) : undefined)
}
/**
 * A listing's price in the currency the listing is quoted in: US dollars on the US desk for every household (it is the listing's price,
 * not the household's money, which is what D-265 guards), the household's own otherwise. Through the money formatters, as this file
 * writes every US-dollar figure ("USD 500.05"; the reviewer's gate.r15-review.test.ts reads it so). Exactly: a price finer than the
 * currency's smallest unit is written out in full, never rounded to read like another.
 */
function priceWords(inst: Instrument, price: string, home: Currency): string {
  const us = isUsVenue(inst), cur: Currency = us ? 'USD' : home
  const m = /^(\d+)(?:\.(\d+))?$/.exec(price), places = currencyInstrument(cur).exponent
  const frac = (m?.[2] ?? '').replace(/0+$/, '')
  if (!m || frac.length > places) return `${price} ${homeUnits(cur)}`
  const minor = BigInt(m[1]!) * 10n ** BigInt(places) + BigInt(frac.padEnd(places, '0') || '0')
  return us ? curText(moneyOfCur('USD', minor)) : homeMoneyMinor(minor, cur)
}
/**
 * What changed since: facts, never a guessed cause. The price then and now when both are on record (fell, rose, or unchanged, by the
 * exact prices); the worst case then and now, like for like; the floor and the bank balance when they are not what they were. When the
 * price is exactly unchanged and the worst case is lower, something other than this price changed, and it says so (the worst case is a
 * function of the recorded state, so that is certain) without naming what it cannot see.
 */
function sinceWords(o: { when: string; worstName: string; then: FloorSeen; thenWorst: bigint; nowWorst: bigint; nowLine: bigint; nowBank: bigint; price?: { name: string; now: string | undefined; text: (p: string) => string } }): string {
  let move: 'fell' | 'rose' | 'same' | 'unknown' = 'unknown'
  if (o.price?.now && o.then.price) {
    try { const was = parsePrice(o.then.price), is = parsePrice(o.price.now); move = is < was ? 'fell' : is > was ? 'rose' : 'same' } catch { move = 'unknown' }
  }
  const priceClause = move === 'unknown' ? '' : move === 'same' ? `the price of ${o.price!.name} is unchanged at ${o.price!.text(o.then.price!)}, and ` : `the price of ${o.price!.name} ${move} from ${o.price!.text(o.then.price!)} to ${o.price!.text(o.price!.now!)}, and `
  const worstClause = o.nowWorst === o.thenWorst ? `${o.worstName} is unchanged at ${homeMoneyMinor(o.thenWorst)}` : `${o.worstName} ${o.nowWorst < o.thenWorst ? 'fell' : 'rose'} from ${homeMoneyMinor(o.thenWorst)} to ${homeMoneyMinor(o.nowWorst)}`
  const lineThen = BigInt(o.then.line), bankThen = BigInt(o.then.bank)
  return ` Since ${o.when}, ${priceClause}${worstClause}.`
    + (lineThen !== o.nowLine ? ` Your floor went from ${homeMoneyMinor(lineThen)} to ${homeMoneyMinor(o.nowLine)}.` : '')
    + (bankThen !== o.nowBank ? ` Your bank balance went from ${homeMoneyMinor(bankThen)} to ${homeMoneyMinor(o.nowBank)}.` : move === 'same' && o.nowWorst < o.thenWorst ? ' Something other than this price changed since.' : '')
}

/** An order or payment not started within this time of being asked for is refused, not sent late. */
export const START_BY_MS = 150_000

/**
 * `probeOf`: the id of a real action this one is a changed copy of (an evidence probe). The real action's own use of the
 * limits and of the funds is left out of the sums, so a leg already sent is not counted twice (R14, review C-R6 follow-up).
 */
/** What a purchase of `size` puts at risk under its limit (rounded up, the cautious side): the one formula, used by the engine's floor check and by the order sheet, so they never differ by a unit. */
// one figure for what a buy puts at risk, defined beside the worst case that counts resting buys by it (D-236)
export { atRiskUnderLimit } from './valuation.ts'
import { atRiskUnderLimit } from './valuation.ts'

/**
 * R17 (the floor lane, P8): the second floor check. The first, 'worst-case-stays-above-floor', is unchanged. This one makes the same
 * comparison on the worst case LESS what is on record to fall due after its 30 days and inside the 150 days the reserve looks at
 * (valuation.ts dueLater: bills and instalments, gross). An instruction's action must pass both. An owner's action by hand that fails
 * this one needs its own knowing acknowledgement in the signed document (`acknowledged.belowFloorWithLaterDues`, written by the sheet
 * that showed it); one who knowingly went below the floor on the worst case itself has accepted this figure too. What does not lower
 * the figure (a sale, money in, a payment that changes nothing) is never refused by it. Floor-holding instructions do not read it.
 * (decide() writes the name out where it records the check, so the desk's table of the engine's checks finds it: cn-hk-policy-table.test.ts.)
 */
export const FLOOR_LATER_CHECK = 'worst-case-stays-above-floor-with-later-dues'
/** The second check's sentence, in the shape of the first's: the figure, the floor, what the action does to it, where that leaves it. */
export const floorLaterWords = (later: Pick<DueLater, 'total'>, base: bigint | number, line: bigint | number, how: string, after: bigint | number): string =>
  later.total > 0
    ? `Counting the ${homeMoneyMinor(later.total)} on record that falls due after the next 30 days and within the ${HORIZON_DAYS} days QED looks ahead, your worst case is ${homeMoneyMinor(base)}, floor ${homeMoneyMinor(line)}; ${how}; after: ${homeMoneyMinor(after)}.`
    : `Nothing on record falls due after the next 30 days and within the ${HORIZON_DAYS} days QED looks ahead, so this is your worst case as it stands: ${homeMoneyMinor(base)}, floor ${homeMoneyMinor(line)}; ${how}; after: ${homeMoneyMinor(after)}.`
/** Whether the approved document says the owner was shown, and accepted, going below the floor once what falls due later is counted. An owner's own action only; read apart from the two acknowledgements decide() reads, each check reading its own. */
export function acknowledgedLaterDues(db: Db, a: { origin: string; approval_id: string | null; user_id: string }): boolean {
  if (a.origin !== 'owner' || !a.approval_id) return false
  // through the one door (document-versions.ts: integrity, purpose, version), as decide() reads the other two; one this build cannot read waives nothing
  const row = db.get<Approval>('SELECT * FROM approvals WHERE id = ? AND user_id = ?', a.approval_id, a.user_id)
  const read = row ? tryReadApprovalDocument<{ acknowledged?: { belowFloorWithLaterDues?: unknown } }>(row) : null
  return !!read && !('problem' in read) && read.doc.acknowledged?.belowFloorWithLaterDues === true
}

export function decide(ctx: Ctx, a: ActionRow, now: number, opts: { probeOf?: string } = {}): Decided {
  const { db } = ctx
  const selfId = opts.probeOf ?? a.id
  const checks: Check[] = []
  const add = (name: string, ok: boolean, detail: string, transient = false) => { checks.push({ name, ok, detail, ...(transient && !ok ? { transient: true } : {}) }) }
  const user = db.get<{ stop_at: number | null; stop_protective: number }>('SELECT stop_at, stop_protective FROM users WHERE id = ?', a.user_id)
  const order = a.kind === 'order' ? (a.params as OrderParams) : null
  const pay = a.kind === 'payment' ? (a.params as PaymentParams) : null
  const inst = order ? instrument(db, order.instrumentId) : undefined
  const protective = !!order?.protective && order.side === 'sell'
  const us = !!inst && isUsVenue(inst)
  const home = householdHome(db, a.user_id)
  const usd = (cents: bigint): string => curText(moneyOfCur('USD', cents))
  const isBuy = order?.side === 'buy'
  let needsApproval = false
  // R15-FA-35: the figures kept when this approved action was recorded (a record made at a decision carries `after`; that one does not),
  // and the same figures as this decision finds them. Words only: nothing below decides on them.
  const kept = floorSeenOf(a.policy)
  const approvedAt = kept && kept.after === undefined ? kept : undefined
  let seenAtDecision: FloorSeen | undefined
  // What the owner was shown, and accepted, when they approved an action of their own: that it goes below the floor,
  // that it takes what must stay in the bank. Read from the approved document; an approval that says nothing of
  // either accepted neither.
  const acknowledged = { belowFloor: false, intoReserve: false }
  if (a.origin === 'owner' && a.approval_id) {
    // R17 DOCV (review m3): read through the one door (integrity, purpose, version) before the document is believed; one this build cannot read waives nothing
    const row = db.get<Approval>('SELECT * FROM approvals WHERE id = ? AND user_id = ?', a.approval_id, a.user_id)
    const read = row ? tryReadApprovalDocument<{ acknowledged?: { belowFloor?: unknown; intoReserve?: unknown } }>(row) : null
    const doc = read && !('problem' in read) ? read.doc : {}
    acknowledged.belowFloor = doc.acknowledged?.belowFloor === true
    acknowledged.intoReserve = doc.acknowledged?.intoReserve === true
  }

  // ---- who is asking, and is the authority still in force
  let authority: Authority | null = null
  if (a.origin === 'program') {
    const prog = db.get<{ state: string; live_version: number | null; kind: string }>('SELECT state, live_version, kind FROM programs WHERE id = ? AND user_id = ?', a.program_id, a.user_id)
    const run = db.get<{ version: number }>('SELECT version FROM runs WHERE id = ?', a.run_id)
    const ver = prog && run ? db.get<{ state: string; authority_json: string; params_json: string }>('SELECT state, authority_json, params_json FROM program_versions WHERE program_id = ? AND version = ?', a.program_id, run.version) : undefined
    add('program-active', !!prog && prog.state === 'active', prog ? `The instruction is ${prog.state}.` : 'The instruction no longer exists.')
    add('version-live', !!ver && ver.state === 'live' && prog?.live_version === run?.version, ver ? `Run belongs to version ${run?.version}; live version is ${prog?.live_version ?? 'none'}.` : 'The signed version is missing.')
    authority = ver ? authorityOrNull(ver.authority_json) : null
    // R15 (review F-1): an instruction runs only while the approval that put this version in force is proven by a passkey
    if (prog && run && ver) { const signed = programAuthorityProof(db, a.user_id, a.program_id!, run.version); add('authority-signed', signed.ok, signed.ok ? 'The version in force was signed with a passkey over its exact terms.' : signed.detail) }
    if (authority) {
      add('authority-in-date', authority.expiresAt > now, `Its authority ends ${whenIst(authority.expiresAt)}.`)
      if (!protective) {
        const size = order && inst ? orderSize(ctx, inst, order) : pay ? big(pay.amount) + big(pay.charge) : null
        if (size === null) add('size-known', false, `The size in ${homeUnits(home)} cannot be worked out without a current price.`, true)
        else if (!(order && order.side === 'sell' && prog?.kind !== 'swp')) {
          // the limit is per run, not per action: a run of several actions (a split's shares) is held to it as a whole
          // (adversarial review of R12, H1); this run's other actions count as programUsage counts them
          const runSoFar = a.run_id ? runUsage(db, a.run_id, selfId) : 0n
          add('within-run-limit', runSoFar + size <= BigInt(authority.maxPerRun), runSoFar > 0n ? `${homeMoneyMinor(runSoFar)} already in this run plus ${homeMoneyMinor(size)} against ${homeMoneyMinor(authority.maxPerRun)} per run.` : `${homeMoneyMinor(size)} in this run against ${homeMoneyMinor(authority.maxPerRun)} per run.`)
          const usedMonth = programUsage(db, a.program_id!, monthStart(now), selfId)
          add('within-month-limit', usedMonth + size <= BigInt(authority.maxPerMonth), `${homeMoneyMinor(usedMonth)} used this month plus ${homeMoneyMinor(size)} against ${homeMoneyMinor(authority.maxPerMonth)}.`)
          if (authority.maxPerDay !== null) {
            const usedDay = programUsage(db, a.program_id!, dayStart(now), selfId)
            add('within-day-limit', usedDay + size <= BigInt(authority.maxPerDay), `${homeMoneyMinor(usedDay)} used today plus ${homeMoneyMinor(size)} against ${homeMoneyMinor(authority.maxPerDay)}.`)
          }
        }
        if (authority.maxRuns !== null && run) {
          // Runs that are done, and runs still in progress, both count: a purchase that waits a day for its price
          // has used one of the runs that were signed for.
          // a version signed from R15 on counts its earlier versions' runs too, as its sheet said (R15-FA-05)
          const others = runsCounted(db, a.program_id!, run.version, authority, ['done', 'partial', 'executing'], a.run_id!)
          add('within-run-count', others < authority.maxRuns, `${others} other run${others === 1 ? '' : 's'} of this instruction ${others === 1 ? 'is' : 'are'} done or in progress, against ${authority.maxRuns} in all.`)
        }
        const scope = parse<{ instrumentId?: string; alsoFrom?: string[]; legs?: { instrumentId: string }[]; payeeHandles?: string[]; plan?: unknown; rules?: { instrumentId?: string }[] }>(ver!.params_json, {})
        if (order) {
          const allowed = new Set<string>([scope.instrumentId, ...(scope.alsoFrom ?? []), ...(scope.legs ?? []).map((l) => l.instrumentId), ...(scope.rules ?? []).map((r) => r.instrumentId)].filter((x): x is string => !!x))
          if (prog?.kind !== 'floor' && prog?.kind !== 'paydown') add('instrument-in-scope', allowed.has(order.instrumentId), `${inst?.name ?? order.instrumentId} ${allowed.has(order.instrumentId) ? 'is' : 'is not'} named in the signed instruction.`)
          // a withdrawal's reserve and its needed-by day are tested again when each sale is sent, not only when the run was planned: a
          // run can wait a day for its approval, and a sale by hand or a lower NAV in between must not take it below what was signed
          if (prog?.kind === 'swp' && order.side === 'sell' && inst && order.qty) {
            const sp = parse<{ instrumentId?: string; alsoFrom?: string[]; reserve?: number; needByDays?: number }>(ver!.params_json, {})
            if ((sp.reserve ?? 0) > 0) {
              let free = 0n
              // a probe of a leg already sent: its units are out of the position, so they are put back before this sale is taken off once
              const sent = opts.probeOf ? db.get<{ kind: string; state: string; params_json: string }>(`SELECT kind, state, params_json FROM actions WHERE id = ? AND user_id = ? AND state NOT IN ('blocked', 'rejected', 'failed', 'cancelled', 'expired')`, opts.probeOf, a.user_id) : undefined
              const sentP = sent && sent.kind === 'order' ? parse<OrderParams>(sent.params_json, {} as OrderParams) : null
              for (const id of [sp.instrumentId, ...(sp.alsoFrom ?? [])]) {
                const si = id ? instrument(db, id) : undefined, nav = si ? ctx.market.get(si.id, 'nav') : undefined
                if (si && nav) free += notional(available(db, a.user_id, `pos:${si.id}`) + (sentP && sentP.side === 'sell' && sentP.instrumentId === si.id && sentP.qty ? big(sentP.qty) : 0n), si.baseScale, parsePrice(nav.price), si.quoteScale, 'down')
              }
              const navNow = ctx.market.get(inst.id, 'nav')
              const leg = navNow ? notional(big(order.qty), inst.baseScale, parsePrice(navNow.price), inst.quoteScale, 'down') : 0n
              const left = free - leg
              add('swp-reserve', !!navNow && left >= BigInt(sp.reserve!), `${homeMoneyMinor(free)} of free units in the signed funds at the latest NAV, less this sale of ${homeMoneyMinor(leg)}, leaves ${homeMoneyMinor(left)} against the signed reserve of ${homeMoneyMinor(sp.reserve!)}.`)
            }
            const nb = parse<{ neededBy?: number }>(db.get<{ decision_json: string }>('SELECT decision_json FROM runs WHERE id = ?', a.run_id)?.decision_json, {}).neededBy
            if (typeof nb === 'number') { const pays = payoutAt(inst, now); add('swp-needed-by', pays <= nb, `Sent now, this sale pays ${whenIst(pays)}; the money was to reach your bank by ${whenIst(nb)}.`) }
          }
        }
        if (pay && scope.payeeHandles) add('payee-in-scope', scope.payeeHandles.includes(pay.payeeHandle), `${pay.payeeHandle} ${scope.payeeHandles.includes(pay.payeeHandle) ? 'is' : 'is not'} named in the signed instruction.`)
      }
      if (authority.runMode === 'approve') {
        const ap = approvalState(db, a.user_id, a.approval_id, `run:${a.run_id}`, now)
        add('run-approved', ap.ok, ap.detail)
      }
    } else add('authority-on-record', false, 'No signed authority was found for this run.')
    // A stop holds protective selling too, unless the owner chose to keep it running when they stopped (R7-091).
    const held = !!user?.stop_at && !(protective && user.stop_protective === 1)
    add('not-stopped', !held, held ? (protective ? 'You stopped everything, protective selling included.' : 'You stopped all autonomous activity.') : user?.stop_at ? 'You stopped everything except protective selling, so this sale may run.' : 'No emergency stop is in force.')
  } else if (a.origin === 'commerce') {
    // A purchase QED makes inside the owner's signed commerce mandate (commerce-mandate.ts): the mandate is the authority, and
    // it is read again here from the records, whatever the purchase flow found, so a quote cannot talk its way past it.
    const c = pay?.commerce
    const row = c ? db.get<{ state: string; amount: number | null; service_id: string | null }>('SELECT state, amount, service_id FROM commerce_purchases WHERE id = ? AND user_id = ?', c.purchaseId, a.user_id) : undefined
    add('commerce-is-a-spend', !!pay && !order && pay.purpose === 'spend' && !!c, !!pay && !order && pay.purpose === 'spend' && !!c ? 'It is a payment for a purchase made within the commerce mandate.' : 'A commerce purchase is a payment for a purchase, nothing else.')
    const known = c ? simServices()?.services.find((s) => s.id === c.serviceId)?.payTo ?? null : null
    add('purchase-on-record', !!row && row.state === 'paying' && !!pay && row.amount === Number(pay.amount) && row.service_id === c?.serviceId, row ? `The purchase is on record as ${row.state}, for ${row.amount === null ? 'no amount' : homeMoneyMinor(row.amount)}.` : 'No purchase on record matches this payment.')
    if (pay && c) {
      const v = mandateVerdict(db, a.user_id, { serviceId: c.serviceId, amount: Number(pay.amount), quotedPayTo: pay.payeeHandle, knownPayTo: known }, now, c.purchaseId)
      for (const k of v.checks) add(`mandate:${k.name}`, k.ok, k.detail)
    }
    const stopped = !!user?.stop_at
    add('not-stopped', !stopped, stopped ? 'You stopped all autonomous activity, so nothing is bought.' : 'No emergency stop is in force.')
  } else {
    const ap = approvalState(db, a.user_id, a.approval_id, `action:${a.economic_id}`, now, a)
    add('owner-approved', ap.ok, ap.detail)
    if (!ap.ok && !a.approval_id) needsApproval = true
  }

  // ---- the instrument and its data
  if (order) {
    add('instrument-tradable', !!inst && inst.tradable === 1 && inst.venue === a.venue, inst ? `${inst.name} is traded on ${inst.venue === 'paper-mf' ? 'the paper fund registrar' : inst.venue === 'paper-gsec' ? 'the paper government-securities desk' : us ? 'the paper US exchange' : 'the paper exchange'}.` : 'Unknown instrument.')
    if (inst && inst.kind === 'crypto_spot') {
      const t = ctx.market.get(inst.id, isBuy ? 'ask' : 'bid')
      const f = freshness(t, inst, now)
      add('price-fresh', f.usableForExecution, t ? `The price ${isBuy ? 'sellers ask' : 'buyers offer'} was received ${ago(f.ageMs)} ago; it may be at most ${((inst.meta.execMaxAgeMs ?? 0) / 1000).toFixed(0)} s old.` : 'No price has been received.', true)
      const cc = crossCheck(ctx, inst, now)
      // An autonomous action must have an independent price that agrees. The owner acting by hand has seen the quote.
      if (inst.meta.crossCheck) add('price-agrees-with-independent-source', a.origin === 'owner' ? (cc.available ? cc.ok : true) : cc.ok, a.origin === 'owner' && !cc.available ? `${cc.detail} Shown as a warning because you placed this order yourself.` : cc.detail, !cc.available)
    }
    if (inst && us) {
      // A US share: the kernel decides these again whatever the sheet said (R14). Its own scope, its owner, its currency and size.
      add('us-instrument-in-scope', US_CURATED_IDS.has(inst.id) && a.venue === inst.venue && (inst.kind === 'etf' || inst.kind === 'equity'), US_CURATED_IDS.has(inst.id) ? `${inst.name} is one of the US shares and ETFs QED's paper US exchange offers.` : `${inst.name} is not one of the US shares and ETFs QED's paper US exchange offers.`)
      // A failure of the price feed never reaches a decision: only a Live price (or Synthetic, when the desk is synthetic) is relied on.
      { const ps = usPriceState(ctx.market, inst.id, now); add('us-price-live', ps.usable, ps.text) }
      add('us-owner-only', a.origin === 'owner', a.origin === 'owner' ? 'You placed this order yourself.' : 'QED\'s instructions and purchases do not trade US shares: only an order you place and approve yourself does.')
      add('us-home-currency', usHomeOk(home), usHomeOk(home) ? `Your home currency is ${home}; US shares are paid for ${home === 'USD' ? 'from your bank account in US dollars' : 'from your US-dollar balance'}.` : US_HOME_REASON(home))
      add('us-order-in-dollars', order!.currency === 'USD', order!.currency === 'USD' ? 'The order is stated in US dollars, as it was signed.' : 'The order does not state that its amount is in US dollars, so it was not sent.')
      add('us-order-type', order!.type === 'market' || order!.type === 'limit', order!.type === 'market' || order!.type === 'limit' ? `A ${order!.type} order.` : 'The US exchange takes market and limit orders only.')
      if (isBuy) add('us-buy-by-amount', !!order!.amount && !order!.qty, 'A US purchase states an amount in US dollars; whole shares are bought with it.')
      if (order!.type === 'limit') {
        let limit = 0n
        try { limit = order!.limitPrice ? parsePrice(order!.limitPrice) : 0n } catch { limit = 0n }
        add('us-limit-price', limit > 0n, limit > 0n ? `Your limit is ${order!.limitPrice}.` : 'A limit order needs a price above zero.')
      }
      const cents = usCents(ctx, inst, order!)
      add('us-order-within-cap', cents !== null && cents > 0n && cents <= US_ORDER_CAP_CENTS, cents === null ? 'The size of the order cannot be worked out without a current price.' : `${usd(cents)} against QED's cap of ${usd(US_ORDER_CAP_CENTS)} for one paper order.`, cents === null)
      const tr = translateUsd(ctx.market, now, 1n, home, 'ceil')
      add('reference-rate-usable', tr.home !== null || !isBuy, tr.home !== null ? (home === 'USD' ? 'No translation is needed: you hold US dollars.' : `Translated at the US dollar's reference rate of ${tr.rate} rupees (${tr.source}).`) : isBuy ? `Its worth in your home currency cannot be worked out: ${tr.why}.` : `A sale does not need the dollar's reference rate, and it cannot be used now (${tr.why}); the sale is not blocked by it.`) // rupee-ok: the dollar's rate in rupees, given only to a rupee household (translateUsd)
    }
    if (inst && isSecurity(inst)) {
      const t = ctx.market.get(inst.id, isBuy ? 'ask' : 'bid')
      const f = freshness(t, inst, now)
      add('price-fresh', f.usableForExecution, t ? `The price ${isBuy ? 'sellers ask' : 'buyers offer'} was received ${ago(f.ageMs)} ago; it may be at most ${((inst.meta.execMaxAgeMs ?? 0) / 1000).toFixed(0)} s old. ${DATA_LABEL}.` : 'No price has been received.', true)
      const open = sessionOf(inst, now)
      // a US limit order may be placed while the exchange is shut: it rests until it opens, or expires (venues.ts)
      const rests = order!.type === 'limit'
      // The Indian desks take market and limit orders; a stop is not offered, and an instruction never places a resting order (R15, D-215).
      if (!us) {
        add('in-order-type', order!.type === 'market' || order!.type === 'limit', order!.type === 'market' || order!.type === 'limit' ? `A ${order!.type} order.` : 'This desk takes market and limit orders only; stop orders are not offered.')
        if (order!.type === 'limit') {
          let limit = 0n
          try { limit = order!.limitPrice && /^\d+(\.\d{1,2})?$/.test(order!.limitPrice) ? parsePrice(order!.limitPrice) : 0n } catch { limit = 0n }
          add('in-limit-price', limit > 0n, limit > 0n ? `Your limit is ${order!.limitPrice}.` : 'A limit order needs a price above zero, to the paisa.')
          add('resting-owner-only', a.origin === 'owner', a.origin === 'owner' ? 'You placed this resting order yourself.' : 'QED\'s instructions do not place resting orders in this release: only an order you place and approve yourself can wait for its price.')
          if (isBuy) add('in-buy-by-amount', !!order!.amount && !order!.qty, 'A purchase states an amount in rupees; whole lots are bought with it, charges included.') // rupee-ok: a buy on an Indian exchange desk, which quotes in rupees
        }
      }
      add('market-open', open.open || rests, open.open ? `The ${inst.venue === 'paper-gsec' ? 'government-securities desk' : 'exchange'} is open until ${open.closes} ${us ? 'New York' : 'India'} time.` : rests ? `${closedText(inst, now)} Your limit order rests until it opens.` : closedText(inst, now))
    }
    if (inst && inst.kind === 'mutual_fund') {
      const t = ctx.market.get(inst.id, 'nav')
      // the NAV's day in words, as the record shows this check's detail to the owner (R12 task comparison, T4-a)
      add('nav-on-record', !!t, t ? `Latest NAV ${t.price} is for ${dayText(istDay(t.sourceTs ?? 0), istDay(now))}. The order executes at a later published NAV.` : 'No NAV has been received for this scheme.')
    }
  }

  // ---- money and holdings
  if (order && inst && isBuy && us) {
    // US dollars from the US-dollar balance (the bank account of a US-dollar household): rupees never pay for a share here
    const need = BigInt(order.amount ?? '0'), cash = usCashAccount(home)
    const free = available(db, a.user_id, cash)
    add('funds-available', need > 0n && free >= need, `${usd(need)} needed; ${usd(free)} available in your ${home === 'USD' ? 'bank account' : 'US-dollar balance'}.${home === 'USD' ? '' : ' Dollars come only from a quoted conversion of rupees, which the Money screen prepares and counts toward the remittance limit.'}`)
  } else if (order && inst && isBuy) {
    const size = orderSize(ctx, inst, order)
    const free = available(db, a.user_id, 'bank')
    add('funds-available', size !== null && free >= size, size === null ? 'No price to size the order.' : `${homeMoneyMinor(size)} needed; ${homeMoneyMinor(free)} available in the bank account.`, size === null)
  }
  if (order && inst && !isBuy) {
    const freeQty = available(db, a.user_id, `pos:${inst.id}`)
    const want = order.sellAll ? 1n : big(order.qty)
    add('holding-available', freeQty >= want && freeQty > 0n, `${qtyText(freeQty, inst)} free to sell; ${order.sellAll ? 'all of it' : qtyText(want, inst)} wanted.`)
  }
  if (pay) {
    // A contribution to a goal goes only into a set-aside of one of the owner's goals, and an instruction's run only into
    // its own goal's: money set aside for one goal cannot be moved to another by a plan, by a fault or by a changed row.
    if (pay.purpose === 'goal') {
      const g = pay.goalId ? db.get<{ kind: string }>('SELECT kind FROM programs WHERE id = ? AND user_id = ?', pay.goalId, a.user_id) : undefined
      const own = a.origin !== 'program' || pay.goalId === a.program_id
      add('set-aside-is-the-goals', !!g && g.kind === 'goal' && own, !g || g.kind !== 'goal' ? 'The set-aside it names is not one of your goals.' : own ? `Into the set-aside for ${pay.payeeName}, inside your own bank.` : 'An instruction may move money only into its own set-aside, and this names another goal\'s.')
    }
    const total = big(pay.amount) + big(pay.charge)
    const free = available(db, a.user_id, 'bank')
    add('funds-available', total > 0n && free >= total, `${homeMoneyMinor(total)} needed; ${homeMoneyMinor(free)} available in the bank account.`)
    if (pay.purpose === 'card' || pay.purpose === 'loan:personal' || pay.purpose === 'loan:home') {
      const owed = balance(db, a.user_id, pay.purpose === 'card' ? 'card' : pay.purpose)
      add('not-more-than-owed', big(pay.amount) <= owed, `${homeMoneyMinor(big(pay.amount))} against ${homeMoneyMinor(owed)} owed.`)
    }
  }

  // R17 LEDGER (ADR-2 decision 14, the review of stage 1): a payment or a purchase is decided on exact figures or refused, in plain words,
  // before any figure is computed; a protective sale and every sale are not asked (the worst case they read never throws)
  const exact = protective || (order !== null && !isBuy) || figuresExact(db, a.user_id)
  if (!exact) add('figures-exact', false, FIGURES_NOT_EXACT)
  // ---- the protection floor: an action that adds risk or removes protected money must leave the worst case above it
  if (!protective && !(order && !isBuy)) {
    const profile = getProfile(db, a.user_id)
    // this action's own reservation, if it has one already (a probe of one resting), is what delta below adds: it is not counted twice
    const w = worstCase(db, ctx.market, a.user_id, now, undefined, profile, { exceptHoldRef: `act:${selfId}` })
    let delta = 0n
    let how = ''
    // what the same action does to the second check's figure, when that is not what it does to the worst case (a bill that falls due later)
    let deltaLater: bigint | null = null
    if (order && inst && us) {
      // US shares count as zero toward the floor (the floor cannot sell them: US orders are owner-only), so a purchase lowers the worst
      // case by all the dollars it spends, counted as those dollars were (the reference rate less the foreign haircut)
      const cents = usCents(ctx, inst, order) ?? 0n
      const c = countedUsd(ctx.market, now, cents, home).counted
      delta = -c
      how = `buying ${usd(cents)} of ${inst.name} lowers it by ${homeMoneyMinor(-delta)}, because US shares count as zero toward your floor (it cannot sell them; ${home === 'USD' ? 'dollars counted in full' : US_HAIRCUT_WORDS})`
    } else if (order && inst) {
      const size = orderSize(ctx, inst, order, home) ?? 0n
      // D-243 (b): charges and the spread in full, the rest after the limit (valuation.ts buyAtRisk); the spread as it stands now
      const r = buyAtRisk(db, ctx.market, inst, size)
      // R15-FA-44: a crypto buy is judged on the order book (D-246 c). A process that holds none for the pair yet (the engine before its feed's
      // first tick after a restart) does not pass it on the missing book: the check holds it, to be asked again at the next step, where the
      // engine first obtains the desk's book through the desk's own fetcher (execute.ts bookToDecideOn). A probe of an action already decided
      // (evidence) is judged as it was, and so is an owner's order with no approval attached: it waits for its approval as before.
      const holdForBook = inst.kind === 'crypto_spot' && !opts.probeOf && !needsApproval
      const book = holdForBook ? ctx.market.book(inst.id) : undefined
      if (holdForBook && !(book && book.asks.length && book.bids.length)) add('book-can-fill', false, `No order book for ${inst.name} has reached QED yet, so it is not known whether the book can fill a purchase of ${homeMoneyMinor(size)}. It is asked again in a moment; nothing is sent meanwhile.`, true)
      else if (r.short) add('book-can-fill', false, `The order book as it stands cannot fill a purchase of ${homeMoneyMinor(size)}. Buy less, or wait for the book to deepen.`)
      delta = -r.atRisk
      how = `buying ${homeMoneyMinor(size)} of ${inst.name} puts ${homeMoneyMinor(-delta)} at risk (${homeMoneyMinor(r.charges)} of charges and ${homeMoneyMinor(r.spread)} of spread in full, the rest after its limit)`
    } else if (pay) {
      const amt = big(pay.amount), charge = big(pay.charge)
      // R17 (P1, finding K1): a registered bill is "counted already" only where a figure holds it (valuation.ts billCounted): in the
      // worst case's own 30 days, or, for the second check below, in what falls due after them. A bill no longer owed, one due beyond
      // both, or one paid for more than it is, is a payment like any other. Until R17 every payment that named a bill passed as counted.
      const counted = pay.purpose === 'bill' && pay.billId ? billCounted(db, a.user_id, pay.billId, amt, now, profile) : null
      const registered = counted === 'within'
      // paying a card or a registered bill, or moving money into a deposit or a goal's set-aside, does not lower the
      // worst case: the debt or the due bill is counted already, and a deposit and a set-aside are counted as cash
      delta = pay.purpose === 'card' || pay.purpose === 'fd' || pay.purpose === 'goal' || registered ? -charge : -(amt + charge)
      if (counted === 'later') deltaLater = -charge
      how = delta === 0n ? 'this payment does not change the worst case' : `this payment lowers the worst case by ${homeMoneyMinor(-delta)}`
    }
    const after = BigInt(w.gHat) + delta
    const ok = delta === 0n || after >= BigInt(w.line)
    const priceNow = order && inst ? buyPrice(ctx.market, inst) : undefined
    // R15-FA-35: a buy keeps the figures it is decided on (a buy can rest at a desk and be refused at a fill later); nothing reads them but words
    if (order && isBuy) seenAtDecision = unlessItThrows(() => seenNow(w, now, priceNow, after), undefined)
    if (a.origin !== 'owner') {
      if (!w.valid && delta < 0n) add('floor-can-be-evaluated', false, `The worst case cannot be relied on: ${w.invalidReasons.join('; ')}.`, true)
      add('worst-case-stays-above-floor', ok, `Worst case ${homeMoneyMinor(w.gHat)}, floor ${homeMoneyMinor(w.line)}; ${how}; after: ${homeMoneyMinor(after)}.${w.illustrative ? ' Limits are illustrative, not calibrated.' : ''}`)
    } else if (ok || acknowledged.belowFloor) {
      // The owner may go below their own floor by hand; the approval document says so and the check is recorded.
      add('worst-case-stays-above-floor', true, `Worst case ${homeMoneyMinor(w.gHat)}, floor ${homeMoneyMinor(w.line)}; ${how}; after: ${homeMoneyMinor(after)}.${ok ? '' : ' Below your floor. Allowed: you were shown this and approved it yourself.'}`)
    } else {
      // R15-FA-35: what changed since it was approved, from the figures kept then; a record without them reads as it did before
      const since = a.approval_id && approvedAt ? unlessItThrows(() => sinceWords({ when: 'you approved it', worstName: 'your worst case', then: approvedAt, thenWorst: BigInt(approvedAt.worst), nowWorst: BigInt(w.gHat), nowLine: BigInt(w.line), nowBank: BigInt(w.cash), ...(order && inst ? { price: { name: inst.name, now: priceNow, text: (p: string) => priceWords(inst, p, home) } } : {}) }), '') : ''
      add('worst-case-stays-above-floor', false, `Worst case ${homeMoneyMinor(w.gHat)}, floor ${homeMoneyMinor(w.line)}; ${how}; after: ${homeMoneyMinor(after)}.${a.approval_id ? ` When you approved this it stayed above your floor. It no longer does, so it was not sent.${since} Review it again.` : ' This would take your worst case below your floor. You can do it yourself by signing it knowingly, with your password.'}`)
    }
    // ---- R17 (P8): the same comparison once more, with what falls due later counted (FLOOR_LATER_CHECK, above). The check above is as it was.
    {
      const later = dueLater(db, a.user_id, now, profile)
      const delta2 = deltaLater ?? delta
      const base2 = BigInt(w.gHat) - BigInt(later.total), after2 = base2 + delta2
      const ok2 = delta2 === 0n || after2 >= BigInt(w.line)
      const how2 = deltaLater === null ? how : delta2 === 0n ? 'the bill this pays is part of that, so paying it does not change this figure' : `the bill this pays is part of that, so this figure falls only by the charge of ${homeMoneyMinor(-delta2)}`
      const says = floorLaterWords(later, base2, w.line, how2, after2), counted = later.total > 0 ? ' with that counted' : ''
      if (a.origin !== 'owner') add('worst-case-stays-above-floor-with-later-dues', ok2, `${says}${ok2 || later.total <= 0 ? '' : ' QED\'s own actions must leave you at or above your floor with that counted too.'}${w.illustrative ? ' Limits are illustrative, not calibrated.' : ''}`)
      else if (ok2 || acknowledged.belowFloor || acknowledgedLaterDues(db, a)) add('worst-case-stays-above-floor-with-later-dues', true, `${says}${ok2 ? '' : ` Below your floor${counted}. Allowed: you were shown this and approved it yourself.`}`)
      else add('worst-case-stays-above-floor-with-later-dues', false, `${says}${a.approval_id ? ` When you approved this it stayed at or above your floor${counted}. It no longer does, so it was not sent. Review it again.` : ` This would take you below your floor${counted}. You can do it yourself by signing it knowingly, with your password.`}`)
    }
  }

  // ---- liquidity: money that something already due will need before income is certain to arrive is not free. The
  // floor above asks whether the household is worth enough; this asks whether the money will be in the bank on the day.
  // (a US purchase from the US-dollar balance takes no rupees from the bank, so there is nothing for the bank's reserve to protect)
  if (exact && !protective && (pay || (order && isBuy)) && !(us && home === 'INR')) { // R17 LEDGER: refused above when not exact (the liquidity figures are exact or throw)
    const out = order && inst ? orderSize(ctx, inst, order, home) : pay ? big(pay.amount) + big(pay.charge) : null
    if (out !== null) {
      const prepays = pay && (pay.purpose === 'loan:personal' || pay.purpose === 'loan:home') ? { code: pay.purpose, amount: Number(big(pay.amount)) } : undefined
      const l = staysLiquid(db, a.user_id, now, Number(out), { ...(pay?.purpose === 'bill' && pay.billId ? { paysBillId: pay.billId } : {}), ...(prepays ? { prepays } : {}) })
      // As with the floor, the owner may do by hand what an instruction may not, but only what they were shown. An
      // approval given while the money was free does not cover taking what must stay: if balances have changed since,
      // the action is refused and the owner reviews it again with the warning in front of them.
      if (a.origin !== 'owner') add('stays-liquid', l.ok, l.detail)
      else if (l.ok) add('stays-liquid', true, l.detail)
      else if (acknowledged.intoReserve) add('stays-liquid', true, `${l.detail} Allowed: you were shown this and approved it yourself.`)
      else add('stays-liquid', false, `${l.detail}${a.approval_id ? ' When you approved this it left what must stay untouched. It no longer does, so it was not sent. Review it again.' : ' This would take money the bank must keep for what is due. You can do it yourself by signing it knowingly, with your password.'}`)
    }
  }

  // ---- a payment to a payee in its first 24 hours, once what goes to it comes to more than the household's amount, is
  // sent only after the wait its signed terms give it (new-payee.ts; R12 task comparison, gap 4). Only an owner's terms
  // can carry a wait: an instruction's payment to a new payee above the amount is refused, whatever its parameters say,
  // and so is an owner's payment whose terms gave it no wait (its terms were prepared before what went to the payee grew).
  if (pay && a.origin !== 'commerce' && isThirdParty(pay.payeeHandle) && (pay.purpose === 'spend' || pay.purpose === 'bill')) {
    const signed = a.origin === 'owner' ? pay.hold : undefined
    if (signed && typeof signed.until === 'number') {
      const over = now >= signed.until
      add('new-payee-wait', over, over ? `It waited until ${whenIst(signed.until)}, as the terms you approved said.` : `It waits until ${whenIst(signed.until)}, as the terms you approved say. ${signed.why}`)
      // ...and it goes only to the payee its terms were signed for, as it was then (R13 section 4, recipient changes): one
      // removed, added again at the same address (a new payee, with its own first day) or renamed while it waited is not
      // paid. No route changes a payee today; this holds whatever a later one, or a changed database, does.
      const y = payeeByHandle(db, a.user_id, pay.payeeHandle)
      const replaced = !!y && signed.payeeId !== undefined && y.id !== signed.payeeId
      const same = !!y && !replaced && y.name === pay.payeeName
      const none = 'so it was not sent, and nothing left your bank for it.'
      add('payee-as-signed', same, same ? `${pay.payeeName} is one of your payees, as when you approved it.`
        : !y ? `${pay.payeeName} is no longer one of your payees, ${none}`
        : replaced ? `${pay.payeeName} was removed from your payees and added again while it waited, ${none} To pay them, check the address with them yourself, then pay again.`
        : `The payee at ${pay.payeeHandle} is now called ${y.name}, not ${pay.payeeName} as you approved, ${none}`)
    } else {
      const h = holdFor(db, a.user_id, getProfile(db, a.user_id), pay.payeeHandle, big(pay.amount) + big(pay.charge), now, a.id)
      if (h) add('new-payee-wait', false, a.origin === 'program' ? `${h.why} An instruction's payment does not wait, so it was not sent.` : `${h.why} It did not wait, so it was not sent. Review it again: its new terms will say when it is sent.`)
    }
  }

  // ---- a payment that repeats an earlier one waits for the person's confirmation (duplicates.ts; audit finding S4). Only an
  // owner's payment can wait; the check is decided again here whenever the payment is, so the rule holds whatever the
  // preview said. A payment the person has confirmed passes, and so does one whose earlier payment has since ended unsent.
  if (pay && a.origin === 'owner') {
    const rep = repeatOf(db, a.user_id, pay, { id: a.id, createdAt: a.created_at })
    if (!rep) add('duplicate-payment', true, 'It does not repeat an earlier payment.')
    else if (typeof a.result.duplicateConfirmedAt === 'number') add('duplicate-payment', true, `It repeats an earlier payment, and you confirmed it at ${whenIst(a.result.duplicateConfirmedAt)}.`)
    else add('duplicate-payment', false, repeatWords(rep, pay.payeeName, whenIst(rep.askedAt)))
  }

  // ---- R17 RISK (RR-7.1, RR-7.5): the monitoring rules and the debit hold, in server/risk/assess.ts. They only ever ADD a failing check (a payment a rule does not touch reads as before).
  if (pay) for (const c of riskChecks(db, a, now)) add(c.name, c.ok, c.detail)

  // ---- an action is started when it is asked for, or not at all. If the engine was not running, or the data it
  // needed did not arrive, the action is refused rather than sent late at whatever the price has become. A protective
  // sale is exempt: reducing risk late is better than not reducing it. A payment that waited until its signed time is
  // asked for when its wait ends (execute.ts startedAt).
  if (a.state === 'planned' && !protective) {
    const waited = now - (a.times.released ?? a.created_at)
    add('started-in-time', waited <= START_BY_MS, `${waited < 1000 ? 'Started at once' : `Started ${(waited / 1000).toFixed(0)} s after it was asked for`} (limit ${START_BY_MS / 1000} s).`)
  }

  const allowed = checks.every((c) => c.ok)
  // an allowed decision keeps the figures it was decided on (what a later refusal at a fill compares with); one not allowed keeps the
  // figures of the approval, so a later decision (a payment released from its wait) still says what changed since it was approved
  const floor = !allowed && approvedAt ? approvedAt : seenAtDecision
  return { allowed, needsApproval: needsApproval && checks.filter((c) => !c.ok).every((c) => c.name === 'owner-approved'), checks, decidedAt: now, ...(floor ? { floor } : {}) }
}

/**
 * D-236 (b), R15-L1: a buy resting at a desk is decided again by the engine at every fill, by the engine's own checks for that order
 * at that moment, with the acknowledgements the owner signed. The desk calls this (venues.ts setFillGate, registered by execute.ts);
 * it does not restate the rule. Null: it may fill. Otherwise the plain reason it keeps resting. A sale needs none of this.
 *
 * The floor: the worst case already counts this order as filled at its worst, at what is still set aside for it (valuation.ts
 * waitingOrders), so "after this fill" is the worst case as it stands now; it must be at or above the floor unless the owner approved
 * this order knowing it went below. What must stay in the bank: judged with this order's own reservation counted back and then spent,
 * as at placement. An instruction's order also needs its authority in force and no stop.
 */
export function fillBlocker(db: Db, market: Ctx['market'], clientRef: string, userId: string, now: number, fill?: { gross: bigint; charges: bigint; valueAtBid: bigint; restAfter?: bigint }): string | { withdraw: string } | null {
  const a = db.get<{ id: string; origin: string; kind: string; params_json: string; approval_id: string | null; program_id: string | null; run_id: string | null; policy_json: string | null }>(
    'SELECT id, origin, kind, params_json, approval_id, program_id, run_id, policy_json FROM actions WHERE user_id = ? AND economic_id = ?', userId, clientRef)
  if (!a || a.kind !== 'order') return null
  // D-225, R3A-1: a fill is a use of the signature, buy or sell: where it no longer counts, nothing fills and the order is withdrawn
  const unsigned = unsignedReason(db, { ...a, user_id: userId })
  if (unsigned) return { withdraw: unsigned }
  const p = parse<OrderParams>(a.params_json, {} as OrderParams)
  if (p.side !== 'buy') return null
  const inst = instrument(db, p.instrumentId)
  if (!inst) return null
  const acknowledged = { belowFloor: false, intoReserve: false }
  if (a.origin === 'owner' && a.approval_id) {
    // R17 DOCV (review m3): read through the one door (integrity, purpose, version) before the document is believed; one this build cannot read waives nothing
    const row = db.get<Approval>('SELECT * FROM approvals WHERE id = ? AND user_id = ?', a.approval_id, userId)
    const read = row ? tryReadApprovalDocument<{ acknowledged?: { belowFloor?: unknown; intoReserve?: unknown } }>(row) : null
    const doc = read && !('problem' in read) ? read.doc : {}
    acknowledged.belowFloor = doc.acknowledged?.belowFloor === true
    acknowledged.intoReserve = doc.acknowledged?.intoReserve === true
  }
  if (a.origin === 'program') {
    const user = db.get<{ stop_at: number | null }>('SELECT stop_at FROM users WHERE id = ?', userId)
    if (user?.stop_at) return 'Not filled now: you stopped all autonomous activity. It keeps resting and fills when you resume, or ends as its terms say.'
    const ver = db.get<{ authority_json: string }>('SELECT v.authority_json FROM runs r JOIN program_versions v ON v.program_id = r.program_id AND v.version = r.version WHERE r.id = ?', a.run_id)
    const auth = authorityOrNull(ver?.authority_json)
    if (!auth || auth.expiresAt <= now) return 'Not filled now: the instruction\'s authority has ended, so nothing more is bought under it.'
  }
  const ref = `act:${a.id}`
  const held = Number(db.get<{ t: string }>('SELECT amount_text t FROM holds WHERE user_id = ? AND ref = ? AND released_at IS NULL', userId, ref)?.t ?? '0')
  // the floor with this fill's own figures (D-243 (b)): the worst case without this order's reservation, less what this fill puts at risk,
  // less the estimate for what will still be set aside after it. A US share counts as nothing, so all its dollars go: the worst case
  // with its reservation counted whole is that figure already.
  let lowers = 0n, except: string | undefined
  if (fill && !isUsVenue(inst)) {
    except = ref
    // R15-FA-27: what is still set aside after this fill is estimated as the rest of THIS order (its terms' charges less what it has been
    // charged so far), by the same function as at placement, so the gate never counts more than placement did at the same prices
    const vo = db.get<{ id: string }>('SELECT id FROM pv_orders WHERE user_id = ? AND client_ref = ?', userId, clientRef)
    const charged = (vo ? db.all<{ fee: string; tax: string }>('SELECT CAST(fee AS TEXT) fee, CAST(tax AS TEXT) tax FROM pv_fills WHERE order_id = ?', vo.id) : []).reduce((t, r) => t + BigInt(r.fee) + BigInt(r.tax), 0n) + fill.charges
    const orderSize = BigInt(p.amount ?? '0')
    const parts = (vo ? db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills WHERE order_id = ?', vo.id)!.n : 0) + 1
    const left = fill.restAfter ?? BigInt(held) - fill.gross - fill.charges
    lowers = buyAtRisk(db, market, inst, 0n, fill).atRisk + (left > 0n ? buyAtRisk(db, market, inst, left, undefined, orderSize > 0n ? { size: orderSize, charged, parts } : undefined).atRisk : 0n)
  }
  // R15-FA-35: the figures this order was decided on, so a refusal says what changed since it was placed
  const placed = floorSeenOf(parse<unknown>(a.policy_json, {}))
  const f = floorVerdict(db, market, userId, now, { exceptHoldRef: except, lowers, mustBeValid: a.origin !== 'owner', acknowledgedBelowFloor: acknowledged.belowFloor,
    ...(placed ? { since: { then: placed, name: inst.name, priceNow: buyPrice(market, inst), priceText: (p: string) => priceWords(inst, p, householdHome(db, userId)) } } : {}) })
  // What this order has been charged never exceeds its terms: the desk charges each part on the order's cumulative value
  // (securities.ts securityCostsFor), every part of securityCosts rises with the value, and the budget keeps the cumulative value
  // within the amount (one-figure.r15-finfix.test.ts holds it as a property). So the floor's sentence needs no cause beside it.
  if (f) return f
  // R17 (P8): the same at this fill with what falls due later counted; the order keeps resting on it unless its owner signed that knowingly
  const f2 = floorLaterVerdict(db, market, userId, now, { exceptHoldRef: except, lowers, acknowledged: acknowledged.belowFloor || acknowledgedLaterDues(db, { ...a, user_id: userId }) })
  if (f2) return f2
  const home = householdHome(db, userId)
  if (held > 0 && !(isUsVenue(inst) && home === 'INR')) {
    const l = staysLiquid(db, userId, now, held, { addBack: held })
    if (!l.ok && !(a.origin === 'owner' && acknowledged.intoReserve)) return `Not filled now: ${l.detail} It keeps resting and fills when that is no longer so, or ends as its terms say.`
  }
  return null
}

/**
 * The floor at a fill (D-236 (b), (d)): one function for the engine's resting orders and the China and Hong Kong desk's. The worst
 * case counts the order's own remaining reservation as filled at its worst already (waitingOrders), so it is the figure after this
 * fill; it must be at or above the floor unless the owner approved the order knowing it went below. Null: the floor allows the fill.
 * Money is written through the home-money formatter.
 */
export function floorAtFill(db: Db, market: Ctx['market'], userId: string, now: number, o: { holdRef: string; mustBeValid: boolean; acknowledgedBelowFloor: boolean; since?: { then: FloorSeen; name: string; priceNow: string | undefined; priceText: (p: string) => string } }): string | null {
  return floorVerdict(db, market, userId, now, { lowers: 0n, mustBeValid: o.mustBeValid, acknowledgedBelowFloor: o.acknowledgedBelowFloor, ...(o.since ? { since: o.since } : {}) })
}
/** The floor at a fill, one computation: the worst case (less one order's reservation when `exceptHoldRef`), less `lowers`, at or above the floor. */
export function floorVerdict(db: Db, market: Ctx['market'], userId: string, now: number, o: { exceptHoldRef?: string; lowers: bigint; mustBeValid: boolean; acknowledgedBelowFloor: boolean; since?: { then: FloorSeen; name: string; priceNow: string | undefined; priceText: (p: string) => string } }): string | null {
  const w = worstCase(db, market, userId, now, undefined, getProfile(db, userId), o.exceptHoldRef ? { exceptHoldRef: o.exceptHoldRef } : {})
  if (o.mustBeValid && !w.valid) return `Not filled now: the worst case cannot be relied on (${w.invalidReasons.join('; ')}). It keeps resting.`
  if (!figuresExact(db, userId)) return `Not filled now: ${FIGURES_NOT_EXACT} It keeps resting.` // R17 LEDGER (ADR-2 decision 14): the fill gate of a purchase, never a protective sale
  const after = BigInt(w.gHat) - o.lowers
  if (after < BigInt(w.line) && !o.acknowledgedBelowFloor) {
    // R15-FA-35: what changed since the order was placed, like for like (the worst case with this order counted as filled, then and now)
    const placed = o.since?.then.after !== undefined ? o.since : undefined
    const since = placed ? unlessItThrows(() => sinceWords({ when: 'this order was placed', worstName: 'that worst case', then: placed.then, thenWorst: BigInt(placed.then.after!), nowWorst: after, nowLine: BigInt(w.line), nowBank: BigInt(w.cash), price: { name: placed.name, now: placed.priceNow, text: placed.priceText } }), '') : ''
    return `Not filled now: with this order counted as filled, your worst case is ${homeMoneyMinor(after)}, below your floor of ${homeMoneyMinor(w.line)}.${since} It keeps resting and fills when the worst case is back at or above the floor, or ends as its terms say.`
  }
  return null
}

/**
 * R17 (P8): the second floor check at a fill, for the engine's resting orders and for the China and Hong Kong desk's: with the order
 * counted as filled (as the worst case counts it) and what falls due later taken off, the figure must be at or above the floor, unless
 * the owner signed that knowingly. Null: it may fill. When nothing falls due later this is the first verdict over again, and null.
 */
export function floorLaterVerdict(db: Db, market: Ctx['market'], userId: string, now: number, o: { exceptHoldRef?: string; lowers: bigint; acknowledged: boolean }): string | null {
  if (o.acknowledged) return null
  const profile = getProfile(db, userId)
  const later = dueLater(db, userId, now, profile)
  if (later.total <= 0) return null
  const w = worstCase(db, market, userId, now, undefined, profile, o.exceptHoldRef ? { exceptHoldRef: o.exceptHoldRef } : {})
  const after = BigInt(w.gHat) - o.lowers - BigInt(later.total)
  if (after >= BigInt(w.line)) return null
  return `Not filled now: with this order counted as filled, and counting the ${homeMoneyMinor(later.total)} on record that falls due after the next 30 days and within the ${HORIZON_DAYS} days QED looks ahead, your worst case is ${homeMoneyMinor(after)}, below your floor of ${homeMoneyMinor(w.line)}. It keeps resting and fills when that is no longer so, or ends as its terms say.`
}

/**
 * D-225, R3A-1: the reason an order is withdrawn when the signature it stands on no longer counts (its passkey suspended or removed, its
 * instruction's signer no longer able to approve), or null while it counts. One copy, used at every use of the signature: the engine's own
 * step (execute.ts withdrawIfUnsigned) and every fill (fillBlocker, through the desks' gate). The proof is the authority lane's.
 */
export function unsignedReason(db: Db, a: { user_id: string; origin: string; approval_id: string | null; program_id: string | null; run_id: string | null }): string | null {
  let proof: { ok: boolean; detail: string } = { ok: true, detail: '' }
  if (a.origin === 'owner' && a.approval_id) proof = approvalProofById(db, a.user_id, a.approval_id)
  else if (a.origin === 'program' && a.program_id && a.run_id) {
    const v = db.get<{ version: number }>('SELECT version FROM runs WHERE id = ?', a.run_id)
    if (v) proof = programAuthorityProof(db, a.user_id, a.program_id, v.version)
  }
  return proof.ok ? null : `Withdrawn from the market: ${proof.detail.replace(/^The approval is not proven by a passkey: /, 'its approval no longer counts: ')}`
}
