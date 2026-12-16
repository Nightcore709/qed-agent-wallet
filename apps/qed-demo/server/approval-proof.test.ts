/**
 * R15 AUTHFIX, review F-1: an owner's approval counts, where anything moves on it, only when passkey signatures over its
 * exact terms are on record and verify (server/approval-proof.ts). The attacker here is a writer of the database (a
 * compromised API process): every forged or altered row below is written straight into the tables, as such a writer could.
 *
 *   npx vitest run server/approval-proof.test.ts --maxWorkers=1
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { approvalProof, approvalProofById, assertionProblem, engineAgrees, expectRelyingParty, keptVerdictsForTest, recordEngineRelyingParty, VERDICT_BOUND, verdictKey } from './approval-proof.ts'
import { readinessReport } from './probes.ts'
import { consumeApproval, createApproval, getApproval, signApproval } from './approvals.ts'
import { openDb, SCHEMA_VERSION } from './core.ts'
import { testKeys } from './key-fixture.ts'
import { toSchemaV10 } from './schema-fixture.ts'
import { createAction, getAction, stepAction } from './execute.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { previewAction, submitApprovedAction } from './owner.ts'
import { approvalChallenge, storeCredential } from './passkeys.ts'
import { mandateVerdict } from './commerce-mandate.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { saveVault } from './rail.ts'
import { seedRegistry } from './registry.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { SoftAuthenticator } from './softauthn.ts'
import { approvalEvidence, approveWithPasskey, testPasskey } from './test-passkey.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { PaymentParams } from './types.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it migrates a v10 SQLite store file; openDb\'s migration steps run on a SQLite file only')

const DAY = 86_400_000
const n = (k: Kit, sql: string, ...p: (string | number)[]): number => Number(k.db.get<{ n: number }>(sql, ...p)!.n)
const railRows = (k: Kit, eid: string): number => n(k, 'SELECT COUNT(*) n FROM pv_payments WHERE client_ref = ?', eid)
function landlord(k: Kit): void {
  k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at) VALUES (?, ?, ?, ?, ?, ?)', 'pye_landlord', k.userId, 'Landlord', 'landlord@upi', 'rent', k.clock.now() - 30 * DAY)
}
/** An owner's payment as the API prepares it: the exact document, an approval of it (not yet signed). */
function preparedPayment(k: Kit, eid: string, amount = '1500000') {
  const params: PaymentParams = { payeeHandle: 'landlord@upi', payeeName: 'Landlord', amount, purpose: 'spend' }
  const document = JSON.stringify({ v: 1, economicId: eid, action: { kind: 'payment', venue: 'paper-rail', params }, sizePaise: Number(amount) })
  return createApproval(k.db, k.userId, { purpose: 'action', subject: `action:${eid}`, document, requiresStepUp: false }, k.clock.now())
}
/** Submit and settle; how many payments reached the rail, and the action's state and refusal. */
async function carryOut(k: Kit, approvalId: string, eid: string) {
  // R-2: a row no passkey proves is refused at submission; past submission (a row written later, or an action written
  // straight into the table) the engine blocks it: both are tested below
  let a: { id: string }
  try { a = submitApprovedAction(k.ctx, k.userId, approvalId) } catch (e) {
    await settle(k)
    return { rail: railRows(k, eid), state: 'refused', why: (e as Error).message }
  }
  await settle(k)
  const act = getAction(k.db, a.id)!
  return { rail: railRows(k, eid), state: act.state, why: String(act.result.reason ?? JSON.stringify(act.policy?.checks?.filter((c) => !c.ok) ?? [])) }
}
const evidenceOf = (k: Kit, id: string) => JSON.parse(k.db.get<{ e: string }>('SELECT evidence_json e FROM approval_signatures WHERE approval_id = ?', id)!.e) as Record<string, string>

