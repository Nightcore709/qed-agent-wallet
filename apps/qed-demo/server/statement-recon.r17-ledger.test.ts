/**
 * R17 LEDGER lane, ADR-2 decision 9 and amendments A6 and A12: reconciliation against an outside statement. End to end in
 * paper (payments through the action engine, the paper rail's own statement); then planted faults, each giving its break:
 * missing, extra, duplicate, off by one minor unit, late, wrong reference, one net line for many movements, a netted fee, a
 * note covering several fills, a payment that succeeded after its return. An in-doubt movement is settled by a statement
 * (settling, not correcting); one the statement covers and does not show goes to an operator. Nothing here changes a
 * household's books, and an old break stops only new outgoing movements.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { balance, post, verifyLedger } from './ledger.ts'
import { currentState, eventsOf, movementByKey, stepByKey } from './movements.ts'
import { reconcileUser } from './recon.ts'
import { oldBreakStops, type OutboxSettler, paperRailStatement, paperVenueStatement, reconcileStatement, type Statement, type StatementLine } from './statement-recon.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { PaymentParams } from './types.ts'

const pay = (k: Kit, eid: string, handle: string, amount = '100000') => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: eid, params: { payeeHandle: handle, payeeName: 'Payee', amount, purpose: 'spend' } as PaymentParams })
const day = (k: Kit, plus = 0): string => new Date(k.clock.now() + plus * 86_400_000).toISOString().slice(0, 10)
const kinds = (r: { breaks: { kind: string }[] }) => r.breaks.map((b) => b.kind).sort()
const withLines = (s: Statement, lines: StatementLine[]): Statement => ({ ...s, providerStatementId: `${s.providerStatementId}:${lines.length}:${Math.random()}`, lines })

async function paperDay() {
  const k = makeKit()
  pay(k, 'r-a', 'citypower@upi', '120000')
  pay(k, 'r-b', 'fibre@upi', '45000')
  pay(k, 'r-c', 'decline@paper')
  pay(k, 'r-d', 'reverse@paper', '30000')
  await settle(k)
  k.clock.advance(70_000)
  await k.venues.rail.tick()
  reconcileUser(k.ctx, k.userId)
  return k
}

describe('end to end in paper: the paper rail\'s own statement against the register', () => {
  it('a clean day matches every line and finds no break; the declined payment never left, so the statement has no line for it', async () => {
    const k = await paperDay()
    const s = paperRailStatement(k.db, 'INR', day(k, -1), day(k, 1))
    expect(s.lines.map((l) => `${l.qedReference} ${l.direction}`).sort()).toEqual(['r-a out', 'r-b out', 'r-d in', 'r-d out'])
    const r = reconcileStatement(k.db, 'paper-rail', s, { now: k.clock.now(), source: 'paper-desk' })
    expect(r.breaks).toEqual([])
    expect(r.matched).toBe(4)
    // received twice: stored once, nothing found twice
    const again = reconcileStatement(k.db, 'paper-rail', s, { now: k.clock.now(), source: 'paper-desk' })
    expect(again.statementId).toBe(r.statementId)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM outside_statements')!.n).toBe(1)
  })
})

describe('end to end in paper: the crypto desk\'s own statement of its fills', () => {
  it('a buy and a sale of everything through the action engine: each fill\'s money on the desk\'s statement matches the register, no break', async () => {
    const k = makeKit()
    k.btc(6_600_000)
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'v-buy', params: { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: '2000000', purpose: 'manual' } })
    await settle(k)
    k.clock.advance(120_000); k.btc(6_700_000)
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'v-sell', params: { instrumentId: 'coindcx:BTCINR', side: 'sell', type: 'market', sellAll: true, purpose: 'manual' } })
    await settle(k)
    const s = paperVenueStatement(k.db, 'paper-crypto', 'INR', day(k, -1), day(k, 1))
    expect(s.lines.some((l) => l.direction === 'out') && s.lines.some((l) => l.direction === 'in')).toBe(true)
    const r = reconcileStatement(k.db, 'paper-crypto', s, { now: k.clock.now(), source: 'paper-desk' })
    expect(r.breaks).toEqual([])
    expect(r.matched).toBe(s.lines.length)
  })
})

describe('planted faults: each gives its own break, and nothing in the books moves', () => {
  it('missing, extra, duplicate, off by one minor unit, late, wrong reference', async () => {
    const k = await paperDay()
    const clean = paperRailStatement(k.db, 'INR', day(k, -1), day(k, 1))
    const [a, b] = [clean.lines.find((l) => l.qedReference === 'r-a')!, clean.lines.find((l) => l.qedReference === 'r-b')!]
    const rest = clean.lines.filter((l) => l !== a && l !== b)
    const bankBefore = balance(k.db, k.userId, 'bank'), entriesBefore = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM entries')!.n
    const run = (lines: StatementLine[]) => reconcileStatement(k.db, 'paper-rail', withLines(clean, lines), { now: k.clock.now(), source: 'simulator' })
    expect(kinds(run([b, ...rest]))).toEqual(['missing'])
    expect(kinds(run([a, b, ...rest, { ...a, reference: 'NOT-OURS', qedReference: null, amount: { ...a.amount, minor: 777n } }]))).toEqual(['extra'])
    expect(kinds(run([a, a, b, ...rest]))).toEqual(['duplicate'])
    const off = run([{ ...a, amount: { ...a.amount, minor: a.amount.minor + 1n } }, b, ...rest])
    expect(kinds(off)).toEqual(['amount'])
    expect(off.breaks[0]!.amount).toBe(1n)
    expect(kinds(run([{ ...a, postedOn: day(k, 5) }, b, ...rest]))).toEqual(['late'])
    expect(kinds(run([{ ...a, reference: 'PAPER-ELSEWHERE', qedReference: 'someone-else' }, b, ...rest]))).toEqual(['wrong-reference'])
    // nothing corrects a break: no entry, no balance, no register step moved
    expect(balance(k.db, k.userId, 'bank')).toBe(bankBefore)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM entries')!.n).toBe(entriesBefore)
    expect(verifyLedger(k.db, k.userId)).toEqual([])
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM recon_breaks`)!.n).toBeGreaterThanOrEqual(6)
    expect(k.db.all<{ rule: string }>('SELECT DISTINCT rule FROM recon_breaks').every((r) => r.rule.length > 40)).toBe(true)
  })
  it('one net line for many movements, a fee the partner netted, a note covering several fills', () => {
    const k = makeKit()
    const t = k.clock.now(), d = day(k)
    const inr = (minor: bigint) => ({ instrument: 'iso4217:INR', exponent: 2, minor })
    const payment = (eid: string, x: bigint, batch: string | null) => {
      post(k.db, { userId: k.userId, ts: t, kind: 'payment-sent', ref: `pay:${eid}:out`, memo: 'out', lines: [{ account: 'clear:pay', amount: x }, { account: 'bank', amount: -x }], movement: { at: 'opened', source: 'action', key: eid, kind: 'payment', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank', 'clear:pay': 'transit:paper-rail' } } })
      stepByKey(k.db, k.userId, 'action', eid, { state: 'filled', at: t, outsideRef: `REF-${eid}`, detail: batch ? { batch } : {} })
    }
    payment('n1', 1_000n, 'NEFT-B7'); payment('n2', 2_500n, 'NEFT-B7'); payment('n3', 400n, null)
    const fill = (id: string, cash: bigint) => post(k.db, { userId: k.userId, ts: t, kind: 'buy', ref: `fill:${id}`, memo: 'buy', lines: [{ account: 'trade:INR', amount: cash }, { account: 'bank', amount: -cash }], movement: { at: 'booked', source: 'action', kind: 'fill', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank' }, outsideRef: id, economicId: 'man_order9' } })
    fill('pvf_1', 300n); fill('pvf_2', 200n)
    const line = (over: Partial<StatementLine>): StatementLine => ({ reference: 'X', qedReference: null, batchId: null, postedOn: d, valueDate: d, direction: 'out', amount: inr(0n), fee: null, description: '', ...over })
    const s: Statement = { providerStatementId: 'sim-1', account: 'paper-rail:INR', from: d, to: d, opening: inr(0n), closing: inr(0n), lines: [
      line({ reference: 'BATCH-7', batchId: 'NEFT-B7', amount: inr(3_500n) }),
      line({ reference: 'REF-n3', amount: inr(390n), fee: inr(10n) }),
      line({ reference: 'NOTE-9', qedReference: 'man_order9', amount: inr(500n) }),
    ] }
    const r = reconcileStatement(k.db, 'paper-rail', s, { now: t, source: 'simulator' })
    expect(r.breaks).toEqual([])
    expect(k.db.all<{ how: string }>('SELECT how FROM recon_matches ORDER BY line_no, movement_id').map((m) => m.how)).toEqual(['batch', 'batch', 'netted-fee', 'note', 'note'])
    // the same lines with the fee not stated, or a batch that does not add up: breaks, not matches
    const bad = reconcileStatement(k.db, 'paper-rail', { ...s, providerStatementId: 'sim-2', lines: [line({ reference: 'BATCH-7', batchId: 'NEFT-B7', amount: inr(3_499n) }), line({ reference: 'REF-n3', amount: inr(390n) }), line({ reference: 'NOTE-9', qedReference: 'man_order9', amount: inr(499n) })] }, { now: t, source: 'simulator' })
    expect(kinds(bad)).toEqual(['amount', 'batch-mismatch', 'missing', 'missing', 'missing', 'missing', 'note-mismatch'])
  })
  it('A6: a payment the books returned that the statement shows as made is named, never hidden', async () => {
    const k = makeKit()
    pay(k, 'r-late', 'timeout@paper')
    await settle(k)
    k.clock.advance(130_000)
    await settle(k) // the rail gave up: the money came back (a typed compensation)
    const t = k.clock.now(), d = day(k)
    const m = movementByKey(k.db, k.userId, 'action', 'r-late')!
    expect(currentState(k.db, m.id)).toBe('compensated')
    // the rail's statement later says it went after all (under the payment's own reference, carried as QED's)
    const s: Statement = { providerStatementId: 'late-1', account: 'paper-rail:INR', from: d, to: d, opening: { instrument: 'iso4217:INR', exponent: 2, minor: 0n }, closing: { instrument: 'iso4217:INR', exponent: 2, minor: 0n },
      lines: [{ reference: 'PAPER-LATE', qedReference: 'r-late', batchId: null, postedOn: d, valueDate: d, direction: 'out', amount: { instrument: 'iso4217:INR', exponent: 2, minor: 100_000n }, fee: null, description: 'Payment' }] }
    const r = reconcileStatement(k.db, 'paper-rail', s, { now: t, source: 'simulator' })
    expect(kinds(r)).toEqual(['succeeded-after-return'])
    expect(r.breaks[0]!.movementId).toBe(m.id)
  })
})

describe('in doubt: a statement settles it (A12) or sends it to an operator (ADR-3 A2)', () => {
  it('its own line (the household\'s account, its direction, amount and instrument) settles it to filled, without a person, and writes no compensation; the outbox is asked to settle too', async () => {
    const k = makeKit()
    pay(k, 'r-doubt', 'timeout@paper')
    await settle(k)
    const m = movementByKey(k.db, k.userId, 'action', 'r-doubt')!
    expect(currentState(k.db, m.id)).toBe('in-doubt')
    const asked: string[] = []
    const outbox: OutboxSettler = { settle: (_db, provider, lines) => { asked.push(`settle ${provider} ${lines.length}`); return [] }, escalate: (_db, provider) => { asked.push(`escalate ${provider}`); return [] } }
    const d = day(k)
    const s: Statement = { providerStatementId: 'doubt-1', account: 'paper-rail:INR', from: d, to: d, opening: { instrument: 'iso4217:INR', exponent: 2, minor: 0n }, closing: { instrument: 'iso4217:INR', exponent: 2, minor: 0n },
      lines: [{ reference: 'PAPER-FOUND', qedReference: 'r-doubt', batchId: null, postedOn: d, valueDate: d, direction: 'out', amount: { instrument: 'iso4217:INR', exponent: 2, minor: 100_000n }, fee: null, description: 'Payment' }] }
    const r = reconcileStatement(k.db, 'paper-rail', s, { now: k.clock.now(), source: 'simulator', outbox, household: k.userId }) // the household's own account (round 2: no other line settles it)
    expect(r.settledInDoubt).toEqual([m.id])
    expect(currentState(k.db, m.id)).toBe('filled')
    expect(eventsOf(k.db, m.id).at(-1)!.outside_ref).toBe('PAPER-FOUND')
    expect(k.db.get('SELECT 1 FROM movements WHERE compensates = ?', m.id)).toBeUndefined()
    expect(asked).toEqual(['settle paper-rail 1', 'escalate paper-rail'])
  })
  it('a statement that covers it and has no line for it: an operator case, and nothing is sent again', async () => {
    const k = makeKit()
    pay(k, 'r-gone', 'timeout@paper')
    await settle(k)
    const d = day(k)
    const r = reconcileStatement(k.db, 'paper-rail', { providerStatementId: 'doubt-2', account: 'paper-rail:INR', from: d, to: d, opening: { instrument: 'iso4217:INR', exponent: 2, minor: 0n }, closing: { instrument: 'iso4217:INR', exponent: 2, minor: 0n }, lines: [] }, { now: k.clock.now(), source: 'simulator' })
    expect(kinds(r)).toEqual(['in-doubt-unsettled'])
    expect(k.db.get<{ state: string }>(`SELECT e.state FROM recon_break_events e JOIN recon_breaks b ON b.id = e.break_id WHERE b.kind = 'in-doubt-unsettled'`)!.state).toBe('operator-case')
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM pv_payments WHERE client_ref = 'r-gone'`)!.n).toBe(1)
  })
})

describe('what reconciliation may never do', () => {
  it('it cannot post to a household\'s books: the module imports no posting function', () => {
    const text = readFileSync(join(import.meta.dirname, 'statement-recon.ts'), 'utf8')
    expect(text).not.toMatch(/from '\.\/ledger\.ts'/)
    expect(text).not.toMatch(/(?<![\w.])post\(/)
    expect(text).not.toMatch(/compensate\(/)
  })
  it('an old break stops only new outgoing movements on its rail: never a sale, a refund or money arriving', () => {
    const k = makeKit()
    const t = k.clock.now()
    k.db.run(`INSERT INTO recon_breaks (id, fingerprint, counterparty, kind, found_at, detail, rule) VALUES ('brk_old', 'fp', 'paper-rail', 'missing', ?, 'd', 'r')`, t - 3 * 86_400_000)
    k.db.run(`INSERT INTO recon_break_events (id, break_id, at, state, by, why) VALUES ('bke_old', 'brk_old', ?, 'open', 'reconciliation', 'd')`, t - 3 * 86_400_000)   // with its id, as server/breaks.ts writes one (SQLite took a NULL key)
    const day1 = 86_400_000
    expect(oldBreakStops(k.db, 'paper-rail', 'payment', null, t, day1)).toMatch(/wait until it is resolved/)
    expect(oldBreakStops(k.db, 'paper-crypto', 'payment', null, t, day1)).toBeNull() // another rail
    for (const kind of ['money-in', 'salary', 'payment-returned', 'payment-reversed', 'dispute-refund', 'sale-settlement'] as const) expect(oldBreakStops(k.db, 'paper-rail', kind, null, t, day1), kind).toBeNull()
    expect(oldBreakStops(k.db, 'paper-rail', 'fill', 'sell', t, day1)).toBeNull() // a sale, a protective one included
    expect(oldBreakStops(k.db, 'paper-rail', 'payment', null, t, 7 * day1)).toBeNull() // not old enough
  })
})
