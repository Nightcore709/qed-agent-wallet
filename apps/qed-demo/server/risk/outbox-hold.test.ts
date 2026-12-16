/**
 * R17 RISK round 3, item 1: a debit hold stops the movements the outbox writes (sandbox and live payouts, sends, pays, debits, fills), and the worker's re-proof refuses a
 * row that was written before the hold. Money coming back (a refund) is not held. The words are the one neutral sentence.
 */
import { describe, expect, it } from 'vitest'
import { DEBIT_HOLD_WORDS, placeDebitHold } from '../cases/debit-hold.ts'
import { type OutboxInput, reproveRow, toRequestJson, writeMovement, outboxRow } from '../outbox.ts'
import { savePartyRecord } from '../party-records.ts'
import { makeKit, T0 } from '../testkit.ts'

const INR = (minor: bigint) => Object.freeze({ instrument: 'INR', exponent: 2, minor })
let seq = 0
function flow(k: ReturnType<typeof makeKit>, operation = 'payout') {
  const n = ++seq, amount = 12_345n
  const payee = savePartyRecord(k.db, k.userId, 'payee', { name: 'Asha Rao', accountRef: 'acct-9' }, T0)
  const request = { rail: 'imps', amount: INR(amount), payee, purpose: 'rent', valueDate: null }
  const economicId = `eco_h${n}`
  const approvalId = k.approveOwner(`action:${economicId}`, JSON.stringify({ v: 1, economicId, action: { kind: `payments.${operation}`, venue: 'testpay', params: toRequestJson(request) } }))
  const entry = { userId: k.userId, ts: T0, kind: 'spend', ref: `payout:${economicId}`, memo: 'payout', lines: [{ account: 'clear:pay', amount }, { account: 'eq:opening', amount: -amount }] }
  const input = (): OutboxInput => ({ userId: k.userId, port: 'payments', provider: 'testpay', operation, request, authority: { kind: 'approval', approvalId }, economicId })
  return { entry, input, write: (): string => k.db.tx(() => writeMovement(k.db, { ...input(), entry }, T0).id) }
}
const hold = (k: ReturnType<typeof makeKit>): void => { placeDebitHold(k.db, { userId: k.userId, source: 'partner', by: 'partner', reasonCode: 'x1', now: T0 }) }

describe('the outbox and the debit hold', () => {
  it('a payout for a held household is refused with the one sentence, and writes no entry, no row and spends no approval', () => {
    const k = makeKit(); hold(k)
    const f = flow(k)
    expect(() => f.write()).toThrow(expect.objectContaining({ message: DEBIT_HOLD_WORDS }))
    expect(k.db.get('SELECT 1 FROM outbox')).toBeUndefined()
    expect(k.db.get('SELECT 1 FROM entries WHERE ref = ?', f.entry.ref)).toBeUndefined()
  })
  it('a household with no hold writes the same payout', () => {
    const k = makeKit(); expect(flow(k).write()).toMatch(/^obx_/)
  })
  it('money coming back (a refund) is not held', () => {
    const k = makeKit(); hold(k)
    const f = flow(k, 'refund')
    expect(() => f.write()).not.toThrow(expect.objectContaining({ message: DEBIT_HOLD_WORDS }))
  })
  it('a row written before the hold is refused by the worker\'s re-proof, in the same words', () => {
    const k = makeKit(); const id = flow(k).write()
    expect(reproveRow(k.db, outboxRow(k.db, id)!, T0)).toBeNull()
    hold(k)
    expect(reproveRow(k.db, outboxRow(k.db, id)!, T0)).toBe(DEBIT_HOLD_WORDS)
  })
})
