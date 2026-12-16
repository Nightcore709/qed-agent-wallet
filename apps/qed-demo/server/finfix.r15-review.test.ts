/**
 * R15 FIN-A re-review of the fixing lane's merged work (claude/r14 at 45a4a3ca): attacks on the fixes for FA-01, FA-02,
 * FA-04, FA-07 and the limit scan. Same-model-family reviewer, not an external audit. Expectations are worked by hand in the
 * comments. A failing test is a finding, kept failing. All inputs are SYNTHETIC.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { approveWithPasskey } from './test-passkey.ts'
import { monthSpent } from './commerce-mandate.ts'
import { openDb } from './core.ts'
import { createAction } from './execute.ts'
import { programUsage } from './liquidity.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { sha256hex } from './receipts.ts'
import { makeKit, type Kit } from './testkit.ts'
import { translateUsd } from './us-money.ts'
import { foreignInNet } from './valuation.ts'
import { check, dayNum, isoOf } from '../shared/kernel/coverage.ts'
import { scan } from '../scripts/r15-limit-scan.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it checks the SQLite store file is byte-for-byte unchanged')

const DAY = 86_400_000
const ist = (s: string): number => Date.parse(`${s.replace(' ', 'T')}:00+05:30`)
function instruction(k: Kit, authority: Record<string, unknown>): string {
  const d = saveDraft(k.ctx, k.userId, { kind: 'invest', params: { instrumentId: 'amfi:120716', amount: 600_000, schedule: { type: 'every', minutes: 5 } }, authority: { expiresAt: k.clock.now() + 10 * DAY, runMode: 'auto', ...authority } })
  const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
  approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
  activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
  return d.programId
}
/** An action row of the program in a chosen state, asked for at `created` and decided at `decided` (null: never decided). */
function row(k: Kit, programId: string, eid: string, amount: number, state: string, created: number, decided: number | null): string {
  const id = createAction(k.ctx, { userId: k.userId, programId, origin: 'program', kind: 'order', venue: 'paper-mf', economicId: eid, params: { instrumentId: 'amfi:120716', side: 'buy', type: 'nav', amount: String(amount), purpose: 'invest' } as never }).id
  k.db.run(`UPDATE actions SET state = ?, created_at = ?, policy_json = ? WHERE id = ?`, state, created, decided === null ? '{}' : JSON.stringify({ decidedAt: decided, checks: [] }), id)
  return id
}

describe('FA-02 re-review: the window is the instant of commitment (these pass on the merge)', () => {
  it('asked for on 18 Nov at 23:59, committed at 00:00:30 on 19 Nov: in 19 Nov\'s window, not 18 Nov\'s', () => {
    const k = makeKit({ start: ist('2026-11-18 20:00') }); k.nav('amfi:120716', '2026-11-17', '178.8713')
    const p = instruction(k, { maxPerRun: 600_000, maxPerMonth: 5_000_000, maxPerDay: 1_000_000 })
    row(k, p, 'x1', 600_000, 'working', ist('2026-11-18 23:59'), ist('2026-11-19 00:00') + 30_000)
    expect(programUsage(k.db, p, ist('2026-11-19 00:00'))).toBe(600_000n)
    expect(programUsage(k.db, p, ist('2026-11-18 00:00'), '', ist('2026-11-19 00:00'))).toBe(0n)
  })
  it('awaiting approval since 23:59 on 18 Nov (its first decision saved then) still counts in 19 Nov\'s open window', () => {
    const k = makeKit({ start: ist('2026-11-18 20:00') }); k.nav('amfi:120716', '2026-11-17', '178.8713')
    const p = instruction(k, { maxPerRun: 600_000, maxPerMonth: 5_000_000, maxPerDay: 1_000_000 })
    row(k, p, 'x2', 600_000, 'awaiting_approval', ist('2026-11-18 23:59'), ist('2026-11-18 23:59'))
    expect(programUsage(k.db, p, ist('2026-11-19 00:00'))).toBe(600_000n)
  })
})

describe('FINDING R15-FA-16 (new, Low): a paid purchase whose action row is missing counts in every later month\'s shopping budget', () => {
  // commerce-mandate.ts monthSpent: `a.id IS NULL OR ...` makes a purchase with no action row count in whatever month is
  // asked, although the COALESCE beside it already falls back to the purchase's own created_at for exactly this case. A
  // purchase of ₹500 paid on 20 Oct must not use November's budget.
  it('a ₹500 purchase paid on 20 Oct, with no action row, counts for nothing in November (FAILS today: 50,000 paise)', () => {
    const k = makeKit({ start: ist('2026-11-20 12:00') })
    k.db.run(`INSERT INTO commerce_purchases (id, user_id, mandate_id, sku, service_id, service_name, amount, state, reason, quotes_json, action_id, receipt_json, created_at, updated_at) VALUES ('cp1', ?, NULL, 'sku', 'svc', 'Service', 50000, 'paid', NULL, '[]', NULL, NULL, ?, ?)`, k.userId, ist('2026-10-20 10:00'), ist('2026-10-20 10:00'))
    expect(monthSpent(k.db, k.userId, ist('2026-11-20 12:00'))).toBe(0)
  })
})