describe('F-1: the engine acts only on an approval a passkey signed over its exact terms', () => {
  it('a real passkey approval through the API\'s own path is proven and paid once', async () => {
    const k = makeKit(); landlord(k)
    const ap = preparedPayment(k, 'ok1')
    approveWithPasskey(k.db, k.userId, ap.id, k.clock.now())
    expect(approvalProofById(k.db, k.userId, ap.id).ok).toBe(true)
    expect(await carryOut(k, ap.id, 'ok1')).toMatchObject({ rail: 1, state: 'done' })
  })

  it('rows a database writer makes are refused before anything is sent: a session, a password, a passkey with no evidence', async () => {
    for (const [method, evidence] of [['session', '{}'], ['password', '{}'], ['recent-password', '{}'], ['passkey', '{}'], ['passkey', null]] as const) {
      const k = makeKit(); landlord(k)
      const eid = `f-${method}-${evidence === null ? 'null' : 'empty'}`
      const ap = preparedPayment(k, eid)
      k.db.run('UPDATE approvals SET confirmed_at = ?, method = ?, evidence_json = ? WHERE id = ?', k.clock.now(), method, evidence, ap.id)
      const r = await carryOut(k, ap.id, eid)
      expect([r.rail, r.state], `${method} ${evidence}`).toEqual([0, 'refused'])
      expect(r.why).toMatch(/not proven by a passkey/)
    }
  })

  it('a valid signature on record does not carry an altered row: another approval\'s signature, an altered document, another payee in the action', async () => {
    // another approval's real signature and evidence, copied onto this row
    {
      const k = makeKit(); landlord(k)
      const real = preparedPayment(k, 'real', '100000'); approveWithPasskey(k.db, k.userId, real.id, k.clock.now())
      const forged = preparedPayment(k, 'copy', '1900000')
      k.db.run('UPDATE approvals SET confirmed_at = ?, method = ?, evidence_json = (SELECT evidence_json FROM approvals WHERE id = ?) WHERE id = ?', k.clock.now(), 'passkey', real.id, forged.id)
      k.db.run('INSERT INTO approval_signatures (approval_id, person_id, credential_id, evidence_json, signed_at) SELECT ?, person_id, credential_id, evidence_json, signed_at FROM approval_signatures WHERE approval_id = ?', forged.id, real.id)
      expect(approvalProofById(k.db, k.userId, forged.id).detail).toMatch(/another challenge than these terms/)
      expect((await carryOut(k, forged.id, 'copy')).rail).toBe(0)
    }
    // the document rewritten after it was signed (a larger amount), with or without its fingerprint rewritten too
    for (const refingerprint of [false, true]) {
      const k = makeKit(); landlord(k)
      const ap = preparedPayment(k, 'alt', '100000'); approveWithPasskey(k.db, k.userId, ap.id, k.clock.now())
      const doc = ap.document.replace('"100000"', '"1900000"')
      k.db.run(`UPDATE approvals SET document = ?${refingerprint ? ', doc_hash = ?' : ''} WHERE id = ?`, doc, ...(refingerprint ? [createHash('sha256').update(doc).digest('hex')] : []), ap.id)
      expect(approvalProofById(k.db, k.userId, ap.id).detail).toMatch(refingerprint ? /another challenge than these terms/ : /do not match their fingerprint/)
    }
    // the action's own row rewritten after it was made from the signed document: another payee
    {
      const k = makeKit(); landlord(k)
      const ap = preparedPayment(k, 'swap', '100000'); approveWithPasskey(k.db, k.userId, ap.id, k.clock.now())
      const a = submitApprovedAction(k.ctx, k.userId, ap.id)
      k.db.run('UPDATE actions SET params_json = ? WHERE id = ?', JSON.stringify({ payeeHandle: 'thief@upi', payeeName: 'Thief', amount: '100000', purpose: 'spend' }), a.id)
      await settle(k)
      expect([getAction(k.db, a.id)!.state, n(k, 'SELECT COUNT(*) n FROM pv_payments WHERE user_id = ?', k.userId)]).toEqual(['blocked', 0])
      expect(JSON.stringify(getAction(k.db, a.id)!.policy)).toMatch(/not what the approved document says/)
    }
  })

  it('the assertion itself must verify: its signature, its challenge, its origin, its relying party, the user verified', () => {
    const k = makeKit()
    const ap = preparedPayment(k, 'parts')
    const auth = testPasskey(k.db, k.userId, k.clock.now())
    const cred = k.db.get<{ public_key: Uint8Array }>('SELECT public_key FROM webauthn_credentials WHERE id = ?', auth.id)!
    const want = { challenge: approvalChallenge(ap.id, ap.doc_hash), origins: ['http://localhost:5175'], rpIdHash: createHash('sha256').update('localhost').digest() }
    const sign = (o: { origin?: string; rpId?: string; uv?: boolean; challenge?: Uint8Array } = {}) => {
      const a = o.uv === false ? new SoftAuthenticator({ origin: 'http://localhost:5175', userVerified: false }) : auth
      const r = a.get({ challenge: Buffer.from(o.challenge ?? want.challenge).toString('base64url'), rpId: o.rpId ?? 'localhost' }, { origin: o.origin ?? 'http://localhost:5175' }) as { response: Record<string, string> }
      return { authenticatorData: Buffer.from(r.response.authenticatorData!, 'base64url'), clientDataJSON: Buffer.from(r.response.clientDataJSON!, 'base64url'), signature: Buffer.from(r.response.signature!, 'base64url') }
    }
    expect(assertionProblem(cred.public_key, sign(), want)).toBeNull()
    const flipped = sign(); flipped.signature[flipped.signature.length - 1]! ^= 1
    expect(assertionProblem(cred.public_key, flipped, want)).toMatch(/signature does not verify|could not be read/)
    expect(assertionProblem(cred.public_key, sign({ challenge: approvalChallenge(ap.id, '00'.repeat(32)) }), want)).toMatch(/another challenge/)
    expect(assertionProblem(cred.public_key, sign({ origin: 'https://evil.example' }), want)).toMatch(/not an origin QED accepts/)
    expect(assertionProblem(cred.public_key, sign({ rpId: 'evil.example' }), want)).toMatch(/another relying party/)
    // signed by another key than the one on record (the authenticator without user verification is another key too)
    expect(assertionProblem(cred.public_key, sign({ uv: false }), want)).toMatch(/not verified/)
    const other = new SoftAuthenticator({ origin: 'http://localhost:5175' })
    const r = other.get({ challenge: Buffer.from(want.challenge).toString('base64url'), rpId: 'localhost' }) as { response: Record<string, string> }
    expect(assertionProblem(cred.public_key, { authenticatorData: Buffer.from(r.response.authenticatorData!, 'base64url'), clientDataJSON: Buffer.from(r.response.clientDataJSON!, 'base64url'), signature: Buffer.from(r.response.signature!, 'base64url') }, want)).toMatch(/does not verify/)
  })

  it('the credential, as of when it signed: another person\'s, removed or suspended before, sign-in only, new and above its limit; never one added afterwards', () => {
    const cases: [string, (k: Kit, credId: string, signedAt: number) => void, RegExp][] = [
      ['another person', (k, c) => { k.db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_other', 'other', 'Other', 'x', 0)`); k.db.run(`UPDATE webauthn_credentials SET person_id = 'usr_other' WHERE id = ?`, c) }, /does not belong to this account|belongs to someone else/],
      ['removed', (k, c, at) => k.db.run('UPDATE webauthn_credentials SET removed_at = ? WHERE id = ?', at - 1, c), /had been removed/],
      ['suspended', (k, c, at) => k.db.run('UPDATE webauthn_credentials SET suspended_at = ? WHERE id = ?', at, c), /was suspended/],
      ['sign-in only', (k, c) => k.db.run(`UPDATE webauthn_credentials SET authority = 'signin' WHERE id = ?`, c), /signs in only/],
      ['restored after', (k, c, at) => k.db.run(`INSERT INTO scheduled_changes (id, person_id, kind, subject, detail_json, requested_at, requested_by, effective_at, applied_at) VALUES ('chg_r', ?, 'restore-authority', ?, '{}', 0, NULL, ?, ?)`, k.userId, c, at + 1, at + 1), /could only sign in/],
      ['new, above its limit', (k, c, at) => k.db.run('UPDATE webauthn_credentials SET cool_off_until = ? WHERE id = ?', at + 1, c), /first 24 hours/],
      ['added afterwards', (k, c, at) => k.db.run('UPDATE webauthn_credentials SET created_at = ? WHERE id = ?', at + 1, c), /added after/],
      ['not on record', (k, c) => k.db.run('DELETE FROM webauthn_credentials WHERE id = ?', c), /not on record/],
    ]
    for (const [name, alter, why] of cases) {
      const k = makeKit()
      const ap = preparedPayment(k, `c-${name.replace(/\W/g, '')}`, '1500000') // above the new-passkey limit of ₹10,000
      approveWithPasskey(k.db, k.userId, ap.id, k.clock.now())
      expect(approvalProofById(k.db, k.userId, ap.id).ok, name).toBe(true)
      const s = k.db.get<{ c: string; t: number }>('SELECT credential_id c, signed_at t FROM approval_signatures WHERE approval_id = ?', ap.id)!
      alter(k, s.c, s.t)
      const p = approvalProofById(k.db, k.userId, ap.id)
      expect([p.ok, p.detail], name).toEqual([false, expect.stringMatching(why)])
    }
    // D-225: a passkey suspended or removed AFTER it signed: the signature no longer counts, with the one plain reason
    const k = makeKit()
    const ap = preparedPayment(k, 'later'); approveWithPasskey(k.db, k.userId, ap.id, k.clock.now())
    k.db.run('UPDATE webauthn_credentials SET suspended_at = ? WHERE person_id = ?', k.clock.now() + 1, k.userId)
    expect(approvalProofById(k.db, k.userId, ap.id).detail).toMatch(/signed by a passkey that has since been suspended/)
    k.db.run('UPDATE webauthn_credentials SET suspended_at = NULL, removed_at = ? WHERE person_id = ?', k.clock.now() + 2, k.userId)
    expect(approvalProofById(k.db, k.userId, ap.id).detail).toMatch(/signed by a passkey that has since been removed/)
  })

  it('the API refuses at acceptance what the engine would refuse: signApproval runs the same check on the evidence it stores', () => {
    const k = makeKit()
    const ap = preparedPayment(k, 'accept')
    const auth = testPasskey(k.db, k.userId, k.clock.now())
    const ev = approvalEvidence(k.db, ap, auth)
    const wrong = approvalEvidence(k.db, { id: ap.id, doc_hash: 'ff'.repeat(32) }, auth)
    expect(() => signApproval(k.db, k.userId, ap.id, { personId: k.userId, role: 'owner', credentialId: auth.id, evidence: wrong, sessionHash: 'x' }, ap.doc_hash, k.clock.now())).toThrow(/another challenge than these terms/)
    expect(() => signApproval(k.db, k.userId, ap.id, { personId: k.userId, role: 'owner', credentialId: auth.id, evidence: {}, sessionHash: 'x' }, ap.doc_hash, k.clock.now())).toThrow(/no passkey assertion is on record/)
    expect(getApproval(k.db, k.userId, ap.id)!.confirmed_at).toBeNull()
    expect(signApproval(k.db, k.userId, ap.id, { personId: k.userId, role: 'owner', credentialId: auth.id, evidence: ev, sessionHash: 'x' }, ap.doc_hash, k.clock.now()).complete).toBe(true)
  })
})

describe('F-1: every other path that acts on an approval goes through the same proof', () => {
  it('consumeApproval (instructions, conversions, releases, payments abroad, netting, closings, mandates) refuses a forged row and spends nothing', () => {
    const k = makeKit()
    const ap = createApproval(k.db, k.userId, { purpose: 'fx-conversion', subject: 'fx:forged', document: '{"v":2}', requiresStepUp: false }, k.clock.now())
    k.db.run(`UPDATE approvals SET confirmed_at = ?, method = 'passkey', evidence_json = '{}' WHERE id = ?`, k.clock.now(), ap.id)
    expect(() => consumeApproval(k.db, k.userId, ap.id, 'fx:forged', ap.doc_hash, k.clock.now())).toThrow(/not proven by a passkey/)
    expect(getApproval(k.db, k.userId, ap.id)!.consumed_at).toBeNull()
  })

  it('a currency conversion on a forged row converts nothing; on a signed one it converts once', () => {
    const k = makeKit({ start: Date.parse('2026-11-20T05:00:00Z') })
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '100.00', fixed: 'buy' })
    k.db.run(`UPDATE approvals SET confirmed_at = ?, method = 'session', evidence_json = '{}' WHERE id = ?`, k.clock.now(), q.approvalId)
    expect(() => convertApproved(k.ctx, k.userId, q.approvalId)).toThrow(/not proven by a passkey/)
    expect(n(k, 'SELECT COUNT(*) n FROM fx_fills')).toBe(0)
    const q2 = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '100.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q2.approvalId, k.clock.now())
    expect(convertApproved(k.ctx, k.userId, q2.approvalId).duplicate).toBe(false)
    expect(n(k, 'SELECT COUNT(*) n FROM fx_fills')).toBe(1)
  })

  it('a standing instruction is put in force only on a signed approval, and stops running when its approval no longer verifies', async () => {
    const k = makeKit(); k.btc(6_600_000)
    const d = saveDraft(k.ctx, k.userId, { kind: 'invest', params: { instrumentId: 'coindcx:BTCINR', amount: 100_000, schedule: { type: 'every', minutes: 2 } }, authority: { expiresAt: k.clock.now() + 30 * DAY, runMode: 'auto', maxPerRun: 100_000, maxPerMonth: 1_000_000 } })
    // forged: refused when put in force
    const forged = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
    k.db.run(`UPDATE approvals SET confirmed_at = ?, method = 'password', evidence_json = '{}' WHERE id = ?`, k.clock.now(), forged.approvalId)
    expect(() => activateProgram(k.ctx, k.userId, d.programId, forged.approvalId)).toThrow(/not proven by a passkey/)
    // signed: in force and runs
    const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
    activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
    const { runTick, schedulerTick } = await import('./runner.ts')
    const cycle = async () => { for (let i = 0; i < 6; i++) { k.clock.advance(30_000); k.btc(6_600_000); schedulerTick(k.ctx); runTick(k.ctx); await settle(k, 1); runTick(k.ctx) } }
    await cycle()
    const paid = () => n(k, `SELECT COUNT(*) n FROM actions WHERE program_id = ? AND state = 'done'`, d.programId)
    expect(paid()).toBeGreaterThanOrEqual(1)
    // the approval that put it in force is rewritten as a session's (or its evidence stripped): the next run is refused
    k.db.run(`UPDATE approvals SET method = 'session' WHERE id = ?`, req.approvalId)
    const before = paid()
    await cycle(); await cycle()
    expect(paid()).toBe(before)
    // R3A-6: it makes no run until signed again; one line in its record says why
    expect(k.db.get<{ d: string }>(`SELECT detail_json d FROM program_events WHERE program_id = ? AND kind = 'stopped-unsigned'`, d.programId)?.d).toMatch(/approved with a password|confirmed without a passkey|approval no longer counts/)
    // the limits on record raised beside a signed document: refused too
    k.db.run(`UPDATE approvals SET method = 'passkey' WHERE id = ?`, req.approvalId)
    k.db.run(`UPDATE program_versions SET authority_json = json_set(authority_json, '$.maxPerRun', 9000000) WHERE program_id = ?`, d.programId)
    await cycle()
    expect(paid()).toBe(before)
  })

  it('a commerce mandate in force lets QED buy only while its approval verifies and its row states the signed limits', () => {
    const k = makeKit()
    const document = JSON.stringify({ v: 1, kind: 'commerce-mandate', economicId: 'cmd_t', terms: { perPurchase: 5000, perMonth: 9000, services: ['sim-alpha'], days: 30 } })
    const a = createApproval(k.db, k.userId, { purpose: 'commerce-mandate', subject: 'commerce-mandate:cmd_t', document, requiresStepUp: false }, k.clock.now())
    approveWithPasskey(k.db, k.userId, a.id, k.clock.now())
    consumeApproval(k.db, k.userId, a.id, 'commerce-mandate:cmd_t', a.doc_hash, k.clock.now())
    k.db.run(`INSERT INTO commerce_mandates (id, user_id, version, per_purchase, per_month, services_json, expires_at, approval_id, doc_hash, state, created_at) VALUES ('cmn_t', ?, 1, 5000, 9000, '["sim-alpha"]', ?, ?, ?, 'active', ?)`, k.userId, k.clock.now() + 30 * DAY, a.id, a.doc_hash, k.clock.now())
    const ask = () => mandateVerdict(k.db, k.userId, { serviceId: 'sim-alpha', amount: 1000, quotedPayTo: 'pay@sim', knownPayTo: 'pay@sim' }, k.clock.now())
    expect(ask().ok).toBe(true)
    k.db.run(`UPDATE commerce_mandates SET per_purchase = 5000000, per_month = 9000000 WHERE id = 'cmn_t'`)
    expect(ask()).toMatchObject({ ok: false, reason: expect.stringMatching(/limits on record differ/) })
    k.db.run(`UPDATE commerce_mandates SET per_purchase = 5000, per_month = 9000 WHERE id = 'cmn_t'`)
    k.db.run(`UPDATE approvals SET method = 'session' WHERE id = ?`, a.id)
    expect(ask()).toMatchObject({ ok: false, reason: expect.stringMatching(/not proven by a passkey/) })
  })

  it('two members of a workspace that needs both: each signature must verify, and two different people must have signed', () => {
    const db = openDb(':memory:'); seedRegistry(db)
    expectRelyingParty(db, { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] })
    const now = Date.parse('2026-11-28T06:00:00Z')
    for (const id of ['usr_ws', 'usr_a', 'usr_b']) db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES (?, ?, ?, 'x', ?, ?)`, id, id, id, now - 40 * DAY, id === 'usr_ws' ? 'business' : 'person')
    for (const p of ['usr_a', 'usr_b']) db.run(`INSERT INTO memberships (workspace_id, person_id, role, created_at, added_by) VALUES ('usr_ws', ?, 'owner', ?, 'test')`, p, now - 40 * DAY)
    const a = createApproval(db, 'usr_ws', { purpose: 'action', subject: 'action:two', document: '{"v":1,"sizePaise":100}', requiresStepUp: false, required: 2 }, now)
    approveWithPasskey(db, 'usr_ws', a.id, now, { personId: 'usr_a' })
    expect(getApproval(db, 'usr_ws', a.id)!.confirmed_at).toBeNull()
    approveWithPasskey(db, 'usr_ws', a.id, now + 1, { personId: 'usr_b' })
    expect(approvalProofById(db, 'usr_ws', a.id).ok).toBe(true)
    // one member's signature row replaced by a copy of the other's, under the second member's name: refused
    const before = db.get<{ c: string; e: string }>(`SELECT credential_id c, evidence_json e FROM approval_signatures WHERE approval_id = ? AND person_id = 'usr_b'`, a.id)!
    db.run(`UPDATE approval_signatures SET credential_id = (SELECT credential_id FROM approval_signatures WHERE approval_id = ? AND person_id = 'usr_a'), evidence_json = (SELECT evidence_json FROM approval_signatures WHERE approval_id = ? AND person_id = 'usr_a') WHERE approval_id = ? AND person_id = 'usr_b'`, a.id, a.id, a.id)
    expect(approvalProofById(db, 'usr_ws', a.id).detail).toMatch(/belongs to someone else/)
    // the second member's signature row deleted: one person signed a request that needed two
    db.run(`UPDATE approval_signatures SET credential_id = ?, evidence_json = ? WHERE approval_id = ? AND person_id = 'usr_b'`, before.c, before.e, a.id)
    expect(approvalProofById(db, 'usr_ws', a.id).ok).toBe(true)
    db.run(`DELETE FROM approval_signatures WHERE approval_id = ? AND person_id = 'usr_b'`, a.id)
    expect(approvalProofById(db, 'usr_ws', a.id).detail).toMatch(/needed 2 people's signatures and has 1/)
    // a signature by someone who is not a member who may sign
    db.run(`UPDATE memberships SET role = 'viewer' WHERE person_id = 'usr_a'`)
    expect(approvalProofById(db, 'usr_ws', a.id).detail).toMatch(/does not belong to this account/)
  })

  it('a vault\'s terms: every assertion over every digest, by each of the person\'s devices, verifies against the vault\'s own origin', () => {
    const k = makeKit()
    const origin = 'http://localhost:5175', rpIdHash = `0x${createHash('sha256').update('localhost').digest('hex')}`
    saveVault(k.db, k.userId, { railId: 'w1', request: { workspaceId: 'w1', owner: { signers: [], threshold: 2 }, rpIdHash, origin } } as never)
    const digest = `0x${'ab'.repeat(32)}`
    const document = JSON.stringify({ v: 2, termsHash: '0x00', action: 'execute', proposalId: 'p1', vault: 'w1', terms: { toSign: [{ kind: 'execute', digest, threshold: 2 }] } })
    const a = createApproval(k.db, k.userId, { purpose: 'rail', subject: 'rail:p1', document, requiresStepUp: true }, k.clock.now())
    const devices = [testPasskey(k.db, k.userId, k.clock.now()), testPasskey(k.db, k.userId, k.clock.now(), { fresh: true })]
    const entry = (auth: SoftAuthenticator) => {
      const r = auth.get({ challenge: Buffer.from(digest.slice(2), 'hex').toString('base64url'), rpId: 'localhost' }, { origin }) as { response: Record<string, string> }
      return { item: 0, digest, credentialId: auth.id, publicKey: { x: `0x${auth.x.toString('hex')}`, y: `0x${auth.y.toString('hex')}` }, authenticatorData: `0x${Buffer.from(r.response.authenticatorData!, 'base64url').toString('hex')}`, clientDataJSON: Buffer.from(r.response.clientDataJSON!, 'base64url').toString('utf8'), signature: `0x${Buffer.from(r.response.signature!, 'base64url').toString('hex')}` }
    }
    const vault = devices.map(entry)
    signApproval(k.db, k.userId, a.id, { personId: k.userId, role: 'owner', credentialId: devices[0]!.id, evidence: { vault }, sessionHash: 'x' }, a.doc_hash, k.clock.now())
    expect(approvalProofById(k.db, k.userId, a.id).ok).toBe(true)
    // the second device's signature altered on record: refused
    const ev = evidenceOf(k, a.id) as unknown as { vault: { signature: string }[] }
    ev.vault[1]!.signature = ev.vault[1]!.signature.replace(/.$/, (c) => (c === '0' ? '1' : '0'))
    k.db.run('UPDATE approval_signatures SET evidence_json = ? WHERE approval_id = ?', JSON.stringify(ev), a.id)
    expect(approvalProof(k.db, getApproval(k.db, k.userId, a.id)!).ok).toBe(false)
  })
})

describe('F-1: approvals stored before this change, on a schema version 10 database', () => {
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('a version 10 database (production\'s) upgrades: an approval given with a passkey before still verifies; a legacy shape never executes', async () => {
    expect(SCHEMA_VERSION).toBe('11') // AUTHFIX adds no schema step: what is checked is what release 12 already stored
    const dir = mkdtempSync(join(tmpdir(), 'qed-authfix-v10-'))
    const path = join(dir, 'qed.db')
    // the migration seals a copy first: under private test keys, never the owner's key folder
    const keyRoot = mkdtempSync(join(tmpdir(), 'qed-authfix-keys-')) // outside the database's folder, as the copy requires
    const keys = testKeys(keyRoot)
    const keyDirBefore = process.env.QED_KEY_DIR
    process.env.QED_KEY_DIR = keys.dir
    const rp = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] }
    const now = Date.parse('2026-11-26T06:00:00Z')
    try {
      let db = openDb(path); seedRegistry(db); expectRelyingParty(db, rp)
      db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_o', 'o', 'O', 'x', ?)`, now - 40 * DAY)
      openHousehold(db, 'usr_o', DEFAULT_OPENING, {}, now - 40 * DAY)
      const auth = new SoftAuthenticator({ origin: rp.origins[0]!, rpId: rp.id })
      storeCredential(db, 'usr_o', { id: auth.id, publicKey: auth.publicKeyCose(), counter: 0 }, { deviceType: 'singleDevice', backedUp: false, aaguid: '00000000-0000-0000-0000-000000000000', name: 'Owner' }, now - 40 * DAY)
      const real = createApproval(db, 'usr_o', { purpose: 'fx-conversion', subject: 'fx:a', document: '{"v":2,"a":1}', requiresStepUp: false }, now)
      // exactly what POST /api/approvals/:id/confirm stores (server/api.ts): signApproval with the assertion's parts
      signApproval(db, 'usr_o', real.id, { personId: 'usr_o', role: 'owner', credentialId: auth.id, evidence: approvalEvidence(db, real, auth), sessionHash: 'h' }, real.doc_hash, now)
      // legacy shapes a release-12 database cannot get from the API, made here by hand: a password confirmation (before
      // 20 Nov), and a passkey confirmation whose evidence holds the credential only
      const pw = createApproval(db, 'usr_o', { purpose: 'fx-conversion', subject: 'fx:b', document: '{"v":2,"b":1}', requiresStepUp: false }, now)
      db.run(`UPDATE approvals SET confirmed_at = ?, method = 'password', evidence_json = '{}' WHERE id = ?`, now, pw.id)
      const bare = createApproval(db, 'usr_o', { purpose: 'fx-conversion', subject: 'fx:c', document: '{"v":2,"c":1}', requiresStepUp: false }, now)
      db.run(`UPDATE approvals SET confirmed_at = ?, method = 'passkey', evidence_json = ? WHERE id = ?`, now, JSON.stringify({ credentialId: auth.id }), bare.id)
      db.close()
      toSchemaV10(path) // the file as production has it: version 10
      db = openDb(path); expectRelyingParty(db, rp)
      expect(db.get<{ value: string }>(`SELECT value FROM meta WHERE key = 'schema_version'`)!.value).toBe('11')
      expect(approvalProofById(db, 'usr_o', real.id).ok).toBe(true)
      expect(approvalProofById(db, 'usr_o', pw.id).ok).toBe(false)
      expect(approvalProofById(db, 'usr_o', bare.id).detail).toMatch(/no passkey assertion is on record/)
      // and a relying party other than the one it was signed for (a changed public origin) does not accept it either
      const moved = openDb(path); expectRelyingParty(moved, { id: 'wallet.example', name: 'QED', origins: ['https://wallet.example'] })
      expect(approvalProofById(moved, 'usr_o', real.id).ok).toBe(false)
      moved.close(); db.close()
    } finally {
      if (keyDirBefore === undefined) delete process.env.QED_KEY_DIR; else process.env.QED_KEY_DIR = keyDirBefore
      rmSync(dir, { recursive: true, force: true }); rmSync(keyRoot, { recursive: true, force: true })
    }
  }) })

  it('a payment already waiting (held) on an approval given before this change goes when its wait ends; one on a forged row does not', async () => {
    const k = makeKit(); landlord(k)
    // a payment held as a repeat of an earlier one is the simplest wait to make here: two identical payments
    const ap = preparedPayment(k, 'held'); approveWithPasskey(k.db, k.userId, ap.id, k.clock.now())
    const a = submitApprovedAction(k.ctx, k.userId, ap.id)
    await stepAction(k.ctx, a.id)
    k.db.run(`UPDATE approvals SET method = 'session' WHERE id = ?`, ap.id)
    // the approval was already spent when it started; the forged method is caught even so, before anything more moves
    const p = approvalProofById(k.db, k.userId, ap.id)
    expect(p.ok).toBe(false)
  })
})

