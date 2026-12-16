/**
 * R17 LEDGER lane: the movement register (ADR-2 decision 1 as amended by A1, A2 and A3; decisions 4, 5, 7, 8 and 15).
 *
 * One row per movement that reaches outside the household or passes between two households, written by the flow that
 * makes it, in the same transaction as its household entry (server/ledger.ts `post`, through its `movement` field). The row
 * states what only the flow knows: the kind, the counterparty, the rail, the source and its key, and the holder of each
 * account the entry changed (a leg). Its life is a list of append-only events (opened, filled, in doubt, booked,
 * compensated); the newest is its state, and for a movement's state the register wins. Every event has an ordering number
 * taken under the installation's single writer lock (SQLite's write lock, BEGIN IMMEDIATE): unique, gap-free, in commit
 * order. The house books (server/house-books.ts) are a projection of these events, built off the request path.
 *
 * Nothing here changes an amount, an entry or a balance of a household: a step that cannot be recorded refuses the whole
 * transaction it is part of, so an entry is never booked without its row, and a row never exists without its entry. One
 * exception, by the review of stage 1: the fill of a protective sale (the floor's, a protective exit's) is booked even when its
 * step is refused, and the refusal is raised as a break (server/ledger.ts post), because the register never stops protection.
 */
import { fromAmountText, toAmountText } from '../shared/amount-text.ts'
import { recordBreak } from './breaks.ts'
import { compensate } from './compensations.ts'
import { AppError, type Db, j, newId, parse } from './core.ts'
import { requireCutover } from './cutover.ts'
import { storeMode } from './mode.ts'
import { sha256hex } from './receipts.ts'

// ------------------------------------------------------------------------------------------------ what may be written

/** Decision 7: every source of movement, by name. A key is unique within its household and source. */
export const SOURCES = {
  action: 'the action engine: an owner\'s approved payment or order, an instruction\'s run, an agent\'s purchase (key: the economic id, or a fill id)',
  'desk:fx': 'the exchange desk (key: the quote)',
  'desk:abroad': 'payments abroad (key: the payment abroad)',
  'desk:cnhk': 'the China and Hong Kong desk, worked by its own timer (key: the fill)',
  'route:goal': 'a goal\'s release (key: the economic id)',
  'route:netting': 'netting between workspaces (key: the cycle)',
  'route:money-in': 'money in by hand on paper (key: the entry\'s own reference)',
  'route:household': 'a household\'s opening balances (key: opening)',
  'engine:bank': 'the paper bank\'s own events: salary, instalments, interest (key: the entry\'s reference)',
  'engine:abroad': 'a payment abroad credited on its value date (key: the payment abroad)',
  'engine:dispute': 'a dispute\'s outcome (key: the dispute)',
  'engine:securities': 'a bond\'s coupon (key: the entry\'s reference)',
  'engine:recon': 'a reversal found by reconciliation (key: the economic id)',
  escrow: 'the paper escrow, by a role\'s move or a deadline\'s default (key: the milestone)',
  chain: 'the chain\'s logs, booked at two confirmations (key: transaction, log and block)',
  cutover: 'the opening baseline at the cut-over (key: holder and asset)',
} as const
export type Source = keyof typeof SOURCES

