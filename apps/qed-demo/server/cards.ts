/**
 * The card programme on QED's side (R17 CARDS lane; ADR-3 section 2; the owner's answer 4, STATE O-2: "the full sandbox programme with
 * screens"). The Card port's adapter (one issuing processor) is reached only by the outbox worker; this module is the request path's half:
 *
 *   - THE VIEW (`cardView`): what the household's card programme stands at, read from QED's own record of every call it asked the card
 *     processor to make (the outbox rows of the `card` port, with the answer the worker recorded in QED's words) and from the processor's
 *     webhooks that reached this household (hints, `webhook_events`). Nothing here asks the processor anything: a read goes through the worker
 *     too. A hint is shown as what the processor reported; nothing in QED's books is posted from it.
 *   - THE CHECKS (`prepareCardRequest`): each change a person may ask for, checked against the household's own cards, purchases, challenges
 *     and tokens, with the exact request in the port's words and the plain terms a passkey would sign. Each says its direction (decision
 *     O-22): a PROTECTIVE one (freezing, declining a check, removing a wallet token) needs an approver's session and no passkey, and is never
 *     held back by another request on its way; anything else needs a signed approval. An enrolment's personal details are returned apart
 *     (`personal`): the request, which an outbox row would hold, carries none (the framework resolves a reference at send time).
 *   - WHO HAS IT: a US-dollar household in the United States (the parts table's `cards` row, read here through the same gate), in a money
 *     mode whose `card` flow is open (server/mode.ts: the simulator on paper, the test environment in sandbox, closed in live).
 *   - SENDING is switched OFF (`CARD_SENDING`). On 10 Dec the lead told every port lane not to write outbox rows or register approval
 *     bindings until the framework's fix lands (its review found that one signed approval could pay many times and a withdrawn one still
 *     paid). Until then no approval is asked for and nothing is sent; the screens say so. Wiring it is two routes and one call
 *     (`writeOutbox` with the approval of purpose "action", subject `card:<economic id>`, venue the card processor named by the mode table).
 *
 * What QED never holds: a card number, a security code, an expiry or a PIN (the adapter keeps them out of every answer; any text a person
 * types that looks like a card number, however it is split, or like a security code or a PIN, is refused).
 *
 * A dispute's clocks are QED's reading of Regulation E (12 CFR 1005.6 and 1005.11, read on consumerfinance.gov on 10 Dec 2026), each cited,
 * and every view says they are QED's reading, not legal advice: whether Regulation E applies to this programme at all is open (12 CFR 1005.18(e)(3)). Card spending is the processor's record: QED's books will take it from the processor's statement
 * (the ledger lane's reconciliation), not from these screens.
 */
import { addBusinessDays, CALENDARS } from './calendars.ts'
import { AppError, type Db, parse } from './core.ts'
import { countryOnRecord, getProfile, homeCurrencyOf, jurisdictionOf } from './household.ts'
import { flowRefusal, modeWords, storeMode, type MoneyMode } from './mode.ts'
import { fromRequestJson, type OutboxState, type RequestJson } from './outbox.ts'
import { gate } from './parts-table.ts'
import { DIRECTIONS, DISPUTE_REASONS, TEST_MERCHANTS, WALLETS, type CardholderDetails, type DisputeReason, type Wallet } from './ports/card.ts'
import { isPartyRef, type Amount } from './ports/common.ts'
import { codeOf, money, moneyText } from '../shared/currency.ts'
import { contentHash } from '../shared/sha256.ts'
import { zonedParts } from '../shared/zone.ts'

export const CARD_PORT = 'card'
/** The program's currency: the card programme is a US one, in US dollars (the adapter's PROGRAM_CURRENCY). */
export const CARD_CURRENCY = 'USD'
/** Whether card requests are sent. Off by the lead's instruction of 10 Dec 2026 until the outbox's fix lands; the one switch. */
export const CARD_SENDING: { readonly on: boolean; readonly why: string | null } = {
  on: false,
  why: 'Card requests are not sent in this build yet. The screens are complete; sending waits for a fix to how approved requests leave QED. No approval is asked for and nothing is sent.',
}
export const MAX_CARDS = 5
export const MAX_TEST_CENTS = 5_000_00
export const MAX_LIMIT_CENTS = 10_000_00

// ------------------------------------------------------------------------------------------------ the view

export interface MoneyLine { currency: string; minor: string; text: string }
/** `reported`: when the processor last reported a change to the card that differs from QED's last answer (a card's report carries no time of its own, so it never sets the state shown). */
export interface CardLine { cardId: string; last4: string; state: string; kind: string; limit: MoneyLine | null; period: string | null; issuedAt: number; working: string | null; reported: number | null }
/** `madeOn`: the purchase's day in New York, where the programme's days are counted: the dispute form's earliest date and its check use it. */
export interface PurchaseLine { authorisationId: string; cardId: string; last4: string | null; amount: MoneyLine; merchant: string; state: string; declineReason: string | null; at: string; madeOn: string; source: 'answer' | 'reported'; disputable: boolean }
export interface ChallengeLine { challengeId: string; cardId: string; last4: string | null; amount: MoneyLine | null; merchant: string; state: string; expiresAt: string | null; startedAt: number; working: string | null }
/** One clock of a dispute, cited: the date it runs from and the date it ends (US business days, Monday to Friday). */
export interface CardClock { id: 'report-loss' | 'issuer-investigates'; party: 'you' | 'issuer'; label: string; from: string; dueDate: string; words: string; source: { cite: string; url: string; readOn: string } }
export interface DisputeLine { disputeId: string; authorisationId: string; merchant: string | null; amount: MoneyLine; reason: string; state: string; resolution: string | null; openedAt: number; learnedOn: string | null; clocks: CardClock[] }
export interface TokenLine { tokenId: string; cardId: string; last4: string | null; wallet: string; state: string; working: string | null }
export interface RequestLine { id: string; operation: string; state: OutboxState; at: number; updatedAt: number; error: string | null }
export interface CardView {
  mode: MoneyMode
  /** The money mode in the server's own words (server/mode.ts modeWords): the one name the screens use. */
  modeWords: string | null
  /** Today's date in New York, where the programme's business days are counted. */
  today: string
  /** What every dispute clock is, and is not: said once, wherever a clock is shown. */
  clocksNote: string
  /** Whether a request can be sent now, and why not. */
  sending: { on: boolean; why: string | null }
  /** Whether this workspace may have the programme, and why not. */
  offered: { ok: boolean; why: string | null }
  processor: string | null
  cardholder: { state: string; cardholderId: string | null; accountRef: string | null; since: number; working: string | null } | null
  cards: CardLine[]; purchases: PurchaseLine[]; challenges: ChallengeLine[]; disputes: DisputeLine[]; tokens: TokenLine[]; requests: RequestLine[]
}

