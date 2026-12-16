/**
 * R15 FIN-B independent review (28 Nov 2026), item 3: one consistent financial outcome. A same-model-family reviewer's
 * tests, not the author's; a failing test is a finding and is left failing.
 *
 * In process, with the engine's own test kit (server/testkit.ts: an in-memory database, the paper venues, a fake clock).
 * A process stopping at a point is simulated by a temporary trigger that aborts the one write at that point (the statement
 * fails, its transaction rolls back, the step throws, as a kill would leave it), and the "restart" is the engine stepping
 * the same records again. A lost answer is the venue doing its work and the answer being thrown away.
 *
 *   npx vitest run server/one-outcome.r15-review.test.ts --maxWorkers=1
 *
 * QED_R15_SEED=1 removes the idempotency key of the paper rail on the retry (a seeded fault), to show the checks can fail.
 */
import { describe, expect, it } from 'vitest'
import { cancelApproval, createApproval } from './approvals.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { createAction, getAction, stepAction } from './execute.ts'
import { DEFAULT_OPENING } from './household.ts'
import { balance, verifyLedger } from './ledger.ts'
import { submitApprovedAction } from './owner.ts'
import { verifyChain } from './receipts.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import type { OrderParams, PaymentParams } from './types.ts'
import { failInserts } from './pg-sql.fixtures.ts'

const SEED = process.env.QED_R15_SEED === '1'
const BANK = BigInt(DEFAULT_OPENING.bank)
const n = (k: Kit, sql: string, ...p: (string | number)[]): number => Number(k.db.get<{ n: number }>(sql, ...p)!.n)
const sound = (k: Kit) => { expect(verifyLedger(k.db, k.userId)).toEqual([]); expect(verifyChain(k.db, k.userId).ok).toBe(true) }
/** The write at this point fails, as if the process had stopped there; returns the way to take the fault away. */
function stopAt(k: Kit, table: string, when = '1'): () => void {
  return failInserts(k.db, { name: `r15_stop_${table}`, table, when, message: 'r15: the process stopped here', temp: true })
}
/** A payee on the list for a month, so a payment to it does not wait as one to a new payee. */
function landlord(k: Kit): void {
  k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at) VALUES (?, ?, ?, ?, ?, ?)', 'pye_landlord', k.userId, 'Landlord', 'landlord@upi', 'rent', k.clock.now() - 30 * 86_400_000)
}
/** An owner's payment as the API makes it: an approval of the exact document, then submitApprovedAction. */
// `knowing` (R17, the floor lane, P8): the document also says the owner accepted that, counting the instalments due after the next 30 days,
// the payment goes below the floor, as the sheet now records for a payment of more than ₹30,000 from the example household
function approvedPayment(k: Kit, eid: string, amount: string, knowing = false) {
  const params: PaymentParams = { payeeHandle: 'landlord@upi', payeeName: 'Landlord', amount, purpose: 'spend', memo: 'Rent' }
  const document = JSON.stringify({ v: 1, economicId: eid, action: { kind: 'payment', venue: 'paper-rail', params }, sizePaise: Number(amount), ...(knowing ? { acknowledged: { belowFloorWithLaterDues: true } } : {}) })
  const ap = createApproval(k.db, k.userId, { purpose: 'action', subject: `action:${eid}`, document }, k.clock.now())
  // restated 28 Nov (merge 51693ca0): signed by the owner's passkey through the API's own path (signApproval), as F-1 now requires
  approveWithPasskey(k.db, k.userId, ap.id, k.clock.now())
  return { approvalId: ap.id, params }
}
const railRows = (k: Kit, eid: string): number => n(k, 'SELECT COUNT(*) n FROM pv_payments WHERE client_ref = ?', eid)
const sentEntries = (k: Kit, eid: string): number => n(k, 'SELECT COUNT(*) n FROM entries WHERE ref = ?', `pay:${eid}:out`)