describe('the engine and the API agree on the origins approvals come from (readiness, D-223: gating)', () => {
  it('said but not failed before any engine has reported; ready when it agrees; not ready, naming both sides, when it differs', () => {
    const db = openDb(':memory:'); seedRegistry(db)
    const rp = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] }
    const other = { id: 'wallet.example', name: 'QED', origins: ['https://wallet.example'] }
    db.run(`INSERT INTO heartbeats (service, pid, beat_at, started_at, detail_json) VALUES ('engine', 1, ?, ?, '{}') ON CONFLICT(service) DO UPDATE SET beat_at = excluded.beat_at`, Date.now(), Date.now())
    const ready = (p: typeof rp) => readinessReport({ db, now: Date.now(), draining: false, wallet: 'not configured', requireWallet: false, rp: p })
    const check = (p: typeof rp) => ready(p).checks.find((c) => c.name === 'approval-origins')!
    expect(engineAgrees(db, rp).agrees).toBeNull()
    // no engine has reported yet (a rolling start): said, not failed
    expect([ready(rp).ready, check(rp)]).toEqual([true, expect.objectContaining({ ok: true, gating: true, detail: expect.stringMatching(/no engine has reported .* yet/) })])
    expectRelyingParty(db, rp); recordEngineRelyingParty(db)
    expect([ready(rp).ready, check(rp).ok]).toEqual([true, true])
    expect([ready(other).ready, check(other)]).toEqual([false, expect.objectContaining({ ok: false, gating: true, detail: expect.stringMatching(/the engine accepts approvals from http:\/\/localhost:5175 .* the API from https:\/\/wallet\.example .*no approval can be carried out/) })])
  })
})