interface Row { id: string; provider: string; operation: string; request_json: string; outcome_json: string | null; state: OutboxState; error: string | null; created_at: number; updated_at: number }
interface Hint { kind: string; object_ref: string | null; hint_json: string; received_at: number }
/** A processor's report as the view reads it: `at` is the EVENT'S OWN time from its body (null when the body states none), never when it arrived. */
interface Report { kind: string; objectRef: string | null; x: Record<string, unknown>; at: number | null; receivedAt: number }
type O = Record<string, unknown>
const DONE: readonly OutboxState[] = ['accepted', 'settled']
const WORKING: readonly OutboxState[] = ['pending', 'sending', 'in_doubt']

const asAmount = (v: unknown): Amount | null => {
  if (typeof v !== 'object' || v === null) return null
  const a = fromRequestJson(v as RequestJson) as Amount
  return typeof a.minor === 'bigint' && typeof a.instrument === 'string' ? a : null
}
const line = (a: Amount): MoneyLine => ({ currency: codeOf(a), minor: a.minor.toString(), text: moneyText(a) })
const cents = (n: unknown): MoneyLine | null => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? line(money(CARD_CURRENCY, n)) : null)
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
/** A processor's state word as QED's (the words the adapter uses), for what arrives in a hint. */
const HINT_TX: Readonly<Record<string, string>> = { PENDING: 'approved', SETTLED: 'captured', VOIDED: 'reversed', DECLINED: 'declined', EXPIRED: 'expired' }
const HINT_DECLINE: Readonly<Record<string, string>> = { CARD_PAUSED: 'card-frozen', CARD_CLOSED: 'card-cancelled', USER_TRANSACTION_LIMIT: 'over-limit', INSUFFICIENT_FUNDS: 'insufficient-funds', SUSPECTED_FRAUD: 'suspected-fraud', ACCOUNT_PAUSED: 'account-paused' }
const HINT_CARD: Readonly<Record<string, string>> = { OPEN: 'active', PAUSED: 'frozen', CLOSED: 'cancelled', PENDING_ACTIVATION: 'pending', PENDING_FULFILLMENT: 'pending' }
const HINT_DISPUTE: Readonly<Record<string, string>> = { NEW: 'opened', PENDING_CUSTOMER: 'needs-information', SUBMITTED: 'submitted', REPRESENTMENT: 'contested', PREARBITRATION: 'contested', ARBITRATION: 'contested', CASE_WON: 'won', CASE_CLOSED: 'closed' }
const HINT_TOKEN: Readonly<Record<string, string>> = { ACTIVE: 'active', PAUSED: 'paused', DEACTIVATED: 'removed', PENDING_2FA: 'pending', PENDING_ACTIVATION: 'pending' }
const HINT_3DS: Readonly<Record<string, string>> = { SUCCESS: 'approved', DECLINE: 'declined', PENDING_CHALLENGE: 'awaiting-cardholder' }
/** A dispute's ending as a processor reports it, in the words the adapter gives its own answers (server/adapters' RESOLUTION). */
const resolutionWords = (r: string): string => /^REFUNDED/.test(r) ? 'refunded' : r === 'WITHDRAWN' ? 'withdrawn' : /^WON_/.test(r) ? 'won'
  : /^(CASE_LOST|NETWORK_REJECTED|PREARBITRATION_REJECTED|PROCESSOR_REJECTED_OTHER)$/.test(r) ? 'lost' : r === 'PAST_FILING_DATE' ? 'filed too late' : /^NO_DISPUTE_RIGHTS_/.test(r) ? 'no dispute rights' : 'other'

/**
 * Whether this workspace may have the programme: a person's own household (a business card programme is not built); a household the parts table's
 * `cards` row opens to (a US-dollar home in the United States), asked through the gate itself so that the route and the view read one row; and a
 * money mode whose `card` flow is open.
 */
export function cardOffer(db: Db, userId: string, personId: string, mode: MoneyMode): { ok: boolean; why: string | null } {
  if (userId !== personId) return { ok: false, why: 'Cards are for a person\'s own household. A card programme for a business workspace is not built.' }
  const profile = getProfile(db, userId)
  const refused = gate('cards', true, { home: () => homeCurrencyOf(profile), country: () => jurisdictionOf(profile), countryStated: () => countryOnRecord(profile) })
  if (refused) return { ok: false, why: refused.message }
  const closed = flowRefusal('card', mode)
  return closed ? { ok: false, why: closed } : { ok: true, why: null }
}

// ------------------------------------------------------------------------------------------------ a dispute's clocks

const US = CALENDARS.US!
/** A moment's date in New York, where the programme's business days are counted. */
const usDate = (ms: number): string => zonedParts(ms, US.zone).date
const REG_E_6 = { cite: '12 CFR 1005.6(b)(1)', url: 'https://www.consumerfinance.gov/rules-policy/regulations/1005/6/', readOn: '2026-12-10' }
const REG_E_11 = { cite: '12 CFR 1005.11(c)(1) and (2)', url: 'https://www.consumerfinance.gov/rules-policy/regulations/1005/11/', readOn: '2026-12-10' }
export const CLOCKS_NOTE = 'QED counts these dates from Regulation E (12 CFR 1005.6 and 1005.11 on consumerfinance.gov, read 10 Dec 2026), as a guide and not legal advice. Cardholders here are enrolled without an identity check, and for such a prepaid account 12 CFR 1005.18(e)(3) lets the issuer set these limits and procedures aside, so its own terms may give other dates; the card network sets its own chargeback deadlines. Business days run Monday to Friday, with federal holidays counted as business days. Report as early as you can.'
/**
 * A dispute's clocks. The two-business-day one only for a purchase the household does not recognise, from the day the household SAYS it learned
 * of it (12 CFR 1005.6(b)(1) speaks of learning of the loss or theft of the card); the issuer's ten business days from the day the dispute reached
 * it (12 CFR 1005.11(c)(1), with (c)(2)'s 45 days when it credits provisionally). Nothing here says either rule applies: see CLOCKS_NOTE.
 */