/** The movement types, each owned by one flow: a compensation of a movement is always its own flow's (decision 6). */
export const KINDS = {
  payment: { flow: 'payment', words: 'a payment to a payee, a card, a loan, a deposit or a goal' },
  'fund-purchase': { flow: 'fund', words: 'money paid to a fund house for units' },
  fill: { flow: 'order', words: 'an order\'s fill at a venue (units for money, or money for units)' },
  'sale-settlement': { flow: 'order', words: 'the money from a sale arriving on its settlement day' },
  conversion: { flow: 'fx', words: 'a conversion at the exchange desk' },
  'abroad-payment': { flow: 'abroad', words: 'a payment abroad on a route, credited on its value date' },
  salary: { flow: 'paper-bank', words: 'a salary paid in by the paper bank' },
  instalment: { flow: 'paper-bank', words: 'a loan instalment taken by the paper bank' },
  'card-interest': { flow: 'paper-bank', words: 'card interest charged by the paper bank' },
  'savings-interest': { flow: 'paper-bank', words: 'savings interest paid by the paper bank' },
  coupon: { flow: 'securities', words: 'a bond\'s coupon' },
  'money-in': { flow: 'money-in', words: 'money entered by hand on paper' },
  opening: { flow: 'household', words: 'a household\'s typed opening balances on paper' },
  'escrow-earning': { flow: 'escrow', words: 'the paper escrow paying an earner' },
  netting: { flow: 'netting', words: 'a workspace\'s side of a netting cycle' },
  'cnhk-fill': { flow: 'cnhk', words: 'a fill at the China and Hong Kong desk' },
  'cnhk-settlement': { flow: 'cnhk', words: 'the money from a China or Hong Kong sale arriving' },
  'cnhk-fixture': { flow: 'cnhk', words: 'a holding placed by the desk\'s test path' },
  chain: { flow: 'chain', words: 'a movement of the household\'s wallet on the chain' },
  'chain-closing': { flow: 'chain', words: 'the closing of what the books held on a chain that is gone' },
  'opening-baseline': { flow: 'cutover', words: 'what a household held at a holder when the register started' },
  // compensations: each typed by server/compensations.ts, each its original's flow
  'payment-returned': { flow: 'payment', words: 'a payment the rail returned before it settled' },
  'payment-reversed': { flow: 'payment', words: 'a settled payment the rail reversed' },
  'dispute-refund': { flow: 'payment', words: 'a payee\'s refund after a dispute' },
  'fund-purchase-returned': { flow: 'fund', words: 'a fund purchase\'s money returned by the fund house' },
  'chain-reorg': { flow: 'chain', words: 'a chain booking undone by a reorganisation' },
} as const
export type MovementKind = keyof typeof KINDS

/**
 * Decision 4: who holds what is stated per party, not assumed. A holder is where a household's value sits; its model says
 * which house account carries it. `none` is a paper desk (no one holds money for anyone); `partner` is a partner holding
 * for QED's customers (none exists yet: which model each live party has is a legal question, for the owner); `own` is the
 * customer's own account (the household's own wallet on the chain); `transit` is money on its way on a rail; `tax` is tax
 * withheld or collected, held by the tax authority as a credit of the customer's.
 */
export type HoldingModel = 'none' | 'partner' | 'own' | 'transit' | 'tax'
export const PARTIES: readonly { pattern: RegExp; model: HoldingModel; words: string }[] = [
  { pattern: /^paper-bank$/, model: 'none', words: 'the paper bank: the bank account, the fixed deposit and the set-aside accounts' },
  { pattern: /^paper-(crypto|mf|exchange|gsec|us-exchange|cnhk)$/, model: 'none', words: 'a paper venue: its holdings, and money it owes from a sale' },
  { pattern: /^paper-(rail|fx-desk|abroad|escrow)$/, model: 'none', words: 'a paper counterparty that holds nothing for anyone: the rail\'s payees, the exchange desk, the routes abroad, the escrow\'s client' },
  { pattern: /^household$/, model: 'none', words: 'another household of this installation (a transfer inside QED)' },
  { pattern: /^chain:eip155:\d+$/, model: 'own', words: 'the household\'s own wallet on a chain' },
  { pattern: /^chain-escrow:eip155:\d+$/, model: 'own', words: 'an escrow contract on a chain, holding a household\'s tokens for work it commissioned: on the chain, never held by QED' },
  { pattern: /^transit:[a-z0-9-]+$/, model: 'transit', words: 'money on its way on a rail or a route' },
  { pattern: /^tax:(tds|tcs)$/, model: 'tax', words: 'tax deducted or collected at source, a credit against the household\'s tax' },
]
export function partyModel(party: string): HoldingModel | null {
  return PARTIES.find((p) => p.pattern.test(party))?.model ?? null
}

export type MovementState = 'opened' | 'filled' | 'in-doubt' | 'booked' | 'compensated'
/** A1: the steps a movement may take. `compensated` is reached only through a typed compensation (server/compensations.ts). */
const NEXT: Record<MovementState | 'none', readonly MovementState[]> = {
  none: ['opened', 'filled', 'booked'],
  opened: ['filled', 'in-doubt', 'booked'],
  filled: ['filled', 'in-doubt', 'booked'],
  'in-doubt': ['filled', 'booked', 'opened'],
  booked: [],
  compensated: [],
}

