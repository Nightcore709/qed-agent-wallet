/**
 * R15 FIN-B review of the authority lane's round 5 (merged at ba5c0dfe), 29 Nov 2026: "Sign it again" against a re-sign copy left from an
 * earlier stop, an amendment signed in between, and an approval for an old copy used later. A same-model-family reviewer's tests; a FINDING
 * fails until fixed. In memory, the product's own paths, no network.
 *
 *   npx vitest run server/authority-r6.r15-review.test.ts --maxWorkers=2
 */
import { describe, expect, it } from 'vitest'
import { makeRecoveryCodes, suspendPasskeyWithCode } from './passkeys.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import type { SoftAuthenticator } from './softauthn.ts'
import { approveWithPasskey, testPasskey } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { Session } from './auth.ts'

const DAY = 86_400_000
const ACK = ['schedule-over-limit']
const sessionOf = (k: Kit, auth: SoftAuthenticator): Session => ({ userId: k.userId, csrf: 'c', sessionHash: `h-${auth.id}`, stepUpFresh: true, passwordStepUpFresh: false, expiresAt: k.clock.now() + DAY, authMethod: 'passkey', credentialId: auth.id, workspaceId: k.userId, confirmedBy: auth.id } as Session)
const INVEST = (amount: number) => ({ instrumentId: 'coindcx:BTCINR', amount, schedule: { type: 'every', minutes: 2 } })
const LIMITS = (k: Kit, per: number) => ({ expiresAt: k.clock.now() + 30 * DAY, runMode: 'auto', maxPerRun: per, maxPerMonth: per * 10 })
const amountOf = (k: Kit, programId: string, version: number) => JSON.parse(k.db.get<{ p: string }>('SELECT params_json p FROM program_versions WHERE program_id = ? AND version = ?', programId, version)!.p).amount as number
const liveOf = (k: Kit, programId: string) => k.db.get<{ v: number }>('SELECT live_version v FROM programs WHERE id = ?', programId)!.v

function setup() {
  const k = makeKit(); k.btc(6_600_000)
  const a = testPasskey(k.db, k.userId, k.clock.now())
  const b = testPasskey(k.db, k.userId, k.clock.now(), { fresh: true })
  const c = testPasskey(k.db, k.userId, k.clock.now(), { fresh: true })
  const codes = makeRecoveryCodes(k.db, k.userId, k.clock.now())
  const d = saveDraft(k.ctx, k.userId, { kind: 'invest', params: INVEST(100_000), authority: LIMITS(k, 100_000) })
  const req = requestProgramApproval(k.ctx, k.userId, d.programId, ACK)
  approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now(), { auth: a }); activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
  return { k, a, b, c, codes, programId: d.programId }
}

describe('D-247 round 5: "Sign it again" means the terms in force NOW', () => {
  it('AR6-1 (holds): a re-sign copy left from an earlier stop is not what is signed after an amendment has been signed in between', async () => {
    const { k, a, b, c, codes, programId } = setup()
    // stop 1: A suspended; the person opens "Sign it again" (a copy of v1 is drafted) but signs an amendment instead (v3, 2,000)
    k.clock.advance(1000); await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now())
    requestProgramApproval(k.ctx, k.userId, programId, ACK) // the copy, left as a draft
    saveDraft(k.ctx, k.userId, { programId, params: INVEST(200_000), authority: LIMITS(k, 200_000) })
    const am = requestProgramApproval(k.ctx, k.userId, programId, ACK, { amendment: true })
    approveWithPasskey(k.db, k.userId, am.approvalId, k.clock.now(), { auth: b }); activateProgram(k.ctx, k.userId, programId, am.approvalId)
    const inForce = liveOf(k, programId)
    expect(amountOf(k, programId, inForce)).toBe(200_000)
    // stop 2: B suspended; "Sign it again" must offer the terms now in force (2,000), not the old copy of version 1 (1,000)
    k.clock.advance(1000); await suspendPasskeyWithCode(k.db, sessionOf(k, c), b.id, codes[1], k.clock.now())
    const again = requestProgramApproval(k.ctx, k.userId, programId, ACK)
    expect(amountOf(k, programId, again.version), `asked to sign version ${again.version} as "the same terms" as version ${inForce}`).toBe(200_000)
  })

  it('AR6-2 (holds): an approval of an old re-sign copy, used after an amendment was put in force, does not replace the terms in force with older ones', async () => {
    const { k, a, b, codes, programId } = setup()
    k.clock.advance(1000); await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now())
    const copy = requestProgramApproval(k.ctx, k.userId, programId, ACK) // the copy of v1 (1,000), signed but not yet activated
    approveWithPasskey(k.db, k.userId, copy.approvalId, k.clock.now(), { auth: b })
    saveDraft(k.ctx, k.userId, { programId, params: INVEST(200_000), authority: LIMITS(k, 200_000) })
    const am = requestProgramApproval(k.ctx, k.userId, programId, ACK, { amendment: true })
    approveWithPasskey(k.db, k.userId, am.approvalId, k.clock.now(), { auth: b }); activateProgram(k.ctx, k.userId, programId, am.approvalId)
    expect(amountOf(k, programId, liveOf(k, programId))).toBe(200_000)
    let outcome: string
    try { activateProgram(k.ctx, k.userId, programId, copy.approvalId); outcome = `activated: in force now ${amountOf(k, programId, liveOf(k, programId))}` } catch (e) { outcome = `refused (${(e as { code?: string }).code})` }
    expect(outcome).toMatch(/^refused/)
  })
})
