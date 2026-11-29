/**
 * R15 FIN-B re-review of F-1 on the merged tree (claude/r14 at 5dedaf7f or later), 28 Nov 2026: an approval counts only if
 * its stored passkey assertion verifies (server/approval-proof.ts), wherever money or authority moves on it. A same-model-family
 * reviewer's tests, not the author's; a failing test is a finding and is left failing.
 *
 * Each attack writes the database as a writer of it could (a compromised API process holds it open read-write) and asks the
 * one proof function the API's signing path and the engine both use. "LIMIT" tests pin a limit the author states, so that it
 * cannot widen unseen.
 *
 *   npx vitest run server/approval-proof.r15-review.test.ts --maxWorkers=1
 *
 * QED_R15_SEED=1 skips the forgery in AP1 (the approval keeps its own assertion), to show AP1 can pass.
 */
import { describe, expect, it } from 'vitest'
import { createApproval } from './approvals.ts'
import { approvalProof, approvalProofById, expectedRelyingParty } from './approval-proof.ts'
import { j } from './core.ts'
import { approvalChallenge, NEW_PASSKEY_LIMIT_PAISE } from './passkeys.ts'
import { makeKit, settle, type Kit } from './testkit.ts'
import { approvalEvidence, approveWithPasskey, testPasskey } from './test-passkey.ts'
import { SoftAuthenticator } from './softauthn.ts'
import { getAction } from './execute.ts'
import { submitApprovedAction } from './owner.ts'
import { sha256hex } from './receipts.ts'

const SEED = process.env.QED_R15_SEED === '1'
type Row = Parameters<typeof approvalProof>[1]
const row = (k: Kit, id: string) => k.db.get<Row>('SELECT * FROM approvals WHERE id = ?', id)!
const doc = (eid: string, amount: string) => JSON.stringify({ v: 1, economicId: eid, action: { kind: 'payment', venue: 'paper-rail', params: { payeeHandle: 'landlord@upi', payeeName: 'Landlord', amount, purpose: 'spend' } }, sizePaise: Number(amount) })
const ask = (k: Kit, eid: string, amount = '500000') => createApproval(k.db, k.userId, { purpose: 'action', subject: `action:${eid}`, document: doc(eid, amount) }, k.clock.now())
/** A writer of the database confirms an approval itself, with evidence it chooses (one signature row). */
function forge(k: Kit, approvalId: string, credentialId: string, evidence: unknown, signedAt = k.clock.now(), personId = k.userId): void {
  k.db.run(`UPDATE approvals SET confirmed_at = ?, method = 'passkey', evidence_json = ? WHERE id = ?`, signedAt, j(evidence), approvalId)
  k.db.run('INSERT INTO approval_signatures (approval_id, person_id, credential_id, evidence_json, signed_at) VALUES (?, ?, ?, ?, ?)', approvalId, personId, credentialId, j(evidence), signedAt)
}
/** An assertion by `auth` over approvalChallenge(id, hash), with parts of the client data or flags chosen by the attacker. */
function assertion(k: Kit, auth: SoftAuthenticator, id: string, docHash: string, o: { origin?: string; type?: string } = {}): Record<string, unknown> {
  const rp = expectedRelyingParty(k.db)
  const challenge = Buffer.from(approvalChallenge(id, docHash)).toString('base64url')
  const r = auth.get({ challenge, rpId: rp.id }, { origin: o.origin ?? rp.origins[0]!, ...(o.type ? { type: o.type } : {}) }) as { response: { authenticatorData: string; clientDataJSON: string; signature: string } }
  return { credentialId: auth.id, challenge, authenticatorData: r.response.authenticatorData, clientDataJSON: r.response.clientDataJSON, signature: r.response.signature }
}
const verdict = (k: Kit, id: string) => approvalProof(k.db, row(k, id))