/** What a step changed at one holder: the household's holding there in `asset` moved by `amount` (positive: it grew). */
export interface Leg { holder: string; asset: string; amount: bigint }
export interface Part { part: string; asset: string; amount: bigint }
export interface MovementSpec {
  source: Source | string
  key: string
  kind: MovementKind | string
  counterparty: string
  rail: string
  legs: readonly Leg[]
  /** The principal asset and amount when the first leg is not it. */
  principal?: { asset: string; amount: bigint; direction: 'out' | 'in' | 'both' }
  approvalId?: string | null
  economicId?: string | null
  parts?: readonly Part[]
  compensates?: string | null
  compType?: string | null
  beforeCutover?: boolean
}
export interface Step { state: MovementState; at: number; effectiveAt?: number; entryId?: string | null; outsideRef?: string | null; attempt?: number | null; legs?: readonly Leg[]; detail?: Record<string, unknown> }

/**
 * The register's own guards. Both are QED's fault, never the person's (R17 G-START, O-26): the message is the operator's detail, kept
 * in the log and the incident; a person is told server/incidents.ts OPERATOR_FAULT_WORDS (server/incident-watch.ts apiOperatorFault).
 */
export class RegisterRefusal extends AppError {
  readonly operatorFault = true
  constructor(message: string) { super(409, 'register_refused', message) }
}
/**
 * R17 G-START: the refusal of a register write while the cut-over is not recorded in a store with books from before the register
 * (server/cutover.ts requireCutover). The incident a refused request opens is the engine's own, closed by its first pass that finds the mark.
 */
export class CutoverRefusal extends RegisterRefusal {}
export class KeyConflict extends AppError {
  readonly operatorFault = true
  constructor(message: string) { super(409, 'register_key_conflict', message) }
}

export interface MovementRow { id: string; user_id: string; source: string; source_key: string; kind: string; flow: string; counterparty: string; rail: string; asset_id: string; amount_text: string; direction: string; parts_json: string; approval_id: string | null; economic_id: string | null; compensates: string | null; comp_type: string | null; before_cutover: number; written_mode: string; opened_ord: number; opened_at: number }
export interface EventRow { ord: number; movement_id: string; state: MovementState; at: number; effective_at: number; entry_id: string | null; outside_ref: string | null; attempt: number | null; legs_json: string; detail_json: string; written_mode: string }

// ------------------------------------------------------------------------------------------------ reading

export const movementByKey = (db: Db, userId: string, source: string, key: string): MovementRow | undefined =>
  db.get<MovementRow>('SELECT * FROM movements WHERE user_id = ? AND source = ? AND source_key = ?', userId, source, key)
export const movementById = (db: Db, id: string): MovementRow | undefined => db.get<MovementRow>('SELECT * FROM movements WHERE id = ?', id)
export const eventsOf = (db: Db, movementId: string): EventRow[] => db.all<EventRow>('SELECT * FROM movement_events WHERE movement_id = ? ORDER BY ord', movementId)
export function currentState(db: Db, movementId: string): MovementState | null {
  return db.get<{ state: MovementState }>('SELECT state FROM movement_events WHERE movement_id = ? ORDER BY ord DESC LIMIT 1', movementId)?.state ?? null
}
/** The newest ordering number written, 0 for an empty register. */
export const headOrd = (db: Pick<Db, 'get'>): number => db.get<{ m: number | null }>('SELECT MAX(ord) m FROM movement_events')?.m ?? 0
export const legsOf = (json: string): Leg[] => parse<{ holder: string; asset: string; amount: string }[]>(json, []).map((l) => ({ holder: l.holder, asset: l.asset, amount: fromAmountText(l.amount, 'a leg') }))

// ------------------------------------------------------------------------------------------------ writing

const legsJson = (legs: readonly Leg[]): string => j(legs.map((l) => ({ holder: l.holder, asset: l.asset, amount: toAmountText(l.amount) })))
const partsJson = (parts: readonly Part[]): string => j(parts.map((p) => ({ part: p.part, asset: p.asset, amount: toAmountText(p.amount) })))
const digest = (v: unknown): string => sha256hex(j(v))

