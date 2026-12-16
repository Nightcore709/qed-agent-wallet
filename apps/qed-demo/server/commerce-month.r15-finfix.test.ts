/**
 * R15-FA-04: the shopping budget's monthly total (commerce-mandate.ts monthSpent) is windowed on the instant each
 * purchase's payment was committed (its action's decision, made inside the transaction that took the money), not the
 * instant the purchase was asked for; a purchase whose payment is not yet decided counts in the month that holds now. The
 * month is the household's own zone's. Records are written directly: this tests the counting rule. SYNTHETIC inputs only.
 */
import { describe, expect, it } from 'vitest'
import { mandateVerdict, monthSpent } from './commerce-mandate.ts'
import { createAction } from './execute.ts'
import { createApproval } from './approvals.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { withHome } from './home-currency.ts'
import { makeKit, type Kit } from './testkit.ts'
import type { PaymentParams } from './types.ts'

// 30 Nov 2026 23:59:59 IST is 18:29:59 UTC; 1 Dec 00:00 IST is 18:30:00 UTC.
const ASKED = Date.parse('2026-11-30T18:29:59Z'), COMMITTED = Date.parse('2026-11-30T18:30:01Z'), DEC = Date.parse('2026-11-30T18:30:00Z')

function purchase(k: Kit, id: string, amount: number, state: string, actionState: string | null, decidedAt: number | null): void {
  let actionId: string | null = null
  if (actionState) {
    const params: PaymentParams = { payeeHandle: 'alpha@simservice', payeeName: 'Alpha', amount: String(amount), purpose: 'spend', commerce: { purchaseId: id, serviceId: 'sim-alpha', sku: 'x' } }
    actionId = createAction(k.ctx, { userId: k.userId, origin: 'commerce', kind: 'payment', venue: 'paper-rail', economicId: `commerce:${id}`, params }).id
    k.db.run(`UPDATE actions SET state = ?, policy_json = json_set(policy_json, '$.decidedAt', CAST(? AS BIGINT)) WHERE id = ?`, actionState, decidedAt, actionId)
  }
  k.db.run(`INSERT INTO commerce_purchases (id, user_id, mandate_id, sku, service_id, service_name, amount, state, reason, quotes_json, action_id, created_at, updated_at) VALUES (?, ?, 'cmd_1', 'x', 'sim-alpha', 'Alpha', ?, ?, NULL, '[]', ?, ?, ?)`, id, k.userId, amount, state, actionId, ASKED, ASKED)
}
function mandate(k: Kit, perMonth: number): void {
  // R15 AUTHFIX: the mandate rests on a passkey-signed approval of exactly these terms (the engine checks it before each
  // purchase: commerce-mandate.ts mandate-proven); was a row naming an approval 'apr_x' that does not exist
  const document = JSON.stringify({ v: 1, kind: 'commerce-mandate', economicId: 'cme_1', terms: { perPurchase: 100000, perMonth, services: ['sim-alpha'], days: 30 } })
  const a = createApproval(k.db, k.userId, { purpose: 'commerce-mandate', subject: 'commerce-mandate:cme_1', document, requiresStepUp: false }, k.clock.now())
  approveWithPasskey(k.db, k.userId, a.id, k.clock.now())
  k.db.run(`INSERT INTO commerce_mandates (id, user_id, version, per_purchase, per_month, services_json, expires_at, approval_id, doc_hash, state, created_at) VALUES ('cmd_1', ?, 1, 100000, ?, '["sim-alpha"]', ?, ?, ?, 'active', ?)`, k.userId, perMonth, k.clock.now() + 30 * 86_400_000, a.id, a.doc_hash, ASKED - 60_000)
}
const spent = (k: Kit, at: number) => withHome(k.db, k.userId, () => monthSpent(k.db, k.userId, at))

describe('R15-FA-04: a purchase counts in the month its payment was committed', () => {
  it('asked for at 23:59:59 on 30 Nov, paid at 00:00:01 on 1 Dec: it counts in December, not November', () => {
    const k = makeKit({ start: COMMITTED + 60_000 })
    purchase(k, 'cpu_1', 3_000, 'paid', 'done', COMMITTED)
    expect(spent(k, k.clock.now())).toBe(3_000)
    expect(spent(k, DEC - 1)).toBe(0)
  })
  it('so a second December purchase that together passes the month\'s limit is refused', () => {
    const k = makeKit({ start: COMMITTED + 60_000 })
    mandate(k, 5_000)
    purchase(k, 'cpu_1', 3_000, 'paid', 'done', COMMITTED)
    const v = withHome(k.db, k.userId, () => mandateVerdict(k.db, k.userId, { serviceId: 'sim-alpha', amount: 3_000, quotedPayTo: 'a', knownPayTo: 'a' }, k.clock.now()))
    expect(v.checks.find((c) => c.name === 'within-month-limit')!.ok).toBe(false)
  })
  it('one committed in November stays in November', () => {
    const k = makeKit({ start: COMMITTED + 60_000 })
    purchase(k, 'cpu_1', 3_000, 'paid', 'done', DEC - 500)
    expect(spent(k, k.clock.now())).toBe(0)
  })
  it('a purchase whose payment exists and is not yet decided counts in the month that holds now; one with no action row only in its own month', () => {
    const k = makeKit({ start: COMMITTED + 60_000 })
    purchase(k, 'cpu_1', 3_000, 'paying', 'planned', null)
    purchase(k, 'cpu_2', 2_000, 'paying', null, null) // asked for on 30 Nov, no action row (R15-FA-16)
    expect(spent(k, k.clock.now())).toBe(3_000)
    const only = makeKit({ start: COMMITTED + 60_000 })
    purchase(only, 'cpu_2', 2_000, 'paid', null, null)
    expect(spent(only, DEC - 1)).toBe(2_000)
    expect(spent(only, only.clock.now())).toBe(0)
  })
  it('a refused or failed purchase counts nowhere', () => {
    const k = makeKit({ start: COMMITTED + 60_000 })
    purchase(k, 'cpu_1', 3_000, 'failed', 'failed', COMMITTED)
    purchase(k, 'cpu_2', 3_000, 'refused', null, null)
    expect(spent(k, k.clock.now())).toBe(0)
  })
})
