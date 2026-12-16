/**
 * R17 OPS: the household look-up returns the least data for the caller's role, and support's pause only ever reduces what can move (O-22).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { setStop } from '../runner.ts'
import { makeKit, T0, type Kit } from '../testkit.ts'
import type { Operator } from './access.ts'
import { opsAuditRows, verifyOpsAudit } from './audit-chain.ts'
import { lookUp, pauseHousehold } from './households.ts'

const op = (roles: Operator['roles'], personId = 'usr_op'): Operator => ({ personId, roles, credentialId: 'cred', subject: 's', designations: [] })
const WHY = 'The customer called about their account'

describe('the household look-up', () => {
  let k: Kit
  beforeEach(() => {
    k = makeKit()
    k.db.run(`UPDATE users SET email = 'tester.person@example.com', email_key = 'tester.person@example.com' WHERE id = ?`, k.userId)
  })

  it('finds by an exact handle, e-mail address or id, never by part of one; each find is in the chain with its reason', () => {
    for (const q of ['tester', '@tester', 'TESTER', 'Tester.Person@example.com', k.userId]) expect(lookUp(k.db, op(['support']), q, WHY, T0, null).map((h) => h.household), q).toEqual([k.userId])
    for (const q of ['test', 'tes', 'person@example.com', 'usr_tes']) expect(lookUp(k.db, op(['support']), q, WHY, T0, null), q).toEqual([])
    const rows = opsAuditRows(k.db).filter((r) => r.action === 'ops.household.lookup')
    expect(rows).toHaveLength(9)
    expect(rows.filter((r) => r.subject === `household:${k.userId}`)).toHaveLength(5)
    expect(rows.every((r) => r.why === WHY)).toBe(true)
    expect(verifyOpsAudit(k.db).ok).toBe(true)
  })

  it('answers the least data: these fields and no others, the e-mail masked, no balance, history, case or hold', () => {
    const [h] = lookUp(k.db, op(['support']), 'tester', WHY, T0, null)
    expect(Object.keys(h!).sort()).toEqual(['email', 'handle', 'homeCurrency', 'household', 'kind', 'mode', 'name', 'openClaims', 'paused', 'since', 'country'].sort())
    expect(h).toMatchObject({ handle: 'tester', email: 't•••@example.com', homeCurrency: 'INR', country: 'IN', mode: 'paper', paused: null, openClaims: 0 })
    expect(JSON.stringify(h)).not.toMatch(/tester\.person|pw_hash|balance|stop_reason|\bholds?\b|\bcase/)
  })

  it('needs a reason, and is not open to finance or admin', () => {
    expect(() => lookUp(k.db, op(['support']), 'tester', 'why?', T0, null)).toThrow(/reason/)
    expect(() => lookUp(k.db, op(['finance']), 'tester', WHY, T0, null)).toThrow(/do not include this view/)
    expect(() => lookUp(k.db, op(['admin']), 'tester', WHY, T0, null)).toThrow(/do not include this view/)
  })
})

describe('support\'s pause (O-22: it only reduces what can move)', () => {
  let k: Kit
  beforeEach(() => { k = makeKit() })

  it('pauses at the household\'s request, keeps protective selling, tells the household in plain words, and is in the chain', () => {
    const h = pauseHousehold(k.ctx, op(['support']), k.userId, { because: 'at-request', why: 'Customer lost their phone and asked us to pause' }, T0, null)
    expect(h.paused).toMatchObject({ protectiveSellingKept: true })
    expect(k.db.get<{ stop_reason: string; stop_protective: number }>('SELECT stop_reason, stop_protective FROM users WHERE id = ?', k.userId)).toEqual({ stop_reason: 'Paused by QED support at your request', stop_protective: 1 })
    expect(JSON.stringify(k.db.all('SELECT title, body FROM notices WHERE user_id = ?', k.userId))).toMatch(/Paused by QED support at your request/)
    expect(opsAuditRows(k.db).at(-1)).toMatchObject({ action: 'ops.household.pause', subject: `household:${k.userId}` })
  })

  it('never loosens a stricter pause the household set itself: protective selling stays stopped', () => {
    setStop(k.ctx, k.userId, 'Paused by you', false)
    pauseHousehold(k.ctx, op(['support']), k.userId, { because: 'protect', why: 'Suspected takeover reported by the customer' }, T0, null)
    expect(k.db.get<{ stop_reason: string; stop_protective: number }>('SELECT stop_reason, stop_protective FROM users WHERE id = ?', k.userId)).toEqual({ stop_reason: 'Paused by you', stop_protective: 0 })
  })

  it('is support\'s alone, needs a reason, and is refused to an operator who belongs to the household', () => {
    expect(() => pauseHousehold(k.ctx, op(['finance']), k.userId, { because: 'protect', why: 'Finance trying to pause a household' }, T0, null)).toThrow(/do not include this action/)
    expect(() => pauseHousehold(k.ctx, op(['support']), k.userId, { because: 'protect', why: 'no' }, T0, null)).toThrow(/reason/)
    expect(() => pauseHousehold(k.ctx, op(['support']), k.userId, { because: 'because', why: 'A reason that is long enough' }, T0, null)).toThrow(/at the household's request, or to protect it/)
    expect(() => pauseHousehold(k.ctx, op(['support'], k.userId), k.userId, { because: 'protect', why: 'Pausing my own household from the console' }, T0, null)).toThrow(/belong to/)
    expect(k.db.get<{ stop_at: number | null }>('SELECT stop_at FROM users WHERE id = ?', k.userId)!.stop_at).toBeNull()
  })

  it('the reserved ledger owner is no household: a look-up does not find it and a pause does not reach it', () => {
    k.db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES ('usr_house', 'qed-house', 'House', 'x', ?, 'ledger-owner')`, T0)
    expect(lookUp(k.db, op(['support']), 'usr_house', 'Looking for the reserved owner by id', T0, null)).toEqual([])
    expect(lookUp(k.db, op(['support']), 'qed-house', 'Looking for the reserved owner by handle', T0, null)).toEqual([])
    expect(() => pauseHousehold(k.ctx, op(['support']), 'usr_house', { because: 'protect', why: 'Trying to pause the reserved owner' }, T0, null)).toThrow(/not found|That household/i)
  })
})