function checkLegs(legs: readonly Leg[], what: string): void {
  for (const l of legs) {
    if (partyModel(l.holder) === null) throw new RegisterRefusal(`${what}: the holder "${l.holder}" is not a named party (server/movements.ts PARTIES).`)
    if (typeof l.asset !== 'string' || !l.asset) throw new RegisterRefusal(`${what}: a leg has no asset.`)
    if (typeof l.amount !== 'bigint') throw new RegisterRefusal(`${what}: a leg's amount is not exact.`)
  }
}

function principalOf(s: MovementSpec): { asset: string; amount: bigint; direction: 'out' | 'in' | 'both' } {
  if (s.principal) return s.principal
  const first = s.legs.find((l) => l.amount !== 0n)
  const signs = new Set(s.legs.filter((l) => l.amount !== 0n).map((l) => (l.amount > 0n ? 'in' : 'out')))
  const direction = signs.size === 2 ? 'both' : signs.has('in') ? 'in' : 'out'
  return first ? { asset: first.asset, amount: first.amount < 0n ? -first.amount : first.amount, direction } : { asset: s.legs[0]?.asset ?? 'NONE', amount: 0n, direction: 'out' }
}

/** What fixes a movement's identity: a second movement under the same key that differs in any of these is refused. */
const identity = (s: MovementSpec, p: ReturnType<typeof principalOf>) => [s.kind, s.counterparty, s.rail, p.asset, p.amount.toString(), p.direction, s.approvalId ?? null, s.economicId ?? null, s.compensates ?? null, s.compType ?? null]
const identityOfRow = (r: MovementRow) => [r.kind, r.counterparty, r.rail, r.asset_id, r.amount_text, r.direction, r.approval_id, r.economic_id, r.compensates, r.comp_type]

/** The next ordering number: read and used inside the caller's write transaction, so no two writers can take the same one (A3). */
function nextOrd(db: Db): number {
  return headOrd(db) + 1
}

