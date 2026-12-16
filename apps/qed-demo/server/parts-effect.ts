/**
 * The parts table, asked again where an effect happens (R17 ACCESS round 2, M2 and M6; ADR-5 decision 14).
 *
 * The gate (server/parts-table.ts `gate`) answers a REQUEST, by the household the request acts in. But an approval is signed on a
 * person's route (which the table keeps open to every currency and country: it is about the person) and carried out later, by code that
 * runs for the household the APPROVAL belongs to, sometimes on a request of another household's person (a guardian's co-signature acts
 * on the wallet of the household that asked). So the table is read again at the point of effect, from the same row:
 *
 *   - `assertPart(db, partId, householdId)`: the gate's own answer for that household's home currency and country in this store's money
 *     mode, thrown as the refusal the gate would have sent. Called where an approval is spent (`consumeApproval`), where an approved
 *     action is made (`submitApprovedAction`, `createAction`), where a netting cycle settles, where the wallet executes a proposal, for
 *     a guardian's answer (the TARGET household's wallet part), and at the top of the four functions behind the exchange and the
 *     payment abroad (M6).
 *   - `assertApprovalPart(db, approval)`: the same, for the part the approval's purpose leads to (APPROVAL_PURPOSE_PARTS), for the
 *     approval's own household.
 *   - `modeOutside(db, method, path)`: the money mode's answer for a request (the door table, server/mode.ts through server/door.ts).
 */
import { AppError, type Db } from './core.ts'
import { routeRefusal } from './door.ts'
import { householdHome } from './home-currency.ts'
import { countryOnRecord, getProfile, jurisdictionOf } from './household.ts'
import { classifyRoute, paperSourceRefusal, storeMode } from './mode.ts'
import { assertOffered, FX_DESK_OFFER } from './eligibility.ts'
import { tryReadApprovalDocument } from './document-versions.ts'
import { gate, type Outside, PAPER, type Part } from './parts-table.ts'
import { ROUTE_PARTS } from './route-parts.ts'

/**
 * The part each approval purpose leads to (server/document-versions.ts holds the closed list of purposes; a test holds this map equal to it).
 * The approval's own household is asked about this part where the approval is spent.
 */
export const APPROVAL_PURPOSE_PARTS: Readonly<Record<string, string>> = {
  action: 'actions',
  'program-version': 'programs',
  run: 'runs',
  'goal-release': 'goals',
  rail: 'vault.change',
  'fx-conversion': 'fx.exchange',
  'xb-payment': 'abroad.pay',
  'commerce-mandate': 'commerce',
  'chain-closing': 'chain-books',
  netting: 'desk',
  'cnhk-order': 'cnhk',
}

/** The money mode's answer for a request: a changing route behind a door is closed in a store whose mode takes no outside value (server/door.ts); in paper, or for a read, it is open. Never asks the table. */
export const modeOutside = (db: Pick<Db, 'get'>, method: string, path: string): Outside => () => {
  if (method === 'GET') return { open: true }
  const closed = routeRefusal(db, method, path)
  return closed ? { open: false, status: 409, code: closed.code, message: closed.message } : { open: true }
}

/** Whether any changing route that declares this part is behind a door of server/mode.ts DOORS. */
const doorLed = new Map<string, boolean>()
function behindADoor(p: Part): boolean {
  let led = doorLed.get(p.id)
  if (led === undefined) {
    led = Object.entries(ROUTE_PARTS).some(([key, id]) => { const [method, path] = key.split(' '); return id === p.id && method !== 'GET' && classifyRoute(method!, path!)?.kind === 'door' })
    doorLed.set(p.id, led)
  }
  return led
}
/** The money mode's answer for a part, where no request is in hand: a part that a door leads to is closed in a store whose mode takes no outside value, with the door's own sentence. */
const modeOutsidePart: Outside = (p, mode) => {
  const sentence = paperSourceRefusal(mode, 'buy')
  return sentence !== null && behindADoor(p) ? { open: false, status: 409, code: 'no_partner_backing', message: sentence } : { open: true }
}

