/**
 * R17 MODE lane, ADR-1 decision 8 and amendment A5: `live` refuses to start and names EVERY missing requirement. Every requirement is missing today,
 * by design. A recorded item counts only with two operators' signatures, this installation's id and an expiry; no operator can sign in this build, so
 * the reader accepts nothing and says why. server/legal.ts holds the record's format and validator (it extends the existing real-money gate).
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { type Agreement, checkPermit, loadLaunchPermits, NO_OPERATOR_WORDS, permitHash } from './legal.ts'
import { livePreflightRefusal, registerRequirement, requirements, runPreflight } from './live-preflight.ts'

const APP = join(import.meta.dirname, '..')
const TECH = { QED_PUBLIC_ORIGIN: 'https://qed.example.tech', QED_MONEY_MODE: 'live' }
const CHECKED_HERE = ['origin-tech', 'no-test-settings']
const IDS = ['origin-tech', 'no-test-settings', 'licence-or-partner', 'kyc-provider', 'sanctions-screening', 'reconciliation', 'offsite-backups-restore-drill', 'alert-destination', 'key-custody', 'contract-audit', 'price-entitlements', 'legal-documents', 'data-residency', 'grievance-officer', 'retention-schedule', 'travel-rule', 'adviser-review', 'two-operators']
const ctxOf = (env: Record<string, string>, extra: Record<string, unknown> = {}) => ({ env, now: Date.parse('2026-12-10T00:00:00Z'), permits: [] as unknown[], agreements: [] as Agreement[], installationId: null as string | null, ...extra })

describe('the requirements', () => {
  it('registers every one this stage can state, each with an id, an area, plain words and a kind', () => {
    expect(requirements().map((r) => r.id)).toEqual(expect.arrayContaining(IDS))
    for (const r of requirements()) { expect(r.id).toMatch(/^[a-z][a-z0-9-]+$/); expect(r.area.length).toBeGreaterThan(2); expect(r.words.length).toBeGreaterThan(10); expect(['checked', 'recorded']).toContain(r.kind) }
    expect(requirements().filter((r) => r.kind === 'checked').map((r) => r.id).sort()).toEqual(['no-test-settings', 'origin-tech'])
  })
  it('every one is missing today, in any mode, and says why', () => {
    for (const env of [{}, TECH, { QED_MONEY_MODE: 'sandbox' }] as Record<string, string>[]) {
      const r = runPreflight(ctxOf(env))
      expect(r.ok).toBe(false)
      expect(r.missing.map((m) => m.id)).toEqual(expect.arrayContaining(IDS.filter((i) => i !== 'origin-tech' && i !== 'no-test-settings')))
      for (const m of r.missing) expect(m.why.length).toBeGreaterThan(5)
    }
  })
  it('the two checked ones are met when they hold', () => {
    const r = runPreflight(ctxOf({ QED_PUBLIC_ORIGIN: 'https://qed.example.tech' }))
    expect(r.missing.map((m) => m.id)).not.toContain('origin-tech')
    expect(r.missing.map((m) => m.id)).not.toContain('no-test-settings')
    expect(runPreflight(ctxOf({ QED_PUBLIC_ORIGIN: 'https://qed.example.in' })).missing.map((m) => m.id)).toContain('origin-tech')
    const t = runPreflight(ctxOf({ ...TECH, QED_TEST_STACK: '1', QED_COOL_OFF_SEC: '6' })).missing.find((m) => m.id === 'no-test-settings')!
    expect(t.why).toContain('QED_TEST_STACK'); expect(t.why).toContain('QED_COOL_OFF_SEC')
  })
  it('a licence or partner record for a market in QED_LIVE_MARKETS is needed; even one that exists does not count without operators', () => {
    const find = (env: Record<string, string>, agreements: Agreement[] = []) => runPreflight(ctxOf(env, { agreements })).missing.find((m) => m.id === 'licence-or-partner')!
    expect(find(TECH).why).toContain('QED_LIVE_MARKETS')
    expect(find({ ...TECH, QED_LIVE_MARKETS: 'IN' }).why).toMatch(/no licence or partner record/)
    const a: Agreement = { capability: 'x', jurisdiction: 'IN', kind: 'partner', holder: 'h', reference: 'r', from: '2026-01-01T00:00:00Z' }
    expect(find({ ...TECH, QED_LIVE_MARKETS: 'IN' }, [a]).why).toContain(NO_OPERATOR_WORDS)
    expect(find({ ...TECH, QED_LIVE_MARKETS: 'US' }, [a]).why).toMatch(/no licence or partner record/)
  })
  it('a module adds a requirement and it appears in the refusal; an id is declared once', () => {
    registerRequirement({ id: 'x-module-rule', area: 'Testing', words: 'A module\'s own requirement that nothing meets.', kind: 'checked', check: () => ({ ok: false, why: 'the module says no' }) })
    expect(() => registerRequirement({ id: 'x-module-rule', area: 'a', words: 'again and again', kind: 'checked', check: () => ({ ok: true }) })).toThrow(/already/)
    const msg = livePreflightRefusal('live', TECH)!
    expect(msg).toContain('x-module-rule'); expect(msg).toContain('A module\'s own requirement'); expect(msg).toContain('the module says no')
    for (const id of IDS.filter((i) => !CHECKED_HERE.includes(i))) expect(msg).toContain(id)
  })
  it('refuses only where the mode says its start is preflighted', () => {
    expect(livePreflightRefusal('paper', {})).toBeNull()
    expect(livePreflightRefusal('sandbox', {})).toBeNull()
    expect(livePreflightRefusal('live', TECH)).toMatch(/^Configuration: QED_MONEY_MODE=live is refused: \d+ requirements are not met/)
  })
})

describe('a paper or sandbox start reads no permits and no agreements (m3)', () => {
  it('a malformed record cannot stop it: the files are not even read', () => {
    const boom = { permits: () => { throw new Error('read the permits') }, agreements: () => { throw new Error('read the agreements') } }
    expect(livePreflightRefusal('paper', {}, undefined, boom)).toBeNull()
    expect(livePreflightRefusal('sandbox', {}, undefined, boom)).toBeNull()
    expect(() => livePreflightRefusal('live', TECH, undefined, boom)).toThrow(/read the/)
  })
})

describe('a recorded item counts only with two operators, this installation, and an expiry (A5)', () => {
  const NOW = Date.parse('2026-12-10T00:00:00Z')
  const body = { item: 'kyc-provider', reference: 'AGREEMENT-7', installationId: 'inst-A', expiresAt: '2027-06-01T00:00:00Z' }
  const permit = (over: Record<string, unknown> = {}, signers = ['op-1', 'op-2']) => { const b = { ...body, ...over }; return { ...b, hash: permitHash(b as typeof body), signatures: signers.map((operator) => ({ operator, signature: 'AAAA' })) } }
  const check = (p: unknown, installationId: string | null = 'inst-A') => checkPermit(p, { installationId, now: NOW, item: 'kyc-provider' })

  it('even a complete permit is not accepted in this build, and the reason is stated', () => {
    const r = check(permit())
    expect(r.accepted).toBe(false)
    expect(r.problems).toEqual([NO_OPERATOR_WORDS])
    expect(NO_OPERATOR_WORDS).toBe('no operator key is enrolled in this build')
  })
  it('copied from another installation id', () => {
    const r = check(permit({ installationId: 'inst-B' }))
    expect(r.accepted).toBe(false); expect(r.problems.join(' ')).toMatch(/another installation.*inst-B.*inst-A/)
    expect(check(permit(), null).problems.join(' ')).toMatch(/no installation id/)
  })
  it('expired', () => {
    expect(check(permit({ expiresAt: '2026-12-01T00:00:00Z' })).problems.join(' ')).toMatch(/expired/)
    expect(check(permit({ expiresAt: 'not a date' })).problems.join(' ')).toMatch(/expiry/)
  })
  it('one signature, two, the same operator twice, none, or a permit full of strings: refused, because no key can check a signature', () => {
    for (const signers of [['op-1'], ['op-1', 'op-1'], [], ['a', 'b', 'c', 'd', 'e']]) {
      const r = check(permit({}, signers))
      expect(r.accepted, signers.join()).toBe(false)
      expect(r.problems).toContain(NO_OPERATOR_WORDS)
    }
    const stuffed = { ...permit(), signatures: Array.from({ length: 50 }, (_, i) => ({ operator: `op-${i}`, signature: 'x'.repeat(64) })) }
    expect(check(stuffed)).toEqual({ accepted: false, problems: [NO_OPERATOR_WORDS] })
    expect(check({ ...permit(), signatures: 'two operators signed this' }).accepted).toBe(false)
  })
  it('a body edited after it was hashed, a permit for another item, and malformed records', () => {
    const p = permit(); p.reference = 'AGREEMENT-8'
    expect(check(p).problems.join(' ')).toMatch(/hash/)
    expect(checkPermit(permit({ item: 'contract-audit' }), { installationId: 'inst-A', now: NOW, item: 'kyc-provider' }).problems.join(' ')).toMatch(/for contract-audit/)
    for (const bad of [null, 'x', 3, {}, { item: 'kyc-provider' }, []]) { const r = check(bad); expect(r.accepted).toBe(false); expect(r.problems.length).toBeGreaterThan(0) }
  })
  it('every problem is listed at once', () => {
    const r = check(permit({ installationId: 'inst-B', expiresAt: '2026-01-01T00:00:00Z' }, ['op-1']))
    expect(r.problems.length).toBeGreaterThanOrEqual(3)
  })
  it('the record file: none is part of this build; a list is required', () => {
    expect(loadLaunchPermits()).toEqual([])
    const dir = mkdtempSync(join(tmpdir(), 'qed-permits-'))
    try {
      const f = join(dir, 'p.json')
      writeFileSync(f, '{"a":1}')
      expect(() => loadLaunchPermits(f)).toThrow(/must be a list/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})



describe('the real start and the report', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-live-start-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const run = (script: string[], env: Record<string, string>) => spawnSync(process.execPath, script, { cwd: APP, env: { PATH: process.env.PATH ?? '', QED_DB: join(dir, 'qed.db'), QED_API_PORT: '39431', ...env }, encoding: 'utf8', timeout: 60_000 })

  it('an engine start in live exits non-zero and lists every missing requirement by id and words', () => {
    const r = run(['server/main.ts', 'engine'], TECH)
    expect(r.status).not.toBe(0)
    for (const id of IDS.filter((i) => !CHECKED_HERE.includes(i))) expect(r.stderr, id).toContain(id)
    expect(r.stderr).toContain('identity-check (KYC) provider agreement') // plain words, not only ids
    expect(r.stdout + r.stderr).not.toMatch(/listening|running/)
  })
  // (an API start in live now begins in PREFLIGHT-ONLY mode and stays up: server/preflight-only.r17-mode.test.ts)
  it('live on a local installation is refused before the list, naming its setting', () => {
    const r = run(['server/main.ts', 'api'], { QED_MONEY_MODE: 'live' })
    expect(r.status).not.toBe(0); expect(r.stderr).toMatch(/QED_MONEY_MODE=live.*QED_PUBLIC_ORIGIN/)
  })
  it('npm run live:check prints the list in paper and exits 0', () => {
    const r = run(['scripts/live-check.ts'], {})
    expect(r.status).toBe(0)
    for (const id of IDS) expect(r.stdout, id).toContain(id)
    expect(r.stdout).toMatch(/\d+ of \d+ requirements are met/)
  })
  it('and in sandbox exits 0; in live exits non-zero while anything is missing', () => {
    expect(run(['scripts/live-check.ts'], { QED_MONEY_MODE: 'sandbox' }).status).toBe(0)
    const r = run(['scripts/live-check.ts'], TECH)
    expect(r.status).toBe(1)
    for (const id of IDS) expect(r.stdout, id).toContain(id)
    expect(r.stdout).toMatch(/met +origin-tech/)
    expect(run(['scripts/live-check.ts'], { QED_MONEY_MODE: 'nonsense' }).status).toBe(2)
  })
  it('package.json has the script', async () => {
    const pkg = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    expect(pkg.scripts['live:check']).toBe('node scripts/live-check.ts')
  })
})
