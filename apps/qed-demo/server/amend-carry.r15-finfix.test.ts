/**
 * R15-FA-05, QED's own engine (policy.ts): an amended instruction version signed after R15 carries forward what earlier
 * versions of the same instruction already used today, this month and in runs, and the sheet the owner signs says so with
 * the figures; a version signed before R15 keeps the meaning its signed document had (its run count is its own). The day
 * and month windows were always the instruction's, not the version's (programUsage is by instruction): that is checked
 * here too. All inputs are SYNTHETIC.
 */
import { describe, expect, it } from 'vitest'
import { canonical } from '../shared/sha256.ts'
import { createAction, getAction, stepAction } from './execute.ts'
import { withHome } from './home-currency.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { sha256hex } from './receipts.ts'
import { makeKit, type Kit } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { approveWithPasskey, resignWithPasskey } from './test-passkey.ts'

const DAY = 86_400_000
const FUND = 'amfi:120716'
const params = { instrumentId: FUND, amount: 300_000, schedule: { type: 'every', minutes: 5 } }

function sign(k: Kit, programId: string | undefined, authority: Record<string, unknown>) {
  const d = saveDraft(k.ctx, k.userId, { ...(programId ? { programId } : { kind: 'invest' }), params, authority: { expiresAt: k.clock.now() + 10 * DAY, runMode: 'auto', ...authority } })
  const req = withHome(k.db, k.userId, () => requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit']))
  // the kit's own approval helper, for the exact document requested (never an approval row written by hand)
  activateProgram(k.ctx, k.userId, d.programId, k.approveOwner(`program:${d.programId}@${req.version}`, req.draft.document))
  return { programId: d.programId, version: req.version, doc: JSON.parse(req.draft.document) as { carriedForward?: string[]; authority: Record<string, unknown> } }
}
function run(k: Kit, programId: string, n: number, version: number, state = 'executing'): string {
  k.db.run(`INSERT INTO runs (id, program_id, user_id, version, occurrence, due_at, state, trigger_json, decision_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, '{}', '{}', ?)`, `run_${n}`, programId, k.userId, version, String(n), k.clock.now(), state, k.clock.now())
  return `run_${n}`
}
function buy(k: Kit, programId: string, n: number, version: number, amount: number): string {
  run(k, programId, n, version)
  return createAction(k.ctx, { userId: k.userId, runId: `run_${n}`, programId, origin: 'program', kind: 'order', venue: 'paper-mf', economicId: `${programId}#${n}#0`, params: { instrumentId: FUND, side: 'buy', type: 'nav', amount: String(amount), purpose: 'invest' } satisfies OrderParams }).id
}
/** Rewrite a version as one signed before R15: no carry-forward in its authority, its document and hash consistent. */
function asSignedBeforeR15(k: Kit, programId: string, version: number): void {
  const v = k.db.get<{ document: string; authority_json: string }>('SELECT document, authority_json FROM program_versions WHERE program_id = ? AND version = ?', programId, version)!
  const doc = JSON.parse(v.document) as Record<string, unknown> & { authority: Record<string, unknown> }
  delete doc.authority.carriesForward; delete doc.carriedForward
  const a = JSON.parse(v.authority_json) as Record<string, unknown>; delete a.carriesForward
  const text = canonical(doc)
  k.db.run('UPDATE program_versions SET document = ?, content_hash = ?, authority_json = ? WHERE program_id = ? AND version = ?', text, sha256hex(text), JSON.stringify(a), programId, version)
  // R15 AUTHFIX: and its approval is of that document, signed with the owner's passkey (the engine checks the version in force
  // against the approval that put it there, 'authority-signed'); a document changed after signing is refused, as it should be
  const ap = k.db.get<{ approval_id: string }>('SELECT approval_id FROM program_versions WHERE program_id = ? AND version = ?', programId, version)!.approval_id
  resignWithPasskey(k.db, k.userId, ap, text, sha256hex(text), k.clock.now())
}
const checkOf = (k: Kit, id: string, name: string) => getAction(k.db, id)!.policy.checks!.find((c) => c.name === name)

describe('R15-FA-05: an amended version signed now carries forward what earlier versions used', () => {
  it('the sheet states, with the figures, what earlier versions already used today, this month and in runs', async () => {
    const k = makeKit()
    k.nav(FUND, '2026-11-17', '178.8713')
    const v1 = sign(k, undefined, { maxPerRun: 900_000, maxPerDay: 1_200_000, maxPerMonth: 5_000_000, maxRuns: 10 })
    const a = buy(k, v1.programId, 1, 1, 900_000)
    await stepAction(k.ctx, a)
    run(k, v1.programId, 2, 1, 'done'); run(k, v1.programId, 3, 1, 'done')
    const v2 = sign(k, v1.programId, { maxPerRun: 900_000, maxPerDay: 1_200_000, maxPerMonth: 5_000_000, maxRuns: 5 })
    expect(v2.version).toBe(2)
    expect(v2.doc.authority.carriesForward).toBe(true)
    const lines = (v2.doc.carriedForward ?? []).join(' ')
    expect(lines).toContain('₹9,000 of today\'s ₹12,000 is already used by the earlier version')
    expect(lines).toContain('₹9,000 of this month\'s ₹50,000 is already used by the earlier version')
    expect(lines).toContain('3 of the 5 runs in all are already used by the earlier version')
  })
  it('a version signed now counts the earlier version\'s runs against its own count', async () => {
    const k = makeKit()
    k.nav(FUND, '2026-11-17', '178.8713')
    const v1 = sign(k, undefined, { maxPerRun: 300_000, maxPerMonth: 5_000_000, maxRuns: 10 })
    for (const n of [1, 2, 3]) run(k, v1.programId, n, 1, 'done')
    sign(k, v1.programId, { maxPerRun: 300_000, maxPerMonth: 5_000_000, maxRuns: 3 })
    const a = buy(k, v1.programId, 4, 2, 100_000)
    await stepAction(k.ctx, a)
    expect(getAction(k.db, a)!.state).toBe('blocked')
    expect(checkOf(k, a, 'within-run-count')!.ok).toBe(false)
    expect(checkOf(k, a, 'within-run-count')!.detail).toContain('3 other runs of this instruction')
  })
  it('a version signed before R15 keeps the meaning it was signed with: its run count is its own', async () => {
    const k = makeKit()
    k.nav(FUND, '2026-11-17', '178.8713')
    const v1 = sign(k, undefined, { maxPerRun: 300_000, maxPerMonth: 5_000_000, maxRuns: 10 })
    for (const n of [1, 2, 3]) run(k, v1.programId, n, 1, 'done')
    sign(k, v1.programId, { maxPerRun: 300_000, maxPerMonth: 5_000_000, maxRuns: 3 })
    asSignedBeforeR15(k, v1.programId, 2)
    const a = buy(k, v1.programId, 4, 2, 100_000)
    await stepAction(k.ctx, a)
    expect(checkOf(k, a, 'within-run-count')!.ok).toBe(true)
    expect(['working', 'submitting', 'done']).toContain(getAction(k.db, a)!.state)
  })
  it('the day and the month were always the instruction\'s: an amendment never restarts them (before R15 or after)', async () => {
    for (const legacy of [false, true]) {
      const k = makeKit()
      k.nav(FUND, '2026-11-17', '178.8713')
      const v1 = sign(k, undefined, { maxPerRun: 900_000, maxPerDay: 1_200_000, maxPerMonth: 5_000_000 })
      await stepAction(k.ctx, buy(k, v1.programId, 1, 1, 900_000))
      sign(k, v1.programId, { maxPerRun: 900_000, maxPerDay: 1_200_000, maxPerMonth: 5_000_000 })
      if (legacy) asSignedBeforeR15(k, v1.programId, 2)
      const a = buy(k, v1.programId, 2, 2, 600_000)
      await stepAction(k.ctx, a)
      expect(checkOf(k, a, 'within-day-limit')!.ok, `legacy ${legacy}`).toBe(false)
    }
  })
})
