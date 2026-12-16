/**
 * R17 OPS: the console's handlers, end to end through the API's own passkey re-authentication (beginReauth, finishReauth), with software
 * passkeys and a directory standing in for the money mode's enrolment. Every answer is scanned for secrets: no role ever sees a passkey's
 * key, a password hash, a session token or a code.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import type { Session } from '../auth.ts'
import { type Config, type Db, loadConfig } from '../core.ts'
import type { SoftAuthenticator } from '../softauthn.ts'
import { testPasskey } from '../test-passkey.ts'
import { makeKit, T0, type Kit } from '../testkit.ts'
import type { OperatorDirectory } from './access.ts'
import { opsAuditRows, verifyOpsAudit } from './audit-chain.ts'
import { type OpsReq, opsHandlers } from './http.ts'
import { recordOperatorCheck } from './identity.ts'
import { grantRole } from './ops.fixtures.ts'
import { opsSettings } from './roles.ts'

const RP = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] }

describe('the console\'s handlers', () => {
  let k: Kit, keys: Record<string, SoftAuthenticator>, enrolled: Record<string, string>, listedOnly: Set<string>
  let now: number
  const answers: unknown[] = []
  const cfg: Config = loadConfig({ QED_DB: ':memory:' })
  const dir: OperatorDirectory = { listed: (p) => p in enrolled || listedOnly.has(p), enrolment: (_db: Db, p: string) => (enrolled[p] ? { credentialId: enrolled[p]!, enrolledAt: T0 } : null) }
  const h = opsHandlers({ directory: () => dir, settings: () => opsSettings({ QED_OPS_ADMINS: 'usr_ada,usr_ben' }) })
  const person = (id: string, name: string, born: string, opts: { enrol?: boolean } = {}): void => {
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, id.replace('usr_', ''), name, 'scrypt$secret-hash-of-a-password', T0)
    keys[id] = testPasskey(k.db, id, T0)
    if (opts.enrol !== false) enrolled[id] = keys[id]!.id
    recordOperatorCheck(k.db, id, { provider: 'simulator', checkRef: `chk_${id}`, state: 'verified', tier: 'document-and-liveness', attributes: [{ name: 'legal-name', value: name, verifiedAt: T0 }, { name: 'date-of-birth', value: born, verifiedAt: T0 }], decidedAt: T0 }, T0)
  }
  const session = (id: string, over: Partial<Session> = {}): Session => ({ userId: id, csrf: 'csrf-token-secret', sessionHash: 'session-hash-secret', stepUpFresh: false, passwordStepUpFresh: false, expiresAt: T0 + 1e9, authMethod: 'passkey', credentialId: keys[id]?.id ?? null, workspaceId: id, ...over })
  const req = (id: string, extra: Partial<OpsReq> = {}): OpsReq => ({ ctx: k.ctx, cfg, db: k.db, now, personId: id, session: session(id), body: {}, query: new URLSearchParams(), params: [], ip: '127.0.0.1', rp: RP, ...extra })
  const call = async <T>(p: T | Promise<T>): Promise<T> => { const v = await p; answers.push(v); return v }

  beforeEach(() => {
    k = makeKit(); keys = {}; enrolled = {}; listedOnly = new Set(); now = T0 + 60_000
    person('usr_ada', 'Ada Admin', '1980-01-01'); person('usr_ben', 'Ben Admin', '1981-02-02'); person('usr_cam', 'Cam Candidate', '1990-03-03')
  })

  it('proposes and approves through the API\'s own passkey re-authentication; the chain records both; the answers hold no secret', async () => {
    const b = await call(h.proposeBegin(req('usr_ada', { body: { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'finance' }, why: 'Finance operator for reconciliation' } })))
    expect(b.proposal.body).toMatchObject({ kind: 'grant-role', target: 'operator:usr_cam', proposer: 'usr_ada' })
    const p = await call(h.propose(req('usr_ada', { body: { challengeId: b.challengeId, response: keys.usr_ada!.get(b.options as never) } })))
    expect(p.proposal).toMatchObject({ state: 'open', proof: [], mine: true })
    const ab = await call(h.approveBegin(req('usr_ben', { params: [p.proposal.id] })))
    const out = await call(h.approve(req('usr_ben', { params: [p.proposal.id], body: { challengeId: ab.challengeId, response: keys.usr_ben!.get(ab.options as never) } })))
    expect(out).toMatchObject({ state: 'applied' })
    expect(out.proposal.proof).toEqual([])
    const me = await call(h.me(req('usr_cam')))
    expect(me).toMatchObject({ operator: true, roles: ['finance'], sees: expect.arrayContaining(['outbox', 'breaks']) })
    expect(me.sees).not.toContain('households')
    const audit = await call(h.audit(req('usr_ada')))
    expect(audit.chain.ok).toBe(true)
    // newest first: this look at the log, then the approval, then the proposal
    expect(audit.rows.map((r: { action: string }) => r.action)).toEqual(['ops.audit.list', 'ops.proposal.applied', 'ops.proposal.open'])
    await call(h.operators(req('usr_ada')))
    await call(h.proposals(req('usr_ben')))
    await call(h.proposal(req('usr_ben', { params: [p.proposal.id] })))
    // no answer holds a passkey's key, a password hash, a session's token or hash, or a stored assertion's signature
    const all = JSON.stringify(answers)
    for (const id of Object.keys(keys)) {
      const pk = k.db.get<{ public_key: Uint8Array }>('SELECT public_key FROM webauthn_credentials WHERE id = ?', keys[id]!.id)!.public_key
      expect(all).not.toContain(Buffer.from(pk).toString('base64url'))
      expect(all).not.toContain(Buffer.from(pk).toString('hex'))
      expect(all).not.toContain(Buffer.from(pk).toString('base64'))
    }
    for (const secret of ['secret-hash-of-a-password', 'csrf-token-secret', 'session-hash-secret', 'public_key', 'pw_hash', 'code_hash', 'secret_hash', 'proposer_assertion', 'approver_assertion', 'signature']) expect(all, secret).not.toContain(secret)
  })

  it('a person on the owner\'s list who does not yet stand is told what is missing; anyone else is refused', async () => {
    listedOnly.add('usr_dee')
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_dee', 'dee', 'Dee', 'x', T0)
    keys.usr_dee = testPasskey(k.db, 'usr_dee', T0)
    expect(h.me(req('usr_dee'))).toMatchObject({ operator: false, missing: ['enrolled', 'identity', 'role'] })
    expect(() => h.me(req(k.userId))).toThrow(/open only to QED's operators/)
    expect(() => h.operators(req('usr_dee'))).toThrow(/open only to QED's operators/)
  })

  it('every list view is recorded, every time (no spacing); the chain stays whole', () => {
    h.operators(req('usr_ada')); h.operators(req('usr_ada'))
    now += 16 * 60_000
    h.operators(req('usr_ada'))
    expect(opsAuditRows(k.db).filter((r) => r.action === 'ops.operators.list')).toHaveLength(3)
    expect(verifyOpsAudit(k.db).ok).toBe(true)
  })

  it('a view the operator\'s roles do not include is refused and leaves no row in the audit log (nothing claims a look that never happened)', () => {
    const before = opsAuditRows(k.db).length
    expect(() => h.claims(req('usr_ada'))).toThrow(/do not include this view/)
    grantRole(k.db, { dir, settings: opsSettings({ QED_OPS_ADMINS: 'usr_ada,usr_ben' }) }, keys, ['usr_ada', 'usr_ben'], 'usr_cam', 'finance', T0)
    const granted = opsAuditRows(k.db).length
    expect(granted - before).toBe(2) // the grant's proposal and its approval, nothing else
    expect(() => h.recovery(req('usr_cam'))).toThrow(/do not include this view/)
    expect(() => h.operators(req('usr_cam'))).toThrow(/do not include this view/)
    expect(() => h.audit(req('usr_cam'))).toThrow(/do not include this view/)
    expect(opsAuditRows(k.db).length).toBe(granted)
  })

  it('support never sees the operators\' list or the audit log; finance never sees households', () => {
    grantRole(k.db, { dir, settings: opsSettings({ QED_OPS_ADMINS: 'usr_ada,usr_ben' }) }, keys, ['usr_ada', 'usr_ben'], 'usr_cam', 'support', T0)
    expect(() => h.operators(req('usr_cam'))).toThrow(/do not include this view/)
    expect(() => h.audit(req('usr_cam'))).toThrow(/do not include this view/)
  })

  it('approving begins only for an operator who may approve: the proposer is refused before any passkey prompt', async () => {
    const b = await h.proposeBegin(req('usr_ada', { body: { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'support' }, why: 'Support operator starting today' } }))
    const p = await h.propose(req('usr_ada', { body: { challengeId: b.challengeId, response: keys.usr_ada!.get(b.options as never) } }))
    await expect(h.approveBegin(req('usr_ada', { params: [p.proposal.id] }))).rejects.toThrow(/never both proposes and approves/)
    // a challenge issued to approve one proposal cannot approve another
    const b2 = await h.proposeBegin(req('usr_ada', { body: { kind: 'grant-role', target: 'operator:usr_cam', params: { role: 'finance' }, why: 'Finance operator as well' } }))
    const p2 = await h.propose(req('usr_ada', { body: { challengeId: b2.challengeId, response: keys.usr_ada!.get(b2.options as never) } }))
    const ab = await h.approveBegin(req('usr_ben', { params: [p.proposal.id] }))
    await expect(h.approve(req('usr_ben', { params: [p2.proposal.id], body: { challengeId: ab.challengeId, response: keys.usr_ben!.get(ab.options as never) } }))).rejects.toThrow(/not made to approve this proposal/)
  })
})
