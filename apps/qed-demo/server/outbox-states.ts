/**
 * The legal moves of an outbox row (R17, ADR-3 A1/A2). A database trigger would hold these in SQLite only (and the PostgreSQL ratchet counts every one), so
 * the rule lives here and every writer goes through it: the worker's `move` is a compare-and-swap that refuses an illegal pair BEFORE it writes, and the
 * re-proof refuses a row whose own log shows it was accepted. A call is made from `sending` and from nowhere else; what is accepted, settled, failed, refused,
 * cancelled or with an operator never moves again.
 */
export type OutboxState = 'pending' | 'sending' | 'accepted' | 'in_doubt' | 'failed' | 'refused' | 'operator' | 'settled' | 'cancelled' | 'returned'
export const LEGAL_MOVES: Readonly<Record<OutboxState, readonly OutboxState[]>> = {
  pending: ['sending', 'cancelled'],
  sending: ['accepted', 'failed', 'pending', 'in_doubt', 'refused', 'operator'],
  in_doubt: ['settled', 'operator', 'pending', 'returned'],
  // an operator row is resolved by two operators (server/outbox-resolution.ts), to what the evidence shows
  operator: ['settled', 'failed', 'returned'],
  accepted: [], returned: [], settled: [], failed: [], refused: [], cancelled: [],
}
/** The states from which nothing moves. */
export const FINAL_STATES: readonly OutboxState[] = ['accepted', 'settled', 'failed', 'refused', 'cancelled', 'returned']
/** The states in which a call may still be at the provider or on its way: the owner can no longer cancel. */
export const TOO_LATE_STATES: readonly OutboxState[] = ['sending', 'in_doubt', 'accepted', 'settled', 'returned']
export const isLegalMove = (from: OutboxState, to: OutboxState): boolean => from === to || LEGAL_MOVES[from]?.includes(to) === true
export class IllegalMove extends Error { constructor(from: string, to: string) { super(`An outbox row does not move from ${from} to ${to}.`); this.name = 'IllegalMove' } }
