/**
 * Test only (R15 AUTHFIX, review F-1). Approvals in tests are given as the API gives them: a software passkey enrolled for
 * the person (server/softauthn.ts) signs approvalChallenge(id, doc_hash) for the relying party the database expects, and
 * the signature is accepted through signApproval, the API's own path, which runs the same check the engine runs before it
 * acts (server/approval-proof.ts). Until R15 the test kit wrote `method: 'session'` with no evidence, which the engine
 * accepted; it no longer does, so no test can rely on that shortcut.
 */
import { getApproval, signApproval, type Approval } from './approvals.ts'
import { expectedRelyingParty } from './approval-proof.ts'
import type { Db } from './core.ts'
import { approvalChallenge, storeCredential } from './passkeys.ts'
import { SoftAuthenticator } from './softauthn.ts'
import type { Role } from './workspaces.ts'

const keys = new WeakMap<Db, Map<string, SoftAuthenticator>>()

/** The person's software passkey, enrolled once (a month before `now`, so past its cool-off) with full authority. */
export function testPasskey(db: Db, personId: string, now: number, opts: { fresh?: boolean; addedAt?: number } = {}): SoftAuthenticator {
  let m = keys.get(db)
  if (!m) { m = new Map(); keys.set(db, m) }
  const have = m.get(personId)
  if (have && !opts.fresh) return have
  const rp = expectedRelyingParty(db)
  const auth = new SoftAuthenticator({ origin: rp.origins[0]!, rpId: rp.id })
  storeCredential(db, personId, { id: auth.id, publicKey: auth.publicKeyCose(), counter: 0 }, { deviceType: 'singleDevice', backedUp: false, aaguid: '00000000-0000-0000-0000-000000000000', name: 'Test passkey' }, opts.addedAt ?? now - 30 * 86_400_000)
  if (!opts.fresh || !have) m.set(personId, auth)
  return auth
}

/** The evidence the API stores for an approval signed by this passkey (server/api.ts, POST /api/approvals/:id/confirm). */
export function approvalEvidence(db: Db, a: Pick<Approval, 'id' | 'doc_hash'>, auth: SoftAuthenticator): Record<string, unknown> {
  const rp = expectedRelyingParty(db)
  const challenge = Buffer.from(approvalChallenge(a.id, a.doc_hash)).toString('base64url')
  const r = auth.get({ challenge, rpId: rp.id }, { origin: rp.origins[0]! }) as { response: { authenticatorData: string; clientDataJSON: string; signature: string } }
  return { credentialId: auth.id, challenge, authenticatorData: r.response.authenticatorData, clientDataJSON: r.response.clientDataJSON, signature: r.response.signature }
}

/**
 * Approve with the person's passkey, through signApproval as the API does. `personId` defaults to the workspace itself (a
 * person's own household). Returns the approval as stored.
 */
export function approveWithPasskey(db: Db, workspaceId: string, approvalId: string, now: number, opts: { personId?: string; role?: Role; auth?: SoftAuthenticator } = {}): Approval {
  const personId = opts.personId ?? workspaceId
  const a = getApproval(db, workspaceId, approvalId)
  if (!a) throw new Error(`approval ${approvalId} not found`)
  const auth = opts.auth ?? testPasskey(db, personId, now)
  signApproval(db, workspaceId, approvalId, { personId, role: opts.role ?? 'owner', credentialId: auth.id, evidence: approvalEvidence(db, a, auth), sessionHash: 'test-session' }, a.doc_hash, now)
  return getApproval(db, workspaceId, approvalId)!
}

/** A member's signature as the confirm route passes it to signApproval: a real assertion by the member's software passkey. */
export function passkeySignature(db: Db, workspaceId: string, approvalId: string, personId: string, role: Role, now: number): { personId: string; role: Role; credentialId: string; evidence: unknown; sessionHash: string } {
  const a = getApproval(db, workspaceId, approvalId)
  if (!a) throw new Error(`approval ${approvalId} not found`)
  const auth = testPasskey(db, personId, now)
  return { personId, role, credentialId: auth.id, evidence: approvalEvidence(db, a, auth), sessionHash: 'h'.repeat(64) }
}

/** Members who may sign, added to a workspace a month before `now` (for requests that need several people's signatures). */
export function testSigners(db: Db, workspaceId: string, count: number, now: number): string[] {
  return Array.from({ length: count }, (_, i) => {
    const id = `${workspaceId}_signer${i + 1}`
    db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES (?, ?, ?, 'x', ?, 'person') ON CONFLICT DO NOTHING`, id, id.toLowerCase(), `Signer ${i + 1}`, now - 30 * 86_400_000)
    db.run(`INSERT INTO memberships (workspace_id, person_id, role, created_at, added_by) VALUES (?, ?, 'approver', ?, 'test') ON CONFLICT DO NOTHING`, workspaceId, id, now - 30 * 86_400_000)
    return id
  })
}

/**
 * For tests that rewrite a signed document to stand for one signed under an earlier format (a version "signed before R15"):
 * the approval is given the rewritten document, and its stored signature is replaced by a real assertion over the new terms,
 * as the owner would have signed them then. The engine's check then reads that approval as it reads any other.
 */
export function resignWithPasskey(db: Db, workspaceId: string, approvalId: string, document: string, docHash: string, now: number, personId = workspaceId): void {
  db.run('UPDATE approvals SET document = ?, doc_hash = ? WHERE id = ? AND user_id = ?', document, docHash, approvalId, workspaceId)
  const a = getApproval(db, workspaceId, approvalId)!
  const auth = testPasskey(db, personId, now)
  const evidence = JSON.stringify(approvalEvidence(db, a, auth))
  db.run('UPDATE approval_signatures SET credential_id = ?, evidence_json = ? WHERE approval_id = ? AND person_id = ?', auth.id, evidence, approvalId, personId)
  db.run('UPDATE approvals SET evidence_json = ? WHERE id = ?', evidence, approvalId)
}