describe('R15 re-review of F-1: forged, replayed and borrowed approvals', () => {
  it('controls: an approval signed through the API\'s path is proven; an unconfirmed one is not', () => {
    const k = makeKit(); const a = ask(k, 'c1')
    expect(verdict(k, a.id).ok).toBe(false)
    approveWithPasskey(k.db, k.userId, a.id, k.clock.now())
    expect(verdict(k, a.id).ok).toBe(true)
  })

  it('AP1: another approval\'s genuine assertion, copied onto this one', () => {
    const k = makeKit(); const x = ask(k, 'x', '100000'); const y = ask(k, 'y', '900000')
    approveWithPasskey(k.db, k.userId, x.id, k.clock.now())
    const auth = testPasskey(k.db, k.userId, k.clock.now())
    forge(k, y.id, auth.id, SEED ? approvalEvidence(k.db, y, auth) : JSON.parse(k.db.get<{ e: string }>('SELECT evidence_json e FROM approval_signatures WHERE approval_id = ?', x.id)!.e))
    expect(verdict(k, y.id).ok).toBe(SEED)
  })

  it('AP2: another account\'s passkey, and an origin QED does not serve', () => {
    const k = makeKit()
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_other', 'other', 'Other', '!', k.clock.now())
    const theirs = testPasskey(k.db, 'usr_other', k.clock.now())
    const a = ask(k, 'ap2a'); forge(k, a.id, theirs.id, assertion(k, theirs, a.id, a.doc_hash), k.clock.now(), 'usr_other')
    expect(verdict(k, a.id)).toMatchObject({ ok: false })
    const mine = testPasskey(k.db, k.userId, k.clock.now())
    const b = ask(k, 'ap2b'); forge(k, b.id, mine.id, assertion(k, mine, b.id, b.doc_hash, { origin: 'https://evil.example' }))
    expect(verdict(k, b.id).detail).toMatch(/not an origin QED accepts/)
  })

  it('AP3: a create ceremony\'s client data; a signature dated before the request; after its expiry', () => {
    const k = makeKit(); const auth = testPasskey(k.db, k.userId, k.clock.now())
    const a = ask(k, 'ap3a'); forge(k, a.id, auth.id, assertion(k, auth, a.id, a.doc_hash, { type: 'webauthn.create' }))
    expect(verdict(k, a.id).detail).toMatch(/not a passkey assertion/)
    const b = ask(k, 'ap3b'); forge(k, b.id, auth.id, assertion(k, auth, b.id, b.doc_hash), b.created_at - 1)
    expect(verdict(k, b.id).detail).toMatch(/outside the time/)
    const c = ask(k, 'ap3c'); forge(k, c.id, auth.id, assertion(k, auth, c.id, c.doc_hash), c.expires_at + 1)
    expect(verdict(k, c.id).ok).toBe(false)
  })

  it('AP4: the document changed after signing, with and without a new fingerprint', () => {
    const k = makeKit(); const a = ask(k, 'ap4', '100000')
    approveWithPasskey(k.db, k.userId, a.id, k.clock.now())
    k.db.run('UPDATE approvals SET document = ? WHERE id = ?', doc('ap4', '9000000'), a.id)
    expect(verdict(k, a.id).detail).toMatch(/fingerprint/)
    k.db.run('UPDATE approvals SET doc_hash = ? WHERE id = ?', sha256hex(doc('ap4', '9000000')), a.id)
    expect(verdict(k, a.id).detail).toMatch(/another challenge/)
  })

  it('AP5: a sign-in-only passkey (a recovery\'s), and a passkey in its first 24 hours above ₹10,000', () => {
    const k = makeKit()
    const rec = testPasskey(k.db, k.userId, k.clock.now(), { fresh: true })
    k.db.run(`UPDATE webauthn_credentials SET authority = 'signin' WHERE id = ?`, rec.id)
    const a = ask(k, 'ap5a'); forge(k, a.id, rec.id, assertion(k, rec, a.id, a.doc_hash))
    expect(verdict(k, a.id).detail).toMatch(/signs in only/)
    const fresh = testPasskey(k.db, k.userId, k.clock.now(), { fresh: true, addedAt: k.clock.now() - 1000 })
    k.db.run('UPDATE webauthn_credentials SET cool_off_until = ? WHERE id = ?', k.clock.now() + 86_400_000, fresh.id)
    const big = ask(k, 'ap5b', String(NEW_PASSKEY_LIMIT_PAISE + 1)); forge(k, big.id, fresh.id, assertion(k, fresh, big.id, big.doc_hash))
    const small = ask(k, 'ap5c', String(NEW_PASSKEY_LIMIT_PAISE)); forge(k, small.id, fresh.id, assertion(k, fresh, small.id, small.doc_hash))
    expect([verdict(k, big.id).ok, verdict(k, small.id).ok]).toEqual([false, true])
  })

  it('AP6: a request that needs two people, signed by one real member and one forged signature', () => {
    const k = makeKit(); const a = ask(k, 'ap6')
    k.db.run('UPDATE approvals SET required_signers = 2 WHERE id = ?', a.id)
    const auth = testPasskey(k.db, k.userId, k.clock.now())
    forge(k, a.id, auth.id, assertion(k, auth, a.id, a.doc_hash))
    // a second "signer": the same person under another id, and then a made-up credential id
    // a second "signer" the writer made up: a person row and a credential row exist (foreign keys), but no assertion by it
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_ghost', 'ghost', 'Ghost', '!', k.clock.now())
    const ghost = testPasskey(k.db, 'usr_ghost', k.clock.now())
    k.db.run('INSERT INTO approval_signatures (approval_id, person_id, credential_id, evidence_json, signed_at) VALUES (?, ?, ?, ?, ?)', a.id, 'usr_ghost', ghost.id, '{}', k.clock.now())
    expect(verdict(k, a.id).ok).toBe(false)
  })

  it('AP7 (was a finding; passes since D-225 at 0b762eee): a passkey suspended after it signed no longer proves what it signed', () => {
    // The as-of-signing rule is right for a payment sent within minutes; for an instruction it lets a passkey the owner has
    // since suspended as stolen keep authority it signed for, run after run, with no fresh signature and nothing telling
    // the owner which instructions rest on it.
    const k = makeKit(); const thief = testPasskey(k.db, k.userId, k.clock.now(), { fresh: true })
    const a = ask(k, 'ap7'); forge(k, a.id, thief.id, assertion(k, thief, a.id, a.doc_hash))
    expect(verdict(k, a.id).ok).toBe(true)
    k.db.run('UPDATE webauthn_credentials SET suspended_at = ? WHERE id = ?', k.clock.now() + 1000, thief.id)
    k.clock.advance(2000)
    expect(verdict(k, a.id).ok).toBe(false)
  })

  it('AP8 (LIMIT, pinned): a writer of the database who adds a credential row of its own key, dated a month back, is believed', () => {
    const k = makeKit()
    const planted = testPasskey(k.db, k.userId, k.clock.now(), { fresh: true, addedAt: k.clock.now() - 30 * 86_400_000 })
    const a = ask(k, 'ap8', '9000000'); forge(k, a.id, planted.id, assertion(k, planted, a.id, a.doc_hash))
    expect(verdict(k, a.id).ok).toBe(true) // stated in approval-proof.ts and SECURITY.md 8m; the chain path does not rest on this table
  })

  it('AP9 (was a finding; passes since R-2 at 0b762eee): a forged row submitted through the API\'s own action path is refused at submission, not left as a blocked action', async () => {
    const k = makeKit()
    k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at) VALUES (?, ?, ?, ?, ?, ?)', 'pye_l', k.userId, 'Landlord', 'landlord@upi', 'rent', k.clock.now() - 30 * 86_400_000)
    const a = ask(k, 'ap9')
    k.db.run(`UPDATE approvals SET confirmed_at = ?, method = 'passkey', evidence_json = '{}' WHERE id = ?`, k.clock.now(), a.id)
    let made: string | null = null
    try { made = submitApprovedAction(k.ctx, k.userId, a.id).id } catch { made = null }
    await settle(k)
    expect([made === null ? 'refused' : getAction(k.db, made)!.state, approvalProofById(k.db, k.userId, a.id).ok]).toEqual(['refused', false])
  })
})

