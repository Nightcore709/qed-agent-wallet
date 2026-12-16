/**
 * R17 LEDGER lane: the breaks (ADR-2 decision 9, amendments A6 and A12). A break is a fact for an operator: its kind, its
 * age, its state and the named rule that settles it. Nothing here corrects one. The statement matcher raises them
 * (server/statement-recon.ts), and so does the register where a posting needs an operator's eye: a compensation whose
 * original it does not hold (server/compensations.ts), money back past what went out (server/movements.ts markCompensated),
 * a protective sale booked without its register step (server/ledger.ts post). Kept apart so that none of those imports the
 * matcher. The operations lane shows them.
 */
import { type Db, j, newId } from './core.ts'
import { sha256hex } from './receipts.ts'

export const BREAK_KINDS = {
  missing: 'The register has a movement the statement does not show. Ask the counterparty for it by its reference; nothing is booked or corrected until it answers (decision 9).',
  extra: 'The statement shows a line the register does not know. An operator case: if the partner credited a household twice or the wrong one, a typed compensation only as far as the customer terms allow (needs legal review), and the rest to the named loss account loss:<counterparty>:<asset> (A6; two operators, not built).',
  duplicate: 'The statement shows one movement twice: as an extra line (A6).',
  amount: 'The booked movement and the statement disagree on the amount. An operator case; nothing corrects a booked record automatically (A12).',
  late: 'Matched, but posted after the rail\'s window: kept for the counterparty\'s record of service; no money question, and it stops nothing.',
  'wrong-reference': 'A line of the same amount and day as an unmatched movement, under another reference: an operator matches it by hand with a reason, or it stays open.',
  'batch-mismatch': 'A batch line whose movements do not sum to it: an operator case.',
  'note-mismatch': 'A note whose fills do not sum to it: an operator case.',
  'in-doubt-unsettled': 'The statement covers an in-doubt movement and has no line for it: an operator case (ADR-3 A2); nothing is sent again.',
  'in-doubt-mismatch': 'A line carries an in-doubt movement\'s reference but is not its own: the statement is of another household\'s account or of no one household\'s, or the line moves money the other way, or another amount, or another instrument. Nothing is settled; an operator case (A12; ADR-3 A2).',
  'in-doubt-returned': 'The statement shows an in-doubt payout coming back: a return line under its reference, of its amount. It is settled as returned, never as paid: its own flow books the return (payment-returned), which ends the doubt and brings the money back; nothing is sent again.',
  'succeeded-after-return': 'A payment the statement shows as made after its return was booked: a typed compensation only as far as the customer terms allow (needs legal review); beyond that the house\'s loss, posted to loss:<counterparty>:<asset> after an operator case (A6; two operators, not built).',
  'compensation-without-original': 'A compensation named a movement the register does not hold, and the household has no entry under the named reference from before the cut-over. Nothing was credited: a forged or misrouted return is refused, and an operator finds where the money came from (decision 15, A6).',
  'compensated-beyond-full': 'More came back on a movement than it moved (a reversal and a refund of one payment). It was booked: money coming back to a household is not refused by the register. An operator settles with the counterparty whether the household was paid twice (A6; the customer terms need legal review).',
  'register-fault': 'A protective sale was booked although the register refused its step: the sale went ahead, as protection must, and the register lacks this step. An operator writes the step or explains it (decision 1; two operators, not built).',
} as const
export type BreakKind = keyof typeof BREAK_KINDS
export interface Break { kind: BreakKind; movementId: string | null; lineNo: number | null; asset: string | null; amount: bigint | null; detail: string }

/** The kinds that open as an operator's case at once; the rest open as open. */
const OPERATOR_CASES: readonly BreakKind[] = ['in-doubt-unsettled', 'in-doubt-mismatch', 'compensation-without-original', 'compensated-beyond-full', 'register-fault']
/** The kinds that stop no outgoing movement (decision 9): a late posting is no money question; a register fault and a returned in-doubt payout are the register's own, not a counterparty's disagreement (round 2 review M1). */
export const STOPS_NOTHING: readonly BreakKind[] = ['late', 'register-fault', 'in-doubt-returned']

/**
 * Record one break, once: `fingerprint` names it (the same break found again is the same break). `statementId` is the
 * statement it was found on, or null for one the register raised itself.
 */
export function recordBreak(db: Db, counterparty: string, statementId: string | null, fingerprint: unknown, b: Break, now: number): string {
  const fp = sha256hex(j(fingerprint))
  const have = db.get<{ id: string }>('SELECT id FROM recon_breaks WHERE fingerprint = ?', fp)
  if (have) return have.id
  const id = newId('brk', now)
  db.tx(() => {
    db.run('INSERT INTO recon_breaks (id, fingerprint, counterparty, kind, found_at, statement_id, line_no, movement_id, asset_id, amount_text, detail, rule) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, fp, counterparty, b.kind, now, statementId, b.lineNo, b.movementId, b.asset, b.amount === null ? null : b.amount.toString(), b.detail, BREAK_KINDS[b.kind])
    db.run('INSERT INTO recon_break_events (id, break_id, at, state, by, why) VALUES (?, ?, ?, ?, ?, ?)', newId('bke', now), id, now, OPERATOR_CASES.includes(b.kind) ? 'operator-case' : 'open', statementId === null ? 'register' : 'reconciliation', b.detail)
  })
  return id
}
