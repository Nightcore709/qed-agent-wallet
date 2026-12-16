/**
 * The retention schedule and legal holds (R17 RISK lane, RR-7.6).
 */
import { describe, expect, it } from 'vitest'
import { RETENTION } from '../records.ts'
import { makeKit, T0 } from '../testkit.ts'
import { installFakeConsole } from '../cases/four-eyes-fake.ts'
import { actionHash, setFourEyesVerifier } from '../cases/four-eyes.ts'
import { closeCase, openCase } from '../cases/cases.ts'
import { placeDebitHold, releaseDebitHold } from '../cases/debit-hold.ts'
import { legalHoldReason, longestFor, OPEN_CASE_BLOCKS_MS, purgeOperatorRecords, staleOpenCases, placeLegalHold, releaseLegalHold, SCHEDULE, scheduleConflicts, toDays } from './retention.ts'

const DAY = 86_400_000

describe('the schedule applies the longest period per record class', () => {
  it('every period cites its source and how firmly it was read', () => {
    for (const c of SCHEDULE) for (const [m, p] of Object.entries(c.periods)) { expect(p.source.length, `${c.id} ${m}`).toBeGreaterThan(5); expect(['Verified', 'Hypothesis', 'NOT VERIFIED']).toContain(p.firmness) }
  })
  it('takes the longest across markets, and names the market and source that asked for it', () => {
    expect(longestFor('ledger-and-payments')).toMatchObject({ days: 5 * 365, market: 'IN' })
    expect(longestFor('fund-platform-records')).toMatchObject({ days: 8 * 365, market: 'IN' })
    expect(longestFor('system-logs')).toMatchObject({ days: 180 })
    expect(longestFor('personal-data-logs')).toMatchObject({ days: 365 })
    expect(longestFor('consent-records')).toBeNull()
    expect(() => longestFor('nope')).toThrowError(/No such record class/)
    expect(longestFor('ledger-and-payments', ['US'])!.market).toBe('US')
  })
  it('the code keeps what the research says it must, except the one Conflict it names: fund-platform records are 8 years where the code keeps 5', () => {
    expect(RETENTION.financialYears).toBe(5)
    expect(scheduleConflicts()).toEqual([expect.objectContaining({ id: 'fund-platform-records', wantDays: 8 * 365, haveDays: toDays({ years: 5 }), market: 'IN', binds: 'open' })])
  })
  it('the periods the code keeps are those of records.ts, not a second copy', () => {
    for (const id of ['ledger-and-payments', 'identity-records', 'debit-hold-records', 'case-records']) expect(SCHEDULE.find((c) => c.id === id)!.codeKeeps).toEqual({ years: RETENTION.financialYears })
    expect(SCHEDULE.find((c) => c.id === 'system-logs')!.codeKeeps).toEqual({ days: RETENTION.logDays })
  })
})