export function disputeClocks(reason: string, learnedOn: string | null, reachedIssuerAt: number | null): CardClock[] {
  const out: CardClock[] = []
  if (reason === 'not-recognised' && learnedOn) {
    out.push({ id: 'report-loss', party: 'you', label: 'If the card or its number was lost or stolen: tell the issuer', from: learnedOn, dueDate: addBusinessDays(US, learnedOn, 2), source: REG_E_6,
      words: 'Telling the issuer within two business days of learning that the card or its number was lost or stolen limits what you can be asked to bear to $50; after that the limit is higher. It counts from the day you said you learned of it.' })
  }
  if (reachedIssuerAt === null) return out // the processor gave no time: the date is not guessed
  const reached = usDate(reachedIssuerAt)
  out.push({ id: 'issuer-investigates', party: 'issuer', label: 'The issuer decides whether there was an error', from: reached, dueDate: addBusinessDays(US, reached, 10), source: REG_E_11,
    words: 'From the day your dispute reached the issuer it has 10 business days to decide, or up to 45 days if it credits you provisionally meanwhile (up to 90 for some card purchases, 1005.11(c)(3)). The issuer decides; QED does not.' })
  return out
}

/**
 * Whether a reported state may replace the one shown: nothing undoes an ending, an ending is taken whatever the two clocks say, a later event wins,
 * and on the SAME time the more advanced step wins (a retried older step can carry the same time when no new date was stamped: review round 2).
 */
function replaces(at: number, have: { touched: number; state: string }, next: string, m: { endings: readonly string[]; order: readonly string[] }): boolean {
  if (m.endings.includes(have.state)) return false
  if (m.endings.includes(next)) return true
  if (at !== have.touched) return at > have.touched
  return m.order.indexOf(next) > m.order.indexOf(have.state)
}
/** Each kind's steps that do not end it, least advanced first, and its endings. */
const PURCHASE_STEPS = { order: ['unknown', 'approved'], endings: ['captured', 'reversed', 'declined', 'expired'] }
const DISPUTE_STEPS = { order: ['unknown', 'opened', 'needs-information', 'submitted', 'contested'], endings: ['won', 'closed'] }
const CHALLENGE_STEPS = { order: ['unknown', 'awaiting-cardholder'], endings: ['approved', 'declined', 'expired'] }
const TOKEN_STEPS = { order: ['unknown', 'pending', 'active', 'paused'], endings: ['removed'] }