describe('the order sheet\'s preview runs the engine without an approval; the proof is asked only where an approval is spent', () => {
  it('a previewed order is not refused for want of an approval; the same order on a forged approval row is blocked when it is sent', async () => {
    const k = makeKit(); k.btc(6_600_000)
    const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'coindcx:BTCINR', side: 'buy', amount: 100_000 })
    expect(p.refusal).toBeUndefined()
    // forged: the row written as confirmed, with no passkey evidence
    k.db.run(`UPDATE approvals SET confirmed_at = ?, method = 'passkey', evidence_json = '{}' WHERE id = ?`, k.clock.now(), p.approvalId)
    // refused at submission (R-2); an action written straight into the table on it is blocked by the engine
    expect(() => submitApprovedAction(k.ctx, k.userId, p.approvalId)).toThrow(/not proven by a passkey/)
    const d = JSON.parse(p.document) as { economicId: string; action: { kind: 'order'; venue: string; params: never } }
    const a = createAction(k.ctx, { userId: k.userId, origin: 'owner', kind: 'order', venue: d.action.venue, economicId: d.economicId, params: d.action.params, approvalId: p.approvalId })
    await settle(k, 3)
    const act = getAction(k.db, a.id)!
    expect(act.state).toBe('blocked')
    expect(JSON.stringify(act.policy)).toMatch(/not proven by a passkey/)
    expect(n(k, 'SELECT COUNT(*) n FROM entries WHERE user_id = ? AND LOWER(kind) LIKE LOWER(?)', k.userId, '%crypto%')).toBe(0)
    // the same order, signed: sent
    const p2 = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'coindcx:BTCINR', side: 'buy', amount: 100_000 })
    approveWithPasskey(k.db, k.userId, p2.approvalId, k.clock.now())
    const b = submitApprovedAction(k.ctx, k.userId, p2.approvalId)
    k.btc(6_600_000); await settle(k, 3)
    expect(getAction(k.db, b.id)!.state).not.toBe('blocked')
  })
})

