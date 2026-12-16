/**
 * R17 OPS: operator-assisted recovery (O-5; RR-8.5). Off unless the owner sets QED_OPS_RECOVERY=on, in every mode. Switched on here, in
 * tests only: today's email recovery with the second proof replaced by a new identity check that must match the one on record and two
 * operators' approval; it ends in today's finishing step, with the key the person's browser kept, making a passkey that signs in only.
 */
import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '../core.ts'
import { RECOVERY_DELAY_MS } from '../passkeys.ts'
import { sha256hex } from '../receipts.ts'
import { beginRecoveryFromLink, finishRecoveryFromLink } from '../recovery.ts'
import { SoftAuthenticator } from '../softauthn.ts'
import type { SoftAuthenticator as Soft } from '../softauthn.ts'
import { testPasskey } from '../test-passkey.ts'
import { makeKit, T0, type Kit } from '../testkit.ts'
import { type OperatorDirectory, standing } from './access.ts'
import { opsAuditRows, verifyOpsAudit } from './audit-chain.ts'
import { approveProposal, assertionFrom, draftProposal, opsChallenge, proposalRow, submitProposal } from './four-eyes.ts'
import { assistedRecoveryAsk, BUILD_DEPS } from './http.ts'
import { type CheckOutcome, recordIdentityCheck, recordOperatorCheck } from './identity.ts'
import type { KindDeps } from './kinds.ts'
import { askForHelp, CASE_DAYS, cancelOpenedWhenOff, recordRecoveryCheck, recoveryCases } from './recovery.ts'
import { grantRole } from './ops.fixtures.ts'
import { opsSettings } from './roles.ts'

const RP = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] }
const b64u = (b: Uint8Array): string => Buffer.from(b).toString('base64url')
const check = (name: string, born: string, over: Partial<CheckOutcome> = {}): CheckOutcome => ({ provider: 'simulator', checkRef: `chk_${randomBytes(4).toString('hex')}`, state: 'verified', tier: 'document-and-liveness', attributes: [{ name: 'legal-name', value: name, verifiedAt: T0 }, { name: 'date-of-birth', value: born, verifiedAt: T0 }], decidedAt: T0, ...over })

