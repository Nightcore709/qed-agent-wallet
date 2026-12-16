/**
 * R17 LEDGER lane, ADR-2 decision 6 and amendments A1 and A12: typed compensations, one per flow, never "post the opposite";
 * the register's state agrees with the working stores (the action and the paper rail's payment) through a payment's whole life.
 * The payment flows run end to end through the action engine against the paper rail's own test payees; the other built types
 * at their posting sites; the types not built, a type of another flow, and a group compensated alone are refused.
 */
import { describe, expect, it } from 'vitest'
import { COMPENSATIONS } from './compensations.ts'
import { getAction } from './execute.ts'
import { DEFAULT_OPENING } from './household.ts'
import { balance, post, verifyLedger } from './ledger.ts'
import { currentState, eventsOf, joinGroup, movementByKey, openMovement, verifyRegister } from './movements.ts'
import { reconcileUser } from './recon.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { PaymentParams } from './types.ts'

const BANK = BigInt(DEFAULT_OPENING.bank)
const pay = (k: Kit, eid: string, handle: string, amount = '100000') => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: eid, params: { payeeHandle: handle, payeeName: 'Test payee', amount, purpose: 'spend' } as PaymentParams })
const states = (k: Kit, eid: string) => eventsOf(k.db, movementByKey(k.db, k.userId, 'action', eid)!.id).map((e) => e.state)
const compensation = (k: Kit, type: string) => k.db.get<{ id: string; compensates: string | null; kind: string; flow: string; source: string }>('SELECT id, compensates, kind, flow, source FROM movements WHERE comp_type = ?', type)
const railRow = (k: Kit, eid: string) => k.db.get<{ state: string; reference: string | null }>('SELECT state, reference FROM pv_payments WHERE client_ref = ?', eid)!
const sound = (k: Kit) => { expect(verifyLedger(k.db, k.userId)).toEqual([]); expect(verifyRegister(k.db)).toEqual([]) }

describe('a payment\'s life in the register agrees with the action and the rail (A1)', () => {
  it('settled: opened when its money is set aside, filled with the rail\'s own reference at submit, booked when it settles', async () => {
    const k = makeKit()
    const a = pay(k, 'c-ok', 'citypower@upi')
    await settle(k)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    expect(states(k, 'c-ok')).toEqual(['opened', 'filled', 'booked'])
    const filled = eventsOf(k.db, movementByKey(k.db, k.userId, 'action', 'c-ok')!.id)[1]!
    expect(filled.outside_ref).toBe(railRow(k, 'c-ok').reference) // the register holds the rail's reference; for a movement's state the register wins
    expect(railRow(k, 'c-ok').state).toBe('settled')
    sound(k)
  })
})