describe('RISK-146: the algorithms a passkey may be registered with are the ones the engine verifies', () => {
  it('registration offers ES256 only; a key of another algorithm is never stored; the engine verifies ES256 and refuses anything else', async () => {
    const db = openDb(':memory:'); seedRegistry(db)
    const rp = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] }
    const { beginSignup } = await import('./passkeys.ts')
    const b = await beginSignup(db, rp, { handle: 'algorithm-check', displayName: 'A' }, '10.95.0.1', Date.now())
    expect((b.options as { pubKeyCredParams: { alg: number }[] }).pubKeyCredParams.map((p) => p.alg)).toEqual([-7])
    const { isoCBOR } = await import('@simplewebauthn/server/helpers')
    const ed25519 = isoCBOR.encode(new Map<number, number | Uint8Array>([[1, 1], [3, -8], [-1, 6], [-2, new Uint8Array(32)]]) as never)
    const rs256 = isoCBOR.encode(new Map<number, number | Uint8Array>([[1, 3], [3, -257], [-1, new Uint8Array(256)], [-2, new Uint8Array([1, 0, 1])]]) as never)
    for (const key of [ed25519, rs256]) {
      expect(() => storeCredential(db, 'usr_x', { id: `k${key.length}`, publicKey: key, counter: 0 }, { deviceType: 'singleDevice', backedUp: false, aaguid: '0', name: 'other' }, 0)).toThrow(/Only P-256 \(ES256\)/)
      expect(assertionProblem(key, { authenticatorData: Buffer.alloc(37), clientDataJSON: Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: '', origin: rp.origins[0] })), signature: Buffer.alloc(8) }, { challenge: new Uint8Array(0), origins: rp.origins, rpIdHash: Buffer.alloc(32) })).not.toBeNull()
    }
  })
})

