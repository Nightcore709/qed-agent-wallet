/**
 * R15-L4 (D-260): a member's signature counts only while they could approve for the workspace WITHOUT A BREAK since they signed.
 * A removal, or a spell in a role that may not sign, ends it for good; a new grant starts a new period. A change between
 * signing roles is no break. And the same shape elsewhere: a passkey removed and a new one added; a recovery; a signing policy
 * raised after one signature (how it behaves today, pinned and reported).
 *
 *   npx vitest run server/member-break.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import { approvalProofById, expectRelyingParty } from './approval-proof.ts'
import { createApproval } from './approvals.ts'
import { restingOnMember } from './authority-rests.ts'
import { openDb } from './core.ts'
import { addMember, changeRole, removeMember, setPolicy } from './workspaces.ts'
import { approveWithPasskey, testPasskey, testSigners } from './test-passkey.ts'

const DAY = 86_400_000
function business() {
  const db = openDb(':memory:'); const now = Date.parse('2026-11-28T06:00:00Z')
  expectRelyingParty(db, { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] })
  db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES ('usr_hh', 'hh', 'Household', 'x', ?, 'business')`, now - 40 * DAY)
  const [p1, p2] = testSigners(db, 'usr_hh', 2, now)
  db.run(`UPDATE memberships SET role = 'owner' WHERE workspace_id = 'usr_hh'`)
  const sign = (subject: string, at: number, person = p2!) => { const ap = createApproval(db, 'usr_hh', { purpose: 'fx-conversion', subject, document: `{"v":2,"s":"${subject}"}`, requiresStepUp: false, required: 1 }, at); approveWithPasskey(db, 'usr_hh', ap.id, at, { personId: person, role: 'owner' }); return ap.id }
  return { db, now, p1: p1!, p2: p2!, sign, owner1: { personId: p1!, role: 'owner' as const } }
}
const ok = (db: ReturnType<typeof openDb>, id: string) => approvalProofById(db, 'usr_hh', id).ok

describe('D-260: no break since signing', () => {
  it('removed and given a signing role again: what they signed before stays void; what they sign after counts', () => {
    const { db, now, p2, sign, owner1 } = business()
    const before = sign('fx:before', now)
    expect(ok(db, before)).toBe(true)
    removeMember(db, 'usr_hh', owner1, p2, now + 1000)
    // a new grant as requestMember's grant applies it when its delay ends (passkeys.ts applyDueChanges, 'grant-member'): the row's
    // removed_at goes back to NULL and its created_at is kept, so only the audit trail shows the break
    db.run(`UPDATE memberships SET role = 'approver', removed_at = NULL WHERE workspace_id = 'usr_hh' AND person_id = ?`, p2)
    expect(approvalProofById(db, 'usr_hh', before).detail).toMatch(/interrupted after they signed/)
    // and through addMember (which also resets created_at): void as well
    removeMember(db, 'usr_hh', owner1, p2, now + 1500)
    addMember(db, 'usr_hh', owner1, 'usr_hh_signer2', 'approver', now + 2000)
    expect(ok(db, before)).toBe(false)
    const after = sign('fx:after', now + 3000)
    expect(ok(db, after)).toBe(true)
  })

  it('lowered to viewer and raised again: void; a change between signing roles (owner to approver) is no break', () => {
    const { db, now, p2, sign, owner1 } = business()
    const a = sign('fx:a', now)
    changeRole(db, 'usr_hh', owner1, p2, 'approver', now + 1000) // owner to approver: still may sign
    expect(ok(db, a)).toBe(true)
    changeRole(db, 'usr_hh', owner1, p2, 'viewer', now + 2000)
    db.run(`UPDATE memberships SET role = 'approver' WHERE workspace_id = 'usr_hh' AND person_id = ?`, p2) // raised again (the grant's own write)
    expect(approvalProofById(db, 'usr_hh', a).detail).toMatch(/interrupted after they signed/)
  })

  it('what rested on the removed member\'s signature is listed and told to every member who may still sign', () => {
    const { db, now, p1, p2, sign, owner1 } = business()
    const ap = sign('program:prg_x@1', now)
    db.run(`INSERT INTO programs (id, user_id, kind, pillar, title, state, live_version, origin, created_at, updated_at) VALUES ('prg_x', 'usr_hh', 'floor', 'protect', 'Hold the floor', 'active', 1, 'owner', ?, ?)`, now, now)
    db.run(`INSERT INTO program_versions (program_id, version, params_json, authority_json, analysis_json, document, content_hash, state, created_at, approval_id) VALUES ('prg_x', 1, '{}', '{}', '{}', '{"v":1,"s":"program:prg_x@1"}', 'h', 'live', ?, ?)`, now, ap)
    expect(restingOnMember(db, 'usr_hh', p2).map((x) => [x.kind, x.id, x.protective])).toEqual([['instruction', 'prg_x', true]])
    removeMember(db, 'usr_hh', owner1, p2, now + 1000)
    expect(db.get<{ d: string }>(`SELECT detail_json d FROM security_events WHERE person_id = ? AND kind = 'signatures-stopped'`, p1)?.d).toMatch(/member-removed.*prg_x/)
    expect(db.get<{ n: number }>(`SELECT COUNT(*) n FROM notices WHERE user_id = ? AND subject = 'signatures-stopped'`, p1)!.n).toBe(1)
  })
})

describe('the same shape elsewhere', () => {
  it('a passkey removed and a new one added for the same person: what the old one signed stays void', () => {
    const { db, now, p2, sign } = business()
    const a = sign('fx:old-key', now)
    db.run('UPDATE webauthn_credentials SET removed_at = ? WHERE person_id = ?', now + 1000, p2)
    testPasskey(db, p2, now + 2000, { fresh: true, addedAt: now + 2000 }) // a new passkey of the same person
    expect(approvalProofById(db, 'usr_hh', a).detail).toMatch(/since been removed/)
  })

  it('a signing policy raised from one signer to two after one signature: the old single signature still carries it (today; reported)', () => {
    const { db, now, sign, owner1 } = business()
    const a = sign('fx:policy', now)
    setPolicy(db, 'usr_hh', owner1, { signers: 2 }, now + 1000)
    // the approval records the count asked when it was made (approvals.required_signers); the proof reads that, not today's policy
    expect(ok(db, a)).toBe(true)
  })

  it('D-267: a raise applies from then on; the screen that raises it says so and lists what is in force on fewer signatures', () => {
    const { db, now, sign, owner1 } = business()
    const ap = sign('program:prg_y@1', now)
    db.run(`INSERT INTO programs (id, user_id, kind, pillar, title, state, live_version, origin, created_at, updated_at) VALUES ('prg_y', 'usr_hh', 'invest', 'grow', 'Monthly gold', 'active', 1, 'owner', ?, ?)`, now, now)
    db.run(`INSERT INTO program_versions (program_id, version, params_json, authority_json, analysis_json, document, content_hash, state, created_at, approval_id) VALUES ('prg_y', 1, '{}', '{}', '{}', '{"v":1,"s":"program:prg_y@1"}', 'h', 'live', ?, ?)`, now, ap)
    // a request made under the old rule, waiting for its one signature
    const waiting = createApproval(db, 'usr_hh', { purpose: 'fx-conversion', subject: 'fx:waiting', document: '{"v":2,"w":1}', requiresStepUp: false, required: 1 }, now)
    const r = setPolicy(db, 'usr_hh', owner1, { signers: 2 }, now + 1000)
    expect(r).toMatchObject({ applied: true, fewerWords: expect.stringMatching(/stand on the number of signatures asked when they were given; the new number applies to what is asked from now on/) })
    expect(r.onFewer!.map((x) => [x.kind, x.id, x.signedBy, x.wouldNeed])).toEqual([['instruction', 'prg_y', 1, 2], ['request', waiting.id, 1, 2]])
    // kept in the audit trail with the raise; and the proof is unchanged: the old approval still carries it (the pin above)
    expect(db.get<{ d: string }>(`SELECT detail_json d FROM audit WHERE action = 'policy.raise' ORDER BY id DESC LIMIT 1`)?.d).toMatch(/"onFewer":\[\{"kind":"instruction","id":"prg_y"/)
    expect(ok(db, ap)).toBe(true)
  })
})