/** What the household's card programme stands at, from QED's own record of its calls and the processor's reports. Reads nothing outside. */
export function cardView(db: Db, userId: string, personId: string, now: number): CardView {
  const mode = storeMode(db)
  const rows = db.all<Row>(`SELECT id, provider, operation, request_json, outcome_json, state, error, created_at, updated_at FROM outbox WHERE user_id = ? AND port = '${CARD_PORT}' ORDER BY created_at, id`, userId)
  const hints = db.all<Hint>(`SELECT kind, object_ref, hint_json, received_at FROM webhook_events WHERE user_id = ? AND outcome = 'hint' AND provider IN (SELECT DISTINCT provider FROM outbox WHERE user_id = ? AND port = '${CARD_PORT}') ORDER BY received_at, id`, userId, userId)
  // a processor retries a report for hours, so arrival says nothing of order: each report is read by its own time, and one with none never sets a state
  const reports: Report[] = hints.map((h) => { const x = parse<O>(h.hint_json, {}); const t = typeof x.at === 'string' ? Date.parse(x.at) : Number.NaN; return { kind: h.kind, objectRef: h.object_ref, x, at: Number.isFinite(t) ? t : null, receivedAt: h.received_at } })
  const timed = (...kinds: string[]): (Report & { at: number })[] => reports.filter((h): h is Report & { at: number } => h.at !== null && kinds.includes(h.kind)).sort((a, b) => a.at - b.at)
  const req = (r: Row): O => parse<O>(r.request_json, {})
  const out = (r: Row): O | null => (DONE.includes(r.state) && r.outcome_json ? parse<O | null>(r.outcome_json, null) : null)
  const working = (r: Row): string | null => (WORKING.includes(r.state) ? r.state : null)

  // the cardholder: the newest enrolment that was answered, else the one on its way
  let cardholder: CardView['cardholder'] = null
  for (const r of rows.filter((x) => x.operation === 'createCardholder')) {
    const o = out(r)
    if (o) cardholder = { state: str(o.state) ?? 'unknown', cardholderId: str(o.cardholderId), accountRef: str(o.accountRef), since: r.updated_at, working: null }
    else if (working(r) && (!cardholder || cardholder.state !== 'accepted')) cardholder = { state: 'requested', cardholderId: null, accountRef: null, since: r.created_at, working: working(r) }
  }

  // cards: issued by QED, then each change in the order it was answered, then what the processor reported later
  const cards = new Map<string, CardLine & { touched: number }>()
  const issuing: CardLine[] = []
  for (const r of rows) {
    const o = out(r)
    if (r.operation === 'issueCard') {
      if (o && typeof o.cardId === 'string') {
        const lim = asAmount(o.spendLimit)
        cards.set(o.cardId, { cardId: o.cardId, last4: str(o.last4) ?? '????', state: str(o.state) ?? 'unknown', kind: str(o.kind) ?? 'unknown', limit: lim ? line(lim) : null, period: str(o.spendLimitPeriod), issuedAt: r.updated_at, working: null, reported: null, touched: r.updated_at })
      } else if (working(r)) issuing.push({ cardId: `request:${r.id}`, last4: '', state: 'requested', kind: str(req(r).kind) ?? 'virtual', limit: null, period: null, issuedAt: r.created_at, working: working(r), reported: null })
    }
    if (r.operation === 'freeze' || r.operation === 'unfreeze') {
      const c = cards.get(String(req(r).cardId))
      if (!c) continue
      if (o && typeof o.state === 'string') { c.state = o.state; c.touched = r.updated_at; c.working = null }
      else if (working(r)) c.working = r.operation === 'freeze' ? 'freezing' : 'unfreezing'
    }
  }
  // a card's report carries no time of its own (its body states none), so it never sets the state shown: one that differs from QED's last answer
  // is flagged with when it arrived, so the household knows to look again
  for (const h of reports.filter((x) => x.kind === 'card.updated')) {
    const c = h.objectRef ? cards.get(h.objectRef) : undefined
    const st = HINT_CARD[String(h.x.state)]
    if (c && st && st !== c.state && h.receivedAt > c.touched) c.reported = Math.max(c.reported ?? 0, h.receivedAt)
  }
  const last4 = (cardId: string): string | null => cards.get(cardId)?.last4 ?? null

  // purchases: what QED's own test purchases were answered with, then what the processor reported (a later report wins)
  const purchases = new Map<string, Omit<PurchaseLine, 'madeOn'> & { touched: number }>()
  for (const r of rows.filter((x) => x.operation === 'testPurchase')) {
    const o = out(r), a = o ? asAmount(o.amount) : null
    if (o && a && typeof o.authorisationId === 'string' && typeof o.cardId === 'string') purchases.set(o.authorisationId, { authorisationId: o.authorisationId, cardId: o.cardId, last4: last4(o.cardId), amount: line(a), merchant: str(o.merchant) ?? '', state: str(o.state) ?? 'unknown', declineReason: str(o.declineReason), at: str(o.at) ?? new Date(r.updated_at).toISOString(), source: 'answer', disputable: false, touched: r.updated_at })
  }
  for (const h of timed('card_transaction.updated')) {
    const x = h.x
    const id = str(x.purchase), cardId = h.objectRef
    if (!id || !cardId || !cards.has(cardId)) continue
    const have = purchases.get(id)
    const amt = typeof x.amount === 'number' && x.currency === CARD_CURRENCY ? cents(x.amount) : null
    const st = HINT_TX[String(x.status)] ?? 'unknown'
    const reason = st === 'declined' ? HINT_DECLINE[String(x.result)] ?? 'other' : null
    if (have) { if (replaces(h.at, have, st, PURCHASE_STEPS)) { have.state = st; have.declineReason = reason; have.touched = h.at } continue }
    if (!amt) continue
    purchases.set(id, { authorisationId: id, cardId, last4: last4(cardId), amount: amt, merchant: str(x.merchant) ?? '', state: st, declineReason: reason, at: str(x.madeAt) ?? new Date(h.at).toISOString(), source: 'reported', disputable: false, touched: h.at })
  }

  // disputes: those QED opened, with what the processor reported later
  const disputes = new Map<string, DisputeLine & { touched: number }>()
  for (const r of rows.filter((x) => x.operation === 'openDispute')) {
    const o = out(r), a = o ? asAmount(o.amount) : null
    if (!o || !a || typeof o.disputeId !== 'string' || typeof o.authorisationId !== 'string') continue
    const p = purchases.get(o.authorisationId)
    const reason = str(o.reason) ?? 'other', learnedOn = str(req(r).learnedOn)
    // the issuer's clock runs from when the dispute reached it, as the processor reports it: never from when QED recorded the answer
    const filed = typeof o.filedAt === 'string' ? Date.parse(o.filedAt) : Number.NaN
    disputes.set(o.disputeId, { disputeId: o.disputeId, authorisationId: o.authorisationId, merchant: p?.merchant ?? null, amount: line(a), reason, state: str(o.state) ?? 'unknown', resolution: str(o.resolution), openedAt: r.created_at, learnedOn, clocks: disputeClocks(reason, learnedOn, Number.isFinite(filed) ? filed : null), touched: r.updated_at })
  }
  for (const h of timed('dispute.updated')) {
    const d = h.objectRef ? disputes.get(h.objectRef) : undefined
    const next = HINT_DISPUTE[String(h.x.status)] ?? 'unknown'
    if (d && replaces(h.at, d, next, DISPUTE_STEPS)) { d.state = next; d.resolution = typeof h.x.resolution === 'string' ? resolutionWords(h.x.resolution) : d.resolution; d.touched = h.at }
  }
  const disputing = new Set(rows.filter((r) => r.operation === 'openDispute' && !['failed', 'refused'].includes(r.state)).map((r) => String(req(r).authorisationId)))
  for (const p of purchases.values()) p.disputable = (p.state === 'approved' || p.state === 'captured') && !disputing.has(p.authorisationId) && cards.has(p.cardId)

  // 3-D Secure challenges: those raised by a test check or reported by the processor, answered by the household (or not)
  const challenges = new Map<string, ChallengeLine & { touched: number }>()
  for (const r of rows.filter((x) => x.operation === 'testChallenge')) {
    const o = out(r), a = o ? asAmount(o.amount) : null
    if (o && typeof o.challengeId === 'string' && typeof o.cardId === 'string') challenges.set(o.challengeId, { challengeId: o.challengeId, cardId: o.cardId, last4: last4(o.cardId), amount: a ? line(a) : null, merchant: str(o.merchant) ?? '', state: str(o.state) ?? 'unknown', expiresAt: str(o.expiresAt), startedAt: r.updated_at, working: null, touched: r.updated_at })
  }
  for (const h of timed('three_ds_authentication.challenge', 'three_ds_authentication.updated')) {
    const x = h.x
    const id = str(x.challenge), cardId = h.objectRef
    if (!id) continue
    const have = challenges.get(id)
    if (h.kind === 'three_ds_authentication.updated') { const next = HINT_3DS[String(x.result)]; if (have && next && replaces(h.at, have, next, CHALLENGE_STEPS)) { have.state = next; have.touched = h.at } continue }
    if (!cardId || !cards.has(cardId)) continue
    const amt = typeof x.amount === 'number' && x.currency === CARD_CURRENCY && x.exponent === 2 ? cents(x.amount) : null
    if (have) { have.expiresAt = have.expiresAt ?? str(x.expiresAt); continue }
    challenges.set(id, { challengeId: id, cardId, last4: last4(cardId), amount: amt, merchant: str(x.merchant) ?? '', state: 'awaiting-cardholder', expiresAt: str(x.expiresAt), startedAt: h.at, working: null, touched: h.at })
  }
  for (const r of rows.filter((x) => x.operation === 'approveChallenge' || x.operation === 'declineChallenge')) {
    const c = challenges.get(String(req(r).challengeId))
    if (!c) continue
    const o = out(r)
    if (o && typeof o.state === 'string') { c.state = o.state; c.working = null; c.touched = Math.max(c.touched, r.updated_at) }
    else if (working(r)) c.working = r.operation === 'approveChallenge' ? 'approving' : 'declining'
  }
  // a challenge is answered within about ten minutes of being raised; past its stated expiry (or ten minutes with none stated) it has lapsed
  for (const c of challenges.values()) {
    if (c.state !== 'awaiting-cardholder' || c.working) continue
    const end = c.expiresAt ? Date.parse(c.expiresAt) : c.startedAt + 10 * 60_000
    if (Number.isFinite(end) && now > end) c.state = 'expired'
  }

  // wallet tokens: made by a test, removed by the household, and what the processor reported
  const tokens = new Map<string, TokenLine & { touched: number }>()
  for (const r of rows.filter((x) => x.operation === 'testWalletToken')) {
    const o = out(r)
    if (o && typeof o.tokenId === 'string' && typeof o.cardId === 'string') tokens.set(o.tokenId, { tokenId: o.tokenId, cardId: o.cardId, last4: last4(o.cardId), wallet: str(o.wallet) ?? 'unknown', state: str(o.state) ?? 'unknown', working: null, touched: r.updated_at })
  }
  for (const h of timed('tokenization.updated')) {
    const x = h.x
    const id = str(x.token), cardId = h.objectRef
    if (!id || !cardId || !cards.has(cardId)) continue
    const st = HINT_TOKEN[String(x.status)] ?? 'unknown'
    const have = tokens.get(id)
    if (have) { if (replaces(h.at, have, st, TOKEN_STEPS)) { have.state = st; have.touched = h.at } continue }
    const w = String(x.wallet ?? '')
    tokens.set(id, { tokenId: id, cardId, last4: last4(cardId), wallet: w === 'APPLE_PAY' ? 'apple-pay' : w === 'GOOGLE_PAY' ? 'google-pay' : w === 'SAMSUNG_PAY' ? 'samsung-pay' : 'unknown', state: st, working: null, touched: h.at })
  }
  for (const r of rows.filter((x) => x.operation === 'removeToken')) {
    const t = tokens.get(String(req(r).tokenId))
    if (!t) continue
    const o = out(r)
    if (o && typeof o.state === 'string') { t.state = o.state; t.working = null; t.touched = Math.max(t.touched, r.updated_at) }
    else if (working(r)) t.working = 'removing'
  }

  const strip = <T extends { touched: number }>(x: T): Omit<T, 'touched'> => { const { touched: _t, ...rest } = x; return rest }
  return {
    mode, modeWords: modeWords(mode), today: usDate(now), clocksNote: CLOCKS_NOTE, sending: { ...CARD_SENDING }, offered: cardOffer(db, userId, personId, mode),
    processor: rows[0]?.provider ?? null,
    cardholder,
    cards: [...[...cards.values()].map(strip), ...issuing],
    purchases: [...purchases.values()].map((p) => { const t = Date.parse(p.at); return { ...strip(p), madeOn: Number.isFinite(t) ? usDate(t) : usDate(now) } }).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)),
    challenges: [...challenges.values()].map(strip).sort((a, b) => b.startedAt - a.startedAt),
    disputes: [...disputes.values()].map(strip).sort((a, b) => b.openedAt - a.openedAt),
    tokens: [...tokens.values()].map(strip),
    requests: rows.slice(-20).reverse().map((r) => ({ id: r.id, operation: r.operation, state: r.state, at: r.created_at, updatedAt: r.updated_at, error: r.error })),
  }
}