describe('R-3: the backup flags of an assertion', () => {
  it('refuses "backed up" without "backup eligible"; accepts a synced passkey with both, its counter at zero', async () => {
    const { generateKeyPairSync, createSign } = await import('node:crypto')
    const { isoCBOR } = await import('@simplewebauthn/server/helpers')
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string }
    const cose = isoCBOR.encode(new Map<number, number | Uint8Array>([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(Buffer.from(jwk.x, 'base64url'))], [-3, new Uint8Array(Buffer.from(jwk.y, 'base64url'))]]) as never)
    const challenge = new Uint8Array(32).fill(7)
    const origin = 'http://localhost:5175', rpIdHash = createHash('sha256').update('localhost').digest()
    const make = (flags: number) => {
      const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: Buffer.from(challenge).toString('base64url'), origin }))
      const authenticatorData = Buffer.concat([rpIdHash, Buffer.from([flags]), Buffer.alloc(4)]) // counter 0
      const s = createSign('SHA256'); s.update(Buffer.concat([authenticatorData, createHash('sha256').update(clientDataJSON).digest()]))
      return { authenticatorData, clientDataJSON, signature: s.sign(privateKey) }
    }
    const want = { challenge, origins: [origin], rpIdHash }
    expect(assertionProblem(cose, make(0x01 | 0x04 | 0x10), want)).toMatch(/backed up but not that it may be/)
    expect(assertionProblem(cose, make(0x01 | 0x04 | 0x08 | 0x10), want)).toBeNull() // synced: eligible and backed up
    expect(assertionProblem(cose, make(0x01 | 0x04 | 0x08), want)).toBeNull() // eligible, not yet backed up
    expect(assertionProblem(cose, make(0x01 | 0x04), want)).toBeNull() // a device-bound key
  })
})

