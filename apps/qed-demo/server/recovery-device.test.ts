/**
 * D-266 (R15 AUTHFIX round 5): a completed recovery stops nothing the account's other passkeys signed. After it, until answered,
 * the person is asked whether the device they recovered from is lost or stolen, shown what rests on each passkey the account had
 * before, and offered its suspension; "I still have it" is an answer; the answer is in the history. In memory, no network.
 *
 *   npx vitest run server/recovery-device.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import { sessionFor } from './auth.ts'
import { createApproval } from './approvals.ts'
import { openDb } from './core.ts'
import {
  acceptContact, answerRecoveryPrompt, beginRecoveryPasskey, beginSignup, finishRecoveryPasskey, finishSignup, issueContactCode, nominateContact,
  beginLogin, finishLogin, RECOVERY_DELAY_MS, RECOVERY_NO_CODE, recoveryPrompt, type RelyingParty, securityView, startRecovery, suspendPasskeyWithCode,
} from './passkeys.ts'
import { expectRelyingParty } from './approval-proof.ts'
import { SoftAuthenticator } from './softauthn.ts'
import { approvalEvidence } from './test-passkey.ts'
import { needsYou } from './views.ts'

const RP: RelyingParty = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] }
const META = { ip: '127.0.0.1', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) test' }
const T0 = Date.UTC(2026, 10, 20, 10, 0)
type Db = ReturnType<typeof openDb>

async function signup(db: Db, handle: string, now: number) {
  const auth = new SoftAuthenticator({ origin: RP.origins[0]! })
  const b = await beginSignup(db, RP, { handle, displayName: handle }, META.ip, now)
  return { auth, ...(await finishSignup(db, RP, { challengeId: b.challengeId, response: auth.create(b.options as never), passkeyName: `${handle}'s phone` }, META, now)) }
}
async function signin(db: Db, auth: SoftAuthenticator, now: number) {
  const b = await beginLogin(db, RP, now)
  return finishLogin(db, RP, { challengeId: b.challengeId, response: auth.get(b.options as never) }, META, now)
}
/** Asha recovers her account with a saved code and her contact Ravi's code; her old phone's passkey signed a payment approval. */
async function recovered() {
  const db = openDb(':memory:')
  expectRelyingParty(db, RP)
  const asha = await signup(db, 'asha', T0), ravi = await signup(db, 'ravi', T0)
  const { linkId, effectiveAt } = nominateContact(db, sessionFor(db, asha.session.token, T0)!, 'ravi', T0)
  acceptContact(db, sessionFor(db, ravi.session.token, T0)!, linkId, T0)
  const t = effectiveAt + 1
  const oldCred = db.get<{ id: string }>('SELECT id FROM webauthn_credentials WHERE person_id = ?', asha.personId)!.id
  // something the old phone's passkey signed
  const ap = createApproval(db, asha.personId, { purpose: 'action', subject: 'action:x', document: '{"v":2,"what":"Payment to Ravi Kumar"}', requiresStepUp: false }, t)
  db.run(`INSERT INTO approval_signatures (approval_id, person_id, credential_id, evidence_json, signed_at) VALUES (?, ?, ?, ?, ?)`, ap.id, asha.personId, oldCred, JSON.stringify(approvalEvidence(db, ap, asha.auth)), t)
  db.run(`UPDATE approvals SET confirmed_at = ?, consumed_at = ?, method = 'passkey' WHERE id = ?`, t, t, ap.id)
  // ... and put an instruction in force, which stays in force after the recovery
  db.run(`INSERT INTO programs (id, user_id, kind, pillar, title, state, live_version, origin, created_at, updated_at) VALUES ('prg_gold', ?, 'invest', 'grow', 'Monthly gold', 'active', 1, 'owner', ?, ?)`, asha.personId, t, t)
  db.run(`INSERT INTO program_versions (program_id, version, params_json, authority_json, analysis_json, document, content_hash, state, created_at, approval_id) VALUES ('prg_gold', 1, '{}', '{}', '{}', '{}', 'h', 'live', ?, ?)`, t, ap.id)
  const rs = await signin(db, ravi.auth, t)
  const { code } = issueContactCode(db, sessionFor(db, rs.token, t)!, linkId, t)
  const r = await startRecovery(db, { handle: 'asha', code: asha.recoveryCodes[0], contactCode: code }, META.ip, t)
  const later = t + RECOVERY_DELAY_MS
  const fresh = new SoftAuthenticator({ origin: RP.origins[0]! })
  const b = await beginRecoveryPasskey(db, RP, r.reference, later)
  const done = await finishRecoveryPasskey(db, RP, { challengeId: b.challengeId, response: fresh.create(b.options as never), passkeyName: 'New laptop' }, META, later)
  return { db, asha, oldCred, ap, later, done, requestId: r.requestId, session: sessionFor(db, done.session.token, later)! }
}

