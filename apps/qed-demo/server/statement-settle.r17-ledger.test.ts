/**
 * R17 LEDGER lane, round 2 of the stage 1 review (ADR-2 decision 9, A12; ADR-3 A2):
 * - a statement settles an in-doubt movement only with a line that is that movement's own: the same household's account,
 *   the same direction, amount and instrument. A return line under its reference settles it as returned, never as paid.
 * - the day a movement is expected on is its settlement day in the counterparty's own calendar, not the day it was sent.
 * - the engine reconciles each household's paper rail and crypto desk statements once a day, a bounded few at a time.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ensureAccount, post } from './ledger.ts'
import { currentState, eventsOf, movementByKey, stepByKey } from './movements.ts'
import { dailyStatements, paperRailStatement, reconcileStatement, type Statement, type StatementLine } from './statement-recon.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { PaymentParams } from './types.ts'
import type { Amount } from '../shared/instrument.ts'

const pay = (k: Kit, eid: string, handle: string, amount = '100000') => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: eid, params: { payeeHandle: handle, payeeName: 'Payee', amount, purpose: 'spend' } as PaymentParams })
const inr = (minor: bigint) => ({ instrument: 'iso4217:INR', exponent: 2, minor })
const istDay = (ms: number): string => new Date(ms + 19_800_000).toISOString().slice(0, 10)
const kinds = (r: { breaks: { kind: string }[] }) => r.breaks.map((b) => b.kind).sort()
const read = (f: string): string => readFileSync(join(import.meta.dirname, f), 'utf8')
const statement = (id: string, d: string, lines: StatementLine[], instrument = 'iso4217:INR'): Statement =>
  ({ providerStatementId: id, account: 'paper-rail:INR', from: d, to: d, opening: { instrument, exponent: 2, minor: 0n }, closing: { instrument, exponent: 2, minor: 0n }, lines })
const line = (d: string, over: Partial<StatementLine>): StatementLine => ({ reference: 'PAPER-X', qedReference: null, batchId: null, postedOn: d, valueDate: d, direction: 'out', amount: inr(100_000n), fee: null, description: 'Payment', ...over })

/** A payment the rail does not answer (timeout@paper): in doubt in the register. */
async function inDoubt(k: Kit, eid: string) {
  pay(k, eid, 'timeout@paper')
  await settle(k)
  const m = movementByKey(k.db, k.userId, 'action', eid)!
  expect(currentState(k.db, m.id)).toBe('in-doubt')
  return m
}

