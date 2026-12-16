/**
 * D-225 (R15 re-review R-1) and R-4: a signature counts only while its passkey can still approve. What rests on a passkey
 * that has since been suspended or removed stops at its next use, with one plain reason, is listed for the person at once
 * (protective instructions first) and on Home until the list is empty, and resumes only on a new signature. And a release
 * 12 database's instructions resting on approvals the proof refuses are named before any of them runs.
 *
 *   npx vitest run server/signature-standing.test.ts --maxWorkers=1
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { approvalProofById, expectRelyingParty, programAuthorityProof } from './approval-proof.ts'
import { createApproval } from './approvals.ts'
import { unprovenAuthority } from './authority-rests.ts'
import { mandateVerdict } from './commerce-mandate.ts'
import { openDb } from './core.ts'
import { unprovenAtStart } from './engine.ts'
import { getAction, stepAllActions } from './execute.ts'
import { addPayee, previewAction, submitApprovedAction } from './owner.ts'
import { applyDueChanges, makeRecoveryCodes, scheduleRemovePasskey, suspendPasskeyWithCode } from './passkeys.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { runTick, schedulerTick } from './runner.ts'
import { toSchemaV10 } from './schema-fixture.ts'
import { testKeys } from './key-fixture.ts'
import { type SoftAuthenticator } from './softauthn.ts'
import { approveWithPasskey, passkeySignature, testPasskey, testSigners } from './test-passkey.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { needsYou, programDetail } from './views.ts'
import type { Session } from './auth.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it copies the store with SQLite\'s VACUUM INTO and migrates the copy; openDb\'s migration steps run on a SQLite file only')

const DAY = 86_400_000
/** The owner's two passkeys: A signs what follows, B is the one the owner uses afterwards (and suspends A with a saved code). */
function twoPasskeys(k: Kit) {
  const a = testPasskey(k.db, k.userId, k.clock.now())
  const b = testPasskey(k.db, k.userId, k.clock.now(), { fresh: true })
  const codes = makeRecoveryCodes(k.db, k.userId, k.clock.now())
  return { a, b, codes }
}
const sessionOf = (k: Kit, auth: SoftAuthenticator): Session => ({ userId: k.userId, csrf: 'c', sessionHash: `h-${auth.id}`, stepUpFresh: true, passwordStepUpFresh: false, expiresAt: k.clock.now() + DAY, authMethod: 'passkey', credentialId: auth.id, workspaceId: k.userId, confirmedBy: auth.id })
function instruction(k: Kit, by: SoftAuthenticator, kind: 'invest' | 'exit', programId?: string) {
  const params = kind === 'invest'
    ? { instrumentId: 'coindcx:BTCINR', amount: 100_000, schedule: { type: 'every', minutes: 2 } }
    : { instrumentId: 'coindcx:BTCINR', mode: 'below', price: '1000', sellBps: 10_000 }
  const d = saveDraft(k.ctx, k.userId, { ...(programId ? { programId } : { kind }), params, authority: { expiresAt: k.clock.now() + 30 * DAY, runMode: 'auto', maxPerRun: 100_000, maxPerMonth: 1_000_000 } })
  const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
  approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now(), { auth: by })
  activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
  return { programId: d.programId, approvalId: req.approvalId }
}
async function cycle(k: Kit): Promise<void> { for (let i = 0; i < 5; i++) { k.clock.advance(30_000); k.btc(6_600_000); schedulerTick(k.ctx); runTick(k.ctx); await settle(k, 1); runTick(k.ctx) } }
const done = (k: Kit, programId: string) => k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE program_id = ? AND state = 'done'`, programId)!.n

describe('D-225: a signature counts only while its passkey can still approve', () => {
  it('an instruction stops when the passkey that signed it is suspended, is listed at once (protective first) and on Home, and runs again only on a new signature', async () => {
    const k = makeKit(); k.btc(6_600_000)
    const { a, b, codes } = twoPasskeys(k)
    const invest = instruction(k, a, 'invest')
    // something to protect: a holding bought (and settled) first
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'hold-btc', params: { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: '1000000', maxSlippageBps: 100, purpose: 'manual' } })
    await settle(k, 3)
    const exit = instruction(k, a, 'exit')
    await cycle(k)
    const before = done(k, invest.programId)
    expect(before).toBeGreaterThanOrEqual(1)
    const out = await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now())
    // listed at once, the protective one first, with the one action
    expect(out.resting.map((x) => [x.kind, x.id, x.protective])).toEqual([['instruction', exit.programId, true], ['instruction', invest.programId, false]])
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM notices WHERE user_id = ? AND subject = 'signatures-stopped'`, k.userId)!.n).toBe(1)
    expect(k.db.get<{ d: string }>(`SELECT detail_json d FROM security_events WHERE person_id = ? AND kind = 'signatures-stopped'`, k.userId)!.d).toMatch(invest.programId)
    // Home says it until the list is empty
    const home = needsYou(k.db, k.userId, k.clock.now()).filter((n) => n.type === 'sign-again')
    expect(home.map((n) => n.id)).toEqual([exit.programId, invest.programId])
    expect(String(home[1]!.detail)).toMatch(/signed by a passkey that has since been suspended/)
    // R3A-6: it makes no run at all until signed again: one line in its record, no blocked action per slot
    const blockedBefore = k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE program_id = ? AND state = 'blocked'`, invest.programId)!.n
    await cycle(k)
    expect(done(k, invest.programId)).toBe(before)
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE program_id = ? AND state = 'blocked'`, invest.programId)!.n).toBe(blockedBefore)
    expect(k.db.all<{ d: string }>(`SELECT detail_json d FROM program_events WHERE program_id = ? AND kind = 'stopped-unsigned'`, invest.programId).map((e) => JSON.parse(e.d).reason)).toEqual(['the passkey that signed it was suspended'])
    // the path back, R3A-5 (c): the same terms signed again in one step with B (no draft, no composer); Home's list loses it
    const again = requestProgramApproval(k.ctx, k.userId, invest.programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, again.approvalId, k.clock.now(), { auth: b })
    activateProgram(k.ctx, k.userId, invest.programId, again.approvalId)
    const vs = k.db.all<{ params_json: string; authority_json: string }>(`SELECT params_json, authority_json FROM program_versions WHERE program_id = ? ORDER BY version`, invest.programId)
    expect(vs.length).toBe(2)
    expect(vs[1]!.params_json).toBe(vs[0]!.params_json) // the same terms: a new version, so the history shows who signed which
    expect(needsYou(k.db, k.userId, k.clock.now()).filter((n) => n.type === 'sign-again').map((n) => n.id)).toEqual([exit.programId])
    await cycle(k)
    expect(done(k, invest.programId)).toBeGreaterThan(before)
  })

  it('a removal: what will stop is listed when the removal is asked, and stops (and is told again) when it takes effect', async () => {
    const k = makeKit(); k.btc(6_600_000)
    const { a, b } = twoPasskeys(k)
    const p = instruction(k, a, 'invest')
    k.clock.advance(1000)
    const asked = scheduleRemovePasskey(k.db, sessionOf(k, b), a.id, k.clock.now())
    expect(asked.resting?.map((x) => x.id)).toEqual([p.programId])
    expect(programAuthorityProof(k.db, k.userId, p.programId, 1).ok).toBe(true) // it still counts while the removal waits
    applyDueChanges(k.db, asked.effectiveAt)
    expect(programAuthorityProof(k.db, k.userId, p.programId, 1).detail).toMatch(/since been removed/)
    expect(k.db.all<{ d: string }>(`SELECT detail_json d FROM security_events WHERE person_id = ? AND kind = 'signatures-stopped'`, k.userId).map((e) => JSON.parse(e.d).when)).toEqual(['removal-asked', 'removed'])
  })

  it('R3A-5 (b) and R3A-4: a stopped instruction says so with its reason and date, never "In force"; Home keys every item by what it is and its id', async () => {
    const k = makeKit(); k.btc(6_600_000)
    const { a, b, codes } = twoPasskeys(k)
    const one = instruction(k, a, 'invest'), two = instruction(k, a, 'invest')
    k.clock.advance(1000)
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now())
    const d = programDetail(k.db, k.userId, one.programId, k.clock.now()) as { stopped?: { at: number; reason: string } | null }
    expect(d.stopped).toEqual({ at: k.clock.now(), reason: 'the passkey that signed it was suspended', detail: expect.stringMatching(/since been suspended/) })
    const items = needsYou(k.db, k.userId, k.clock.now()) as { type: string; kind?: string; id?: string; runId?: string; billId?: string; milestoneId?: string; programId?: string }[]
    const keys = items.map((n) => `${n.type}-${n.kind ?? ''}-${n.runId ?? n.billId ?? n.milestoneId ?? n.programId ?? n.id}`) // Home.tsx's key
    expect(items.filter((n) => n.type === 'sign-again').map((n) => n.id).sort()).toEqual([one.programId, two.programId].sort())
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('an old signature never counts again, even when its passkey is allowed again after the suspension', () => {
    const k = makeKit()
    const { a, b, codes } = twoPasskeys(k)
    const ap = createApproval(k.db, k.userId, { purpose: 'fx-conversion', subject: 'fx:old', document: '{"v":2}', requiresStepUp: false }, k.clock.now())
    approveWithPasskey(k.db, k.userId, ap.id, k.clock.now(), { auth: a })
    k.clock.advance(1000)
    return suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now()).then(() => {
      // the suspension is lifted (the scheduled change applied, as allowUnsuspend would after its delay)
      k.db.run('UPDATE webauthn_credentials SET suspended_at = NULL, suspended_by = NULL WHERE id = ?', a.id)
      k.db.run(`INSERT INTO scheduled_changes (id, person_id, kind, subject, detail_json, requested_at, requested_by, effective_at, applied_at) VALUES ('chg_u', ?, 'unsuspend-passkey', ?, '{}', ?, ?, ?, ?)`, k.userId, a.id, k.clock.now(), b.id, k.clock.now() + 1, k.clock.now() + 1)
      expect(approvalProofById(k.db, k.userId, ap.id).detail).toMatch(/since been suspended/)
    })
  })

  it('a commerce mandate, an approved payment not yet sent, a held payment and a resting order each stop when the signing passkey is suspended', async () => {
    const k = makeKit(); k.btc(6_600_000)
    const { a, b, codes } = twoPasskeys(k)
    // a mandate
    const doc = JSON.stringify({ v: 1, kind: 'commerce-mandate', economicId: 'cme_s', terms: { perPurchase: 100000, perMonth: 500000, services: ['sim-alpha'], days: 30 } })
    const m = createApproval(k.db, k.userId, { purpose: 'commerce-mandate', subject: 'commerce-mandate:cme_s', document: doc, requiresStepUp: false }, k.clock.now())
    approveWithPasskey(k.db, k.userId, m.id, k.clock.now(), { auth: a })
    k.db.run(`INSERT INTO commerce_mandates (id, user_id, version, per_purchase, per_month, services_json, expires_at, approval_id, doc_hash, state, created_at) VALUES ('cmn_s', ?, 1, 100000, 500000, '["sim-alpha"]', ?, ?, ?, 'active', ?)`, k.userId, k.clock.now() + 30 * DAY, m.id, m.doc_hash, k.clock.now())
    // an approved payment not yet submitted
    const y = addPayee(k.db, k.userId, { name: 'Ravi Kumar', handle: 'ravi.kumar@upi', category: 'family' }, k.clock.now())
    const later = await previewAction(k.ctx, k.userId, { kind: 'payment', purpose: 'spend', payeeId: y.id, amount: 50_000 })
    approveWithPasskey(k.db, k.userId, later.approvalId, k.clock.now(), { auth: a })
    // a held payment: a first-day payment to a new payee above the amount waits
    const held = await previewAction(k.ctx, k.userId, { kind: 'payment', purpose: 'spend', payeeId: y.id, amount: 1_500_000 })
    approveWithPasskey(k.db, k.userId, held.approvalId, k.clock.now(), { auth: a })
    const heldAct = submitApprovedAction(k.ctx, k.userId, held.approvalId)
    // a resting limit order, below the market
    const order = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'limit', amount: 500_000, limitPrice: '6500000' })
    approveWithPasskey(k.db, k.userId, order.approvalId, k.clock.now(), { auth: a })
    const orderAct = submitApprovedAction(k.ctx, k.userId, order.approvalId)
    await stepAllActions(k.ctx); await k.venues.crypto.tick(); await stepAllActions(k.ctx)
    expect([getAction(k.db, heldAct.id)!.state, getAction(k.db, orderAct.id)!.state]).toEqual(['held', 'working'])
    k.clock.advance(1000)
    // suspended
    const out = await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now())
    // AR4-1: the approved payment not yet sent is listed too, with its approval
    expect(out.resting.map((x) => x.kind).sort()).toEqual(['approved', 'held-payment', 'mandate', 'resting-order'])
    expect(out.resting.find((x) => x.kind === 'approved')?.id).toBe(later.approvalId)
    expect(mandateVerdict(k.db, k.userId, { serviceId: 'sim-alpha', amount: 1000, quotedPayTo: 'a', knownPayTo: 'a' }, k.clock.now())).toMatchObject({ ok: false, reason: expect.stringMatching(/since been suspended/) })
    expect(() => submitApprovedAction(k.ctx, k.userId, later.approvalId)).toThrow(/since been suspended/)
    // the resting order is withdrawn at the engine's next step; the held payment is not sent when its wait ends
    await stepAllActions(k.ctx)
    expect(String(getAction(k.db, orderAct.id)!.error)).toMatch(/Withdrawn from the market: its approval no longer counts: it was signed by a passkey that has since been suspended/)
    k.clock.advance(3 * DAY); await settle(k, 3)
    expect(getAction(k.db, heldAct.id)!.state).toBe('blocked')
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_payments WHERE user_id = ?', k.userId)!.n).toBe(0)
  })

  it('where several signers were required, it stands while at least that many signers can still approve', () => {
    const db = openDb(':memory:'); const now = Date.parse('2026-11-28T06:00:00Z')
    expectRelyingParty(db, { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] })
    db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES ('usr_ws', 'ws', 'WS', 'x', ?, 'business')`, now - 40 * DAY)
    const [p1, p2, p3] = testSigners(db, 'usr_ws', 3, now)
    const ap = createApproval(db, 'usr_ws', { purpose: 'fx-conversion', subject: 'fx:three', document: '{"v":2}', requiresStepUp: false, required: 2 }, now)
    for (const p of [p1!, p2!]) approveWithPasskey(db, 'usr_ws', ap.id, now, { personId: p, role: 'approver' })
    // a third member's real signature on record too (as a request of three signatures where two are required would hold)
    const third = passkeySignature(db, 'usr_ws', ap.id, p3!, 'approver', now)
    db.run('INSERT INTO approval_signatures (approval_id, person_id, credential_id, evidence_json, signed_at) VALUES (?, ?, ?, ?, ?)', ap.id, p3!, third.credentialId, JSON.stringify(third.evidence), now)
    const cred = (p: string) => db.get<{ credential_id: string }>('SELECT credential_id FROM approval_signatures WHERE approval_id = ? AND person_id = ?', ap.id, p)!.credential_id
    expect(approvalProofById(db, 'usr_ws', ap.id).ok).toBe(true)
    db.run('UPDATE webauthn_credentials SET suspended_at = ? WHERE id = ?', now + 1, cred(p1!))
    expect(approvalProofById(db, 'usr_ws', ap.id).ok).toBe(true) // two of three still can approve: it stands
    db.run('UPDATE webauthn_credentials SET removed_at = ? WHERE id = ?', now + 2, cred(p2!))
    expect(approvalProofById(db, 'usr_ws', ap.id).detail).toMatch(/since been (suspended|removed)/) // one left of the two required
  })
})

describe('R-4: a release 12 database names what rests on approvals the proof refuses, before any of it runs', () => {
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('an instruction put in force by a password approval (before 20 Nov) is listed at engine start and on Home after the upgrade from version 10', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-r4-')), keyRoot = mkdtempSync(join(tmpdir(), 'qed-r4-keys-'))
    const keyDirBefore = process.env.QED_KEY_DIR
    process.env.QED_KEY_DIR = testKeys(keyRoot).dir
    try {
      const path = join(dir, 'qed.db')
      const k = makeKit(); k.btc(6_600_000)
      const p = instruction(k, testPasskey(k.db, k.userId, k.clock.now()), 'invest')
      // its approval as a release-12 database can hold it: confirmed by password, no passkey evidence
      k.db.run(`UPDATE approvals SET method = 'password', evidence_json = '{}' WHERE id = ?`, p.approvalId)
      k.db.run(`DELETE FROM approval_signatures WHERE approval_id = ?`, p.approvalId)
      k.db.exec(`VACUUM INTO '${path}'`)
      toSchemaV10(path)
      const db = openDb(path); expectRelyingParty(db, { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] })
      try {
        expect(db.get<{ v: string }>(`SELECT value v FROM meta WHERE key = 'schema_version'`)!.v).toBe('11')
        expect(unprovenAtStart(db)).toEqual([{ workspace: k.userId, kind: 'instruction', id: p.programId, title: expect.any(String) }])
        const home = needsYou(db, k.userId, Date.now()).filter((n) => n.type === 'sign-again')
        expect(home).toEqual([expect.objectContaining({ id: p.programId, detail: expect.stringMatching(/"password", and only a passkey approves/) })])
        expect(unprovenAuthority(db, k.userId)[0]!.action).toMatch(/Sign it again/)
      } finally { db.close() }
    } finally {
      if (keyDirBefore === undefined) delete process.env.QED_KEY_DIR; else process.env.QED_KEY_DIR = keyDirBefore
      rmSync(dir, { recursive: true, force: true }); rmSync(keyRoot, { recursive: true, force: true })
    }
  }) })
})