describe('operator-assisted recovery', () => {
  let k: Kit, keys: Record<string, Soft>, enrolled: Record<string, string>, deps: KindDeps
  const dir: OperatorDirectory = { listed: (p) => p in enrolled, enrolment: (_db: Db, p: string) => (enrolled[p] ? { credentialId: enrolled[p]!, enrolledAt: T0 } : null) }
  const ADMINS = 'usr_a1,usr_a2'
  const person = (id: string, name: string, born: string): void => {
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, id.replace('usr_', ''), name, 'x', T0)
    keys[id] = testPasskey(k.db, id, T0); enrolled[id] = keys[id]!.id
    recordOperatorCheck(k.db, id, check(name, born), T0)
  }
  const operator = (id: string, role: 'support' | 'compliance', name: string, born: string): void => {
    person(id, name, born)
    grantRole(k.db, deps, keys, ['usr_a1', 'usr_a2'], id, role, T0)
  }
  const op = (id: string) => standing(k.db, dir, deps.settings, id).operator!
  const sign = (id: string, c: Uint8Array) => assertionFrom(keys[id]!.get({ challenge: b64u(c), rpId: RP.id }, { origin: RP.origins[0]! }))
  /** A recovery link as today's flow emails it (the token's hash is what QED keeps). */
  const link = (subject: string | null = null): string => {
    const token = randomBytes(32).toString('base64url')
    k.db.run(`INSERT INTO one_time_tokens (id, person_id, purpose, subject, token_hash, created_at, expires_at) VALUES (?, ?, 'recovery-email', ?, ?, ?, ?)`, `ott_${randomBytes(4).toString('hex')}`, k.userId, subject, sha256hex(token), k.clock.now(), k.clock.now() + 3600_000)
    return token
  }
  const on = () => ({ ...deps, settings: opsSettings({ QED_OPS_ADMINS: ADMINS, QED_OPS_RECOVERY: 'on' }) })
  const propose = (by: string, caseId: string, now: number) => {
    const d = draftProposal(k.db, deps, op(by), { kind: 'assisted-recovery', target: `recovery:${caseId}`, why: 'The person passed a new identity check; helping them back in' }, now)
    return submitProposal(k.db, deps, op(by), d, sign(by, d.challenge), now)
  }
  const approve = (by: string, id: string, now: number) => approveProposal(k.db, deps, op(by), id, sign(by, opsChallenge('approve', id, proposalRow(k.db, id)!.doc_hash)), now)

  beforeEach(() => {
    k = makeKit(); keys = {}; enrolled = {}
    deps = { dir, settings: opsSettings({ QED_OPS_ADMINS: ADMINS }) }
    person('usr_a1', 'Avi Admin', '1970-01-01'); person('usr_a2', 'Bea Admin', '1971-01-01')
    operator('usr_sup', 'support', 'Sam Support', '1984-01-01'); operator('usr_com', 'compliance', 'Cora Compliance', '1979-02-02')
    recordIdentityCheck(k.db, k.userId, 'onboarding', check('Test Owner', '1985-05-05'), T0 - 86_400_000)
  })

  it('is off unless the owner sets the switch: asking, proposing and the route all refuse, and the operators are told it is off', () => {
    expect(() => askForHelp(k.db, deps.settings, link(), '127.0.0.1', T0)).toThrow(/switched off/)
    expect(() => assistedRecoveryAsk({ db: k.db, body: { token: link() }, ip: '127.0.0.1', now: T0 }, BUILD_DEPS)).toThrow(/switched off/)
    expect(() => draftProposal(k.db, deps, op('usr_sup'), { kind: 'assisted-recovery', target: 'recovery:orc_x', why: 'Trying while it is switched off' }, T0)).toThrow(/switched off.*security and legal review/)
    expect(recoveryCases(k.db, op('usr_sup'), deps.settings, T0)).toMatchObject({ recovery: 'off', words: expect.stringMatching(/Only the owner turns it on/) })
    for (const v of ['1', 'true', 'ON', 'yes']) expect(opsSettings({ QED_OPS_RECOVERY: v }).recovery, v).toBe(false)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM ops_recoveries')!.n).toBe(0)
  })

  it('switched on: the person asks from today\'s link (it is spent), keeps the finishing key, and everyone is told; only the key\'s hash is kept', () => {
    deps = on()
    const token = link()
    const asked = askForHelp(k.db, deps.settings, token, '127.0.0.1', T0)
    expect(asked.finishKey).toMatch(/^[A-Za-z0-9_-]{20,}$/)
    expect(k.db.get<{ secret_hash: string; state: string }>('SELECT secret_hash, state FROM ops_recoveries WHERE id = ?', asked.reference)).toEqual({ secret_hash: sha256hex(asked.finishKey), state: 'asked' })
    expect(JSON.stringify(k.db.all('SELECT * FROM ops_recoveries'))).not.toContain(asked.finishKey)
    expect(() => askForHelp(k.db, deps.settings, token, '127.0.0.1', T0)).toThrow(/already used/)
    expect(k.db.all<{ kind: string }>('SELECT kind FROM security_events WHERE person_id = ?', k.userId).map((e) => e.kind)).toContain('recovery-help-asked')
    expect(opsAuditRows(k.db).at(-1)).toMatchObject({ action: 'ops.recovery.ask', subject: `recovery:${asked.reference}` })
    expect(() => askForHelp(k.db, deps.settings, link(), '127.0.0.1', T0)).toThrow(/already asked/)
  })

  it('the new identity check must match the one on record: another person, a weaker tier, or none on record is refused', () => {
    deps = on()
    const a = askForHelp(k.db, deps.settings, link(), '127.0.0.1', T0)
    expect(recordRecoveryCheck(k.db, a.reference, check('Someone Else', '1985-05-05'), T0 + 1)).toEqual({ state: 'refused', why: 'the new identity check is of another person than the check on record' })
    const b = askForHelp(k.db, deps.settings, link(), '127.0.0.1', T0 + 2)
    expect(recordRecoveryCheck(k.db, b.reference, check('Test Owner', '1985-05-05', { tier: 'document' }), T0 + 3).why).toMatch(/liveness/)
    const c = askForHelp(k.db, deps.settings, link(), '127.0.0.1', T0 + 4)
    expect(recordRecoveryCheck(k.db, c.reference, check('  test   OWNER ', '1985-05-05'), T0 + 5)).toEqual({ state: 'checked', why: null })
    // an account with no check on record cannot be recovered this way
    k.db.run(`DELETE FROM ops_identity WHERE person_id = ? AND purpose = 'onboarding'`, k.userId)
    k.db.run(`UPDATE ops_recoveries SET state = 'refused' WHERE id = ?`, c.reference)
    const d = askForHelp(k.db, deps.settings, link(), '127.0.0.1', T0 + 6)
    expect(recordRecoveryCheck(k.db, d.reference, check('Test Owner', '1985-05-05'), T0 + 7).why).toMatch(/no earlier identity check on record/)
  })

  afterEach(() => { vi.unstubAllEnvs() })

  it('two operators approve; today\'s recovery starts with the person\'s own key; after the wait today\'s finishing step makes a passkey that signs in only', async () => {
    vi.stubEnv('QED_OPS_RECOVERY', 'on') // the finishing step asks the owner's switch itself
    deps = on()
    const a = askForHelp(k.db, deps.settings, link(), '127.0.0.1', T0)
    recordRecoveryCheck(k.db, a.reference, check('Test Owner', '1985-05-05'), T0 + 1)
    const p = propose('usr_sup', a.reference, T0 + 2)
    // nothing secret is in what the operators signed
    expect(p.body).not.toContain(a.finishKey)
    expect(p.body).not.toContain(sha256hex(a.finishKey))
    expect(approve('usr_com', p.id, T0 + 3)).toMatchObject({ state: 'applied', outcome: expect.stringMatching(/has started/) })
    const req = k.db.get<{ id: string; via: string; method: string; secret_hash: string; available_at: number }>('SELECT id, via, method, secret_hash, available_at FROM recovery_requests WHERE person_id = ?', k.userId)!
    expect(req).toMatchObject({ via: 'email', method: 'email+operators', secret_hash: sha256hex(a.finishKey), available_at: T0 + 3 + RECOVERY_DELAY_MS })
    expect(k.db.all<{ kind: string }>('SELECT kind FROM security_events WHERE person_id = ?', k.userId).map((e) => e.kind)).toContain('recovery-started')
    expect(recoveryCases(k.db, op('usr_sup'), deps.settings, T0 + 4).cases[0]).toMatchObject({ state: 'opened', requestId: req.id })
    expect(JSON.stringify(recoveryCases(k.db, op('usr_sup'), deps.settings, T0 + 4))).not.toMatch(new RegExp(`${a.finishKey}|secret|token`))
    // before the wait ends, today's finishing step refuses
    await expect(beginRecoveryFromLink(k.db, RP, { token: link(req.id), finishKey: a.finishKey }, T0 + 5)).rejects.toThrow(/can be finished from/)
    const after = req.available_at + 1000
    k.clock.set(after)
    // a key that is not the person's own is refused
    await expect(beginRecoveryFromLink(k.db, RP, { token: link(req.id), finishKey: 'not-the-key-the-browser-kept' }, after)).rejects.toThrow(/not the finishing key/)
    const b = await beginRecoveryFromLink(k.db, RP, { token: link(req.id), finishKey: a.finishKey }, after)
    const fresh = new SoftAuthenticator({ origin: RP.origins[0]!, rpId: RP.id })
    const done = await finishRecoveryFromLink(k.db, RP, { challengeId: b.challengeId, response: fresh.create(b.options as never) }, { ip: '127.0.0.1', ua: 'test' }, after)
    expect(done.authority).toBe('signin')
    expect(k.db.get<{ authority: string }>('SELECT authority FROM webauthn_credentials WHERE id = ?', fresh.id)!.authority).toBe('signin')
    expect(verifyOpsAudit(k.db).ok).toBe(true)
  })

  it('never by a member of the household, and never by one operator alone', () => {
    deps = on()
    const a = askForHelp(k.db, deps.settings, link(), '127.0.0.1', T0)
    recordRecoveryCheck(k.db, a.reference, check('Test Owner', '1985-05-05'), T0 + 1)
    k.db.run(`INSERT INTO memberships (workspace_id, person_id, role, created_at) VALUES (?, 'usr_com', 'viewer', ?)`, k.userId, T0)
    const p = propose('usr_sup', a.reference, T0 + 2)
    expect(() => approve('usr_com', p.id, T0 + 3)).toThrow(/belong to the household/)
    expect(() => approve('usr_sup', p.id, T0 + 3)).toThrow(/never both proposes and approves/)
    expect(k.db.get('SELECT 1 FROM recovery_requests WHERE person_id = ?', k.userId)).toBeUndefined()
  })

  it('switched off between the proposal and the approval: the approval is refused and no recovery starts', () => {
    deps = on()
    const a = askForHelp(k.db, deps.settings, link(), '127.0.0.1', T0)
    recordRecoveryCheck(k.db, a.reference, check('Test Owner', '1985-05-05'), T0 + 1)
    const p = propose('usr_sup', a.reference, T0 + 2)
    deps = { ...deps, settings: opsSettings({ QED_OPS_ADMINS: ADMINS }) }
    expect(approve('usr_com', p.id, T0 + 3)).toMatchObject({ state: 'refused', outcome: expect.stringMatching(/switched off/) })
    expect(k.db.get('SELECT 1 FROM recovery_requests WHERE person_id = ?', k.userId)).toBeUndefined()
  })

  it(`a case not checked and approved within ${CASE_DAYS} days lapses`, () => {
    deps = on()
    const a = askForHelp(k.db, deps.settings, link(), '127.0.0.1', T0)
    const late = T0 + (CASE_DAYS + 1) * 86_400_000
    expect(recoveryCases(k.db, op('usr_sup'), deps.settings, late).cases[0]).toMatchObject({ id: a.reference, state: 'lapsed' })
    expect(() => recordRecoveryCheck(k.db, a.reference, check('Test Owner', '1985-05-05'), late)).toThrow(/lapsed/)
  })

  it('switching it off cancels the recoveries already opened: the request, the case, a word to everyone, a row in the chain; and it cancels only once', () => {
    deps = on()
    const a = askForHelp(k.db, deps.settings, link(), '127.0.0.1', T0)
    recordRecoveryCheck(k.db, a.reference, check('Test Owner', '1985-05-05'), T0 + 1)
    approve('usr_com', propose('usr_sup', a.reference, T0 + 2).id, T0 + 3)
    const req = () => k.db.get<{ id: string; cancelled_at: number | null; cancelled_by: string | null }>('SELECT id, cancelled_at, cancelled_by FROM recovery_requests WHERE person_id = ?', k.userId)!
    expect(req().cancelled_at).toBeNull()
    // still on: nothing is cancelled
    expect(cancelOpenedWhenOff(k.db, deps.settings, T0 + 10)).toBe(0)
    expect(req().cancelled_at).toBeNull()
    // off: the opened recovery is cancelled, not merely refused when someone next asks
    const off = opsSettings({ QED_OPS_ADMINS: ADMINS })
    expect(cancelOpenedWhenOff(k.db, off, T0 + 20)).toBe(1)
    expect(req()).toMatchObject({ cancelled_at: T0 + 20, cancelled_by: 'operators-off' })
    expect(k.db.all<{ kind: string }>('SELECT kind FROM security_events WHERE person_id = ?', k.userId).map((e) => e.kind)).toContain('recovery-cancelled')
    expect(recoveryCases(k.db, op('usr_sup'), off, T0 + 21).cases[0]).toMatchObject({ id: a.reference, state: 'refused', why: expect.stringMatching(/switched operator-assisted recovery off/) })
    expect(opsAuditRows(k.db).filter((r) => r.action === 'ops.recovery.cancel')).toHaveLength(1)
    expect(cancelOpenedWhenOff(k.db, off, T0 + 30)).toBe(0)
    expect(verifyOpsAudit(k.db).ok).toBe(true)
  })

  it('switched off after the recovery was opened, today\'s finishing step refuses it at once, even before anyone has looked at the console', async () => {
    vi.stubEnv('QED_OPS_RECOVERY', 'on')
    deps = on()
    const a = askForHelp(k.db, deps.settings, link(), '127.0.0.1', T0)
    recordRecoveryCheck(k.db, a.reference, check('Test Owner', '1985-05-05'), T0 + 1)
    approve('usr_com', propose('usr_sup', a.reference, T0 + 2).id, T0 + 3)
    const reqId = k.db.get<{ id: string }>('SELECT id FROM recovery_requests WHERE person_id = ?', k.userId)!.id
    const after = T0 + 3 + RECOVERY_DELAY_MS + 1000
    vi.stubEnv('QED_OPS_RECOVERY', '') // the owner switched it off
    k.clock.set(after)
    await expect(beginRecoveryFromLink(k.db, RP, { token: link(reqId), finishKey: a.finishKey }, after)).rejects.toThrow(/switched off|cancelled/)
    expect(k.db.get<{ cancelled_by: string }>('SELECT cancelled_by FROM recovery_requests WHERE id = ?', reqId)!.cancelled_by).toBe('operators-off')
  })
})
