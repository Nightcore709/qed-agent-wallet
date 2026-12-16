/**
 * R17 LEDGER lane: typed compensations (ADR-2 decision 6, amendments A2 and A12; decisions 5 and 15).
 *
 * A compensation is a register row of its own, linked to the movement it compensates, of a type its ORIGINAL's flow owns.
 * There is no "post the opposite": lots, realised gains, the yearly remittance count and tax already deducted do not come
 * back by negation, so each flow writes its own rule. The flows that compensate today are the first five types (the
 * rail's return, the reversal reconciliation finds, the dispute refund, the fund house's return, the chain's
 * reorganisation); each keeps its household entry exactly as it was. The other types are named with the rule their flow
 * must write, and are refused until it does.
 *
 * Settling is not correcting (A12): a statement that tells us what happened to an in-doubt movement moves it along its
 * life (server/statement-recon.ts); it never writes a compensation.
 *
 * What is refused, and where, said exactly (the review of stage 1 asked for the claim to be narrowed). A compensation of a
 * movement the register holds is never refused here for its amount: one past the original is booked, named and raised as a
 * break (server/movements.ts markCompensated). A compensation whose original the register does not hold is booked only when
 * the cut-over exists and the household's entry that began the original predates it (decision 15); otherwise it is refused,
 * nothing is credited, and a break is raised (a forged or misrouted return). And in a sandbox or live store the money mode's
 * guard in the ledger's `post` (server/mode.ts ledgerRefusal) refuses what needs a partner, returns included: "money coming
 * back is not refused" holds in paper only, and only for a compensation of a movement the register holds.
 */
import { recordBreak } from './breaks.ts'
import { type Db, parse } from './core.ts'
import { cutoverRow, requireCutover } from './cutover.ts'
import { currentState, groupOf, KINDS, type Leg, legsOf, markCompensated, type MovementKind, movementByKey, type MovementState, openMovement, RegisterRefusal, type Source, type Step } from './movements.ts'

export interface CompensationType {
  /** The movement kind the compensation row has; its flow is the original's. */
  kind: MovementKind | null
  /** The kinds of movement it may compensate: all of one flow. */
  compensates: readonly MovementKind[]
  /** The states the original may be in. */
  from: readonly MovementState[]
  /** Whether a movement in a group may be compensated alone (A2: a reorganisation is observed by each household separately). */
  alone: boolean
  /** The rule, in the flow's words: what comes back and what does not. */
  rule: string
  /** Built: the flow writes it today. Not built: refused until the flow defines it. */
  built: boolean
}

