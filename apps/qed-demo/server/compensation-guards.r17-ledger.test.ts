/**
 * R17 LEDGER lane, round 2 of the stage 1 review (ADR-2 decisions 1, 6 and 15; A6):
 * - a compensation whose original the register does not hold is booked only when the cut-over exists and the original's
 *   entry in that household predates it; otherwise a break is raised and nothing is credited (a forged or misrouted return).
 * - a compensation past the original's amount (a reversal and a refund of one payment) is booked and raises a break.
 * - a stated exemption is a named one, by type and at run time; the application's exempt sites state theirs. (Making the movement
 *   required in the type waits for the lead's one controlled codemod of the tests' and fixtures' calls.)
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { balance, ensureAccount, post } from './ledger.ts'
import { recordCutover } from './cutover.ts'
import { currentState, movementByKey } from './movements.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { PaymentParams } from './types.ts'

const pay = (k: Kit, eid: string, handle: string, amount = '100000') => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: eid, params: { payeeHandle: handle, payeeName: 'Payee', amount, purpose: 'spend' } as PaymentParams })
const breaks = (k: Kit, kind: string) => k.db.all<{ counterparty: string; detail: string; amount_text: string | null }>('SELECT counterparty, detail, amount_text FROM recon_breaks WHERE kind = ? ORDER BY found_at, id', kind)
/** The rail's return of a payment, as server/execute.ts books one, naming the original by its key and its first entry. */
const returned = (k: Kit, eid: string, x: bigint, userId = k.userId) => post(k.db, {
  userId, ts: k.clock.now(), kind: 'payment-returned', ref: `pay:${eid}:return`, memo: 'Returned', lines: [{ account: 'bank', amount: x }, { account: 'clear:pay', amount: -x }],
  movement: { compensate: { of: ['action', eid], ofEntry: `pay:${eid}:out`, type: 'payment-returned', source: 'action', counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank', 'clear:pay': 'transit:paper-rail' } } },
})
/** A payment's money set aside onto the rail with no register step: a fixture, as an entry made before the register existed. */
const oldPayment = (k: Kit, eid: string, x: bigint) => post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'payment-sent', ref: `pay:${eid}:out`, memo: 'Sent', lines: [{ account: 'clear:pay', amount: x }, { account: 'bank', amount: -x }], movement: { exempt: 'fixture' } })

describe('a compensation with no original in the register (review item 2)', () => {
  it('under a key no movement and no earlier entry has: refused, nothing credited, a break raised', () => {
    const k = makeKit()
    const bank = balance(k.db, k.userId, 'bank')
    expect(() => returned(k, 'never-was', 50_000n)).toThrow(/no movement.*never-was.*Nothing was credited/s)
    expect(balance(k.db, k.userId, 'bank')).toBe(bank)
    expect(k.db.get(`SELECT 1 FROM entries WHERE ref = 'pay:never-was:return'`)).toBeUndefined()
    expect(movementByKey(k.db, k.userId, 'action', 'pay:never-was:return')).toBeUndefined()
    const b = breaks(k, 'compensation-without-original')
    expect(b).toHaveLength(1) // kept although the posting was rolled back
    expect(b[0]).toMatchObject({ counterparty: 'paper-rail', amount_text: '50000' })
    expect(() => returned(k, 'never-was', 50_000n)).toThrow(/Nothing was credited/) // the engine tries again: the same break, once
    expect(breaks(k, 'compensation-without-original')).toHaveLength(1)
  })
  it('naming an entry made after the cut-over, or another household\'s: refused the same way', () => {
    const k = makeKit() // the household's opening is registered: the cut-over is recorded
    k.clock.advance(60_000)
    oldPayment(k, 'after-cut', 50_000n) // no register step, but after the cut-over
    expect(() => returned(k, 'after-cut', 50_000n)).toThrow(/Nothing was credited/)
    k.db.tx(() => k.db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_other', 'other', 'Other', 'x', ?)`, k.clock.now()))
    openHousehold(k.db, 'usr_other', DEFAULT_OPENING, {}, k.clock.now())
    ensureAccount(k.db, 'usr_other', 'clear:pay', 'clearing', 'INR', 'Payments on their way')
    expect(() => returned(k, 'after-cut', 50_000n, 'usr_other')).toThrow(/Nothing was credited/)
    expect(breaks(k, 'compensation-without-original')).toHaveLength(2)
  })
  it('of a payment sent before the register existed: refused until migrate records the cut-over (O-26), then booked, named as before the cut-over', () => {
    const k = makeKit({ user: false })
    k.db.tx(() => k.db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, 'tester', 'Test Owner', 'x', ?)`, k.userId, k.clock.now()))
    for (const [code, kind, name] of [['bank', 'asset', 'Bank'], ['clear:pay', 'clearing', 'Payments on their way'], ['eq:opening', 'equity', 'Opening']] as const) ensureAccount(k.db, k.userId, code, kind, 'INR', name)
    post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'opening', ref: 'opening', memo: 'Opening', lines: [{ account: 'bank', amount: 500_000n }, { account: 'eq:opening', amount: -500_000n }], movement: { exempt: 'fixture' } })
    oldPayment(k, 'old-1', 50_000n)
    expect(k.db.get('SELECT 1 FROM register_cutover')).toBeUndefined() // nothing registered yet
    k.clock.advance(60_000)
    expect(() => returned(k, 'old-1', 50_000n)).toThrow(/cut-over is not recorded.*main\.ts migrate/s) // O-26: the baseline is migrate's
    expect(balance(k.db, k.userId, 'bank')).toBe(450_000n) // nothing was credited
    recordCutover(k.db, k.clock.now()) // what `main.ts migrate` does, before the API and the engine start
    returned(k, 'old-1', 50_000n)
    expect(k.db.get('SELECT 1 FROM register_cutover')).toBeTruthy()
    expect(movementByKey(k.db, k.userId, 'action', 'pay:old-1:return')).toMatchObject({ before_cutover: 1, comp_type: 'payment-returned', compensates: null })
    expect(balance(k.db, k.userId, 'bank')).toBe(500_000n)
    expect(breaks(k, 'compensation-without-original')).toEqual([])
  })
})

describe('a payment from before the cut-over is compensated once (review minor)', () => {
  it('a second compensation of the same old payment, under another key, is refused with a break; the first stays, and a replay of the first is a no-op', () => {
    const k = makeKit({ user: false })
    k.db.tx(() => k.db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, 'tester', 'Test Owner', 'x', ?)`, k.userId, k.clock.now()))
    for (const [code, kind, name] of [['bank', 'asset', 'Bank'], ['clear:pay', 'clearing', 'Payments on their way'], ['eq:opening', 'equity', 'Opening']] as const) ensureAccount(k.db, k.userId, code, kind, 'INR', name)
    post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'opening', ref: 'opening', memo: 'Opening', lines: [{ account: 'bank', amount: 500_000n }, { account: 'eq:opening', amount: -500_000n }], movement: { exempt: 'fixture' } })
    oldPayment(k, 'old-2', 50_000n)
    k.clock.advance(60_000)
    recordCutover(k.db, k.clock.now())
    returned(k, 'old-2', 50_000n)
    expect(balance(k.db, k.userId, 'bank')).toBe(500_000n)
    const again = (ref: string, key: string) => post(k.db, {
      userId: k.userId, ts: k.clock.now(), kind: 'payment-reversed', ref, memo: 'Reversed', lines: [{ account: 'bank', amount: 50_000n }, { account: 'clear:pay', amount: -50_000n }],
      movement: { compensate: { of: ['action', 'old-2'], ofEntry: 'pay:old-2:out', type: 'payment-reversed', source: 'engine:recon', key, counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank', 'clear:pay': 'transit:paper-rail' } } },
    })
    expect(() => again('pay:old-2:reversal', 'rev-old-2')).toThrow(/already compensated|compensated once/)
    expect(balance(k.db, k.userId, 'bank')).toBe(500_000n) // nothing credited twice
    expect(breaks(k, 'compensated-beyond-full')).toHaveLength(1)
    expect(returned(k, 'old-2', 50_000n).duplicate).toBe(true) // the first one's own replay is idempotent
  })
})

