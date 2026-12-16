/**
 * R15 FIN-B review of D-247 (claude/r15-authfix f8ba480e, merged 4428d982; head e6672ce6), 28 Nov 2026. A same-model-family reviewer's
 * tests, not the author's; a test named FINDING states the outcome the rule promises and fails until it holds. In process, in-memory
 * databases, scripted prices, no network, no model.
 *
 *   npx vitest run server/authority-r4.r15-review.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import { createApproval } from './approvals.ts'
import { restingOn } from './authority-rests.ts'
import { addPayee, previewAction } from './owner.ts'
import { makeRecoveryCodes, suspendPasskeyWithCode } from './passkeys.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { runTick, schedulerTick } from './runner.ts'
import type { SoftAuthenticator } from './softauthn.ts'
import { approvalEvidence, approveWithPasskey, testPasskey } from './test-passkey.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { needsYou } from './views.ts'
import type { Session } from './auth.ts'

const DAY = 86_400_000
function twoPasskeys(k: Kit) {
  const a = testPasskey(k.db, k.userId, k.clock.now())
  const b = testPasskey(k.db, k.userId, k.clock.now(), { fresh: true })
  return { a, b, codes: makeRecoveryCodes(k.db, k.userId, k.clock.now()) }
}
const sessionOf = (k: Kit, auth: SoftAuthenticator): Session => ({ userId: k.userId, csrf: 'c', sessionHash: `h-${auth.id}`, stepUpFresh: true, passwordStepUpFresh: false, expiresAt: k.clock.now() + DAY, authMethod: 'passkey', credentialId: auth.id, workspaceId: k.userId, confirmedBy: auth.id } as Session)
const INVEST = { instrumentId: 'coindcx:BTCINR', amount: 100_000, schedule: { type: 'every', minutes: 2 } }
const LIMITS = (k: Kit) => ({ expiresAt: k.clock.now() + 30 * DAY, runMode: 'auto', maxPerRun: 100_000, maxPerMonth: 1_000_000 })
function instruction(k: Kit, by: SoftAuthenticator, params: unknown = INVEST, programId?: string): { programId: string; approvalId: string } {
  const d = saveDraft(k.ctx, k.userId, { ...(programId ? { programId } : { kind: 'invest' }), params, authority: LIMITS(k) })
  const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
  approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now(), { auth: by })
  activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
  return { programId: d.programId, approvalId: req.approvalId }
}
const runsOf = (k: Kit, programId: string) => k.db.get<{ n: number }>('SELECT COUNT(*) n FROM runs WHERE program_id = ?', programId)!.n
async function minutes(k: Kit, m: number): Promise<void> { for (let i = 0; i < m; i++) { k.clock.advance(60_000); k.btc(6_600_000); schedulerTick(k.ctx); runTick(k.ctx); await settle(k, 1); runTick(k.ctx) } }

describe('D-247 (1): everything resting on a passkey is listed before the person confirms (restingOn, the route GET .../resting)', () => {
  it('FINDING AR4-1 (Medium): an approved payment not yet sent, which stops when the passkey is suspended, is listed', async () => {
    const k = makeKit(); k.btc(6_600_000)
    const { a } = twoPasskeys(k)
    const y = addPayee(k.db, k.userId, { name: 'Ravi Kumar', handle: 'ravi.kumar@upi', category: 'family' }, k.clock.now())
    const later = await previewAction(k.ctx, k.userId, { kind: 'payment', purpose: 'spend', payeeId: y.id, amount: 50_000 })
    approveWithPasskey(k.db, k.userId, later.approvalId, k.clock.now(), { auth: a })
    // the author's own test shows it is refused at submission once the passkey is suspended; the person is not told before
    expect(restingOn(k.db, a.id).map((x) => x.id).join(' '), 'listed before the suspension is confirmed').toMatch(later.approvalId)
  })
  it('FINDING AR4-1: a shared workspace\'s request that this passkey has signed and that waits for another signer is listed', async () => {
    const k = makeKit()
    const { a } = twoPasskeys(k)
    const ap = createApproval(k.db, k.userId, { purpose: 'fx-conversion', subject: 'fx:two', document: '{"v":2,"two":true}', requiresStepUp: false, required: 2 }, k.clock.now())
    // the first signature, as signApproval records one of several (it stays unconfirmed until the second)
    k.db.run('INSERT INTO approval_signatures (approval_id, person_id, credential_id, evidence_json, signed_at) VALUES (?, ?, ?, ?, ?)', ap.id, k.userId, a.id, JSON.stringify(approvalEvidence(k.db, ap, a)), k.clock.now())
    expect(restingOn(k.db, a.id).map((x) => x.id).join(' ')).toMatch(ap.id)
  })
})

describe('D-247 (2): the one-step re-sign', () => {
  async function stopped() {
    const k = makeKit(); k.btc(6_600_000)
    const { a, b, codes } = twoPasskeys(k)
    const p = instruction(k, a)
    return { k, a, b, codes, ...p }
  }
  it('FINDING AR4-4 (Low): the terms are the same, parameters and limits byte for byte (the code says "exactly the same"; the re-signed version adds carriesForward to its limits)', async () => {
    const { k, b, a, codes, programId } = await stopped()
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now() + 1000)
    const r = requestProgramApproval(k.ctx, k.userId, programId, ['schedule-over-limit'])
    const v = (n: number) => k.db.get<{ p: string; a: string }>('SELECT params_json p, authority_json a FROM program_versions WHERE program_id = ? AND version = ?', programId, n)!
    expect(v(r.version)).toEqual(v(1))
  })
  it('FINDING AR4-2 (Medium): with an amendment drafted before the stop, "sign it again" signs the terms in force, not the unsigned amendment', async () => {
    const { k, b, a, codes, programId } = await stopped()
    saveDraft(k.ctx, k.userId, { programId, params: { ...INVEST, amount: 900_000 }, authority: { ...LIMITS(k), maxPerRun: 900_000, maxPerMonth: 9_000_000 } }) // drafted, not signed
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now() + 1000)
    const r = requestProgramApproval(k.ctx, k.userId, programId, ['schedule-over-limit']) // the button Home's "Sign it again" leads to
    expect(JSON.parse(k.db.get<{ p: string }>('SELECT params_json p FROM program_versions WHERE program_id = ? AND version = ?', programId, r.version)!.p).amount, 'the amount the person is asked to sign').toBe(100_000)
  })
  it('FINDING AR4-3 (High for the person): an instruction signed with a contradiction the person accepted is signed again by the page\'s one button (POST .../approval with no acknowledgement, Instructions.tsx :330)', async () => {
    const { k, b, a, codes, programId } = await stopped()
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now() + 1000)
    let answer: string
    try { answer = requestProgramApproval(k.ctx, k.userId, programId).approvalId } catch (e) { answer = `refused (${(e as { code?: string }).code}): ${(e as Error).message}` }
    // the page offers no way to accept it again (only the composer handles contradictions), so the stopped instruction cannot be signed from it
    expect(answer).toMatch(/^apr_/)
  })
  it('two presses at once: one version is drafted, not two', async () => {
    const { k, b, a, codes, programId } = await stopped()
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now() + 1000)
    const [r1, r2] = [requestProgramApproval(k.ctx, k.userId, programId, ['schedule-over-limit']), requestProgramApproval(k.ctx, k.userId, programId, ['schedule-over-limit'])]
    expect({ same: r1.version === r2.version, drafts: k.db.get<{ n: number }>("SELECT COUNT(*) n FROM program_versions WHERE program_id = ? AND state = 'draft'", programId)!.n }).toEqual({ same: true, drafts: 1 })
  })
})

describe('D-247 (4): no runs while stopped; when signed again, no burst of missed runs', () => {
  it('a two-minute instruction stopped for 30 minutes: no run while stopped, and at most one run in the first minute after it is signed again', async () => {
    const k = makeKit(); k.btc(6_600_000)
    const { a, b, codes } = twoPasskeys(k)
    const p = instruction(k, a)
    await minutes(k, 3)
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now())
    const atStop = runsOf(k, p.programId)
    await minutes(k, 30)
    expect(runsOf(k, p.programId)).toBe(atStop)
    const r = requestProgramApproval(k.ctx, k.userId, p.programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, r.approvalId, k.clock.now(), { auth: b }); activateProgram(k.ctx, k.userId, p.programId, r.approvalId)
    await minutes(k, 1)
    expect(runsOf(k, p.programId) - atStop, 'runs in the first minute after signing again').toBeLessThanOrEqual(1)
  }, 120_000)
})

describe('D-247 (5): the suspension path as a person takes it (the function the route calls, with a saved code)', () => {
  it('the notice, the history line and Home each name what stopped, and the passkey is suspended', async () => {
    const k = makeKit(); k.btc(6_600_000)
    const { a, b, codes } = twoPasskeys(k)
    const p = instruction(k, a)
    const out = await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now() + 1000)
    const notice = k.db.get<{ title: string; body: string }>(`SELECT title, body FROM notices WHERE user_id = ? AND subject = 'signatures-stopped'`, k.userId)
    const history = k.db.get<{ d: string }>(`SELECT detail_json d FROM security_events WHERE person_id = ? AND kind = 'signatures-stopped'`, k.userId)
    const home = needsYou(k.db, k.userId, k.clock.now() + 2000).filter((n) => n.type === 'sign-again')
    expect({ listed: out.resting.map((x) => x.id), notice: !!notice && /stop|sign/i.test(`${notice.title} ${notice.body}`), history: history?.d.includes(p.programId), home: home.map((n) => n.id), suspended: k.db.get<{ s: number | null }>('SELECT suspended_at s FROM webauthn_credentials WHERE id = ?', a.id)!.s !== null })
      .toEqual({ listed: [p.programId], notice: true, history: true, home: [p.programId], suspended: true })
  })
})