// ------------------------------------------------------------------------------------------------ the checks before a request

export type CardOperation = 'createCardholder' | 'issueCard' | 'freeze' | 'unfreeze' | 'approveChallenge' | 'declineChallenge' | 'openDispute' | 'removeToken' | 'testPurchase' | 'testChallenge' | 'testWalletToken'
export const CARD_OPERATIONS = Object.keys(DIRECTIONS) as CardOperation[]
export interface PreparedCardRequest {
  operation: CardOperation
  /** The object the change is made to (its key names it, so that a call in doubt can be looked up by the key alone); null for a new one. */
  target: string | null
  /** The request in the Card port's words, without its idempotency key: what an outbox row holds. Never a person's details. */
  request: Record<string, unknown>
  /** An enrolment's personal details, apart from the request: resolved by reference at send time (the framework's), never in a row. */
  personal: CardholderDetails | null
  /** An opened dispute's note in the household's own words: for the household's dispute record only (purged with the household), never in `request`. */
  householdNote?: string | null
  /** What the approval sheet says, in plain words: the terms the passkey signs (for a protective request, what the person confirms). */
  title: string
  terms: string[]
  /** Decision O-22: it can only reduce what can move, so it needs an approver's session, never a passkey, and nothing on its way holds it back. */
  protective: boolean
  authority: 'approver-session' | 'passkey'
  /** It loosens a protection (unfreezing): a passkey past its first day, and a fresh confirmation. */
  loosens: boolean
  /** A test environment's simulation: never in live. */
  testOnly: boolean
}

