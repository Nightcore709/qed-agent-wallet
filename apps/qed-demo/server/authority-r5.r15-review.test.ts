/**
 * R15 FIN-B review of the authority lane's round 4 (claude/r15-authfix f84bae71, merged 4a27d1ef; head 6d48d0cb), 28 Nov 2026: D-260 (a
 * member's signature ends at any break since signing, read from the append-only audit) and D-263 (the kept verdicts' key). A same-model-family
 * reviewer's tests; a FINDING fails until fixed. In memory, the product's own paths, no network.
 *
 *   npx vitest run server/authority-r5.r15-review.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import { approvalProofById, expectRelyingParty, verdictKey } from './approval-proof.ts'
import { createApproval } from './approvals.ts'
import { openDb } from './core.ts'
import { applyDueChanges } from './passkeys.ts'
import { approveWithPasskey, testSigners } from './test-passkey.ts'
import { changeRole, membership, removeMember, requestMember } from './workspaces.ts'

const DAY = 86_400_000
type Db = ReturnType<typeof openDb>
function workspace(db: Db, id: string, now: number): [string, string] {
  db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES (?, ?, ?, 'x', ?, 'business')`, id, id, id, now - 40 * DAY)
  const [p1, p2] = testSigners(db, id, 2, now)
  db.run(`UPDATE memberships SET role = 'owner' WHERE workspace_id = ?`, id)
  return [p1!, p2!]
}
function setup() {
  const db = openDb(':memory:'); const now = Date.parse('2026-11-28T06:00:00Z')
  expectRelyingParty(db, { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] })
  const [p1, p2] = workspace(db, 'usr_hh', now)
  const ap = createApproval(db, 'usr_hh', { purpose: 'fx-conversion', subject: 'fx:m', document: '{"v":2}', requiresStepUp: false, required: 1 }, now)
  approveWithPasskey(db, 'usr_hh', ap.id, now, { personId: p1, role: 'owner' })
  return { db, now, p1, p2, ap }
}
const handleOf = (db: Db, id: string): string => db.get<{ handle: string }>('SELECT handle FROM users WHERE id = ?', id)!.handle
function grant(db: Db, ws: string, by: string, person: string, role: 'approver' | 'admin', at: number): void {
  const g = requestMember(db, ws, { personId: by, role: 'owner' }, handleOf(db, person), role, at)
  applyDueChanges(db, g.effectiveAt!)
  expect(membership(db, ws, person)?.role).toBe(role)
}

describe('D-260: a break since signing ends a member\'s signature for good', () => {
  it('FINDING AR5-1 (Low): a removal in the same millisecond as the signature, then a grant, does not bring the signature back', () => {
    const { db, now, p1, p2, ap } = setup()
    removeMember(db, 'usr_hh', { personId: p2, role: 'owner' }, p1, now) // the same instant as the signature (the audit query reads ts > signedAt)
    expect(approvalProofById(db, 'usr_hh', ap.id).ok).toBe(false)
    grant(db, 'usr_hh', p2, p1, 'approver', now + 1000)
    expect(approvalProofById(db, 'usr_hh', ap.id).ok, 'a signature made in the same millisecond as a removal counts again after a grant').toBe(false)
  })
  it('owner, then approver (no break), then viewer, then approver again: what was signed as owner stays ended', () => {
    const { db, now, p1, p2, ap } = setup()
    changeRole(db, 'usr_hh', { personId: p2, role: 'owner' }, p1, 'approver', now + 1000)
    expect(approvalProofById(db, 'usr_hh', ap.id).ok, 'owner to approver is no break').toBe(true)
    changeRole(db, 'usr_hh', { personId: p2, role: 'owner' }, p1, 'viewer', now + 2000)
    grant(db, 'usr_hh', p2, p1, 'approver', now + 3000)
    expect(approvalProofById(db, 'usr_hh', ap.id).ok).toBe(false)
  })
  it('a person who is a member of two workspaces: a removal from one does not end what they signed for the other', () => {
    const { db, now, p1, p2, ap } = setup()
    const [q1] = workspace(db, 'usr_w2', now)
    db.run(`INSERT INTO memberships (workspace_id, person_id, role, created_at, added_by) VALUES ('usr_w2', ?, 'owner', ?, 'test')`, p1, now - 30 * DAY)
    removeMember(db, 'usr_w2', { personId: q1!, role: 'owner' }, p1, now + 1000)
    expect(approvalProofById(db, 'usr_hh', ap.id).ok).toBe(true)
    void p2
  })
})

describe('D-263: the kept verdicts\' key', () => {
  const parts = { authenticatorData: Buffer.from('ad'), clientDataJSON: Buffer.from('{}'), signature: Buffer.from('sig') }
  const want = (origins: string[]) => ({ challenge: Buffer.from('ch'), origins, rpIdHash: Buffer.alloc(32) })
  it('a boundary moved between parts, and between origins, gives another key', () => {
    const pk = Buffer.from('key')
    expect(verdictKey(pk, parts, want(['ab', 'c']))).not.toBe(verdictKey(pk, parts, want(['a', 'bc'])))
    expect(verdictKey(pk, { ...parts, authenticatorData: Buffer.from('adc'), clientDataJSON: Buffer.from('{}') }, want(['a']))).not.toBe(verdictKey(pk, { ...parts, authenticatorData: Buffer.from('ad'), clientDataJSON: Buffer.from('c{}') }, want(['a'])))
  })
  it('FINDING AR5-2 (Low, theoretical): two different origin strings never share a key (a lone surrogate is encoded as U+FFFD, so two such origins collide)', () => {
    const pk = Buffer.from('key')
    // both origins come from the installation's configuration, not from an attacker; recorded because the key claims "two different inputs never share one"
    expect(verdictKey(pk, parts, want(['https://a\uD800']))).not.toBe(verdictKey(pk, parts, want(['https://a\uDBFF'])))
  })
})
