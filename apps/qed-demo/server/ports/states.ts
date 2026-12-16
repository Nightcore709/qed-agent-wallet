/**
 * One state machine per kind of thing (ADR-3 section 5), in QED's words, including `in-doubt`. An adapter maps the provider's states onto
 * it with `mapProviderState`; a provider state it does not know becomes `unknown` and raises an operator alert, never a guess.
 */
export interface Machine { readonly states: readonly string[]; readonly next: Readonly<Record<string, readonly string[]>> }
const m = (states: string[], next: Record<string, string[]>): Machine => ({ states: [...states, 'in-doubt', 'unknown'], next: { ...next, 'in-doubt': states.filter((s) => s !== states[0]), unknown: states } })

export const MACHINES = {
  payment: m(['created', 'submitted', 'settled', 'failed', 'returned', 'reversed'], { created: ['submitted', 'failed', 'in-doubt'], submitted: ['settled', 'failed', 'in-doubt'], settled: ['returned', 'reversed'], failed: [], returned: [], reversed: [] }),
  payout: m(['created', 'submitted', 'settled', 'failed', 'returned', 'reversed'], { created: ['submitted', 'failed', 'in-doubt'], submitted: ['settled', 'failed', 'in-doubt'], settled: ['returned', 'reversed'], failed: [], returned: [], reversed: [] }),
  // `revoking`: a revocation asked of the provider and not yet confirmed. It ends at `revoked`, or at `unknown` with an alert; it NEVER goes back to `active` (a revocation must not quietly undo itself).
  mandate: m(['created', 'pending-approval', 'active', 'paused', 'revoking', 'revoked', 'expired', 'failed'], { created: ['pending-approval', 'failed'], 'pending-approval': ['active', 'failed', 'revoked'], active: ['paused', 'revoking', 'revoked', 'expired'], paused: ['active', 'revoking', 'revoked', 'expired'], revoking: ['revoked'], revoked: [], expired: [], failed: [] }),
  'debit-attempt': m(['created', 'notified', 'submitted', 'settled', 'failed', 'returned'], { created: ['notified', 'submitted', 'failed'], notified: ['submitted', 'failed'], submitted: ['settled', 'failed'], settled: ['returned'], failed: [], returned: [] }),
  refund: m(['created', 'submitted', 'settled', 'failed'], { created: ['submitted', 'failed'], submitted: ['settled', 'failed'], settled: [], failed: [] }),
  'card-authorisation': m(['pending', 'approved', 'declined', 'captured', 'reversed', 'expired'], { pending: ['approved', 'declined'], approved: ['captured', 'reversed', 'expired'], declined: [], captured: ['reversed'], reversed: [], expired: [] }),
  order: m(['created', 'accepted', 'partly-filled', 'filled', 'cancelled', 'rejected', 'expired'], { created: ['accepted', 'rejected'], accepted: ['partly-filled', 'filled', 'cancelled', 'rejected', 'expired'], 'partly-filled': ['partly-filled', 'filled', 'cancelled', 'expired'], filled: [], cancelled: [], rejected: [], expired: [] }),
  'identity-check': m(['created', 'in-progress', 'verified', 'rejected', 'expired', 'needs-review'], { created: ['in-progress', 'expired'], 'in-progress': ['verified', 'rejected', 'needs-review', 'expired'], 'needs-review': ['verified', 'rejected'], verified: [], rejected: [], expired: [] }),
} as const satisfies Record<string, Machine>
export type MachineKind = keyof typeof MACHINES

/** Whether `from` may become `to` in this kind's machine (`unknown` and `in-doubt` are reachable from anywhere not final). */
export function mayMove(kind: MachineKind, from: string, to: string, cameFrom?: string): boolean {
  const mc: Machine = MACHINES[kind]
  // a thing that was `revoking` and is now in doubt or unknown can only resolve to revoked (or stay unknown for an operator): it never comes back to active, however it got there
  if (kind === 'mandate' && cameFrom === 'revoking' && !['revoked', 'unknown', 'in-doubt'].includes(to)) return false
  if (!mc.states.includes(from) || !mc.states.includes(to)) return false
  if (to === 'in-doubt' || to === 'unknown') return (mc.next[from] ?? []).length > 0 || from === 'in-doubt' || from === 'unknown'
  return (mc.next[from] ?? []).includes(to)
}

/** The provider's state as a state of QED's machine. A state the table does not name is `unknown`, with `alert: true` so that an operator is told. */
export function mapProviderState(kind: MachineKind, table: Readonly<Record<string, string>>, providerState: string): { state: string; alert: boolean } {
  const to = Object.hasOwn(table, providerState) ? table[providerState]! : undefined
  if (to === undefined || !(MACHINES[kind] as Machine).states.includes(to)) return { state: 'unknown', alert: true }
  return { state: to, alert: false }
}