function appendEvent(db: Db, movementId: string, s: Step): number {
  return db.tx(() => {
    const ord = nextOrd(db)
    db.run('INSERT INTO movement_events (ord, movement_id, state, at, effective_at, entry_id, outside_ref, attempt, legs_json, detail_json, written_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ord, movementId, s.state, s.at, s.effectiveAt ?? s.at, s.entryId ?? null, s.outsideRef ?? null, s.attempt ?? null, legsJson(s.legs ?? []), j(s.detail ?? {}), storeMode(db))
    return ord
  })
}

/**
 * Open a movement with its first step. Idempotent on (household, source, key): the same movement again returns the row that
 * exists and writes nothing (one effect); a different movement under the same key is refused (decision 7).
 */
export function openMovement(db: Db, userId: string, spec: MovementSpec, first: Step): { id: string; duplicate: boolean } {
  return db.tx(() => {
    if (!(spec.source in SOURCES)) throw new RegisterRefusal(`The source of movement "${spec.source}" is not named (server/movements.ts SOURCES).`)
    if (!(spec.kind in KINDS)) throw new RegisterRefusal(`The movement kind "${spec.kind}" is not named (server/movements.ts KINDS).`)
    if (typeof spec.key !== 'string' || !spec.key || spec.key.length > 300) throw new RegisterRefusal('A movement needs a key of 1 to 300 characters.')
    if (partyModel(spec.counterparty) === null) throw new RegisterRefusal(`The counterparty "${spec.counterparty}" is not a named party (server/movements.ts PARTIES).`)
    if (!NEXT.none.includes(first.state)) throw new RegisterRefusal(`A movement cannot begin ${first.state}.`)
    checkLegs(spec.legs, `movement ${spec.key}`)
    const p = principalOf(spec)
    const have = movementByKey(db, userId, spec.source, spec.key)
    if (have) {
      if (digest(identityOfRow(have)) !== digest(identity(spec, p))) throw new KeyConflict(`The register already holds a different movement under ${spec.source} ${spec.key}. Nothing was recorded.`)
      return { id: have.id, duplicate: true }
    }
    requireCutover(db, first.at, first.entryId ?? null) // decision 15, A10, O-26: the cut-over is migrate's; a write without it is refused where older books exist
    const id = newId('mov', first.at)
    const ord = nextOrd(db)
    db.run(`INSERT INTO movements (id, user_id, source, source_key, kind, flow, counterparty, rail, asset_id, amount_text, direction, parts_json, approval_id, economic_id, compensates, comp_type, before_cutover, written_mode, opened_ord, opened_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, userId, spec.source, spec.key, spec.kind, KINDS[spec.kind as MovementKind].flow, spec.counterparty, spec.rail, p.asset, toAmountText(p.amount), p.direction, partsJson(spec.parts ?? []),
    spec.approvalId ?? null, spec.economicId ?? null, spec.compensates ?? null, spec.compType ?? null, spec.beforeCutover ? 1 : 0, storeMode(db), ord, first.at)
    appendEvent(db, id, { ...first, legs: first.legs ?? spec.legs })
    return { id, duplicate: false }
  })
}

/** Move a movement one step (A1). A step its state does not allow is refused; `compensated` only through markCompensated. */
export function moveMovement(db: Db, movementId: string, s: Step): { ord: number } {
  return db.tx(() => {
    if (s.state === 'compensated') throw new RegisterRefusal('A movement is compensated only by a typed compensation of its own flow (server/compensations.ts), never by a bare step.')
    const now = currentState(db, movementId)
    if (now === null) throw new RegisterRefusal(`No movement ${movementId} is in the register.`)
    if (!NEXT[now].includes(s.state)) throw new RegisterRefusal(`A movement that is ${now} cannot become ${s.state}.`)
    if (now === 'in-doubt' && s.state === 'opened' && s.detail?.notSent !== true) throw new RegisterRefusal('An in-doubt movement goes back to opened only on a definite "not sent" (ADR-3 A2): never on a guess.')
    if (s.legs) checkLegs(s.legs, `movement ${movementId}`)
    return { ord: appendEvent(db, movementId, s) }
  })
}

/**
 * Used by server/compensations.ts only: the original's step to compensated, naming the compensation that did it. A compensation of a
 * movement the register holds is not refused here for its amount: one after the original was compensated in full is recorded,
 * named (`beyondFull`) and raised at once as a break for an operator (the review of stage 1; A6).
 */
export function markCompensated(db: Db, originalId: string, compensationId: string, at: number, full: boolean): { ord: number } {
  return db.tx(() => {
    const now = currentState(db, originalId)
    if (now === null) throw new RegisterRefusal(`No movement ${originalId} is in the register.`)
    const before = now === 'compensated' ? parse<{ full?: boolean }>(db.get<{ d: string }>('SELECT detail_json d FROM movement_events WHERE movement_id = ? ORDER BY ord DESC LIMIT 1', originalId)!.d, {}) : null
    const beyondFull = before?.full === true
    const step = appendEvent(db, originalId, { state: 'compensated', at, detail: { by: compensationId, full, ...(beyondFull ? { beyondFull: true } : {}) } })
    if (beyondFull) {
      const o = movementById(db, originalId)!, c = movementById(db, compensationId)
      recordBreak(db, o.counterparty, null, ['compensated-beyond-full', originalId, compensationId], { kind: 'compensated-beyond-full', movementId: originalId, lineNo: null, asset: o.asset_id, amount: c ? BigInt(c.amount_text) : null,
        detail: `${o.source} ${o.source_key} (${o.kind}, ${o.amount_text} ${o.asset_id}) was compensated in full already; ${c?.comp_type ?? 'a compensation'} ${c?.source_key ?? compensationId} brings back ${c?.amount_text ?? 'more'} again` }, at)
    }
    return { ord: step }
  })
}

/** Decision 5, A2: a movement joins a group (the rows of one transfer between households). Idempotent. */
export function joinGroup(db: Db, groupId: string, movementId: string, at: number): void {
  db.tx(() => db.run('INSERT INTO movement_groups (group_id, movement_id, joined_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', groupId, movementId, at))
}
export const groupOf = (db: Db, movementId: string): string | null => db.get<{ g: string }>('SELECT group_id g FROM movement_groups WHERE movement_id = ?', movementId)?.g ?? null

// ------------------------------------------------------------------------------------------------ from a household entry

/** The holder of each account the flow names, by the account's code. */
export type LegSpec = Readonly<Record<string, string>>
/** `key` defaults to the entry's own reference; `direction` is said where the entry changes no holding (card interest). */
interface DirectiveBase { source: Source; key?: string; kind: MovementKind; counterparty: string; rail: string; legs: LegSpec; outsideRef?: string | null; approvalId?: string | null; economicId?: string | null; parts?: readonly Part[]; group?: string | null; direction?: 'out' | 'in' }
/**
 * What a posting site says about its movement (decision 1): `at` is the step this entry is. A movement not yet in the register
 * begins with it; one that is moves to it. `compensate` writes a typed compensation row linked to the original (decision 6), named
 * by its key and by the household entry that began it (`ofEntry`: what decision 15 checks when the register does not hold it).
 * `protective`: the fill of a sale the floor or protective selling made; a register fault does not stop it (server/ledger.ts post
 * books it and raises a break), because a protective action is never refused by the register.
 */
export type MovementDirective =
  | ({ at: 'opened' | 'booked'; protective?: boolean } & DirectiveBase)
  | { compensate: Omit<DirectiveBase, 'kind' | 'direction' | 'group'> & { of: readonly [Source, string]; ofEntry: string; type: string } }
/**
 * Decision 1's exemptions, each stated where the entry is posted: an entry that reaches nothing outside the household says which of
 * these it is (the review of stage 1). Every production site states its movement or one of these (the site scan holds it); the type
 * requires one once the lead's controlled codemod has given the tests' and fixtures' calls theirs.
 */
export const NO_MOVEMENT = {
  own: 'between the household\'s own accounts at one holder (a goal\'s set-aside back to its bank account): nothing reaches outside',
  'house-books': 'the house books\' own entries, the register\'s projection: not movements',
  fixture: 'a test\'s fixture that builds books directly: never in the application (server/compensation-guards.r17-ledger.test.ts holds it to test and fixture files)',
} as const
export interface NoMovement { readonly exempt: keyof typeof NO_MOVEMENT }

/**
 * The holders of a household's paper cash accounts, which are unambiguous: every bank, foreign-currency, deposit and goal
 * account is held at the paper bank; a payment abroad's in-transit account is on its way on the route; tax deducted or
 * collected at source is a credit with the tax authority. A flow names its venue and chain holders itself.
 */
export function paperHolders(lines: readonly { account: string }[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const { account: a } of lines) {
    if (a === 'bank' || a === 'fd' || /^bank:[A-Z]{3}$/.test(a) || a.startsWith('goal:')) out[a] = 'paper-bank'
    else if (/^xb:[A-Z]{3}$/.test(a)) out[a] = 'transit:abroad'
    else if (a === 'tds' || a === 'tcs') out[a] = `tax:${a}`
  }
  return out
}
/** A payment's destination when it is a holding at the paper bank (a goal's set-aside, a deposit); nothing otherwise (a payee, a card, a loan). */
export const paperBankLeg = (code: string): Record<string, string> => (code === 'fd' || code.startsWith('goal:') ? { [code]: 'paper-bank' } : {})
/** The holders of the chain books' places: the wallet's own places are the household's own wallet; the escrow place is the escrow contract. */
export function chainHolders(lines: readonly { account: string }[], network: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const { account: a } of lines) {
    if (/^chain:(treasury|reserve|owner):/.test(a)) out[a] = `chain:${network}`
    else if (a.startsWith('chain:escrow:')) out[a] = `chain-escrow:${network}`
  }
  return out
}

/** A line of the entry as the ledger resolved it. */
export interface PostedLine { code: string; kind: string; asset: string; amount: bigint }

/**
 * The legs of a step: one per account the flow named, with the entry's own amount and asset. A named account the entry does
 * not mention at all is refused (a site cannot state a holding it did not change); one it mentions with nothing (a tax of
 * zero) gives no leg.
 */
export function legsFrom(lines: readonly PostedLine[], spec: LegSpec, what: string, mentioned?: readonly string[]): Leg[] {
  const out: Leg[] = []
  for (const [code, holder] of Object.entries(spec)) {
    const ls = lines.filter((l) => l.code === code)
    if (!ls.length && mentioned?.includes(code)) continue
    if (!ls.length) throw new RegisterRefusal(`${what}: the movement names the account ${code}, which the entry does not touch.`)
    for (const l of ls) {
      if (!['asset', 'clearing'].includes(l.kind)) throw new RegisterRefusal(`${what}: ${code} is a ${l.kind} account; a leg is a holding (an asset or clearing account).`)
      out.push({ holder, asset: l.asset, amount: l.amount })
    }
  }
  return out
}

/** Called by the ledger's `post` inside its transaction, after the entry and its postings are written. */
export function registerFromEntry(db: Db, userId: string, d: MovementDirective, entry: { id: string; ts: number; effectiveTs: number; ref: string; lines: readonly PostedLine[]; mentioned: readonly string[] }): void {
  const step = { at: entry.ts, effectiveAt: entry.effectiveTs, entryId: entry.id }
  if ('compensate' in d) {
    const legs = legsFrom(entry.lines, d.compensate.legs, `entry ${entry.ref}`, entry.mentioned)
    compensate(db, userId, d.compensate, legs, { ...step, outsideRef: d.compensate.outsideRef ?? null }, entry.ref)
    return
  }
  const key = d.key ?? entry.ref
  const legs = legsFrom(entry.lines, d.legs, `entry ${entry.ref}`, entry.mentioned)
  // an entry that changes no holding (card interest: a debt grows) still names its movement: its principal is the entry's first line
  const principal = legs.some((l) => l.amount !== 0n) ? undefined : { asset: entry.lines[0]!.asset, amount: entry.lines[0]!.amount < 0n ? -entry.lines[0]!.amount : entry.lines[0]!.amount, direction: d.direction ?? 'out' as const }
  const have = movementByKey(db, userId, d.source, key)
  if (!have) {
    const m = openMovement(db, userId, { source: d.source, key, kind: d.kind, counterparty: d.counterparty, rail: d.rail, legs, ...(principal ? { principal } : {}), approvalId: d.approvalId ?? null, economicId: d.economicId ?? null, parts: d.parts ?? [] },
      { state: d.at, ...step, outsideRef: d.outsideRef ?? null, legs })
    if (d.group) joinGroup(db, d.group, m.id, entry.ts)
    return
  }
  if (have.kind !== d.kind || have.counterparty !== d.counterparty) throw new KeyConflict(`The register holds ${d.source} ${key} as a ${have.kind} with ${have.counterparty}; this entry says ${d.kind} with ${d.counterparty}. Nothing was recorded.`)
  moveMovement(db, have.id, { state: d.at, ...step, outsideRef: d.outsideRef ?? null, legs })
  if (d.group) joinGroup(db, d.group, have.id, entry.ts)
}

/**
 * A1, without an entry: a working store's transition (the rail's reference known at submit, an answer that did not come).
 * A movement that is not in the register (it began before the cut-over) is left alone: the register does not invent history.
 */
export function stepByKey(db: Db, userId: string, source: Source, key: string, s: Step): void {
  db.tx(() => {
    const m = movementByKey(db, userId, source, key)
    if (!m) return
    const now = currentState(db, m.id)
    if (now === s.state && (s.state === 'in-doubt' || (s.state === 'filled' && (s.outsideRef ?? null) === (eventsOf(db, m.id).at(-1)?.outside_ref ?? null)))) return // the same news again changes nothing
    if (now !== null && !NEXT[now].includes(s.state)) return // a store that reports a step its movement has passed (a late answer) leaves the register as it is
    moveMovement(db, m.id, s)
  })
}

// ------------------------------------------------------------------------------------------------ a chain job's row (A2)

export const CHAIN_JOB_SPEC = (approvalId: string, network = 'eip155:31337'): MovementSpec => ({
  source: 'chain', key: approvalId, kind: 'chain', counterparty: `chain:${network}`, rail: `chain:${network}`, legs: [],
  // the job's figures are its logs' movements, each booked with its legs; this row records the job's state
  principal: { asset: 'NONE', amount: 0n, direction: 'out' }, approvalId,
})
/**
 * A2: a chain job's row is opened when the job is proposed (keyed by the owner's approval, server/rail.ts railExecute) and filled
 * with the wallet service's job id. When the household's books first learn of one of the job's logs (server/chain-books.ts), the
 * row is booked, and every log row of the job joins the group `job:<id>`. A log whose job this household did not start (another
 * wallet sent it) has no job row here, and nothing happens.
 */
export function closeChainJob(db: Db, userId: string, jobId: string, logMovementId: string | null, at: number): void {
  db.tx(() => {
    const job = db.get<MovementRow>(`SELECT m.* FROM movements m JOIN movement_events e ON e.movement_id = m.id WHERE m.user_id = ? AND m.source = 'chain' AND m.kind = 'chain' AND e.state = 'filled' AND e.outside_ref = ? ORDER BY e.ord LIMIT 1`, userId, jobId)
    if (!job) return
    if (currentState(db, job.id) === 'filled') moveMovement(db, job.id, { state: 'booked', at, detail: { firstLog: logMovementId } })
    joinGroup(db, `job:${jobId}`, job.id, at)
    if (logMovementId) joinGroup(db, `job:${jobId}`, logMovementId, at)
  })
}

// ------------------------------------------------------------------------------------------------ the purge (the records rules)

/** The register's tables whose rows the purge changes (it removes none): their append-only triggers are lifted for it alone. */
export const PSEUDONYMISED_TABLES = ['movements', 'movement_events'] as const
/**
 * The purge's step for the register (server/records.ts runPurge), as the review of stage 1 required. An erased household's rows are
 * not deleted: every other household's ordering numbers and the house books are verified through them. Its id becomes `pseudonym`,
 * named only in the purge's own record, and what could name it is cleared: its keys (each becomes the movement's own id), the
 * approval and economic ids, the outside references, the entries' ids and the steps' details. Amounts, holders, kinds and steps stay,
 * so the register still verifies and the house books still rebuild to the byte. The caller has lifted the append-only triggers
 * (PSEUDONYMISED_TABLES) inside its own transaction; without that the triggers refuse this, and nothing changes.
 */
export function pseudonymiseRegister(db: Db, userId: string, pseudonym: string): { pseudonym: string; movements: number; events: number } {
  return db.tx(() => {
    const events = db.run(`UPDATE movement_events SET entry_id = NULL, outside_ref = NULL, detail_json = '{}' WHERE movement_id IN (SELECT id FROM movements WHERE user_id = ?)`, userId).changes
    const movements = db.run('UPDATE movements SET user_id = ?, source_key = id, approval_id = NULL, economic_id = NULL WHERE user_id = ?', pseudonym, userId).changes
    return { pseudonym, movements: Number(movements), events: Number(events) }
  })
}

// ------------------------------------------------------------------------------------------------ checking

export interface RegisterBreak { check: string; detail: string }
/** Re-derive the register's invariants. An empty list means it is consistent. */
export function verifyRegister(db: Db): RegisterBreak[] {
  const out: RegisterBreak[] = []
  const ords = db.get<{ n: number; mn: number | null; mx: number | null }>('SELECT COUNT(*) n, MIN(ord) mn, MAX(ord) mx FROM movement_events')!
  if (ords.n > 0 && (ords.mn !== 1 || ords.mx !== ords.n)) out.push({ check: 'ordering', detail: `events run ${ords.mn}..${ords.mx} but there are ${ords.n}` })
  for (const m of db.all<MovementRow>('SELECT * FROM movements ORDER BY opened_ord')) {
    const ev = eventsOf(db, m.id)
    if (!ev.length) { out.push({ check: 'has-events', detail: `${m.id} has no event` }); continue }
    if (ev[0]!.ord !== m.opened_ord) out.push({ check: 'opened-ord', detail: `${m.id}: its first event is ${ev[0]!.ord}, the row says ${m.opened_ord}` })
    let state: MovementState | 'none' = 'none'
    for (const e of ev) {
      const legal = e.state === 'compensated' ? state !== 'none' : NEXT[state].includes(e.state)
      if (!legal && !(state === 'compensated' && e.state === 'compensated')) out.push({ check: 'life', detail: `${m.id}: ${state} then ${e.state} at ${e.ord}` })
      if (e.written_mode !== m.written_mode) out.push({ check: 'mode', detail: `${m.id}: event ${e.ord} is ${e.written_mode}, the movement ${m.written_mode}` })
      state = e.state
    }
    if (!(m.kind in KINDS) || KINDS[m.kind as MovementKind].flow !== m.flow) out.push({ check: 'kind', detail: `${m.id}: kind ${m.kind} of flow ${m.flow}` })
    if (m.compensates) {
      const o = movementById(db, m.compensates)
      if (!o) out.push({ check: 'compensates', detail: `${m.id} compensates ${m.compensates}, which is not in the register` })
      else if (o.flow !== m.flow) out.push({ check: 'compensation-flow', detail: `${m.id} (${m.flow}) compensates ${o.id} of flow ${o.flow}` })
    }
  }
  return out
}
