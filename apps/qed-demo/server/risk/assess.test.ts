/**
 * The monitoring hook and the debit hold, through the real engine (R17 RISK lane, RR-7.1 and RR-7.5), round 2.
 *   B1 one neutral check name and one fixed sentence for all three outcomes, and no operator data in anything a household reads;
 *   B2 in a paper store no assessment is kept and no case is opened (real people's data, no legal purpose); in sandbox and live they are;
 *   M1 with no console, or in paper, the operator tier refuses at once and never holds a payment for seven days;
 *   M5 release and decline re-read inside the write transaction: a payment the household cancelled is never revived.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { installFakeConsole } from '../cases/four-eyes-fake.ts'
import { actionHash, setFourEyesVerifier } from '../cases/four-eyes.ts'
import { evidenceOf, verifyCase } from '../cases/cases.ts'
import { DEBIT_HOLD_WORDS, placeDebitHold, releaseDebitHold } from '../cases/debit-hold.ts'
import { loadConfig, openDb } from '../core.ts'
import { cancelAction, getAction, stepAction } from '../execute.ts'
import { openHousehold } from '../household.ts'
import { available, post } from '../ledger.ts'
import { bindStoreMode } from '../mode.ts'
import { makeKit, settle, T0 } from '../testkit.ts'
import type { Decision, PaymentParams } from '../types.ts'
import { __forceOperatorTier, PAYMENT_CHECK_NAME, PAYMENT_CHECK_WORDS, previewRisk, recordRisk, riskChecks } from './assess.ts'
import { declinePayment, holdForOperator, releasePayment } from './hold.ts'

void loadConfig; void openDb
const H = 3_600_000
type Kit = ReturnType<typeof makeKit>
afterEach(() => { setFourEyesVerifier(null); __forceOperatorTier(null) })

const oldPayee = (k: Kit, handle = 'asha@upi'): void => { k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', `pay_${handle}`, k.userId, 'Asha Rao', handle, 'family', T0 - 10 * 24 * H, T0 - 10 * 24 * H) }
const earlier = (k: Kit, n: number, amount = 100, state = 'done'): void => { for (let i = 0; i < n; i++) k.db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES (?, ?, 'owner', 'payment', 'paper-rail', ?, ?, ?, ?, ?)`, `act_e${i}_${Math.random().toString(36).slice(2)}`, k.userId, `ee_${i}_${Math.random().toString(36).slice(2)}`, state, JSON.stringify({ payeeHandle: 'asha@upi', payeeName: 'Asha Rao', amount: String(amount), purpose: 'spend' }), k.clock.now() - (i + 1) * 60_000, k.clock.now() - (i + 1) * 60_000) }
const pay = (k: Kit, id: string, amount = 50_000, handle = 'asha@upi') => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: id, params: { payeeHandle: handle, payeeName: 'Asha Rao', amount: String(amount), purpose: 'spend' } satisfies PaymentParams })
const hash = (op: 'payment.release' | 'debit-hold.release' | 'case.close', id: string, user: string) => actionHash(op, id, user)
const decision: Decision = { allowed: false, needsApproval: false, checks: [], decidedAt: T0 }
/** A store that records its mode as sandbox (a fresh database), with one household and one payee, for what a paper store never keeps. */
function sandbox(): Kit {
  const k = makeKit({ user: false })
  bindStoreMode(k.db, 'sandbox')
  k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', k.userId, 'sbx', 'Sandbox Owner', 'x', k.clock.now())
  openHousehold(k.db, k.userId, { bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, {}, k.clock.now())
  oldPayee(k)
  return k
}
const rawPayment = (k: Kit, id: string, amount = 50_000) => { k.db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES (?, ?, 'owner', 'payment', 'paper-rail', ?, 'planned', ?, ?, ?)`, id, k.userId, `e_${id}`, JSON.stringify({ payeeHandle: 'asha@upi', payeeName: 'Asha Rao', amount: String(amount), purpose: 'spend' }), T0, T0); return getAction(k.db, id)! }

describe('an ordinary payment is untouched', () => {
  it('goes through and adds no check to its decision (paper keeps no assessment of it)', async () => {
    const k = makeKit(); oldPayee(k)
    const a = pay(k, 'ord1'); await stepAction(k.ctx, a.id); await settle(k)
    const done = getAction(k.db, a.id)!
    expect(done.state).toBe('done')
    expect((done.policy.checks ?? []).map((c) => c.name).filter((n) => n === PAYMENT_CHECK_NAME)).toEqual([])
  })
})

describe('B2: paper keeps nothing about suspicion', () => {
  it('a paper store answers refuse with the neutral sentence, and writes no assessment and opens no case', async () => {
    const k = makeKit(); oldPayee(k); earlier(k, 25)
    const a = pay(k, 'p1'); await stepAction(k.ctx, a.id)
    expect(getAction(k.db, a.id)).toMatchObject({ state: 'blocked', error: PAYMENT_CHECK_WORDS })
    for (const t of ['risk_assessments', 'cases', 'case_evidence']) expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)!.n, t).toBe(0)
  })
  it('a sandbox store keeps the assessment and opens the case, with a chain that verifies', () => {
    const k = sandbox(); earlier(k, 10); installFakeConsole()
    const a = rawPayment(k, 'sb1')
    const ev = recordRisk(k.db, a, T0)!
    expect(ev.outcome).toBe('operator')
    expect(k.db.all('SELECT outcome FROM risk_assessments WHERE subject_id = ?', 'sb1')).toEqual([{ outcome: 'operator' }])
    const c = k.db.get<{ id: string; kind: string }>(`SELECT id, kind FROM cases WHERE subject_id = ?`, 'sb1')!
    expect(c.kind).toBe('suspicion')
    expect(verifyCase(k.db, c.id)).toMatchObject({ ok: true, count: 2 })
    expect(evidenceOf(k.db, c.id).map((e) => e.kind)).toEqual(['assessment', 'payment'])
  })
})

describe('M1: the operator tier needs a console, and a store that keeps cases', () => {
  it('with no console the operator outcome refuses at once with the same sentence, and nothing waits seven days', async () => {
    const k = makeKit(); oldPayee(k); earlier(k, 10)
    const before = available(k.db, k.userId, 'bank')
    const a = pay(k, 'm1'); await stepAction(k.ctx, a.id)
    expect(getAction(k.db, a.id)).toMatchObject({ state: 'blocked', error: PAYMENT_CHECK_WORDS })
    expect(available(k.db, k.userId, 'bank')).toBe(before)
  })
  it('a console in a paper store changes nothing: paper opens no operator tier', async () => {
    const k = makeKit(); oldPayee(k); earlier(k, 10); installFakeConsole()
    const a = pay(k, 'm2'); await stepAction(k.ctx, a.id)
    expect(getAction(k.db, a.id)!.state).toBe('blocked')
  })
  it('the preview says the same: refuse where no operator can answer', () => {
    const k = makeKit(); oldPayee(k); earlier(k, 10)
    expect(previewRisk(k.db, k.userId, { payeeHandle: 'asha@upi', payeeName: 'x', amount: '50000', purpose: 'spend' }, T0)).toEqual({ outcome: 'refuse', words: PAYMENT_CHECK_WORDS })
  })
})

describe('B1: one neutral name and one fixed sentence, and no operator data a household reads', () => {
  it('debit hold, operator hold and refuse all read as one check with one sentence', async () => {
    const seen = new Set<string>()
    { const k = makeKit(); oldPayee(k); earlier(k, 25); const a = pay(k, 'b1a'); await stepAction(k.ctx, a.id); const p = getAction(k.db, a.id)!; seen.add(JSON.stringify([...(p.policy.checks ?? []).filter((c) => !c.ok).map((c) => [c.name, c.detail])])) }
    { const k = makeKit(); oldPayee(k); placeDebitHold(k.db, { userId: k.userId, source: 'partner', by: 'partner', reasonCode: 'mule-pattern', now: T0 }); const a = pay(k, 'b1b'); await stepAction(k.ctx, a.id); const p = getAction(k.db, a.id)!; seen.add(JSON.stringify([...(p.policy.checks ?? []).filter((c) => !c.ok).map((c) => [c.name, c.detail])])) }
    { const k = makeKit(); oldPayee(k); earlier(k, 10); __forceOperatorTier(true); const a = pay(k, 'b1c'); await stepAction(k.ctx, a.id); const p = getAction(k.db, a.id)!; expect(p.state).toBe('held'); seen.add(JSON.stringify([...(p.policy.checks ?? []).filter((c) => !c.ok).map((c) => [c.name, c.detail])])) }
    expect([...seen]).toEqual([JSON.stringify([[PAYMENT_CHECK_NAME, PAYMENT_CHECK_WORDS]])])
    expect(PAYMENT_CHECK_NAME).toBe('payment-check')
    expect(PAYMENT_CHECK_WORDS).toBe(DEBIT_HOLD_WORDS)
  })
  it('a held payment\'s record, notice and result carry no operator id, no case, no rule and no reason', async () => {
    const k = makeKit(); oldPayee(k); earlier(k, 10); __forceOperatorTier(true)
    const a = pay(k, 'b1d'); await stepAction(k.ctx, a.id)
    const fc = installFakeConsole()
    const h = hash('payment.release', a.id, k.userId); fc.sign('op_alice', h); fc.sign('op_bob', h)
    releasePayment(k.ctx, a.id, { actionHash: h, proposer: 'op_alice', approver: 'op_bob' })
    const row = getAction(k.db, a.id)!
    const readable = JSON.stringify([row.result, row.policy, row.error, k.db.all('SELECT title, body FROM notices WHERE user_id = ?', k.userId)])
    expect(readable).not.toMatch(/op_alice|op_bob|case_|awaitingOperator|operatorReleased|operator-hold|risk-|velocity|suspic|mule|signals-together/i)
    expect(Object.keys(row.result).filter((x) => /held/i.test(x)).sort()).toEqual(['heldFor', 'heldReleasedAt'])
    expect(k.db.get<{ body: string }>(`SELECT body FROM notices WHERE user_id = ? AND kind = 'payment-held'`, k.userId)!.body).toBe(PAYMENT_CHECK_WORDS)
  })
})

describe('an operator hold, through the engine where one is open', () => {
  it('sets the money aside, waits past any time, and is sent only after two operators release it', async () => {
    const k = makeKit(); oldPayee(k); earlier(k, 10); __forceOperatorTier(true)
    const before = available(k.db, k.userId, 'bank')
    const a = pay(k, 'h1', 50_000); await stepAction(k.ctx, a.id)
    expect(getAction(k.db, a.id)!.state).toBe('held')
    expect(available(k.db, k.userId, 'bank')).toBe(before - 50_000n)
    await settle(k); expect(getAction(k.db, a.id)!.state).toBe('held')
    expect(() => releasePayment(k.ctx, a.id, { actionHash: hash('payment.release', a.id, k.userId), proposer: 'op_alice', approver: 'op_bob' })).toThrowError(/No operator console/)
    const fc = installFakeConsole(); const h = hash('payment.release', a.id, k.userId)
    fc.sign('op_alice', h)
    expect(() => releasePayment(k.ctx, a.id, { actionHash: h, proposer: 'op_alice', approver: 'op_bob' })).toThrowError(/not proven/) // only one of them signed
    fc.sign('op_bob', h)
    expect(() => releasePayment(k.ctx, a.id, { actionHash: h, proposer: 'op_alice', approver: 'op_alice' })).toThrowError(/two different/)
    expect(() => releasePayment(k.ctx, a.id, { actionHash: h, proposer: k.userId, approver: 'op_bob' })).toThrowError(/own household/)
    expect(() => releasePayment(k.ctx, a.id, { actionHash: hash('debit-hold.release', a.id, k.userId), proposer: 'op_alice', approver: 'op_bob' })).toThrowError(/different action/)
    releasePayment(k.ctx, a.id, { actionHash: h, proposer: 'op_alice', approver: 'op_bob' })
    await stepAction(k.ctx, a.id); await settle(k)
    expect(getAction(k.db, a.id)!.state).toBe('done')
  })
  it('one operator may decline alone; seven days cancel it; the household may cancel it', async () => {
    const k = makeKit(); oldPayee(k); earlier(k, 10); __forceOperatorTier(true)
    const before = available(k.db, k.userId, 'bank')
    const a = pay(k, 'h2', 70_000); await stepAction(k.ctx, a.id)
    declinePayment(k.ctx, a.id, 'op_alice')
    expect(getAction(k.db, a.id)!.state).toBe('cancelled'); expect(available(k.db, k.userId, 'bank')).toBe(before)
    const b = pay(k, 'h3', 40_000); await stepAction(k.ctx, b.id); k.clock.advance(7 * 24 * H + 1000); await stepAction(k.ctx, b.id)
    expect(getAction(k.db, b.id)!.state).toBe('cancelled'); expect(available(k.db, k.userId, 'bank')).toBe(before)
    earlier(k, 10) // the day has moved on: ten more in the last 24 hours
    const c = pay(k, 'h4', 40_000); await stepAction(k.ctx, c.id)
    expect(cancelAction(k.ctx, k.userId, c.id).state).toBe('cancelled')
  })
})

describe('M5: release and decline act on what is in the database now', () => {
  it('a payment the household cancelled cannot be released or declined back to life', async () => {
    const k = makeKit(); oldPayee(k); earlier(k, 10); __forceOperatorTier(true)
    const a = pay(k, 'm5', 40_000); await stepAction(k.ctx, a.id)
    const fc = installFakeConsole(); const h = hash('payment.release', a.id, k.userId); fc.sign('op_alice', h); fc.sign('op_bob', h)
    cancelAction(k.ctx, k.userId, a.id)
    expect(() => releasePayment(k.ctx, a.id, { actionHash: h, proposer: 'op_alice', approver: 'op_bob' })).toThrowError(/not waiting/)
    expect(() => declinePayment(k.ctx, a.id, 'op_alice')).toThrowError(/not waiting/)
    await stepAction(k.ctx, a.id); expect(getAction(k.db, a.id)!.state).toBe('cancelled')
  })
  it('the re-read is inside the write transaction (a cancel that lands between the read and the write wins)', () => {
    const text = readFileSync(`${import.meta.dirname}/hold.ts`, 'utf8')
    for (const fn of ['releasePayment', 'declinePayment']) {
      const body = text.slice(text.indexOf(`export function ${fn}`))
      expect(body.slice(0, body.indexOf('\n}\n')), fn).toMatch(/db\.tx\(\(\) => \{\s*const a = waitingAction/)
    }
  })
  it('holding itself re-checks the state under the lock', () => {
    const k = makeKit(); oldPayee(k)
    const a = pay(k, 'm5b', 40_000)
    cancelAction(k.ctx, k.userId, a.id)
    expect(holdForOperator(k.ctx, a, decision).state).toBe('cancelled')
  })
})

describe('the debit hold: outward movement only', () => {
  it('refuses a payment with the one sentence, lets a credit land, and ends only by two operators who both signed', async () => {
    const k = makeKit(); oldPayee(k)
    const h = placeDebitHold(k.db, { userId: k.userId, source: 'rule', by: 'rule', reasonCode: 'mule-pattern', now: k.clock.now() })
    expect(placeDebitHold(k.db, { userId: k.userId, source: 'operator', by: 'op_x', reasonCode: 'other', now: k.clock.now() }).id).toBe(h.id)
    const a = pay(k, 'dh1'); await stepAction(k.ctx, a.id)
    expect(getAction(k.db, a.id)).toMatchObject({ state: 'blocked', error: DEBIT_HOLD_WORDS })
    const bank = available(k.db, k.userId, 'bank')
    post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'salary', ref: 'sal-dh1', memo: 'Salary', lines: [{ account: 'bank', amount: 100_000n }, { account: 'inc:salary', amount: -100_000n }] })
    expect(available(k.db, k.userId, 'bank')).toBe(bank + 100_000n)
    const fc = installFakeConsole(); const hh = hash('debit-hold.release', h.id, k.userId)
    fc.sign('op_alice', hh)
    expect(() => releaseDebitHold(k.db, k.userId, { actionHash: hh, proposer: 'op_alice', approver: 'op_bob' }, k.clock.now())).toThrowError(/not proven/)
    fc.sign('op_bob', hh)
    releaseDebitHold(k.db, k.userId, { actionHash: hh, proposer: 'op_alice', approver: 'op_bob' }, k.clock.now())
    const b = pay(k, 'dh2'); await stepAction(k.ctx, b.id); await settle(k)
    expect(getAction(k.db, b.id)!.state).toBe('done')
  })
  it('never stops a protective sale or a set-aside into the household\'s own goal', () => {
    const k = makeKit()
    placeDebitHold(k.db, { userId: k.userId, source: 'partner', by: 'partner', reasonCode: 'partner-hold', partnerRef: 'p-1', now: k.clock.now() })
    const row = (o: object) => ({ user_id: k.userId, id: 'x', result: {}, approval_id: null, created_at: T0, ...o }) as never
    expect(riskChecks(k.db, row({ kind: 'payment', origin: 'owner', params: { payeeHandle: 'goal1@paperbank', payeeName: 'Holiday', amount: '100', purpose: 'goal' } }), T0)).toEqual([])
    expect(riskChecks(k.db, row({ kind: 'order', origin: 'program', params: { side: 'sell', protective: true } }), T0)).toEqual([])
  })
  it('cannot be edited, un-released or deleted', () => {
    const k = makeKit()
    const h = placeDebitHold(k.db, { userId: k.userId, source: 'rule', by: 'rule', reasonCode: 'x1', now: k.clock.now() })
    expect(() => k.db.run('UPDATE debit_holds SET reason_code = ? WHERE id = ?', 'edited', h.id)).toThrowError(/never changes/)
    expect(() => k.db.run('DELETE FROM debit_holds WHERE id = ?', h.id)).toThrowError(/kept/)
    expect(() => k.db.run('UPDATE debit_holds SET released_at = ? WHERE id = ?', 1, h.id)).toThrowError()
  })
})