describe('an in-doubt payout is settled only by its own line (review item 1)', () => {
  it('a return line under its reference, of its amount, money coming back: settled as returned, never as paid', async () => {
    const k = makeKit()
    const m = await inDoubt(k, 'sd-ret')
    const d = istDay(k.clock.now())
    const r = reconcileStatement(k.db, 'paper-rail', statement('ret-1', d, [line(d, { reference: 'PAPER-RET', qedReference: 'sd-ret', direction: 'in', kind: 'return', description: 'Payment returned' })]), { now: k.clock.now(), source: 'simulator', household: k.userId })
    expect(r.settledInDoubt).toEqual([])
    expect(r.returnedInDoubt).toEqual([m.id])
    expect(currentState(k.db, m.id)).toBe('in-doubt') // its own flow books the return (payment-returned); a statement books nothing
    expect(eventsOf(k.db, m.id).some((e) => e.state === 'filled')).toBe(false)
    expect(kinds(r)).toEqual(['in-doubt-returned'])
    expect(k.db.all<{ how: string }>('SELECT how FROM recon_matches WHERE movement_id = ?', m.id)).toEqual([{ how: 'returned' }])
  })
  it('a line that names it but is not its own settles nothing: money the other way, another amount, another instrument, another household\'s account, an account of no one household', async () => {
    const k = makeKit()
    const m = await inDoubt(k, 'sd-x')
    const d = istDay(k.clock.now()), now = k.clock.now()
    const run = (id: string, lines: StatementLine[], o: { household?: string | null; instrument?: string } = {}) =>
      reconcileStatement(k.db, 'paper-rail', statement(id, d, lines, o.instrument), { now, source: 'simulator', household: o.household === undefined ? k.userId : o.household })
    const named = (over: Partial<StatementLine>): StatementLine => line(d, { reference: 'PAPER-SDX', qedReference: 'sd-x', ...over })
    const mismatch = (r: ReturnType<typeof run>, why: RegExp): void => { expect(kinds(r)).toEqual(['in-doubt-mismatch']); expect(r.settledInDoubt).toEqual([]); expect(r.breaks[0]!.detail).toMatch(why) }
    mismatch(run('x-dir', [named({ direction: 'in' })]), /moves money the other way/) // a reversal the provider did not mark as a return
    mismatch(run('x-amt', [named({ amount: inr(99_999n) })]), /amount \(99999\) is not the movement's \(100000\)/)
    mismatch(run('x-ccy', [named({ amount: { instrument: 'iso4217:USD', exponent: 2, minor: 100_000n } })]), /another instrument/) // the statement is of the rupee: the line is in dollars
    mismatch(run('x-exp', [named({ amount: { instrument: 'iso4217:INR', exponent: 3, minor: 100_000n } })]), /exponent/)
    const fee = (over: Partial<Amount>): StatementLine => named({ amount: inr(99_000n), fee: { ...inr(1_000n), ...over } })
    mismatch(run('x-fee-ccy', [fee({ instrument: 'iso4217:USD' })]), /fee is in another instrument/)
    mismatch(run('x-fee-exp', [fee({ exponent: 3 })]), /fee is in another instrument or exponent/)
    mismatch(run('x-fee-neg', [named({ amount: inr(101_000n), fee: inr(-1_000n) })]), /negative/)
    mismatch(run('x-other', [named({})], { household: 'usr_someone_else' }), /another household's account/)
    mismatch(run('x-pooled', [named({})], { household: null }), /no one household/)
    expect(currentState(k.db, m.id)).toBe('in-doubt')
    // its own line: settled to filled, with the line's reference
    const ok = run('x-own', [named({})])
    expect(ok.settledInDoubt).toEqual([m.id])
    expect(currentState(k.db, m.id)).toBe('filled')
    expect(eventsOf(k.db, m.id).at(-1)!.outside_ref).toBe('PAPER-SDX')
  })
  it('the paper rail marks its reversals as returns', async () => {
    const k = makeKit()
    pay(k, 'sd-rev', 'reverse@paper', '30000')
    await settle(k)
    k.clock.advance(70_000)
    await k.venues.rail.tick()
    const s = paperRailStatement(k.db, 'INR', istDay(k.clock.now()), istDay(k.clock.now()), k.userId)
    expect(s.lines.map((l) => `${l.direction} ${l.kind ?? 'payment'}`).sort()).toEqual(['in return', 'out payment'])
  })
})

describe('a payment\'s statement amount is what went onto the rail (found wiring the daily run: a set-aside matched nothing)', () => {
  it('a set-aside to a goal through the rail, and one with a charge, are each matched by their own rail line', () => {
    const k = makeKit()
    const t = k.clock.now(), d = istDay(t)
    ensureAccount(k.db, k.userId, 'goal:g1', 'asset', 'INR', 'Goal')
    const setAside = (eid: string, amount: bigint, charge: bigint): void => {
      const legs = { bank: 'paper-bank', 'clear:pay': 'transit:paper-rail' }
      post(k.db, { userId: k.userId, ts: t, kind: 'payment-sent', ref: `pay:${eid}:out`, memo: 'out', lines: [{ account: 'clear:pay', amount: amount + charge }, { account: 'bank', amount: -(amount + charge) }], movement: { at: 'opened', source: 'action', key: eid, kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs } })
      stepByKey(k.db, k.userId, 'action', eid, { state: 'filled', at: t, outsideRef: `REF-${eid}` })
      post(k.db, { userId: k.userId, ts: t, kind: 'payment-settled', ref: `pay:${eid}:settle`, memo: 'set aside', lines: [{ account: 'goal:g1', amount }, ...(charge ? [{ account: 'exp:fees', amount: charge }] : []), { account: 'clear:pay', amount: -(amount + charge) }],
        movement: { at: 'booked', source: 'action', key: eid, kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { 'clear:pay': 'transit:paper-rail', 'goal:g1': 'paper-bank' } } })
    }
    setAside('g-a', 50_000n, 0n)
    setAside('g-b', 40_000n, 500n)
    const r = reconcileStatement(k.db, 'paper-rail', statement('goal-1', d, [line(d, { reference: 'REF-g-a', qedReference: 'g-a', amount: inr(50_000n) }), line(d, { reference: 'REF-g-b', qedReference: 'g-b', amount: inr(40_500n) })]), { now: t, source: 'simulator', household: k.userId })
    expect(r.breaks).toEqual([])
    expect(r.matched).toBe(2)
  })
})

describe('the day a movement is expected on is its settlement day in the counterparty\'s calendar (review: midnight)', () => {
  it('a payment sent at 23:59:58 India time that the rail settles after midnight is on the next day\'s statement, and missing from neither', async () => {
    const k = makeKit({ start: Date.parse('2026-11-25T18:29:58.500Z') }) // 23:59:58.5 IST, Wednesday 25 Nov
    pay(k, 'mid-1', 'citypower@upi')
    await settle(k)
    const m = movementByKey(k.db, k.userId, 'action', 'mid-1')!
    expect(currentState(k.db, m.id)).toBe('booked')
    const ev = eventsOf(k.db, m.id)
    expect([istDay(ev.find((e) => e.state === 'filled')!.at), istDay(ev.find((e) => e.state === 'booked')!.effective_at)]).toEqual(['2026-11-25', '2026-11-26'])
    const s25 = paperRailStatement(k.db, 'INR', '2026-11-25', '2026-11-25', k.userId), s26 = paperRailStatement(k.db, 'INR', '2026-11-26', '2026-11-26', k.userId)
    expect(s25.lines).toEqual([])
    expect(s26.lines.map((l) => `${l.qedReference} ${l.postedOn}`)).toEqual(['mid-1 2026-11-26'])
    const o = { now: k.clock.now(), source: 'paper-desk' as const, household: k.userId }
    expect(reconcileStatement(k.db, 'paper-rail', s25, o).breaks).toEqual([]) // not "missing" on the day it was sent
    const r26 = reconcileStatement(k.db, 'paper-rail', s26, o)
    expect(r26.breaks).toEqual([]) // not "extra" on the day it settled
    expect(r26.matched).toBe(1)
  })
})

describe('the engine reconciles once a day (review: "daily reconciliation … with breaks shown to operators")', () => {
  it('after the day closes, each household\'s paper rail and crypto desk statements of it are reconciled, a bounded few at a time, and once', async () => {
    const k = makeKit()
    k.btc(6_600_000)
    pay(k, 'dy-1', 'citypower@upi')
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'dy-buy', params: { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: '2000000', purpose: 'manual' } })
    await settle(k)
    const day = istDay(k.clock.now())
    expect(dailyStatements(k.db, k.clock.now()).reconciled).toEqual([]) // the day has not closed
    k.clock.advance(24 * 3600_000)
    expect(dailyStatements(k.db, k.clock.now(), { limit: 1 }).reconciled).toHaveLength(1)
    expect(dailyStatements(k.db, k.clock.now(), { limit: 1 }).reconciled).toHaveLength(1)
    expect(dailyStatements(k.db, k.clock.now(), { limit: 5 }).reconciled).toEqual([]) // once a day
    expect(k.db.all('SELECT counterparty, period_from, period_to FROM outside_statements ORDER BY counterparty')).toEqual([
      { counterparty: 'paper-crypto', period_from: day, period_to: day }, { counterparty: 'paper-rail', period_from: day, period_to: day }])
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM recon_matches')!.n).toBe(2)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM recon_breaks')!.n).toBe(0) // a clean day
  })
  it('the engine runs it on its pass: engine.ts calls the register\'s tick, which runs the daily statements', () => {
    expect(read('engine.ts')).toContain('registerTick(this.db, now)')
    expect(read('register-tick.ts')).toMatch(/dailyStatements\(db, now/)
  })
})