describe('D-266: after a recovery, is the old device lost or stolen?', () => {
  it('asks, with what rests on each old passkey, on Security and on Home, until it is answered; the answer is in the history', async () => {
    const { db, asha, oldCred, later, session, requestId } = await recovered()
    const p = recoveryPrompt(db, asha.personId, later)!
    expect(p).toMatchObject({ requestId, completedAt: later, codesLeft: 10, noCode: null })
    expect(p.passkeys.map((x) => [x.id, x.name, x.resting.map((y) => [y.kind, y.id])])).toEqual([[oldCred, "asha's phone", [['instruction', 'prg_gold']]]])
    expect((securityView(db, session, later) as { recoveryDevice: unknown }).recoveryDevice).toEqual(p)
    expect(needsYou(db, asha.personId, later).find((n) => n.type === 'recovery-device')).toMatchObject({ id: requestId, href: '/security#recovery-device', title: 'Is the device you recovered from lost or stolen?' })
    // at the next sign-in it is still asked; an answer it does not know is refused, and nothing is recorded
    expect(recoveryPrompt(db, asha.personId, later + 60_000)).not.toBeNull()
    expect(() => answerRecoveryPrompt(db, session, { requestId, answer: 'maybe' }, later)).toThrow(/lost, stolen, or still with you/)
    expect(answerRecoveryPrompt(db, session, { requestId, answer: 'still-have' }, later + 1000)).toEqual({ recorded: true, answer: 'still-have' })
    expect(db.get<{ d: string }>(`SELECT detail_json d FROM security_events WHERE person_id = ? AND kind = 'recovery-device-answer'`, asha.personId)?.d).toMatch(/"answer":"still-have"/)
    expect(recoveryPrompt(db, asha.personId, later + 2000)).toBeNull()
    expect(needsYou(db, asha.personId, later + 2000).some((n) => n.type === 'recovery-device')).toBe(false)
    // nothing was suspended for her: the old passkey and what it signed are as they were
    expect(db.get('SELECT suspended_at FROM webauthn_credentials WHERE id = ?', oldCred)).toEqual({ suspended_at: null })
    expect(() => answerRecoveryPrompt(db, session, { requestId, answer: 'lost' }, later + 3000)).toThrow(/no recovery waiting/)
  })

  it('the recovered passkey signs in only, so it cannot suspend the old one (pinned: the page says so and offers the pause); with no saved code left the words say what is left', async () => {
    const { db, asha, oldCred, later, session, done } = await recovered()
    await expect(suspendPasskeyWithCode(db, session, oldCred, done.recoveryCodes[0], later + 1000)).rejects.toMatchObject({ code: 'stepup_required' })
    db.run('UPDATE recovery_codes SET used_at = ? WHERE person_id = ?', later, asha.personId)
    expect(recoveryPrompt(db, asha.personId, later + 2000)).toMatchObject({ codesLeft: 0, noCode: RECOVERY_NO_CODE })
    expect(RECOVERY_NO_CODE).toMatch(/^You have no saved code left, and suspending a passkey needs one\. You can still ask to remove it/)
  })
})