const bad = (message: string, field?: string): AppError => new AppError(422, 'card_request', message, field ? { [field]: message } : undefined)
/** Luhn's check, which every card number passes. */
const luhnOk = (d: string): boolean => { let sum = 0; for (let i = 0; i < d.length; i++) { let x = Number(d[d.length - 1 - i]); if (i % 2) { x *= 2; if (x > 9) x -= 9 }; sum += x }; return sum % 10 === 0 }
/** Digits in groups split by spaces, dots, commas, dashes, slashes, bars, colons or underscores. */
const SPLIT_DIGITS = /\d+(?:[\s.,\-_/\\|:]{1,3}\d+)+/g
/**
 * Whether a person's text looks like a card number, however it is split: twelve digits in a row, or 13 to 19 digits in groups that pass Luhn's
 * check or come in fours (as a card is printed). A date or an amount beside another rarely passes both.
 */
export function looksLikeCardNumber(s: string): boolean {
  if (/\d{12,}/.test(s)) return true
  for (const m of s.matchAll(SPLIT_DIGITS)) {
    const d = m[0].replace(/\D/g, '')
    if (d.length >= 13 && d.length <= 19 && (luhnOk(d) || /^\d{4}(?:[\s.,\-_/\\|:]{1,3}\d{4}){2,}/.test(m[0]))) return true
  }
  return false
}
/** A security code or a PIN named as such: the word, then three or four digits. */
const CODE_NAMED = /\b(?:cvv2?|cvc2?|cvn|cid|csc|pin|(?:security|card|verification)?\s*code)\b[^0-9]{0,12}\d{3,4}(?!\d)/i
const text = (v: unknown, field: string, o: { min?: number; max: number; pattern?: RegExp; what: string }): string => {
  const s = typeof v === 'string' ? v.trim() : ''
  if (s.length < (o.min ?? 1) || s.length > o.max) throw bad(`${o.what} is ${o.min ?? 1} to ${o.max} characters.`, field)
  if (o.pattern && !o.pattern.test(s)) throw bad(`${o.what} is not in the form asked for.`, field)
  if (looksLikeCardNumber(s)) throw bad('That looks like a card or account number: QED never takes one. Remove it.', field)
  if (CODE_NAMED.test(s)) throw bad('That looks like a card\'s security code or a PIN: QED never takes one. Remove it.', field)
  return s
}
const usdCents = (v: unknown, field: string, max: number, what: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw bad(`${what} is a whole number of cents above nothing.`, field)
  if (v > max) throw bad(`${what} is at most ${moneyText(money(CARD_CURRENCY, max))}.`, field)
  return v
}
const amountJson = (c: number): Record<string, unknown> => ({ instrument: 'iso4217:USD', exponent: 2, minor: String(c) })
const usdText = (c: number): string => moneyText(money(CARD_CURRENCY, c))
/** The last line of every request's terms: the money mode in the server's own words, and what the processor is in it. */
const modeNote = (mode: MoneyMode): string => mode === 'live'
  ? 'A real card and real money.'
  : `${modeWords(mode)}: ${mode === 'paper' ? 'the card processor is a simulator on this computer' : 'the card processor\'s simulator on this computer, until a key for its test environment can be proved'}. No real card is made and no money moves.`