const UNTIL_BOOKED: readonly MovementState[] = ['opened', 'filled', 'in-doubt']
export const COMPENSATIONS: Readonly<Record<string, CompensationType>> = {
  'payment-returned': { kind: 'payment-returned', compensates: ['payment'], from: UNTIL_BOOKED, alone: false, built: true,
    rule: 'The rail returned the payment before it settled (server/execute.ts settlePayment): what was set aside for it, its charge included, comes back to the bank account; a bill it was paying is due again.' },
  'payment-reversed': { kind: 'payment-reversed', compensates: ['payment'], from: ['booked', 'compensated'], alone: false, built: true,
    rule: 'The rail took back a settled payment (server/recon.ts): the money returns to the account it left, its charge too; a bill is due again; the receipt says reversed. It is not the opposite of the settlement: a goal or deposit it filled gives the money back from that account.' },
  'dispute-refund': { kind: 'dispute-refund', compensates: ['payment'], from: ['booked', 'compensated'], alone: false, built: true,
    rule: 'A payee refunded after a dispute (server/owner.ts disputeTick, the paper rule): the payment\'s amount comes back; its charge does not; the payment stays booked and the refund is its own entry.' },
  'fund-purchase-returned': { kind: 'fund-purchase-returned', compensates: ['fund-purchase'], from: UNTIL_BOOKED, alone: false, built: true,
    rule: 'The fund house allotted nothing (server/execute.ts settleOrder): the purchase money comes back; no lot was opened, so none is closed.' },
  'chain-reorg': { kind: 'chain-reorg', compensates: ['chain'], from: ['booked'], alone: true, built: true,
    rule: 'A block was reorganised away (server/chain-books.ts reverseAbove): each household reverses its own booking of each log in it with an entry of its own, and the chain\'s movement is marked reversed once. Each side of a transfer between households is compensated by its own books (A2).' },
  // Named, with the rule their flow must write; refused until it does (decision 6).
  'fill-busted': { kind: null, compensates: ['fill'], from: ['booked'], alone: false, built: false,
    rule: 'A venue cancels a fill: the lot it opened is closed at its cost and a realised line withdrawn by a line of its own; the fee and taxes come back only as the venue\'s notice says.' },
  'cnhk-fill-busted': { kind: null, compensates: ['cnhk-fill'], from: ['booked'], alone: false, built: false,
    rule: 'The China and Hong Kong desk cancels a fill: as a busted fill, in the listing\'s currency, with the route\'s quota given back only as the exchange says.' },
  'conversion-unwound': { kind: null, compensates: ['conversion'], from: ['booked'], alone: false, built: false,
    rule: 'The desk unwinds a conversion: the yearly remittance count is reduced by a record of the unwind, never by negation; the fee comes back only as the desk\'s terms say.' },
  'abroad-returned': { kind: null, compensates: ['abroad-payment'], from: ['opened', 'filled', 'booked'], alone: false, built: false,
    rule: 'A payment abroad comes back: credited at the rate of the return; tax collected at source stays a credit against the household\'s tax and is not paid back by the return.' },
  recall: { kind: null, compensates: ['payment'], from: ['booked'], alone: false, built: false,
    rule: 'A payment recalled by the sending bank: only with the payee\'s bank\'s answer; until then nothing is booked.' },
  chargeback: { kind: null, compensates: ['payment'], from: ['booked'], alone: false, built: false,
    rule: 'A card chargeback: by the card scheme\'s stages; a provisional credit is its own entry, reversed if the dispute is lost.' },
  'tax-correction': { kind: null, compensates: ['fill', 'abroad-payment'], from: ['booked'], alone: false, built: false,
    rule: 'Tax deducted or collected in error: corrected only by the deductor\'s revised statement, as a tax line of its own; never by changing the fill.' },
}

/** `of`: the original's source and key; `ofEntry`: the household entry that began it (its reference), checked when the register does not hold it. */
export interface CompensationInput { of: readonly [Source, string]; ofEntry: string; type: string; source: Source; key?: string; counterparty: string; rail: string; outsideRef?: string | null }

const sumIn = (legs: readonly Leg[]): bigint => legs.reduce((s, l) => s + (l.amount > 0n ? l.amount : 0n), 0n)

/**
 * Whether a compensation whose original the register does not hold may be booked (decision 15): the cut-over exists (recorded by
 * migrate, O-26; a store without it and with older books refuses here) and this household's entry `ofEntry` predates it and has no
 * register step. Null when it may; otherwise why not.
 */
function notBeforeCutover(db: Db, userId: string, ofEntry: string, at: number, entryId: string | null): string | null {
  requireCutover(db, at, entryId)
  const cut = cutoverRow(db)
  if (!cut) return 'the register has no cut-over'
  const e = db.get<{ id: string; ts: number }>('SELECT id, ts FROM entries WHERE user_id = ? AND ref = ?', userId, ofEntry)
  if (!e) return `this household has no entry ${ofEntry}`
  if (db.get('SELECT 1 FROM movement_events WHERE entry_id = ?', e.id)) return `its entry ${ofEntry} is registered under another key`
  if (e.ts >= cut.at) return `its entry ${ofEntry} was made after the cut-over`
  return null
}

/**
 * Write one typed compensation, linked to its original, in the caller's transaction (the household entry that books it).
 * Refused for a fault of the code that asks (a type its flow does not own, a type not built, a movement in a group compensated
 * alone), and for an original the register does not hold unless it predates the cut-over (decision 15): then nothing is credited,
 * the whole posting is refused, and a break is raised that stays although the posting is rolled back. Never for its amount.
 */
