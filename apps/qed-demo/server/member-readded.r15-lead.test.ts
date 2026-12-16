/**
 * R15 lead's finding L4 (28 Nov 2026), written on claude/r14 after the authority lane's round 3 was merged (4428d982): D-225 says a
 * signature counts only while its signer can still approve, and that once it has stopped counting it never counts again (a passkey
 * allowed again after a suspension does not bring back what it signed before). R3A-3 made a member's removal, and a lowering to a role
 * that may not sign, stop what that member had signed. The check reads only the membership as it stands NOW (approval-proof.ts
 * sinceSigned), so a member who is removed and then given a signing role again, or lowered and then raised again, has a membership
 * that may sign: what they signed BEFORE counts again, with no new signature from anyone.
 *
 * A lead's test: it fails until fixed, and the fixer does not edit it. In memory; the product's own paths for the removal, the
 * lowering and the grant (workspaces.ts, applied by passkeys.ts applyDueChanges when the delay ends); no network.
 *
 *   npx vitest run server/member-readded.r15-lead.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import { approvalProofById, expectRelyingParty } from './approval-proof.ts'
import { createApproval } from './approvals.ts'
import { openDb } from './core.ts'
import { applyDueChanges } from './passkeys.ts'
import { approveWithPasskey, testSigners } from './test-passkey.ts'
import { changeRole, membership, removeMember, requestMember } from './workspaces.ts'

const DAY = 86_400_000
/** A business workspace with two owners; the first has signed an approval (the reviewer's own set-up, authority-r3.r15-review.test.ts). */
function business() {
  const db = openDb(':memory:'); const now = Date.parse('2026-11-28T06:00:00Z')
  expectRelyingParty(db, { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] })
  db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES ('usr_hh', 'hh', 'Household', 'x', ?, 'business')`, now - 40 * DAY)
  const [p1, p2] = testSigners(db, 'usr_hh', 2, now)
  db.run(`UPDATE memberships SET role = 'owner' WHERE workspace_id = 'usr_hh'`) // two owners
  const ap = createApproval(db, 'usr_hh', { purpose: 'fx-conversion', subject: 'fx:two-owners', document: '{"v":2}', requiresStepUp: false, required: 1 }, now)
  approveWithPasskey(db, 'usr_hh', ap.id, now, { personId: p1!, role: 'owner' })
  return { db, now, p1: p1!, p2: p2!, ap }
}
const handleOf = (db: ReturnType<typeof openDb>, id: string): string => db.get<{ handle: string }>('SELECT handle FROM users WHERE id = ?', id)!.handle
/** Give a member a signing role by the product's own path: a grant that waits out its delay and is then applied. */
function grant(db: ReturnType<typeof openDb>, by: string, person: string, role: 'approver' | 'admin', at: number): number {
  const g = requestMember(db, 'usr_hh', { personId: by, role: 'owner' }, handleOf(db, person), role, at)
  expect(g.applied, 'a signing role waits out its delay').toBe(false)
  applyDueChanges(db, g.effectiveAt!)
  expect(membership(db, 'usr_hh', person)?.role, 'the grant was applied').toBe(role)
  return g.effectiveAt!
}

describe('D-225: a signature that stopped counting never counts again, for a member as for a passkey', () => {
  it('FINDING R15-L4 (Medium): a member removed after signing and then given a signing role again does not bring back what they signed before', () => {
    const { db, now, p1, p2, ap } = business()
    expect(approvalProofById(db, 'usr_hh', ap.id).ok).toBe(true)
    removeMember(db, 'usr_hh', { personId: p2, role: 'owner' }, p1, now + 1000)
    expect(approvalProofById(db, 'usr_hh', ap.id).ok, 'removed: what they signed stops (R3A-3)').toBe(false)
    grant(db, p2, p1, 'approver', now + 2000)
    const proof = approvalProofById(db, 'usr_hh', ap.id)
    expect(proof.ok, 'added back: what they signed before the removal counts again with no new signature').toBe(false)
  })

  it('FINDING R15-L4: a member lowered to a viewer after signing and then raised again does not bring back what they signed before', () => {
    const { db, now, p1, p2, ap } = business()
    changeRole(db, 'usr_hh', { personId: p2, role: 'owner' }, p1, 'viewer', now + 1000)
    expect(approvalProofById(db, 'usr_hh', ap.id).ok, 'lowered: what they signed stops (R3A-3)').toBe(false)
    grant(db, p2, p1, 'approver', now + 2000)
    expect(approvalProofById(db, 'usr_hh', ap.id).ok, 'raised again: what they signed before the lowering counts again with no new signature').toBe(false)
  })

  it('control: a member who could approve without a break from the signature until now still counts, a raise included', () => {
    const { db, now, p1, p2, ap } = business()
    // the signer stays an owner throughout; the OTHER member is lowered and raised: nothing of the signer's changes
    changeRole(db, 'usr_hh', { personId: p1, role: 'owner' }, p2, 'approver', now + 1000)
    expect(approvalProofById(db, 'usr_hh', ap.id).ok).toBe(true)
    grant(db, p1, p2, 'admin', now + 2000)
    expect(approvalProofById(db, 'usr_hh', ap.id).ok, 'the signer never lost the right to approve').toBe(true)
  })
})