const SANCTIONED = new Set(['BLR', 'CUB', 'IRN', 'PRK', 'RUS', 'SDN', 'SYR', 'UKR'])
const DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Check one request against the household's own programme and say exactly what it would ask for. Throws a plain refusal for anything the
 * household may not ask (another household's card, a purchase that cannot be disputed, a check no longer waiting, a test in live). A freeze
 * always passes, whatever else is on its way for the card: it can only reduce what can move.
 */
export function prepareCardRequest(view: CardView, body: Record<string, unknown>, personRef: string): PreparedCardRequest {
  if (!view.offered.ok) throw new AppError(403, 'card_not_offered', view.offered.why ?? 'Cards are not offered here.')
  const op = body.operation as CardOperation
  if (op === 'createCardholder' && !isPartyRef(personRef)) throw bad('The person is named only by a party record of this household (party:prt_…), never by a name, an email address or a user id.', 'personRef')
  if (!CARD_OPERATIONS.includes(op)) throw bad('That is not something a card can be asked to do.')
  const note = modeNote(view.mode)
  const testOnly = op === 'testPurchase' || op === 'testChallenge' || op === 'testWalletToken'
  if (testOnly && view.mode === 'live') throw new AppError(403, 'card_test_only', 'Test purchases, checks and wallet tokens exist only on paper and in the sandbox.')
  const enrolled = view.cardholder?.state === 'accepted' ? view.cardholder : null
  const protective = DIRECTIONS[op] === 'protective'
  /** One of the household's cards; unless the request is protective, not while another request for it is on its way. */
  const myCard = (id: unknown): CardLine => {
    const c = view.cards.find((x) => x.cardId === id && !x.cardId.startsWith('request:'))
    if (!c) throw new AppError(404, 'not_found', 'That card is not one of this household\'s cards.')
    if (c.working && !protective) throw new AppError(409, 'card_busy', 'A request for this card is still on its way. Wait for its answer.')
    return c
  }
  const base = { operation: op, personal: null, protective, authority: protective ? 'approver-session' as const : 'passkey' as const, loosens: false, testOnly }

  switch (op) {
    case 'createCardholder': {
      if (view.cardholder && view.cardholder.state !== 'rejected') throw new AppError(409, 'card_enrolled', view.cardholder.state === 'accepted' ? 'This household already has a cardholder.' : 'An enrolment is already on its way.')
      const a = (typeof body.address === 'object' && body.address !== null ? body.address : {}) as Record<string, unknown>
      const country = text(a.country, 'country', { min: 3, max: 3, pattern: /^[A-Z]{3}$/, what: 'The country (three capital letters, as USA)' })
      if (SANCTIONED.has(country)) throw bad('The card processor does not enrol cardholders in that country.', 'country')
      const personal: CardholderDetails = {
        givenName: text(body.givenName, 'givenName', { max: 24, pattern: /^[\p{L}][\p{L}' .-]*$/u, what: 'The first name' }),
        familyName: text(body.familyName, 'familyName', { max: 24, pattern: /^[\p{L}][\p{L}' .-]*$/u, what: 'The family name' }),
        email: text(body.email, 'email', { min: 5, max: 80, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/, what: 'The email address' }),
        phone: text(body.phone, 'phone', { min: 8, max: 16, pattern: /^\+[1-9]\d{6,14}$/, what: 'The phone number (with + and the country code)' }),
        address: {
          line1: text(a.line1, 'line1', { max: 40, what: 'The first line of the address' }),
          line2: a.line2 === undefined || a.line2 === null || a.line2 === '' ? null : text(a.line2, 'line2', { max: 40, what: 'The second line of the address' }),
          city: text(a.city, 'city', { max: 30, what: 'The city' }),
          region: country === 'USA' ? text(a.region, 'region', { min: 2, max: 2, pattern: /^[A-Z]{2}$/, what: 'The state (two capital letters, as NY)' }) : a.region ? text(a.region, 'region', { max: 24, what: 'The region' }) : null,
          postalCode: text(a.postalCode, 'postalCode', { min: 2, max: 12, pattern: country === 'USA' ? /^\d{5}(-\d{4})?$/ : /^[A-Za-z0-9 -]+$/, what: 'The postal code' }),
          country,
        },
      }
      if (body.consent !== true) throw bad('Say that you ask for a card to be issued in your name: no card is issued without it.', 'consent')
      // the request names the person; the details travel apart, by reference, and are resolved only when the request is sent
      // the approval binds the details by their hash (the lead, round 2): the adapter refuses any resolved at send time whose hash differs
      return { ...base, personal, target: null, request: { personRef, details: null, detailsHash: contentHash(personal) }, title: 'Enrol as a cardholder', terms: [`Enrol ${personal.givenName} ${personal.familyName} as the cardholder of this household's card programme.`, 'The card processor receives your name, email, phone number and address: the details a prepaid card in your name needs. It receives no card number, password or passkey.', 'You ask for a card to be issued in your name.', note] }
    }
    case 'issueCard': {
      if (!enrolled) throw new AppError(409, 'card_no_holder', 'Enrol as a cardholder first.')
      if (view.cards.filter((c) => c.state !== 'cancelled').length >= MAX_CARDS) throw new AppError(409, 'card_limit', `A household has at most ${MAX_CARDS} cards here.`)
      const limit = body.limitCents === undefined || body.limitCents === null ? null : usdCents(body.limitCents, 'limitCents', MAX_LIMIT_CENTS, 'The spending limit')
      const period = limit === null ? null : ['transaction', 'month', 'year'].includes(String(body.period)) ? String(body.period) : null
      if (limit !== null && period === null) throw bad('Say whether the limit is for each purchase, each month or each year.', 'period')
      if (!enrolled.cardholderId) throw new AppError(409, 'card_no_holder', 'The card processor gave no reference for the cardholder: enrol again.')
      return { ...base, target: null, request: { cardholderId: enrolled.cardholderId, kind: 'virtual', spendLimit: limit === null ? null : amountJson(limit), spendLimitPeriod: period }, title: 'Issue a virtual card',
        terms: ['Issue a virtual card in US dollars to the household\'s cardholder.', limit === null ? 'No spending limit is set on the card: the card processor\'s own limits apply.' : `The card approves at most ${usdText(limit)} ${period === 'transaction' ? 'for each purchase' : period === 'month' ? 'in a month' : 'in a year'}.`, 'You can freeze it at any time.', note] }
    }
    case 'freeze': {
      // protective: never held back by a request on its way (an unfreeze in doubt included), and a card thought frozen may be frozen again
      const c = myCard(body.cardId)
      if (c.state === 'cancelled') throw new AppError(409, 'card_state', 'A cancelled card takes no purchases: there is nothing to freeze.')
      return { ...base, target: c.cardId, request: { cardId: c.cardId }, title: `Freeze the card ending ${c.last4}`, terms: [`Freeze the card ending ${c.last4}: every purchase is declined until you unfreeze it.`, 'A freeze can only stop money moving, so it needs no passkey.', note] }
    }
    case 'unfreeze': {
      const c = myCard(body.cardId)
      if (c.state !== 'frozen') throw new AppError(409, 'card_state', 'Only a frozen card can be unfrozen.')
      return { ...base, loosens: true, target: c.cardId, request: { cardId: c.cardId }, title: `Unfreeze the card ending ${c.last4}`, terms: [`Unfreeze the card ending ${c.last4}: it approves purchases again, within its limit.`, note] }
    }
    case 'approveChallenge':
    case 'declineChallenge': {
      const ch = view.challenges.find((x) => x.challengeId === body.challengeId)
      if (!ch) throw new AppError(404, 'not_found', 'That check is not one of this household\'s.')
      // declining is protective: an approval on its way does not hold it back; approving waits for nothing else
      if (ch.state !== 'awaiting-cardholder' || (ch.working && !protective)) throw new AppError(409, 'challenge_closed', 'This check is no longer waiting for an answer.')
      const approve = op === 'approveChallenge'
      const what = `${ch.amount ? ch.amount.text : 'a check'} at ${ch.merchant || 'a merchant'}`
      return { ...base, target: ch.challengeId, request: { challengeId: ch.challengeId }, title: approve ? 'Approve an online purchase' : 'Decline an online purchase',
        terms: [approve ? `Approve ${what} with the card ending ${ch.last4 ?? '????'}: you are making this purchase.` : `Decline ${what} with the card ending ${ch.last4 ?? '????'}: you are not making this purchase.`, 'The merchant is told by the card network; then return to the merchant\'s page.', note] }
    }
    case 'openDispute': {
      const p = view.purchases.find((x) => x.authorisationId === body.authorisationId)
      if (!p) throw new AppError(404, 'not_found', 'That purchase is not one of this household\'s.')
      if (!p.disputable) throw new AppError(409, 'not_disputable', p.state === 'declined' ? 'A declined purchase took no money: there is nothing to dispute.' : 'This purchase is already disputed, or cannot be disputed.')
      const amount = usdCents(body.amountCents, 'amountCents', Number(p.amount.minor), 'The amount disputed')
      const reason = body.reason as DisputeReason
      if (!DISPUTE_REASONS.includes(reason)) throw bad('Choose why you dispute it.', 'reason')
      // the day the household learned of a purchase it does not recognise: its own clock starts there (asked only for that reason)
      let learnedOn: string | null = null
      if (reason === 'not-recognised') {
        const d = typeof body.learnedOn === 'string' ? body.learnedOn.trim() : ''
        if (!DATE.test(d) || Number.isNaN(Date.parse(`${d}T12:00:00Z`)) || new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) !== d) throw bad('When did you learn of this purchase? Give the date, as 2026-11-18.', 'learnedOn')
        if (d > view.today) throw bad('That date is in the future.', 'learnedOn')
        if (d < p.madeOn) throw bad('That date is before the purchase was made.', 'learnedOn')
        learnedOn = d
      }
      // decision O-35: the household's own words never go into an outbox row nor to the provider; they stay in the household's dispute record
      const householdNote = body.note === undefined || body.note === null || body.note === '' ? null : text(body.note, 'note', { max: 500, what: 'The note' })
      return { ...base, householdNote, target: p.authorisationId, request: { authorisationId: p.authorisationId, amount: amountJson(amount), reason, learnedOn }, title: `Dispute ${p.amount.text} at ${p.merchant}`,
        terms: [`Ask the card's issuer to dispute ${usdText(amount)} of ${p.amount.text} paid to ${p.merchant} on the card ending ${p.last4 ?? '????'}.`, `Why: ${REASON_WORDS[reason]}.`, ...(learnedOn ? [`You learned of it on ${learnedOn}.`] : []), 'The issuer investigates and decides, and files a chargeback with the card network; QED does not decide it.', note] }
    }
    case 'removeToken': {
      // protective: a removal on its way does not hold back another
      const t = view.tokens.find((x) => x.tokenId === body.tokenId)
      if (!t) throw new AppError(404, 'not_found', 'That wallet token is not one of this household\'s.')
      if (t.state === 'removed') throw new AppError(409, 'token_state', 'That wallet token is already removed.')
      return { ...base, target: t.tokenId, request: { tokenId: t.tokenId }, title: `Remove the card from ${WALLET_WORDS[t.wallet] ?? 'a wallet'}`, terms: [`Remove the card ending ${t.last4 ?? '????'} from ${WALLET_WORDS[t.wallet] ?? 'the wallet'}: payments with that wallet stop. The card itself keeps working.`, 'A removal can only stop money moving, so it needs no passkey.', note] }
    }
    case 'testPurchase':
    case 'testChallenge': {
      const c = myCard(body.cardId)
      if (c.state === 'cancelled') throw new AppError(409, 'card_state', 'A cancelled card takes no purchases.')
      const amount = usdCents(body.amountCents, 'amountCents', MAX_TEST_CENTS, 'The amount')
      const merchant = typeof body.merchant === 'string' && TEST_MERCHANTS.includes(body.merchant) ? body.merchant : (() => { throw bad('Choose one of the test merchants.', 'merchant') })()
      return op === 'testPurchase'
        ? { ...base, target: c.cardId, request: { cardId: c.cardId, amount: amountJson(amount), merchant }, title: 'Make a test purchase', terms: [`A test merchant, ${merchant}, asks the card ending ${c.last4} for ${usdText(amount)}.`, 'It is the card processor\'s own simulation of a purchase: no merchant, no card network and no money are involved. Your balances do not change.', note] }
        : { ...base, target: c.cardId, request: { cardId: c.cardId, amount: amountJson(amount), merchant }, title: 'Start a test online check (3-D Secure)', terms: [`A test merchant, ${merchant}, asks the card's issuer to check that it is you paying ${usdText(amount)} with the card ending ${c.last4}.`, 'A merchant name with the word CHALLENGE asks for your answer, as the card processor documents; any other name passes without one.', note] }
    }
    case 'testWalletToken': {
      const c = myCard(body.cardId)
      if (c.state !== 'active') throw new AppError(409, 'card_state', 'Only an active card can be added to a wallet.')
      const wallet = body.wallet as Wallet
      if (!WALLETS.includes(wallet)) throw bad('Choose a wallet.', 'wallet')
      return { ...base, target: c.cardId, request: { cardId: c.cardId, wallet }, title: `Add the card to a test ${WALLET_WORDS[wallet]}`, terms: [`The card processor simulates ${WALLET_WORDS[wallet]} asking for a token for the card ending ${c.last4}.`, 'No phone and no wallet are involved: it is a test. Adding a card to a real wallet from this page is not built.', note] }
    }
  }
}
export const REASON_WORDS: Readonly<Record<DisputeReason, string>> = {
  'not-recognised': 'I do not recognise this purchase', 'not-received': 'I did not receive what I paid for', 'not-as-described': 'What I received is not as described',
  duplicate: 'I was charged twice for one purchase', 'wrong-amount': 'I was charged the wrong amount', cancelled: 'I cancelled it and was still charged',
  'refund-not-processed': 'A refund I was promised has not arrived', other: 'Another reason',
}
export const WALLET_WORDS: Readonly<Record<string, string>> = { 'apple-pay': 'Apple Pay', 'google-pay': 'Google Pay', 'samsung-pay': 'Samsung Pay' }

/** The approval document a card request will be signed as (purpose "action": the outbox's binding reads its action), once sending is on. A protective request is never signed. */
export function cardDocument(p: PreparedCardRequest, o: { economicId: string; venue: string; mode: MoneyMode }): Record<string, unknown> {
  if (p.protective) throw new Error(`"${p.operation}" is protective (decision O-22): it needs an approver's session, as the emergency stop does, and is never signed with a passkey.`)
  return { v: 2, currency: CARD_CURRENCY, economicId: o.economicId, moneyMode: o.mode, card: { title: p.title, terms: p.terms, testOnly: p.testOnly }, action: { kind: p.operation, venue: o.venue, params: p.request } }
}