/** The sentence an offer words a country refusal in, for a part that has ONE offer (the exchange): the offer's own, the research's clause included. null: the part has none, and the gate's generic sentence is used. */
export function countryWords(p: Part, country: string): string | null {
  if (p.id !== 'fx.exchange') return null
  try { assertOffered(FX_DESK_OFFER, country); return null } catch (e) { return e instanceof AppError ? e.message : null }
}

/**
 * THE PROTECTIVE EFFECTS: one closed, named list. Each only takes authority away or stops things; none moves money, and none is ever refused
 * for the money mode (a store that takes no outside value must still let a person stop, revoke and withdraw). The home currency and the
 * country are still asked. An effect is named at its call site (`assertPart(..., { protective })`); a test holds the sites and the list equal.
 */
export const PROTECTIVE_EFFECTS = {
  'guardian-decline': 'A guardian declining to co-sign a recovery sends nothing and spends nothing.',
  'guardian-withdraw': 'A guardian withdrawing a co-signature cancels a pending recovery: it takes a signature away.',
  'revoke-instruction': 'Revoking an instruction ends its authority everywhere; it moves nothing.',
  'wallet-stopping-action': 'A wallet action that only pauses, revokes or voids (pause, guardian-pause, revoke-mandate, void-all, policy-revoke) takes the agent\'s authority away.',
  'pause-household': 'Pausing QED stops every autonomous activity; it moves nothing.',
} as const
export type ProtectiveEffect = keyof typeof PROTECTIVE_EFFECTS
/** The wallet actions that only stop things (server/rail.ts STOPPING_KINDS, which a test holds equal). */
export const WALLET_STOPPING_ACTIONS: readonly string[] = ['pause', 'guardian-pause', 'revoke-mandate', 'void-all', 'policy-revoke']

export interface AssertOptions {
  /** Replaces the money mode's answer (a test's). */
  outside?: Outside
  /** A protective effect (PROTECTIVE_EFFECTS): the money mode is not asked. */
  protective?: ProtectiveEffect
  /** false: the country is left to the caller's own offer check, worded by what the request names (prepareAbroad). */
  country?: false
}

/**
 * Refuses (as the gate would, with its status, code and words) unless this part of the table is open to the household: its home
 * currency, its country and, in a store whose mode is not paper, the money mode (never for a protective effect). A household the table
 * has no profile for is read as the default (the rupee, India), as the gate reads it.
 */
export function assertPart(db: Db, partId: string, householdId: string, o: AssertOptions = {}): void {
  const refusal = gate(partId, true, { home: () => householdHome(db, householdId), country: o.country === false ? () => 'IN' : () => jurisdictionOf(getProfile(db, householdId)), countryStated: () => countryOnRecord(getProfile(db, householdId)), words: countryWords, ...(o.country === false ? { request: true as const } : {}) }, o.protective !== undefined ? PAPER : storeMode(db), o.outside ?? modeOutsidePart)
  if (refusal) throw new AppError(refusal.status, refusal.code, refusal.message)
}

/**
 * The part an approval's purpose leads to, asked for the approval's own household (`user_id`: the workspace the approval belongs to).
 * A wallet approval of a stopping action is a protective effect. A purpose this build does not read has no part here: the one closed list
 * of purposes (server/document-versions.ts) refuses it wherever its document is read, by name.
 */
export function assertApprovalPart(db: Db, a: { purpose: string; user_id: string; document?: string }): void {
  if (!Object.hasOwn(APPROVAL_PURPOSE_PARTS, a.purpose)) return
  const read = a.purpose === 'rail' && a.document !== undefined ? tryReadApprovalDocument<{ action?: unknown }>({ purpose: a.purpose, document: a.document }) : null // read through the one door
  const stopping = read !== null && 'doc' in read && WALLET_STOPPING_ACTIONS.includes(String(read.doc.action))
  assertPart(db, APPROVAL_PURPOSE_PARTS[a.purpose]!, a.user_id, stopping ? { protective: 'wallet-stopping-action' } : {})
}
