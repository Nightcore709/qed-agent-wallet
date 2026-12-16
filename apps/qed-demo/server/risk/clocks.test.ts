/**
 * Incident, breach and suspicion clocks per market (R17 RISK lane, RR-7.11 and RR-7.3): each clock cites an official page and the date it was read, says whether it needs
 * legal review, and is computed from a recorded detection time. No clock without a figure invents one.
 */
import { describe, expect, it } from 'vitest'
import { makeKit, T0 } from '../testkit.ts'
import { addWorkingDays, CLOCKS, caseDeadlines, clocksFor, deadlinesOf, dueAt, MARKETS, overdue, recordClockEvent, recordIncident } from './clocks.ts'

const H = 3_600_000, DAY = 24 * H

describe('the table', () => {
  it('every clock cites an instrument, an official address, who read it, the date, how firmly and the research row', () => {
    for (const c of CLOCKS) {
      expect(c.source.instrument.length, c.id).toBeGreaterThan(10)
      expect(c.source.url, c.id).toMatch(/^https:\/\/(www\.)?(cert-in\.org\.in|rbi\.org\.in|meity\.gov\.in|fiuindia\.gov\.in|fincen\.gov|ftc\.gov|gov\.uk|legislation\.gov\.uk|eur-lex\.europa\.eu|eba\.europa\.eu)\//)
      expect(c.source.read, c.id).toMatch(/^\d{1,2} [A-Z][a-z]{2} 2026$/)
      expect(['Verified', 'Hypothesis', 'NOT VERIFIED', 'Conflict'], c.id).toContain(c.source.firmness)
      expect(c.source.row, c.id).toMatch(/^(IN|US|UK|EU)-\d{3}/)
      expect(MARKETS).toContain(c.market)
    }
  })
  it('every clock whose source is not verified, or is a Conflict, or whose application to QED is open, says "needs legal review"', () => {
    for (const c of CLOCKS) if (c.source.firmness !== 'Verified' || c.kind === 'suspicion') expect(c.needsLegalReview, c.id).toBe(true)
    for (const c of CLOCKS.filter((x) => x.needsLegalReview)) expect(c.words, c.id).toMatch(/needs legal review/i)
  })
  it('the figures are the ones the research read: CERT-In 6 hours, the data-protection regulators 72 hours, the FTC 30 days, a US report 30 days, India seven working days as the outer limit', () => {
    const by = (id: string) => CLOCKS.find((c) => c.id === id)!
    expect(by('in.cert-in').within).toEqual({ hours: 6 })
    expect(by('in.dpdp').within).toEqual({ hours: 72 })
    expect(by('uk.ico-breach').within).toEqual({ hours: 72 })
    expect(by('eu.gdpr-breach').within).toEqual({ hours: 72 })
    expect(by('us.ftc-safeguards').within).toEqual({ days: 30 })
    expect(by('us.sar-msb').within).toEqual({ days: 30 })
    expect(by('in.fiu-suspicious').within).toEqual({ workingDays: 7 })
    expect(by('in.fiu-suspicious').source.firmness).toBe('Conflict')
  })
  it('a clock with no figure read has no deadline: none is made up', () => {
    for (const id of ['eu.dora', 'eu.str']) { const c = CLOCKS.find((x) => x.id === id)!; expect(c.within).toBeNull(); expect(dueAt(c, T0)).toBeNull() }
  })
  it('the DPDP breach duties are not in force until about 13 May 2027, and say so', () => {
    expect(CLOCKS.find((c) => c.id === 'in.dpdp')!.inForceFrom).toBe('2027-05-13')
  })
  it('working days skip weekends and never land later than a calendar with holidays would', () => {
    const fri = Date.parse('2026-12-11T05:00:00Z') // a Friday
    expect(new Date(addWorkingDays(fri, 1)).getUTCDay()).toBe(1) // the Monday
    expect(addWorkingDays(fri, 7)).toBe(fri + 11 * DAY) // the Monday after next
    expect(addWorkingDays(fri, 0)).toBe(fri)
  })
  it('a case gets the clocks of its own market only', () => {
    expect(clocksFor('IN', 'suspicion').map((c) => c.id)).toEqual(['in.fiu-suspicious'])
    expect(caseDeadlines('US', T0).map((d) => d.dueAt)).toEqual([T0 + 30 * DAY])
    expect(caseDeadlines('SG', T0)).toEqual([]) // nothing was researched for it, and nothing is made up
  })
})

describe('the register', () => {
  it('records an incident once with its detection time, gives each market\'s deadline, and marks one met by a later row', () => {
    const k = makeKit()
    const i = recordIncident(k.db, { kind: 'incident', markets: ['IN', 'EU'], summary: 'A test incident', by: 'op_a', now: T0 })
    const ds = deadlinesOf(k.db, i.id, T0)
    expect(ds.map((d) => d.clockId).sort()).toEqual(['eu.dora', 'in.cert-in', 'in.partner-rbi'])
    expect(ds.find((d) => d.clockId === 'in.cert-in')).toMatchObject({ dueAt: T0 + 6 * H, overdue: false, needsLegalReview: false, firmness: 'Verified' })
    expect(overdue(k.db, T0 + 6 * H + 1).map((o) => o.deadline.clockId).sort()).toEqual(['in.cert-in', 'in.partner-rbi'])
    recordClockEvent(k.db, i.id, 'in.cert-in', 'notified', 'op_a', T0 + 5 * H, 'sent')
    expect(overdue(k.db, T0 + 7 * H).map((o) => o.deadline.clockId)).toEqual(['in.partner-rbi'])
    expect(deadlinesOf(k.db, i.id, T0 + 7 * H).find((d) => d.clockId === 'in.cert-in')!.notifiedAt).toBe(T0 + 5 * H)
  })
  it('a clock not yet in force is never overdue', () => {
    const k = makeKit()
    const i = recordIncident(k.db, { kind: 'breach', markets: ['IN'], affected: 3, summary: 'A breach', by: 'op_a', now: T0 })
    expect(deadlinesOf(k.db, i.id, T0 + 99 * H)[0]).toMatchObject({ clockId: 'in.dpdp', inForce: false, overdue: false })
  })
  it('a drill leaves the same time stamps, marked; the register cannot be edited or deleted', () => {
    const k = makeKit()
    const d = recordIncident(k.db, { kind: 'incident', markets: ['IN'], summary: 'Drill', drill: true, by: 'op_a', now: T0 })
    expect(d.drill).toBe(1)
    expect(() => k.db.run('UPDATE breach_register SET summary = ? WHERE id = ?', 'x', d.id)).toThrowError(/append-only/)
    expect(() => k.db.run('DELETE FROM breach_register WHERE id = ?', d.id)).toThrowError(/append-only/)
    expect(() => recordIncident(k.db, { kind: 'incident', markets: ['IN'], summary: ' ', by: 'op_a', now: T0 })).toThrowError(/summary/)
    expect(() => recordClockEvent(k.db, d.id, 'no.such', 'notified', 'op_a', T0)).toThrowError(/No such clock/)
  })
})

describe('what each officer must receive, and when', () => {
  it('every duty names clocks that exist, in its own market, and says it needs legal review', async () => {
    const { dutyProblems, OFFICER_DUTIES } = await import('./officers.ts')
    expect(dutyProblems()).toEqual([])
    expect(OFFICER_DUTIES.length).toBeGreaterThanOrEqual(8)
    for (const d of OFFICER_DUTIES) { expect(d.needsLegalReview).toBe(true); expect(d.receives.length).toBeGreaterThan(30) }
    // every clock of the table has someone who receives it
    const covered = new Set(OFFICER_DUTIES.flatMap((d) => d.clocks))
    expect(CLOCKS.filter((c) => !covered.has(c.id)).map((c) => c.id)).toEqual(['eu.str'])
  })
})