export function compensate(db: Db, userId: string, c: CompensationInput, legs: Leg[], step: Omit<Step, 'state'>, entryRef: string): { id: string; original: string | null } {
  return db.tx(() => {
    const t = COMPENSATIONS[c.type]
    if (!t) throw new RegisterRefusal(`"${c.type}" is not a typed compensation (server/compensations.ts). A compensation is never the opposite of an entry.`)
    if (!t.built || !t.kind) throw new RegisterRefusal(`The ${c.type} compensation has no rule in its flow yet, so it is refused: ${t.rule}`)
    const original = movementByKey(db, userId, c.of[0], c.of[1])
    if (!original) {
      const why = notBeforeCutover(db, userId, c.ofEntry, step.at, step.entryId ?? null)
      if (why !== null) {
        const credit = sumIn(legs), asset = legs.find((l) => l.amount > 0n)?.asset ?? null
        // kept: written now, and written again after the rollback this refusal causes (server/core.ts keep), so the break outlives it
        db.keep(() => { recordBreak(db, c.counterparty, null, ['compensation-without-original', userId, c.source, c.key ?? entryRef], { kind: 'compensation-without-original', movementId: null, lineNo: null, asset, amount: credit,
          detail: `household ${userId}: a ${c.type} (${entryRef}) names ${c.of[0]} ${c.of[1]}, which is not in the register, and ${why}` }, step.at) })
        throw new RegisterRefusal(`A ${c.type} names ${c.of[0]} ${c.of[1]}: the register holds no movement under it, and ${why}. Nothing was credited; a break was raised for an operator.`)
      }
      // the register holds no principal for a payment from before the cut-over, so a second compensation could not be bounded: one only
      // (the same key again is the same compensation, answered by the register's own idempotency below)
      const key = c.key ?? entryRef
      const prior = db.all<{ detail_json: string }>('SELECT e.detail_json FROM movement_events e JOIN movements m ON m.id = e.movement_id WHERE m.user_id = ? AND m.before_cutover = 1 AND NOT (m.source = ? AND m.source_key = ?)', userId, c.source, key)
        .some((r) => parse<{ originalBeforeCutover?: string }>(r.detail_json, {}).originalBeforeCutover === c.of[1])
      if (prior) {
        const credit = sumIn(legs), asset = legs.find((l) => l.amount > 0n)?.asset ?? null
        db.keep(() => { recordBreak(db, c.counterparty, null, ['compensated-beyond-full', userId, c.source, key], { kind: 'compensated-beyond-full', movementId: null, lineNo: null, asset, amount: credit,
          detail: `household ${userId}: a ${c.type} (${entryRef}) names ${c.of[0]} ${c.of[1]}, a payment from before the cut-over that was already compensated once` }, step.at) })
        throw new RegisterRefusal(`A ${c.type} names ${c.of[0]} ${c.of[1]}, a payment from before the cut-over that was already compensated once (the register holds no principal to bound a second). Nothing was credited; a break was raised for an operator.`)
      }
    }
    if (original) {
      if (!t.compensates.includes(original.kind as MovementKind)) throw new RegisterRefusal(`A ${c.type} compensates ${t.compensates.join(' or ')}; ${c.of[1]} is a ${original.kind} (flow ${original.flow}).`)
      const state = currentState(db, original.id)!
      if (!t.from.includes(state)) throw new RegisterRefusal(`A ${c.type} compensates a movement that is ${t.from.join(', ')}; ${c.of[1]} is ${state}.`)
      if (!t.alone && groupOf(db, original.id)) throw new RegisterRefusal(`${c.of[1]} is one side of a group: a ${c.type} acts on the whole group or not at all (decision 5).`)
    }
    if (KINDS[t.kind].flow !== (original?.flow ?? KINDS[t.compensates[0]!].flow)) throw new RegisterRefusal(`A ${c.type} belongs to another flow.`)
    const m = openMovement(db, userId, { source: c.source, key: c.key ?? entryRef, kind: t.kind, counterparty: c.counterparty, rail: c.rail, legs, compensates: original?.id ?? null, compType: c.type, beforeCutover: !original },
      { state: 'booked', ...step, legs, detail: original ? {} : { originalBeforeCutover: c.of[1] } })
    if (original && !m.duplicate) {
      // full once what came back reaches the original's principal; a partial one (a refund without the charge) leaves room for another
      const prior = db.all<{ legs_json: string }>('SELECT e.legs_json FROM movement_events e JOIN movements m ON m.id = e.movement_id WHERE m.compensates = ? AND m.id <> ?', original.id, m.id).flatMap((e) => legsOf(e.legs_json))
      markCompensated(db, original.id, m.id, step.at, sumIn(prior) + sumIn(legs) >= BigInt(original.amount_text))
    }
    return { id: m.id, original: original?.id ?? null }
  })
}
