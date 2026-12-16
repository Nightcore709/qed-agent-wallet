/**
 * R17 OPS: four eyes on operators' sensitive actions (docs/handoff/r17/ops-console.md). Real WebAuthn assertions by software passkeys
 * (server/softauthn.ts) over the server's own challenges; the operators' standing comes from a directory standing in for the money mode's
 * enrolment (server/operators.ts on claude/r17-mode) and from identity checks recorded as the identity flow will record them.
 */
import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '../core.ts'
import { exportPerson } from '../records.ts'
import type { SoftAuthenticator } from '../softauthn.ts'
import { testPasskey } from '../test-passkey.ts'
import { makeKit, T0, type Kit } from '../testkit.ts'
import { type OperatorDirectory, concerned, requireOperator, standing } from './access.ts'
import { opsAuditRows, verifyOpsAudit } from './audit-chain.ts'
import { approvalProblem, approveProposal, assertionFrom, draftProposal, expireProposals, opsChallenge, PROPOSAL_TTL_MS, proposalProof, proposalRow, proposalsFor, submitProposal, withdrawProposal, type Draft } from './four-eyes.ts'
import { recordOperatorCheck } from './identity.ts'
import type { KindDeps } from './kinds.ts'
import { grantRole } from './ops.fixtures.ts'
import { allGrants, grantsOf, opsSettings, rolesOf } from './roles.ts'

const RP = { rpId: 'localhost', origin: 'http://localhost:5175' }
const b64u = (b: Uint8Array): string => Buffer.from(b).toString('base64url')

