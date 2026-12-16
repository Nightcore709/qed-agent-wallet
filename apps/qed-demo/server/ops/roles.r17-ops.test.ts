/**
 * R17 OPS: the role table holds O-22 and least data (docs/handoff/r17/ops-console.md, "Roles" and "Least data").
 */
import { describe, expect, it } from 'vitest'
import { ACTS, KINDS, opsSettings, ROLES, SEES, VIEWS } from './roles.ts'

describe('the console\'s role table', () => {
  it('O-22: what one operator does alone only reduces what can move, or changes nothing that can; nothing done alone raises it', () => {
    for (const [a, d] of Object.entries(ACTS)) expect(['reduces', 'none'], a).toContain(d.direction)
  })
  it('O-22: everything that raises what can move is four eyes, and nothing that only reduces is', () => {
    for (const [k, d] of Object.entries(KINDS)) expect(d.direction, k).not.toBe('reduces')
    expect(Object.entries(KINDS).filter(([, d]) => d.direction === 'raises').map(([k]) => k).sort()).toEqual(['assisted-recovery', 'close-case', 'compensation', 'outbox-settle', 'release-hold'])
    // the brief's list of sensitive actions is all here
    expect(Object.keys(KINDS).sort()).toEqual(['assisted-recovery', 'claim-duty-met', 'claim-reclassify', 'close-case', 'compensation', 'grant-role', 'outbox-settle', 'release-hold', 'remove-operator'])
  })
  it('every kind has someone to propose it and someone to approve it, and only admins manage operators', () => {
    for (const [k, d] of Object.entries(KINDS)) { expect(d.proposes.length, k).toBeGreaterThan(0); expect(d.approves.length, k).toBeGreaterThan(0) }
    expect(KINDS['grant-role']).toMatchObject({ proposes: ['admin'], approves: ['admin'] })
    expect(KINDS['remove-operator']).toMatchObject({ proposes: ['admin'], approves: ['admin'] })
  })
  it('least data: admin sees no household; support sees no case, hold, outbox or break (US-005: support never sees a suspicious-activity case)', () => {
    for (const v of ['households', 'claims', 'claim-detail', 'cases', 'holds', 'outbox', 'breaks'] as const) expect(SEES.admin, v).not.toContain(v)
    for (const v of ['cases', 'holds', 'outbox', 'breaks', 'operators', 'audit'] as const) expect(SEES.support, v).not.toContain(v)
    for (const v of ['households', 'claim-detail', 'cases', 'holds', 'operators'] as const) expect(SEES.finance, v).not.toContain(v)
    // every view belongs to some role, and every role sees the proposals queue
    for (const v of VIEWS) expect(ROLES.some((r) => SEES[r].includes(v)), v).toBe(true)
    for (const r of ROLES) expect(SEES[r]).toContain('proposals')
  })
  it('the owner\'s settings: admins by person id exactly as written; recovery is on only for the exact word "on"', () => {
    expect(opsSettings({})).toEqual({ admins: [], recovery: false })
    expect(opsSettings({ QED_OPS_ADMINS: ' usr_A , usr_b,usr_A ' }).admins).toEqual(['usr_A', 'usr_b'])
    for (const v of ['1', 'true', 'ON', 'yes', ' on', '']) expect(opsSettings({ QED_OPS_RECOVERY: v }).recovery, v).toBe(false)
    expect(opsSettings({ QED_OPS_RECOVERY: 'on' }).recovery).toBe(true)
  })
})