describe('the built compensations, each its own flow\'s rule', () => {
  it('payment-returned: a payment the rail declined comes back whole; the payment is compensated in full, by a row linked to it', async () => {
    const k = makeKit()
    const a = pay(k, 'c-dec', 'decline@paper')
    await settle(k)
    expect(getAction(k.db, a.id)!.state).toBe('failed')
    expect(balance(k.db, k.userId, 'bank')).toBe(BANK)
    expect(states(k, 'c-dec')).toEqual(['opened', 'compensated']) // never filled: the rail declined at once and gave no reference
    const c = compensation(k, 'payment-returned')!
    expect(c).toMatchObject({ compensates: movementByKey(k.db, k.userId, 'action', 'c-dec')!.id, kind: 'payment-returned', flow: 'payment' })
    sound(k)
  })
  it('payment-returned from in doubt: no answer, so in doubt (never sent again); the rail\'s later "failed" brings the money back', async () => {
    const k = makeKit()
    const a = pay(k, 'c-to', 'timeout@paper')
    await settle(k)
    expect(states(k, 'c-to')).toEqual(['opened', 'in-doubt'])
    k.clock.advance(130_000)
    await settle(k)
    expect(getAction(k.db, a.id)!.state).toBe('failed')
    expect(states(k, 'c-to')).toEqual(['opened', 'in-doubt', 'compensated'])
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM pv_payments WHERE client_ref = 'c-to'`)!.n).toBe(1) // sent once
    sound(k)
  })
  it('payment-reversed: the rail takes back a settled payment; reconciliation books it as a typed compensation, not the opposite of the settlement', async () => {
    const k = makeKit()
    pay(k, 'c-rev', 'reverse@paper')
    await settle(k)
    expect(states(k, 'c-rev')).toEqual(['opened', 'filled', 'booked'])
    k.clock.advance(70_000)
    await k.venues.rail.tick()
    reconcileUser(k.ctx, k.userId)
    expect(railRow(k, 'c-rev').state).toBe('reversed')
    expect(states(k, 'c-rev')).toEqual(['opened', 'filled', 'booked', 'compensated'])
    expect(compensation(k, 'payment-reversed')).toMatchObject({ source: 'engine:recon', flow: 'payment' })
    expect(balance(k.db, k.userId, 'bank')).toBe(BANK)
    sound(k)
  })
  it('dispute-refund: the payee refunds the amount, not the charge; the payment stays booked and is compensated in part, so a later compensation still has room', () => {
    const k = makeKit()
    const t = k.clock.now()
    post(k.db, { userId: k.userId, ts: t, kind: 'payment-sent', ref: 'pay:d1:out', memo: 'out', lines: [{ account: 'clear:pay', amount: 1_050n }, { account: 'bank', amount: -1_050n }], movement: { at: 'opened', source: 'action', key: 'd1', kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank', 'clear:pay': 'transit:paper-rail' } } })
    post(k.db, { userId: k.userId, ts: t, kind: 'payment-settled', ref: 'pay:d1:settle', memo: 'paid', lines: [{ account: 'exp:spend', amount: 1_000n }, { account: 'exp:fees', amount: 50n }, { account: 'clear:pay', amount: -1_050n }], movement: { at: 'booked', source: 'action', key: 'd1', kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { 'clear:pay': 'transit:paper-rail' } } })
    post(k.db, { userId: k.userId, ts: t, kind: 'dispute-refund', ref: 'dispute:dsp1:refund', memo: 'refund', lines: [{ account: 'bank', amount: 1_000n }, { account: 'exp:spend', amount: -1_000n }], movement: { compensate: { of: ['action', 'd1'], ofEntry: 'pay:d1:out', type: 'dispute-refund', source: 'engine:dispute', key: 'dsp1', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank' } } } })
    const last = eventsOf(k.db, movementByKey(k.db, k.userId, 'action', 'd1')!.id).at(-1)!
    expect(last.state).toBe('compensated')
    expect(JSON.parse(last.detail_json)).toMatchObject({ full: false })
    sound(k)
  })
  it('fund-purchase-returned: the fund house allots nothing; the purchase money comes back, linked to the purchase', () => {
    const k = makeKit()
    const t = k.clock.now()
    post(k.db, { userId: k.userId, ts: t, kind: 'fund-purchase-paid', ref: 'mf:f1:pay', memo: 'to buy', lines: [{ account: 'clear:mf', amount: 5_000n }, { account: 'bank', amount: -5_000n }], movement: { at: 'opened', source: 'action', key: 'f1', kind: 'fund-purchase', counterparty: 'paper-mf', rail: 'registrar', legs: { bank: 'paper-bank', 'clear:mf': 'transit:mf' } } })
    post(k.db, { userId: k.userId, ts: t, kind: 'fund-purchase-returned', ref: 'mf:f1:refund', memo: 'back', lines: [{ account: 'bank', amount: 5_000n }, { account: 'clear:mf', amount: -5_000n }], movement: { compensate: { of: ['action', 'f1'], ofEntry: 'mf:f1:pay', type: 'fund-purchase-returned', source: 'action', counterparty: 'paper-mf', rail: 'registrar', legs: { bank: 'paper-bank', 'clear:mf': 'transit:mf' } } } })
    expect(currentState(k.db, movementByKey(k.db, k.userId, 'action', 'f1')!.id)).toBe('compensated')
    expect(balance(k.db, k.userId, 'bank')).toBe(BANK)
    sound(k)
  })
  it('chain-reorg: each household reverses its own booking, even of one side of a transfer between households (A2)', () => {
    const k = makeKit()
    k.db.run(`INSERT INTO assets (id, kind, name, scale) VALUES ('eip155:31337/erc20:0x00000000000000000000000000000000000000aa', 'test_token', 'tINR (test)', 2) ON CONFLICT DO NOTHING`)
    const m = openMovement(k.db, k.userId, { source: 'chain', key: 'chain:tx1:0@b1', kind: 'chain', counterparty: 'chain:eip155:31337', rail: 'chain:eip155:31337', legs: [] }, { state: 'booked', at: k.clock.now() })
    joinGroup(k.db, 'chain:eip155:31337:tx1:0', m.id, k.clock.now())
    openMovement(k.db, k.userId, { source: 'chain', key: 'reversal:chain:tx1:0@b1', kind: 'chain-reorg', counterparty: 'chain:eip155:31337', rail: 'chain:eip155:31337', legs: [], compensates: m.id, compType: 'chain-reorg' }, { state: 'booked', at: k.clock.now() })
    expect(verifyRegister(k.db)).toEqual([])
  })
})

describe('what is refused: never the opposite, never a type of another flow, never a type not built, never one side of a group alone', () => {
  const k = makeKit()
  const t = k.clock.now()
  post(k.db, { userId: k.userId, ts: t, kind: 'payment-sent', ref: 'pay:r1:out', memo: 'out', lines: [{ account: 'clear:pay', amount: 700n }, { account: 'bank', amount: -700n }], movement: { at: 'opened', source: 'action', key: 'r1', kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank', 'clear:pay': 'transit:paper-rail' } } })
  const back = (type: string, ref: string, of: readonly ['action', string] = ['action', 'r1']) => () => post(k.db, { userId: k.userId, ts: t, kind: 'payment-returned', ref, memo: 'back', lines: [{ account: 'bank', amount: 700n }, { account: 'clear:pay', amount: -700n }], movement: { compensate: { of, ofEntry: `pay:${of[1]}:out`, type, source: 'action', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank', 'clear:pay': 'transit:paper-rail' } } } })
  it('"the opposite" is not a type', () => { expect(back('opposite', 'x1')).toThrow(/never the opposite/) })
  it('a type of another flow', () => { expect(back('fund-purchase-returned', 'x2')).toThrow(/compensates fund-purchase/) })
  it('every type not built yet, each with the rule its flow must write', () => {
    for (const [type, c] of Object.entries(COMPENSATIONS).filter(([, c]) => !c.built)) {
      expect(c.rule.length, type).toBeGreaterThan(30)
      expect(back(type, `x-${type}`), type).toThrow(/has no rule in its flow yet/)
    }
  })
  it('one side of a group, by a type that acts on the whole group', () => {
    joinGroup(k.db, 'netting:g1', movementByKey(k.db, k.userId, 'action', 'r1')!.id, t)
    expect(back('payment-returned', 'x3')).toThrow(/whole group or not at all/)
  })
  it('each refusal booked nothing: the household entry rolls back with the register\'s step', () => {
    expect(k.db.all<{ ref: string }>('SELECT ref FROM entries').filter((e) => e.ref.startsWith('x'))).toEqual([])
    expect(balance(k.db, k.userId, 'clear:pay')).toBe(700n)
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })
})

describe('a compensation of a movement the register holds is not refused for its amount (in paper; the money mode closes what needs a partner)', () => {
  it('a refund that arrives after a reversal in full is booked, its step is named beyond full, and a break is raised at once', () => {
    const k = makeKit()
    const t = k.clock.now()
    const mv = (ref: string, lines: { account: string; amount: bigint }[], movement: unknown) => post(k.db, { userId: k.userId, ts: t, kind: 'payment', ref, memo: ref, lines, movement: movement as never })
    mv('pay:b1:out', [{ account: 'clear:pay', amount: 800n }, { account: 'bank', amount: -800n }], { at: 'opened', source: 'action', key: 'b1', kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank', 'clear:pay': 'transit:paper-rail' } })
    mv('pay:b1:settle', [{ account: 'exp:spend', amount: 800n }, { account: 'clear:pay', amount: -800n }], { at: 'booked', source: 'action', key: 'b1', kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { 'clear:pay': 'transit:paper-rail' } })
    mv('pay:b1:reversal', [{ account: 'bank', amount: 800n }, { account: 'exp:spend', amount: -800n }], { compensate: { of: ['action', 'b1'], ofEntry: 'pay:b1:out', type: 'payment-reversed', source: 'engine:recon', key: 'b1', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank' } } })
    mv('dispute:x:refund', [{ account: 'bank', amount: 800n }, { account: 'exp:spend', amount: -800n }], { compensate: { of: ['action', 'b1'], ofEntry: 'pay:b1:out', type: 'dispute-refund', source: 'engine:dispute', key: 'x', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank' } } })
    const last = eventsOf(k.db, movementByKey(k.db, k.userId, 'action', 'b1')!.id).at(-1)!
    expect(JSON.parse(last.detail_json)).toMatchObject({ full: true, beyondFull: true })
    expect(balance(k.db, k.userId, 'bank')).toBe(BANK + 800n)
    expect(k.db.all<{ kind: string; counterparty: string }>(`SELECT kind, counterparty FROM recon_breaks`)).toEqual([{ kind: 'compensated-beyond-full', counterparty: 'paper-rail' }])
    sound(k)
  })
})