describe('four eyes on operators\' sensitive actions', () => {
  let k: Kit
  let keys: Record<string, SoftAuthenticator>
  let enrolled: Record<string, string>
  let deps: KindDeps
  const person = (id: string, name: string, born: string, opts: { verified?: boolean } = {}): void => {
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, id.replace('usr_', ''), name, 'x', T0)
    keys[id] = testPasskey(k.db, id, T0)
    enrolled[id] = keys[id]!.id
    if (opts.verified !== false) recordOperatorCheck(k.db, id, { provider: 'simulator', checkRef: `chk_${id}`, state: 'verified', tier: 'document-and-liveness', attributes: [{ name: 'legal-name', value: name, verifiedAt: T0 }, { name: 'date-of-birth', value: born, verifiedAt: T0 }], decidedAt: T0 }, T0)
  }
  const dir: OperatorDirectory = { listed: (p) => p in enrolled, enrolment: (_db: Db, p: string) => (enrolled[p] ? { credentialId: enrolled[p]!, enrolledAt: T0 } : null) }
  const op = (id: string) => standing(k.db, dir, deps.settings, id).operator!
  const sign = (id: string, challenge: Uint8Array) => assertionFrom(keys[id]!.get({ challenge: b64u(challenge), rpId: RP.rpId }, { origin: RP.origin }))
  const propose = (by: string, input: Parameters<typeof draftProposal>[3], now = T0 + 1000): Draft & { stored: ReturnType<typeof submitProposal> } => {
    const d = draftProposal(k.db, deps, op(by), input, now)
    return { ...d, stored: submitProposal(k.db, deps, op(by), d, sign(by, d.challenge), now) }
  }
  const approveChallenge = (id: string): Uint8Array => opsChallenge('approve', id, proposalRow(k.db, id)!.doc_hash)

  beforeEach(() => {
    k = makeKit(); keys = {}; enrolled = {}
    person('usr_ada', 'Ada Admin', '1980-01-01'); person('usr_ben', 'Ben Admin', '1981-02-02'); person('usr_cam', 'Cam Candidate', '1990-03-03')
    deps = { dir, settings: opsSettings({ QED_OPS_ADMINS: 'usr_ada,usr_ben' }) }
  })

  it('grants a role end to end: one admin proposes, a different admin approves, both with their enrolled passkeys; the chain records both', () => {
    const p = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'support' }, why: 'New support operator starting today' })
    expect(p.stored.state).toBe('open')
    expect(rolesOf(k.db, deps.settings, 'usr_cam')).toEqual([])
    const out = approveProposal(k.db, deps, op('usr_ben'), p.id, sign('usr_ben', approveChallenge(p.id)), T0 + 2000)
    expect(out).toMatchObject({ state: 'applied' })
    expect(rolesOf(k.db, deps.settings, 'usr_cam')).toEqual(['support'])
    expect(grantsOf(k.db, 'usr_cam')[0]!.grantedBy).toBe(p.id)
    expect(proposalProof(k.db, proposalRow(k.db, p.id)!)).toEqual([])
    expect(opsAuditRows(k.db).map((r) => r.action)).toEqual(['ops.proposal.open', 'ops.proposal.applied'])
    expect(verifyOpsAudit(k.db).ok).toBe(true)
    // Cam now stands as an operator, with a passkey session
    expect(standing(k.db, dir, deps.settings, 'usr_cam').operator?.roles).toEqual(['support'])
  })

  it('refuses one person in both places', () => {
    const p = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'finance' }, why: 'Finance operator for reconciliation' })
    expect(approvalProblem(k.db, deps, op('usr_ada'), proposalRow(k.db, p.id)!, T0 + 2000)).toMatch(/never both proposes and approves/)
    expect(() => approveProposal(k.db, deps, op('usr_ada'), p.id, sign('usr_ada', approveChallenge(p.id)), T0 + 2000)).toThrow(/never both proposes and approves/)
    expect(rolesOf(k.db, deps.settings, 'usr_cam')).toEqual([])
  })

  it('refuses two accounts of one person: an approver whose identity check is of the proposer', () => {
    person('usr_ada2', 'ADA  admin', '1980-01-01') // the same person by name and date of birth, written differently
    deps = { ...deps, settings: opsSettings({ QED_OPS_ADMINS: 'usr_ada,usr_ben,usr_ada2' }) }
    const p = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'support' }, why: 'New support operator starting today' })
    expect(() => approveProposal(k.db, deps, op('usr_ada2'), p.id, sign('usr_ada2', approveChallenge(p.id)), T0 + 2000)).toThrow(/one person by your identity checks/)
  })

  it('refuses a signature made over the other step\'s challenge, by another passkey, or for another proposal', () => {
    const p = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'support' }, why: 'New support operator starting today' })
    // the approver signs the PROPOSE challenge: it can never stand for an approval
    expect(() => approveProposal(k.db, deps, op('usr_ben'), p.id, sign('usr_ben', p.challenge), T0 + 2000)).toThrow(/another challenge/)
    // the proposer's own stored assertion presented as an approval
    expect(() => approveProposal(k.db, deps, op('usr_ben'), p.id, JSON.parse(proposalRow(k.db, p.id)!.proposer_assertion), T0 + 2000)).toThrow(/another passkey than the one recorded at enrolment/)
    // a second passkey of the approver's, not the enrolled one
    const other = testPasskey(k.db, 'usr_ben', T0, { fresh: true })
    const a = assertionFrom(other.get({ challenge: b64u(approveChallenge(p.id)), rpId: RP.rpId }, { origin: RP.origin }))
    expect(() => approveProposal(k.db, deps, op('usr_ben'), p.id, a, T0 + 2000)).toThrow(/another passkey than the one recorded at enrolment/)
    // a signature for another proposal's challenge
    const q = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'finance' }, why: 'Finance operator for reconciliation' })
    expect(() => approveProposal(k.db, deps, op('usr_ben'), p.id, sign('usr_ben', approveChallenge(q.id)), T0 + 2000)).toThrow(/another challenge/)
    expect(proposalRow(k.db, p.id)!.state).toBe('open')
  })

  it('a proposal whose document changed after it was signed proves nothing and cannot be approved', () => {
    const p = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'support' }, why: 'New support operator starting today' })
    k.db.run('UPDATE ops_proposals SET body = replace(body, ?, ?) WHERE id = ?', '"support"', '"compliance"', p.id)
    expect(proposalProof(k.db, proposalRow(k.db, p.id)!)).toEqual(['its document does not match its hash'])
    expect(() => approveProposal(k.db, deps, op('usr_ben'), p.id, sign('usr_ben', approveChallenge(p.id)), T0 + 2000)).toThrow(/does not prove itself/)
    expect(rolesOf(k.db, deps.settings, 'usr_cam')).toEqual([])
  })

  it('a document and hash rewritten together still fail: the proposer\'s signature was over the old hash', () => {
    const p = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'support' }, why: 'New support operator starting today' })
    const forged = p.body.replace('"support"', '"compliance"')
    k.db.run('UPDATE ops_proposals SET body = ?, doc_hash = ? WHERE id = ?', forged, createHash('sha256').update(forged).digest('hex'), p.id)
    expect(proposalProof(k.db, proposalRow(k.db, p.id)!).join(' ')).toMatch(/proposer's signature does not count: it was made over another challenge/)
  })

  it('expires after 24 hours: it can no longer be approved, and the expiry is in the chain', () => {
    const p = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'support' }, why: 'New support operator starting today' })
    const late = T0 + 1000 + PROPOSAL_TTL_MS + 1
    expect(() => approveProposal(k.db, deps, op('usr_ben'), p.id, sign('usr_ben', approveChallenge(p.id)), late)).toThrow(/expired/)
    expect(expireProposals(k.db, late)).toBe(1)
    expect(proposalRow(k.db, p.id)!.state).toBe('expired')
    expect(opsAuditRows(k.db).at(-1)!.action).toBe('ops.proposal.expire')
  })

  it('a role that may not approve the kind is refused; a role that may not propose cannot draft', () => {
    const p = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'support' }, why: 'New support operator starting today' })
    approveProposal(k.db, deps, op('usr_ben'), p.id, sign('usr_ben', approveChallenge(p.id)), T0 + 2000)
    // Cam (support) may neither propose nor approve role grants
    person('usr_dee', 'Dee Next', '1992-04-04')
    expect(() => draftProposal(k.db, deps, op('usr_cam'), { kind: 'grant-role', target: 'operator:usr_dee', params: { role: 'support' }, why: 'Another support operator' }, T0 + 3000)).toThrow(/may not propose/)
    const q = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_dee', params: { role: 'support' }, why: 'Another support operator' }, T0 + 3000)
    expect(approvalProblem(k.db, deps, op('usr_cam'), proposalRow(k.db, q.id)!, T0 + 4000)).toMatch(/may not approve/)
  })

  it('never about oneself: an admin cannot propose a role for themselves', () => {
    expect(() => draftProposal(k.db, deps, op('usr_ada'), { kind: 'grant-role', target: 'operator:usr_ada', params: { role: 'finance' }, why: 'I would like finance too' }, T0)).toThrow(/about themselves/)
  })

  it('enrolment into the console comes only after a passed identity check (RR-8.2)', () => {
    person('usr_eve', 'Eve Unchecked', '1993-05-05', { verified: false })
    expect(() => draftProposal(k.db, deps, op('usr_ada'), { kind: 'grant-role', target: 'operator:usr_eve', params: { role: 'support' }, why: 'Support operator without a check' }, T0)).toThrow(/identity check has not passed \(no identity check has been recorded/)
    // a check that passed below the operator tier does not count either
    recordOperatorCheck(k.db, 'usr_eve', { provider: 'simulator', checkRef: 'chk_eve', state: 'verified', tier: 'document', attributes: [{ name: 'legal-name', value: 'Eve Unchecked', verifiedAt: T0 }, { name: 'date-of-birth', value: '1993-05-05', verifiedAt: T0 }], decidedAt: T0 }, T0)
    expect(() => draftProposal(k.db, deps, op('usr_ada'), { kind: 'grant-role', target: 'operator:usr_eve', params: { role: 'support' }, why: 'Support operator without a check' }, T0)).toThrow(/document and a liveness check/)
    // and a person the owner did not list cannot be given a role at all
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_zed', 'zed', 'Zed', 'x', T0)
    expect(() => draftProposal(k.db, deps, op('usr_ada'), { kind: 'grant-role', target: 'operator:usr_zed', params: { role: 'support' }, why: 'Somebody not on the list' }, T0)).toThrow(/owner's list does not name them/)
  })

  it('removes an operator under four eyes; the admin role from the owner\'s configuration is not removed in the console', () => {
    const g = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'support' }, why: 'New support operator starting today' })
    approveProposal(k.db, deps, op('usr_ben'), g.id, sign('usr_ben', approveChallenge(g.id)), T0 + 2000)
    const r = propose('usr_ben', { kind: 'remove-operator', target: 'operator:usr_cam', why: 'Left the support team today' }, T0 + 3000)
    expect(approveProposal(k.db, deps, op('usr_ada'), r.id, sign('usr_ada', approveChallenge(r.id)), T0 + 4000)).toMatchObject({ state: 'applied', outcome: expect.stringMatching(/1 role/) })
    expect(rolesOf(k.db, deps.settings, 'usr_cam')).toEqual([])
    expect(standing(k.db, dir, deps.settings, 'usr_cam').missing).toEqual(['role'])
    person('usr_fay', 'Fay Admin', '1985-06-06')
    deps = { ...deps, settings: opsSettings({ QED_OPS_ADMINS: 'usr_ada,usr_ben,usr_fay' }) }
    expect(() => draftProposal(k.db, deps, op('usr_ada'), { kind: 'remove-operator', target: 'operator:usr_fay', why: 'Try to remove a configured admin' }, T0 + 5000)).toThrow(/owner's configuration/)
  })

  it('an approval whose effect no longer holds is recorded as refused, with the reason, and changes nothing else', () => {
    const p1 = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'support' }, why: 'New support operator starting today' })
    const p2 = propose('usr_ben', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'support' }, why: 'Same grant, proposed twice by mistake' })
    approveProposal(k.db, deps, op('usr_ben'), p1.id, sign('usr_ben', approveChallenge(p1.id)), T0 + 2000)
    const out = approveProposal(k.db, deps, op('usr_ada'), p2.id, sign('usr_ada', approveChallenge(p2.id)), T0 + 3000)
    expect(out).toMatchObject({ state: 'refused', outcome: expect.stringMatching(/already holds/) })
    expect(grantsOf(k.db, 'usr_cam')).toHaveLength(1)
    expect(opsAuditRows(k.db).at(-1)!.action).toBe('ops.proposal.refused')
    expect(verifyOpsAudit(k.db).ok).toBe(true)
  })

  it('kinds whose module is not in this build are refused with the lane that brings them; recovery names the owner\'s switch', () => {
    person('usr_fin', 'Fin Ance', '1975-07-07')
    grantRole(k.db, deps, keys, ['usr_ada', 'usr_ben'], 'usr_fin', 'finance', T0)
    expect(() => draftProposal(k.db, deps, op('usr_fin'), { kind: 'outbox-settle', target: 'outbox:x', why: 'Settle a call in doubt' }, T0)).toThrow(/Outbox page/)
    expect(() => draftProposal(k.db, deps, op('usr_fin'), { kind: 'compensation', target: 'entry:x', why: 'Correct the house books' }, T0)).toThrow(/LEDGER lane/)
    grantRole(k.db, deps, keys, ['usr_ada', 'usr_ben'], 'usr_fin', 'support', T0)
    expect(() => draftProposal(k.db, deps, op('usr_fin'), { kind: 'assisted-recovery', target: 'person:x', why: 'Help a locked-out customer' }, T0)).toThrow(/switched off.*security and legal review/)
  })

  it('withdrawing: its proposer or an admin; never another operator', () => {
    const p = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'support' }, why: 'New support operator starting today' })
    grantRole(k.db, deps, keys, ['usr_ada', 'usr_ben'], 'usr_cam', 'finance', T0)
    expect(() => withdrawProposal(k.db, op('usr_cam'), p.id, 'Not mine to withdraw', T0 + 2000)).toThrow(/proposer or an admin/)
    expect(withdrawProposal(k.db, op('usr_ada'), p.id, 'Proposed by mistake', T0 + 2000).state).toBe('withdrawn')
    expect(() => approveProposal(k.db, deps, op('usr_ben'), p.id, sign('usr_ben', approveChallenge(p.id)), T0 + 3000)).toThrow(/withdrawn, not open/)
  })

  it('the queue shows each operator the kinds their roles propose or approve, with whether they may approve and the proof', () => {
    const p = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'support' }, why: 'New support operator starting today' })
    const ben = proposalsFor(k.db, deps, op('usr_ben'), T0 + 2000)
    expect(ben).toHaveLength(1)
    expect(ben[0]).toMatchObject({ id: p.id, cannotApprove: null, mine: false, proof: [] })
    expect(proposalsFor(k.db, deps, op('usr_ada'), T0 + 2000)[0]).toMatchObject({ mine: true, cannotApprove: expect.stringMatching(/never both/) })
  })

  it('a role rests on its proposal\'s two signatures: a grant row written by hand gives nothing, nor one whose proposal was altered', () => {
    k.db.run(`INSERT INTO ops_roles (id, person_id, role, granted_at, granted_by) VALUES ('opr_forged', 'usr_cam', 'compliance', ?, 'nothing')`, T0)
    expect(rolesOf(k.db, deps.settings, 'usr_cam')).toEqual([])
    // a real proposal for another role does not stand behind a forged row that names it
    const real = grantRole(k.db, deps, keys, ['usr_ada', 'usr_ben'], 'usr_cam', 'support', T0)
    k.db.run(`INSERT INTO ops_roles (id, person_id, role, granted_at, granted_by) VALUES ('opr_forged2', 'usr_cam', 'finance', ?, ?)`, T0, real)
    expect(rolesOf(k.db, deps.settings, 'usr_cam')).toEqual(['support'])
    // the proposal altered after it was approved: the grant it stood behind stops counting
    k.db.run('UPDATE ops_proposals SET body = replace(body, ?, ?) WHERE id = ?', 'Test grant', 'Changed grant', real)
    expect(rolesOf(k.db, deps.settings, 'usr_cam')).toEqual([])
    expect(standing(k.db, dir, deps.settings, 'usr_cam').missing).toEqual(['role'])
  })

  it('a removal ends a role for good: the row edited back, or a new row naming the old grant, gives nothing; a grant signed after it counts', () => {
    const g1 = grantRole(k.db, deps, keys, ['usr_ada', 'usr_ben'], 'usr_cam', 'support', T0 + 10)
    const r = propose('usr_ben', { kind: 'remove-operator', target: 'operator:usr_cam', params: { role: 'support' }, why: 'Moved to another team today' }, T0 + 20)
    expect(approveProposal(k.db, deps, op('usr_ada'), r.id, sign('usr_ada', approveChallenge(r.id)), T0 + 30).state).toBe('applied')
    expect(rolesOf(k.db, deps.settings, 'usr_cam')).toEqual([])
    k.db.run('UPDATE ops_roles SET removed_at = NULL, removed_by = NULL WHERE granted_by = ?', g1)
    k.db.run(`INSERT INTO ops_roles (id, person_id, role, granted_at, granted_by) VALUES ('opr_again', 'usr_cam', 'support', ?, ?)`, T0 + 40, g1)
    expect(rolesOf(k.db, deps.settings, 'usr_cam')).toEqual([])
    expect(allGrants(k.db).filter((g) => g.personId === 'usr_cam')).toEqual([])
    grantRole(k.db, deps, keys, ['usr_ada', 'usr_ben'], 'usr_cam', 'support', T0 + 50)
    expect(rolesOf(k.db, deps.settings, 'usr_cam')).toEqual(['support'])
  })

  it('a grant drafted before a removal of every role, approved after it, is refused rather than applied and not counted', () => {
    grantRole(k.db, deps, keys, ['usr_ada', 'usr_ben'], 'usr_cam', 'support', T0 + 10)
    const g2 = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'finance' }, why: 'Cover for the finance desk this month' }, T0 + 20)
    const r = propose('usr_ben', { kind: 'remove-operator', target: 'operator:usr_cam', why: 'Leaving the company at the end of today' }, T0 + 30)
    expect(approveProposal(k.db, deps, op('usr_ada'), r.id, sign('usr_ada', approveChallenge(r.id)), T0 + 40).state).toBe('applied')
    expect(approveProposal(k.db, deps, op('usr_ben'), g2.id, sign('usr_ben', approveChallenge(g2.id)), T0 + 50)).toMatchObject({ state: 'refused', outcome: expect.stringMatching(/signed after this proposal was drafted/) })
    expect(rolesOf(k.db, deps.settings, 'usr_cam')).toEqual([])
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM ops_roles WHERE person_id = 'usr_cam' AND removed_at IS NULL")!.n).toBe(0)
    expect(verifyOpsAudit(k.db).ok).toBe(true)
  })

  it('a member of the household concerned is concerned; an outsider is not', () => {
    expect(concerned(k.db, k.userId, k.userId)).toBe(true)
    k.db.run(`INSERT INTO memberships (workspace_id, person_id, role, created_at) VALUES (?, 'usr_ben', 'viewer', ?)`, k.userId, T0)
    expect(concerned(k.db, 'usr_ben', k.userId)).toBe(true)
    expect(concerned(k.db, 'usr_ada', k.userId)).toBe(false)
    k.db.run(`UPDATE memberships SET removed_at = ? WHERE workspace_id = ? AND person_id = 'usr_ben'`, T0 + 1, k.userId)
    expect(concerned(k.db, 'usr_ben', k.userId)).toBe(false)
  })

  it('no tipping off: a household\'s export holds no proposal and no row of the operators\' log', () => {
    const p = propose('usr_ada', { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'support' }, why: `Support operator; mentions ${k.userId} in passing` })
    const x = exportPerson(k.db, k.userId, T0 + 5000)
    for (const t of ['ops_proposals', 'ops_roles', 'ops_identity']) expect(x.counts[t] ?? 0, t).toBe(0)
    const out = JSON.stringify(x)
    expect(out).not.toContain(p.id)
    expect(out).not.toContain('proposal.open')
    expect(out).not.toContain('mentions')
    // the operator's own export holds the proposal they made
    expect(exportPerson(k.db, 'usr_ada', T0 + 5000).counts.ops_proposals).toBe(1)
  })

  it('the console refuses a password session and a session signed in with a passkey that only signs in', () => {
    const op1 = requireOperator.bind(null, k.db, dir, deps.settings)
    const base = { userId: 'usr_ada', csrf: 'c', sessionHash: 'h', stepUpFresh: false, passwordStepUpFresh: false, expiresAt: T0 + 1e9, workspaceId: 'usr_ada' }
    expect(() => op1({ ...base, authMethod: 'password', credentialId: null }, 'usr_ada')).toThrow(/passkey that can approve/)
    expect(() => op1({ ...base, authMethod: 'passkey', credentialId: enrolled.usr_ada!, signinOnly: true }, 'usr_ada')).toThrow(/passkey that can approve/)
    expect(op1({ ...base, authMethod: 'passkey', credentialId: enrolled.usr_ada! }, 'usr_ada').roles).toEqual(['admin'])
    // the household (not listed) is refused in words that say nothing of the console's rules
    expect(() => op1({ ...base, userId: k.userId, authMethod: 'passkey', credentialId: null }, k.userId)).toThrow(/open only to QED's operators/)
  })
})
