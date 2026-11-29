/**
 * R15 AUTHFIX round 5: "Sign it again" signs the terms in force, the same terms byte for byte, and asks again in what is signed
 * what the person accepted the first time (AR4-2, AR4-3, AR4-4). In process, in-memory databases, scripted prices, no network.
 *
 *   npx vitest run server/resign-terms.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import type { Session } from './auth.ts'
import { runsCounted } from './liquidity.ts'
import { makeRecoveryCodes, suspendPasskeyWithCode } from './passkeys.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { runTick, schedulerTick } from './runner.ts'
import type { SoftAuthenticator } from './softauthn.ts'
import { approveWithPasskey, testPasskey } from './test-passkey.ts'
import { type Kit, makeKit, settle } from './testkit.ts'

const DAY = 86_400_000
type Signed = { accepted?: string[]; signedAgain?: string }
const docOf = (r: { draft: { doc: unknown } }): Signed => r.draft.doc as Signed
const INVEST = { instrumentId: 'coindcx:BTCINR', amount: 100_000, schedule: { type: 'every', minutes: 2 } }
const LIMITS = (k: Kit, more: Record<string, unknown> = {}) => ({ expiresAt: k.clock.now() + 30 * DAY, runMode: 'auto', maxPerRun: 100_000, maxPerMonth: 1_000_000, ...more })
const sessionOf = (k: Kit, auth: SoftAuthenticator): Session => ({ userId: k.userId, csrf: 'c', sessionHash: `h-${auth.id}`, stepUpFresh: true, passwordStepUpFresh: false, expiresAt: k.clock.now() + DAY, authMethod: 'passkey', credentialId: auth.id, workspaceId: k.userId, confirmedBy: auth.id } as Session)
async function minutes(k: Kit, m: number): Promise<void> { for (let i = 0; i < m; i++) { k.clock.advance(60_000); k.btc(6_600_000); schedulerTick(k.ctx); runTick(k.ctx); await settle(k, 1); runTick(k.ctx) } }
const version = (k: Kit, programId: string, n: number) => k.db.get<{ state: string; params_json: string; authority_json: string }>('SELECT state, params_json, authority_json FROM program_versions WHERE program_id = ? AND version = ?', programId, n)!

async function stoppedInstruction(more: Record<string, unknown> = {}) {
  const k = makeKit(); k.btc(6_600_000)
  const a = testPasskey(k.db, k.userId, k.clock.now())
  const b = testPasskey(k.db, k.userId, k.clock.now(), { fresh: true })
  const codes = makeRecoveryCodes(k.db, k.userId, k.clock.now())
  const d = saveDraft(k.ctx, k.userId, { kind: 'invest', params: INVEST, authority: LIMITS(k, more) })
  const first = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
  approveWithPasskey(k.db, k.userId, first.approvalId, k.clock.now(), { auth: a })
  activateProgram(k.ctx, k.userId, d.programId, first.approvalId)
  return { k, a, b, codes, programId: d.programId, first }
}

describe('AR4-3: what was accepted the first time is asked again, in the same words, in what is signed', () => {
  it('the request carries the accepted contradiction and says the terms are signed again; signed with the passkey in use, it is in force', async () => {
    const { k, a, b, codes, programId, first } = await stoppedInstruction()
    expect(docOf(first).accepted?.length).toBeGreaterThan(0)
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0]!, k.clock.now() + 1000)
    const r = requestProgramApproval(k.ctx, k.userId, programId)
    expect(docOf(r).accepted).toEqual(docOf(first).accepted)
    expect(docOf(r).signedAgain).toMatch(/^The same parameters and limits as version 1, unchanged, signed again/)
    approveWithPasskey(k.db, k.userId, r.approvalId, k.clock.now(), { auth: b })
    activateProgram(k.ctx, k.userId, programId, r.approvalId)
    expect(version(k, programId, r.version).state).toBe('live')
  })
})

describe('AR4-2: "Sign it again" signs the terms in force; the amendment stays a draft, signed only as itself', () => {
  it('two drafts side by side: the re-sign puts version 1\'s terms in force, the amendment stays a draft and is signed when asked for', async () => {
    const { k, a, b, codes, programId } = await stoppedInstruction()
    saveDraft(k.ctx, k.userId, { programId, params: { ...INVEST, amount: 900_000 }, authority: { ...LIMITS(k), maxPerRun: 900_000, maxPerMonth: 9_000_000 } })
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0]!, k.clock.now() + 1000)
    const again = requestProgramApproval(k.ctx, k.userId, programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, again.approvalId, k.clock.now(), { auth: b })
    activateProgram(k.ctx, k.userId, programId, again.approvalId)
    expect(JSON.parse(version(k, programId, again.version).params_json).amount).toBe(100_000)
    expect(version(k, programId, again.version).state).toBe('live')
    expect(version(k, programId, 2).state, 'the amendment').toBe('draft')
    const amend = requestProgramApproval(k.ctx, k.userId, programId, ['schedule-over-limit'], { amendment: true })
    expect(amend.version).toBe(2)
    expect(docOf(amend).signedAgain).toBeUndefined()
    approveWithPasskey(k.db, k.userId, amend.approvalId, k.clock.now(), { auth: b })
    activateProgram(k.ctx, k.userId, programId, amend.approvalId)
    expect(JSON.parse(version(k, programId, 2).params_json).amount).toBe(900_000)
    expect(version(k, programId, 2).state).toBe('live')
  })
})

describe('AR4-4: the same limits byte for byte, and nothing starts afresh', () => {
  it('a limit of runs in all counts the runs of the version signed again', async () => {
    const { k, a, b, codes, programId } = await stoppedInstruction({ maxRuns: 3 })
    await minutes(k, 3)
    const before = runsCounted(k.db, programId, 1, {}, ['done', 'partial', 'executing'])
    expect(before).toBeGreaterThan(0)
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0]!, k.clock.now())
    const r = requestProgramApproval(k.ctx, k.userId, programId, ['schedule-over-limit'])
    expect({ p: version(k, programId, r.version).params_json, a: version(k, programId, r.version).authority_json }).toEqual({ p: version(k, programId, 1).params_json, a: version(k, programId, 1).authority_json })
    approveWithPasskey(k.db, k.userId, r.approvalId, k.clock.now(), { auth: b })
    activateProgram(k.ctx, k.userId, programId, r.approvalId)
    expect(runsCounted(k.db, programId, r.version, JSON.parse(version(k, programId, r.version).authority_json), ['done', 'partial', 'executing'])).toBe(before)
    await minutes(k, 30)
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM runs WHERE program_id = ? AND state IN ('done', 'partial', 'executing')`, programId)!.n, 'three runs in all, across both versions').toBeLessThanOrEqual(3)
  })
})