describe('more back than went out (review item 2)', () => {
  it('a reversal and then a refund of one payment: both booked, money coming back is not refused here, and a break names it', async () => {
    const k = makeKit()
    pay(k, 'bf-1', 'citypower@upi')
    await settle(k)
    const m = movementByKey(k.db, k.userId, 'action', 'bf-1')!
    expect(currentState(k.db, m.id)).toBe('booked')
    ensureAccount(k.db, k.userId, 'exp:test', 'expense', 'INR', 'Test')
    const back = (type: 'payment-reversed' | 'dispute-refund', key: string) => post(k.db, {
      userId: k.userId, ts: k.clock.now(), kind: type, ref: `pay:bf-1:${type}`, memo: type, lines: [{ account: 'bank', amount: 100_000n }, { account: 'exp:test', amount: -100_000n }],
      movement: { compensate: { of: ['action', 'bf-1'], ofEntry: 'pay:bf-1:out', type, source: type === 'payment-reversed' ? 'engine:recon' : 'engine:dispute', key, counterparty: 'paper-rail', rail: 'paper-rail', legs: { bank: 'paper-bank' } } },
    })
    const bank = balance(k.db, k.userId, 'bank')
    back('payment-reversed', 'bf-1')
    expect(breaks(k, 'compensated-beyond-full')).toEqual([])
    back('dispute-refund', 'dsp-1')
    expect(balance(k.db, k.userId, 'bank')).toBe(bank + 200_000n)
    const b = breaks(k, 'compensated-beyond-full')
    expect(b).toHaveLength(1)
    expect(b[0]!.counterparty).toBe('paper-rail')
    expect(b[0]!.detail).toMatch(/bf-1/)
  })
})

describe('a stated exemption is a named one (review: `movement` was optional on post)', () => {
  it('post refuses an exemption that is not named, by type and at run time, and books one that is', () => {
    const k = makeKit()
    ensureAccount(k.db, k.userId, 'exp:test', 'expense', 'INR', 'Test')
    const lines = [{ account: 'bank', amount: -1n }, { account: 'exp:test', amount: 1n }]
    const base = { userId: k.userId, ts: k.clock.now(), kind: 'spend', memo: 'x', lines }
    // @ts-expect-error -- an exemption is one of the named ones
    expect(() => post(k.db, { ...base, ref: 'made-up', movement: { exempt: 'because' } })).toThrow(/not a named exemption/)
    expect(k.db.get(`SELECT 1 FROM entries WHERE ref = 'made-up'`)).toBeUndefined()
    expect(post(k.db, { ...base, ref: 'named', movement: { exempt: 'fixture' } }).duplicate).toBe(false)
  })
  it('the fixture exemption appears only in tests and fixture files; the application states own or house-books', () => {
    const dir = import.meta.dirname
    const app = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !/fixtures?\.ts$/.test(f))
    const using = app.filter((f) => /exempt: 'fixture'/.test(readFileSync(join(dir, f), 'utf8')))
    expect(using).toEqual([])
    expect(readFileSync(join(dir, 'goals.ts'), 'utf8')).toContain("movement: { exempt: 'own' }")
    expect(readFileSync(join(dir, 'house-books.ts'), 'utf8')).toContain("movement: { exempt: 'house-books' }")
  })
})