describe('FINDING R15-FA-15 (new, Low): a US holding is valued at a dollar rate from the future, while the dollars beside it are not', () => {
  // foreignInNet (valuation.ts) leaves a balance out when `now < r.observedAt`; translateUsd (us-money.ts), which values
  // every US share in holdings(), checks only `now > r.validUntil`. At 05:00 UTC on 18 Nov 2026 the recorded dollar
  // reference (observed 07:30 UTC that day) is from the future: the dollars are rightly left out of the net position, but a
  // US share bought with them is counted at that rate, so a purchase raises the net position by its whole size.
  it('before the reference was observed, translateUsd gives no figure, as foreignInNet does (FAILS today: it translates)', () => {
    const k = makeKit({ start: Date.parse('2026-11-18T05:00:00Z') })
    const now = k.clock.now()
    expect(foreignInNet(k.db, k.market, k.userId, now).counted).toBe(0)
    expect(translateUsd(k.market, now, 10_000n, 'INR', 'floor').home).toBeNull()
  })
})

describe('FA-01 re-review: the monotonicity laws stated beside calendarShort (property tests; these pass)', () => {
  const AS_OF = '2026-11-24', T0 = dayNum(AS_OF), d = (n: number) => isoOf(T0 + n)
  const bill = (m: number) => ({ id: 'B', kind: 'sovereign_zero', currency: 'INR', issuer: 'Government of India', issuer_is_currency_sovereign: true, maturity: d(m), face_per_lot_minor: 1_000_000 })
  const req = (h: number, cal: unknown, m: number, due: number) => ({ type: 'reserve', as_of: AS_OF, currency: 'INR', horizon_days: h, instruments: [bill(m)], positions: [{ instrument_id: 'B', lots: 1, custody: 'RBI Retail Direct', custody_kind: 'sovereign_registry' }], obligations: [{ id: 'o', due: d(due), currency: 'INR', amount_minor: 1_000_000 }], calendar: cal })
  const certified = (o: { status: string }) => o.status.startsWith('CERTIFIED')
  const calArb = fc.record({ holidays: fc.uniqueArray(fc.integer({ min: 0, max: 200 }), { maxLength: 40 }), to: fc.integer({ min: 30, max: 260 }), weekend: fc.constantFrom([5, 6], [6], []) })
  it('law 1: with the holdings and the calendar fixed, a longer horizon never turns an ABSTAIN into a certificate', () => {
    fc.assert(fc.property(calArb, fc.integer({ min: 1, max: 60 }), fc.integer({ min: 2, max: 90 }), fc.integer({ min: 1, max: 120 }), fc.integer({ min: 1, max: 60 }), (c, m, due, h, k) => {
      const cal = { name: 'synthetic', holidays: c.holidays.map(d), covers_from: d(-1), covers_to: d(c.to), weekend: c.weekend }
      return certified(check(req(h, cal, m, due))) || !certified(check(req(h + k, cal, m, due)))
    }), { numRuns: 800, seed: 20261128 })
  })
  it('law 3: widening a calendar\'s coverage changes an answer only from CALENDAR_SHORT', () => {
    fc.assert(fc.property(calArb, fc.integer({ min: 1, max: 60 }), fc.integer({ min: 2, max: 90 }), fc.integer({ min: 1, max: 120 }), fc.integer({ min: 1, max: 120 }), (c, m, due, h, more) => {
      const cal = (to: number) => ({ name: 'synthetic', holidays: c.holidays.map(d), covers_from: d(-1), covers_to: d(to), weekend: c.weekend })
      const a = check(req(h, cal(c.to), m, due)), b = check(req(h, cal(c.to + more), m, due))
      return a.reasons.some((r) => r.code === 'CALENDAR_SHORT') || (a.status === b.status && JSON.stringify(a.reasons.map((r) => r.code).sort()) === JSON.stringify(b.reasons.map((r) => r.code).sort()))
    }), { numRuns: 800, seed: 7 })
  })
})

describe('the limit scan (scripts/r15-limit-scan.ts)', () => {
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('opens the database read-only: the file is byte-for-byte unchanged, and its read-only handle refuses a write', () => {
    mkdirSync(join(process.cwd(), 'data', 'r15-logs'), { recursive: true }) // a fresh copy (the published one, CI) has no data/ folder
    const dir = mkdtempSync(join(process.cwd(), 'data', 'r15-logs', 'scan-'))
    const path = join(dir, 'qed.db')
    const db = openDb(path)
    db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('u1', 'u1', 'U', 'x', 0)`)
    ;(db as unknown as { close?: () => void }).close?.()
    const before = createHash('sha256').update(readFileSync(path)).digest('hex')
    scan(path)
    expect(createHash('sha256').update(readFileSync(path)).digest('hex')).toBe(before)
    const ro = new DatabaseSync(path, { readOnly: true })
    expect(() => ro.exec(`INSERT INTO meta (key, value) VALUES ('x', 'y')`)).toThrow()
    ro.close()
  }) })
})
