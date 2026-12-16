/**
 * R17 FIX-CLAIMS, item 4 (C-6 of this lane's report; the lead, 14 Dec 2026): keeping a request open (server/approvals.ts renewBound)
 * refused a document that accepted going below the floor (`belowFloor`) or into what must stay in the bank (`intoReserve`), because
 * those were shown on the figures of that moment (review M2), but not one that accepted only going below the floor with what falls due
 * later counted (`belowFloorWithLaterDues`, R17 P8), which is shown on the figures of that moment just the same. So a knowing later-dues
 * consent could outlive its window by renewal. Now each of the three stops it; a document that accepted none is kept open as before.
 * Through the real sheet (owner.ts previewAction) and the approval's own renewal path (renewable, renewApproval).
 */
import { describe, expect, it } from 'vitest'
import { createApproval, DEFAULT_TTL_MS, getApproval, renewable, renewApproval } from './approvals.ts'
import { previewAction } from './owner.ts'
import { type Kit, makeKit } from './testkit.ts'

const MIN = 60_000, DAY = 86_400_000
/** The example household (worst case ₹6,50,000, floor ₹5,00,000, ₹1,20,000 of instalments due after the next 30 days) and a payee of a month's standing. */
function household(): Kit {
  const k = makeKit()
  k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'pay_m', k.userId, 'Meera Nair', 'meera.nair@upi', 'other', k.clock.now() - 30 * DAY, k.clock.now())
  return k
}
const docOf = (document: string): { acknowledged?: unknown; quote?: unknown } => JSON.parse(document) as { acknowledged?: unknown; quote?: unknown }

describe('R17 FIX-CLAIMS item 4: a request that accepted going below the floor with later dues counted is not kept open', () => {
  it('a payment whose sheet said only the later-dues warning, and recorded that acknowledgement: not offered, and refused when asked; the request in force is untouched', async () => {
    const k = household()
    const pv = await previewAction(k.ctx, k.userId, { kind: 'payment', amount: 5_000_000, purpose: 'spend', payeeId: 'pay_m' })
    expect(pv.worst.after).toBeGreaterThanOrEqual(pv.worst.line)              // the worst case itself stays above the floor
    expect(pv.worstLater.after).toBeLessThan(pv.worstLater.line)              // with the later dues counted it goes below
    expect(docOf(pv.document).acknowledged).toEqual({ belowFloor: false, intoReserve: false, belowFloorWithLaterDues: true })
    expect(docOf(pv.document).quote).toBeUndefined()                          // a payment: no quote whose time would stop it anyway
    expect.soft(renewable(k.db, getApproval(k.db, k.userId, pv.approvalId)!, k.clock.now())).toBe(false)   // (soft: the test goes on to the renewal itself)
    k.clock.advance(8 * MIN)
    expect(() => renewApproval(k.db, k.userId, pv.approvalId, k.clock.now())).toThrow(/cannot be kept open longer: its time or its figures are part of its terms/)
    expect(getApproval(k.db, k.userId, pv.approvalId)).toMatchObject({ cancelled_at: null, confirmed_at: null })
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM approvals WHERE subject = ?', getApproval(k.db, k.userId, pv.approvalId)!.subject)!.n).toBe(1)
  })

  it('a payment that accepted neither is still kept open, for the usual time, over the very same document', async () => {
    const k = household()
    const pv = await previewAction(k.ctx, k.userId, { kind: 'payment', amount: 2_000_000, purpose: 'spend', payeeId: 'pay_m' })
    expect(docOf(pv.document).acknowledged).toEqual({ belowFloor: false, intoReserve: false })
    expect(renewable(k.db, getApproval(k.db, k.userId, pv.approvalId)!, k.clock.now())).toBe(true)
    k.clock.advance(8 * MIN)
    const fresh = renewApproval(k.db, k.userId, pv.approvalId, k.clock.now())
    expect(fresh.expires_at).toBe(k.clock.now() + DEFAULT_TTL_MS)
    expect(fresh.doc_hash).toBe(getApproval(k.db, k.userId, pv.approvalId)!.doc_hash)
  })

  it('the document alone, beside the two review M2 named: each of the three acknowledgements stops renewal; with none, the request renews', () => {   // (a title starting "on" reads as SQL to db-ratchet-scan.ts)
    const k = makeKit()
    const now = k.clock.now()
    for (const [i, accepted] of [{ belowFloor: true }, { intoReserve: true }, { belowFloorWithLaterDues: true }].entries()) {
      const a = createApproval(k.db, k.userId, { purpose: 'action', subject: `action:w${i}`, document: JSON.stringify({ v: 2, acknowledged: { belowFloor: false, intoReserve: false, ...accepted } }) }, now)
      expect(renewable(k.db, a, now), JSON.stringify(accepted)).toBe(false)
      expect(() => renewApproval(k.db, k.userId, a.id, now + 8 * MIN), JSON.stringify(accepted)).toThrow(/cannot be kept open longer/)
    }
    const none = createApproval(k.db, k.userId, { purpose: 'action', subject: 'action:none', document: JSON.stringify({ v: 2, acknowledged: { belowFloor: false, intoReserve: false } }) }, now)
    expect(renewApproval(k.db, k.userId, none.id, now + 8 * MIN).expires_at).toBe(now + 8 * MIN + DEFAULT_TTL_MS)
  })
})