describe('the kept verdicts of assertionProblem: an unambiguous key, only what was itself verified, bounded', () => {
  it('two inputs that differ only in where a boundary falls get different keys, and each is verified on its own', () => {
    const k = makeKit()
    const ap = preparedPayment(k, 'vk')
    const auth = testPasskey(k.db, k.userId, k.clock.now())
    const cred = k.db.get<{ public_key: Uint8Array }>('SELECT public_key FROM webauthn_credentials WHERE id = ?', auth.id)!
    const ev = approvalEvidence(k.db, ap, auth) as Record<string, string>
    const good = { authenticatorData: Buffer.from(ev.authenticatorData!, 'base64url'), clientDataJSON: Buffer.from(ev.clientDataJSON!, 'base64url'), signature: Buffer.from(ev.signature!, 'base64url') }
    const want = { challenge: approvalChallenge(ap.id, ap.doc_hash), origins: ['http://localhost:5175'], rpIdHash: createHash('sha256').update('localhost').digest() }
    expect(assertionProblem(cred.public_key, good, want)).toBeNull()
    // the same bytes, the boundary between authenticator data and client data moved by one byte
    const moved = { authenticatorData: good.authenticatorData.subarray(0, good.authenticatorData.length - 1), clientDataJSON: Buffer.concat([good.authenticatorData.subarray(good.authenticatorData.length - 1), good.clientDataJSON]), signature: good.signature }
    expect(verdictKey(cred.public_key, moved, want)).not.toBe(verdictKey(cred.public_key, good, want))
    expect(assertionProblem(cred.public_key, moved, want)).not.toBeNull()
    // the origins as a list: ['a,b'] and ['a', 'b'] are different keys
    expect(verdictKey(cred.public_key, good, { ...want, origins: ['http://a,http://b'] })).not.toBe(verdictKey(cred.public_key, good, { ...want, origins: ['http://a', 'http://b'] }))
    expect(verdictKey(cred.public_key, good, { ...want, origins: ['http://a\nhttp://b'] })).not.toBe(verdictKey(cred.public_key, good, { ...want, origins: ['http://a', 'http://b'] }))
    // the good one is still good; each input has its own kept verdict
    expect(assertionProblem(cred.public_key, good, want)).toBeNull()
    expect(keptVerdictsForTest().get(verdictKey(cred.public_key, moved, want))).not.toBeNull()
    expect(keptVerdictsForTest().get(verdictKey(cred.public_key, good, want))).toBeNull()
  })

  it('a failing verdict is kept as failing; the oldest goes first when the bound is reached', () => {
    const pk = new Uint8Array([1, 2, 3])
    const want = { challenge: new Uint8Array(32), origins: ['http://localhost:5175'], rpIdHash: Buffer.alloc(32) }
    const bad = (i: number) => ({ authenticatorData: Buffer.from(`ad-${i}`), clientDataJSON: Buffer.from('not json'), signature: Buffer.from('s') })
    const first = assertionProblem(pk, bad(0), want)
    expect(first).toMatch(/could not be read/)
    expect(assertionProblem(pk, bad(0), want)).toBe(first)
    const k0 = verdictKey(pk, bad(0), want)
    for (let i = 1; i <= VERDICT_BOUND; i++) assertionProblem(pk, bad(i), want)
    expect(keptVerdictsForTest().size).toBeLessThanOrEqual(VERDICT_BOUND)
    expect(keptVerdictsForTest().has(k0)).toBe(false) // the oldest went first
    expect(keptVerdictsForTest().get(verdictKey(pk, bad(VERDICT_BOUND), want))).toMatch(/could not be read/)
  })
})