describe('legal holds', () => {
  it('a hold stops a purge until it is released, and its row stays', () => {
    const k = makeKit()
    expect(legalHoldReason(k.db, k.userId, T0)).toBeNull()
    const id = placeLegalHold(k.db, k.userId, 'regulator-request', 'op_a', T0)
    expect(legalHoldReason(k.db, k.userId, T0 + 1)).toBe('legal-hold')
    releaseLegalHold(k.db, id, 'op_b', T0 + 2)
    expect(legalHoldReason(k.db, k.userId, T0 + 3)).toBeNull()
    expect(() => releaseLegalHold(k.db, id, 'op_b', T0 + 4)).toThrowError(/not in force/)
    expect(() => k.db.run('DELETE FROM legal_holds WHERE id = ?', id)).toThrowError(/kept/)
    expect(() => k.db.run('UPDATE legal_holds SET reason_code = ? WHERE id = ?', 'x', id)).toThrowError(/never changes/)
    expect(() => placeLegalHold(k.db, k.userId, 'A reason in words', 'op_a', T0)).toThrowError(/short code/)
  })
  it('an open case, a case closed in the last five years, and a debit hold held or released in the last five years each stop a purge', () => {
    const k = makeKit(); const fc = installFakeConsole()
    try {
      const c = openCase(k.db, { userId: k.userId, kind: 'suspicion', ruleIds: ['x'], subject: { kind: 'payment', id: 'a' }, openedBy: 'rule', now: T0 })
      expect(legalHoldReason(k.db, k.userId, T0)).toBe('open-case')
      const hc = actionHash('case.close', c.id, k.userId); fc.sign('op_a', hc); fc.sign('op_b', hc)
      closeCase(k.db, c.id, { actionHash: hc, proposer: 'op_a', approver: 'op_b' }, T0 + 1)
      expect(legalHoldReason(k.db, k.userId, T0 + 2)).toBe('recent-case')
      expect(legalHoldReason(k.db, k.userId, T0 + 5 * 365 * DAY + 2)).toBeNull()
      const h = placeDebitHold(k.db, { userId: k.userId, source: 'rule', by: 'rule', reasonCode: 'r1', now: T0 + 3 })
      expect(legalHoldReason(k.db, k.userId, T0 + 5 * 365 * DAY + 2)).toBe('debit-hold-record')
      const hr = actionHash('debit-hold.release', h.id, k.userId); fc.sign('op_a', hr); fc.sign('op_b', hr)
      releaseDebitHold(k.db, k.userId, { actionHash: hr, proposer: 'op_a', approver: 'op_b' }, T0 + 4)
      expect(legalHoldReason(k.db, k.userId, T0 + 5 * 365 * DAY + 2)).toBe('debit-hold-record') // released at T0+4, still a record kept five years; the case, closed at T0+1, is past its five
      expect(legalHoldReason(k.db, k.userId, T0 + 5 * 365 * DAY + 10)).toBeNull()
      expect(legalHoldReason(k.db, k.userId, T0 + 6 * 365 * DAY)).toBeNull()
    } finally { setFourEyesVerifier(null) }
  })
})

describe('an open case blocks a purge only for the stated period, and says so', () => {
  it('blocks while the case is younger than the period, then no longer, and the operator is alerted that it is stale', () => {
    const k = makeKit()
    const c = openCase(k.db, { userId: k.userId, kind: 'suspicion', ruleIds: ['x'], subject: { kind: 'payment', id: 'a' }, openedBy: 'rule', now: T0 })
    expect(legalHoldReason(k.db, k.userId, T0 + OPEN_CASE_BLOCKS_MS - 1)).toBe('open-case')
    expect(staleOpenCases(k.db, T0 + OPEN_CASE_BLOCKS_MS - 1)).toEqual([])
    expect(legalHoldReason(k.db, k.userId, T0 + OPEN_CASE_BLOCKS_MS)).toBeNull()
    expect(staleOpenCases(k.db, T0 + OPEN_CASE_BLOCKS_MS)).toEqual([{ caseId: c.id, detectedAt: T0, ageMs: OPEN_CASE_BLOCKS_MS }])
  })
  it('operator records of a person are removed, with their triggers intact afterwards, once a purge is approved', () => {
    const k = makeKit()
    const c = openCase(k.db, { userId: k.userId, kind: 'suspicion', ruleIds: ['x'], subject: { kind: 'payment', id: 'a' }, openedBy: 'rule', now: T0 })
    placeDebitHold(k.db, { userId: k.userId, source: 'rule', by: 'rule', reasonCode: 'r1', caseId: c.id, now: T0 })
    placeLegalHold(k.db, k.userId, 'court-order', 'op_a', T0)
    const n = purgeOperatorRecords(k.db, k.userId)
    expect(n).toBeGreaterThanOrEqual(4)
    for (const t of ['cases', 'case_evidence', 'debit_holds', 'legal_holds']) expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)!.n, t).toBe(0)
    const c2 = openCase(k.db, { userId: k.userId, kind: 'suspicion', ruleIds: ['x'], subject: { kind: 'payment', id: 'b' }, openedBy: 'rule', now: T0 })
    expect(() => k.db.run('DELETE FROM cases WHERE id = ?', c2.id)).toThrowError(/kept/) // closed again outside a purge
  })
})