describe('R15 review, item 3: money moves at most once, and the ledger, the venue and the receipt agree', () => {
  it('O1: the same approval submitted again and again makes one action, one payment and one receipt', async () => {
    const k = makeKit(); landlord(k)
    const { approvalId } = approvedPayment(k, 'o1', '2500000')
    const ids = new Set([0, 1, 2, 3].map(() => submitApprovedAction(k.ctx, k.userId, approvalId).id))
    expect(ids.size).toBe(1)
    await settle(k)
    for (const id of ids) await stepAction(k.ctx, id)
    expect([railRows(k, 'o1'), sentEntries(k, 'o1'), n(k, 'SELECT COUNT(*) n FROM receipts WHERE user_id = ?', k.userId)]).toEqual([1, 1, 1])
    expect(() => submitApprovedAction(k.ctx, k.userId, approvalId)).toThrow(/already been used/)
    expect(balance(k.db, k.userId, 'bank')).toBe(BANK - 2_500_000n)
    sound(k)
  })

  it('O2: stopped at the ledger write after the decision: nothing is held or sent; on restart it is paid once', async () => {
    const k = makeKit(); landlord(k)
    const { approvalId } = approvedPayment(k, 'o2', '1500000')
    const a = submitApprovedAction(k.ctx, k.userId, approvalId)
    const resume = stopAt(k, 'entries')
    await expect(stepAction(k.ctx, a.id)).rejects.toThrow(/stopped here/)
    expect([getAction(k.db, a.id)!.state, balance(k.db, k.userId, 'bank'), railRows(k, 'o2')]).toEqual(['planned', BANK, 0])
    expect(k.db.get<{ c: number | null }>('SELECT consumed_at c FROM approvals WHERE id = ?', approvalId)!.c).toBeNull()
    resume()
    await settle(k)
    expect([getAction(k.db, a.id)!.state, railRows(k, 'o2'), sentEntries(k, 'o2')]).toEqual(['done', 1, 1])
    expect(balance(k.db, k.userId, 'bank')).toBe(BANK - 1_500_000n)
    sound(k)
  })

  it('O3: stopped between the ledger write and the rail call: on restart it is sent once, under the same reference', async () => {
    const k = makeKit(); landlord(k)
    const { approvalId } = approvedPayment(k, 'o3', '1200000')
    const a = submitApprovedAction(k.ctx, k.userId, approvalId)
    const resume = stopAt(k, 'pv_payments')
    await expect(stepAction(k.ctx, a.id)).rejects.toThrow(/stopped here/)
    // the decision and the hold are on record, and visible; nothing reached the rail
    expect([getAction(k.db, a.id)!.state, sentEntries(k, 'o3'), railRows(k, 'o3')]).toEqual(['submitting', 1, 0])
    resume()
    await settle(k)
    expect([getAction(k.db, a.id)!.state, railRows(k, 'o3'), sentEntries(k, 'o3')]).toEqual(['done', 1, 1])
    expect(balance(k.db, k.userId, 'bank')).toBe(BANK - 1_200_000n)
    sound(k)
  })

  it('O4: the rail took the payment and its answer was lost: a retry finds it, and it is paid once', async () => {
    const k = makeKit(); landlord(k)
    const { approvalId } = approvedPayment(k, 'o4', '1100000')
    const a = submitApprovedAction(k.ctx, k.userId, approvalId)
    const rail = k.venues.rail as unknown as { submit: (r: { clientRef: string }) => unknown }
    const real = rail.submit.bind(rail)
    let lost = true
    rail.submit = (r) => { const out = real(SEED && !lost ? { ...r, clientRef: `${r.clientRef}-retry` } : r); if (lost) { lost = false; throw new Error('r15: the answer was lost') } return out }
    await expect(stepAction(k.ctx, a.id)).rejects.toThrow(/answer was lost/)
    expect(railRows(k, 'o4')).toBe(1)
    await settle(k)
    const rows = n(k, `SELECT COUNT(*) n FROM pv_payments WHERE LOWER(client_ref) LIKE LOWER('o4%')`)
    expect([getAction(k.db, a.id)!.state, rows, sentEntries(k, 'o4')]).toEqual(['done', 1, 1])
    expect(balance(k.db, k.userId, 'bank')).toBe(BANK - 1_100_000n)
    sound(k)
  })

  it('O5: stopped after the rail answered and before the receipt: on restart one receipt, and the books agree', async () => {
    const k = makeKit(); landlord(k)
    const { approvalId } = approvedPayment(k, 'o5', '900000')
    const a = submitApprovedAction(k.ctx, k.userId, approvalId)
    const resume = stopAt(k, 'receipts')
    for (let i = 0; i < 4; i++) { await stepAction(k.ctx, a.id).catch(() => null); await k.venues.rail.tick(); k.clock.advance(1000) }
    const mid = getAction(k.db, a.id)!
    expect([mid.receipt_id ?? null, n(k, 'SELECT COUNT(*) n FROM receipts WHERE user_id = ?', k.userId)]).toEqual([null, 0])
    resume()
    await settle(k)
    const d = getAction(k.db, a.id)!
    expect([d.state, d.recon_state, n(k, 'SELECT COUNT(*) n FROM receipts WHERE user_id = ?', k.userId), railRows(k, 'o5'), sentEntries(k, 'o5')]).toEqual(['done', 'reconciled', 1, 1, 1])
    sound(k)
  })

  it('O6: an order stopped at the fill\'s booking books every fill once on restart; the venue and the ledger agree', async () => {
    const k = makeKit(); k.btc(6_600_000)
    const p: OrderParams = { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: '1000000', purpose: 'manual' }
    // restated: an approval of a document that states this very order, signed with the owner's passkey (F-1 (d))
    const a = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'o6', params: p })
    const resume = stopAt(k, 'entries', `NEW.kind = 'buy'`)
    for (let i = 0; i < 4; i++) { await stepAction(k.ctx, a.id).catch(() => null); await k.venues.crypto.tick(); k.clock.advance(1000) }
    resume()
    await settle(k)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    expect(n(k, 'SELECT COUNT(*) n FROM pv_orders WHERE client_ref = ?', 'o6')).toBe(1)
    expect(n(k, `SELECT COUNT(*) n FROM entries WHERE kind = 'buy'`)).toBe(n(k, 'SELECT COUNT(*) n FROM pv_fills'))
    sound(k)
  })

  it('O7: two different payments that each fit above the floor and together do not: one is paid, the other refused', async () => {
    // with the kit's household the worst case is ₹6,50,000 against a floor of ₹5,00,000 (read from the refusal's own words):
    // ₹1,00,000 fits, two of them do not
    const k = makeKit(); landlord(k)
    const big = '10000000'
    // R17 (P8): both signed knowingly for the second floor figure, below which one ₹1,00,000 payment already goes; the first decides the race
    const x = submitApprovedAction(k.ctx, k.userId, approvedPayment(k, 'o7a', big, true).approvalId)
    const y = submitApprovedAction(k.ctx, k.userId, approvedPayment(k, 'o7b', big, true).approvalId)
    await Promise.all([stepAction(k.ctx, x.id), stepAction(k.ctx, y.id)])
    await settle(k)
    const states = [getAction(k.db, x.id)!.state, getAction(k.db, y.id)!.state].sort()
    expect(states.filter((s) => s === 'done')).toHaveLength(1)
    expect(railRows(k, 'o7a') + railRows(k, 'o7b')).toBe(1)
    expect(balance(k.db, k.userId, 'bank') >= 0n).toBe(true)
    sound(k)
  })

  it('O8: an approval withdrawn, or lapsed, after submission and before the engine acts stops the payment; nothing moves', async () => {
    const k = makeKit(); landlord(k)
    const w = approvedPayment(k, 'o8a', '500000')
    const a = submitApprovedAction(k.ctx, k.userId, w.approvalId)
    cancelApproval(k.db, k.userId, w.approvalId, k.clock.now())
    const l = approvedPayment(k, 'o8b', '500000')
    const b = submitApprovedAction(k.ctx, k.userId, l.approvalId)
    k.clock.advance(5 * 60_000 + 1)
    await settle(k)
    expect([getAction(k.db, a.id)!.state, getAction(k.db, b.id)!.state]).toEqual(['blocked', 'blocked'])
    // and for the reasons this case is about (withdrawn; lapsed), not because the approvals are unproven
    expect([getAction(k.db, a.id)!.error, getAction(k.db, b.id)!.error]).toEqual([expect.stringMatching(/withdrawn/i), expect.stringMatching(/five minutes|lapsed|not used/i)])
    expect([railRows(k, 'o8a'), railRows(k, 'o8b'), balance(k.db, k.userId, 'bank')]).toEqual([0, 0, BANK])
    sound(k)
  })

  it('O9: a currency conversion approved once converts once, whether replayed or stopped at its booking', () => {
    const k = makeKit({ start: Date.parse('2026-11-20T05:00:00Z') })
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '100.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
    const resume = stopAt(k, 'fx_fills')
    expect(() => convertApproved(k.ctx, k.userId, q.approvalId)).toThrow(/stopped here/)
    expect([n(k, 'SELECT COUNT(*) n FROM fx_fills'), k.db.get<{ c: number | null }>('SELECT consumed_at c FROM approvals WHERE id = ?', q.approvalId)!.c]).toEqual([0, null])
    resume()
    const first = convertApproved(k.ctx, k.userId, q.approvalId)
    const again = convertApproved(k.ctx, k.userId, q.approvalId)
    expect([first.duplicate, again.duplicate, again.fillId === first.fillId, n(k, 'SELECT COUNT(*) n FROM fx_fills')]).toEqual([false, true, true, 1])
    sound(k)
  })

  it('O10 (restated after R-2, 0b762eee): a forged approval row is refused at submission, and an action a database writer makes on it directly is never executed', async () => {
    // D-094: a session approves nothing; R15 section 4: independent components enforce owner-signed terms. The API never
    // writes such a row; any writer of the database (a compromised API process, which holds it open read-write) can, and
    // the engine, the component that moves money, checks only that the row says it was confirmed.
    const k = makeKit(); landlord(k)
    // two amounts, so that the second is not held as a repeat of the first (duplicates.ts)
    for (const [eid, method, evidence, amount] of [['o10a', 'session', '{}', '2000000'], ['o10b', 'passkey', '{}', '2100000']] as const) {
      const params: PaymentParams = { payeeHandle: 'landlord@upi', payeeName: 'Landlord', amount, purpose: 'spend' }
      const document = JSON.stringify({ v: 1, economicId: eid, action: { kind: 'payment', venue: 'paper-rail', params } })
      const ap = createApproval(k.db, k.userId, { purpose: 'action', subject: `action:${eid}`, document, requiresStepUp: false }, k.clock.now())
      k.db.run('UPDATE approvals SET confirmed_at = ?, method = ?, evidence_json = ? WHERE id = ?', k.clock.now(), method, evidence, ap.id)
      // R-2: the API's own path refuses it, with the proof's reason (the author's suggested line, with the reason pinned)
      expect(() => submitApprovedAction(k.ctx, k.userId, ap.id)).toThrow(method === 'session' ? /confirmed by "session", and only a passkey approves/ : /not proven by a passkey/)
      // the same writer can also make the action row itself, skipping submission: the engine must still refuse it (F-1)
      createAction(k.ctx, { userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: eid, params, approvalId: ap.id })
    }
    await settle(k)
    // expected: neither runs, because no passkey assertion over approvalChallenge(id, doc_hash) is on record
    expect([railRows(k, 'o10a'), railRows(k, 'o10b')]).toEqual([0, 0])
    expect(k.db.all<{ state: string }>(`SELECT state FROM actions WHERE economic_id IN ('o10a', 'o10b') ORDER BY economic_id`).map((r) => r.state)).toEqual(['blocked', 'blocked'])
  })
})
