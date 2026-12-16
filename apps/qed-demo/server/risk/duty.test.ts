/**
 * Consumer Duty outcome monitoring (R17 RISK lane, RR-7.16) and fair practice in copy (RR-7.17).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeKit, T0 } from '../testkit.ts'
import { outcomeChecks, outcomeReport, TARGETS } from './duty.ts'
import { fairPracticeFindings } from './fair-practice.ts'

const DAY = 86_400_000

describe('outcome measures', () => {
  it('are aggregate: counts and rates for a period, with no household or person in them', () => {
    const k = makeKit()
    const r = outcomeReport(k.db, T0 - 30 * DAY, T0 + DAY)
    expect(JSON.stringify(r)).not.toContain(k.userId)
    expect(r.measures.map((m) => m.id)).toEqual(expect.arrayContaining(['complaints-per-1000', 'complaints-upheld', 'sheet-drop-off', 'payments-held-or-refused', 'payments-refused', 'operator-wait-median', 'vulnerable-customers']))
  })
  it('counts what it says it counts', () => {
    const k = makeKit()
    k.db.run(`INSERT INTO disputes (id, user_id, action_id, state, reason, created_at, updated_at) VALUES ('d1', ?, 'a', 'resolved_refund', 'x', ?, ?)`, k.userId, T0, T0)
    for (let i = 0; i < 4; i++) k.db.run(`INSERT INTO risk_assessments (id, user_id, subject_kind, subject_id, table_version, table_sha256, currency, outcome, fired_json, facts_json, created_at) VALUES (?, ?, 'payment', ?, 'v', 'h', 'INR', ?, '[]', '{}', ?)`, `r${i}`, k.userId, `p${i}`, ['allow', 'allow', 'operator', 'refuse'][i]!, T0)
    const r = outcomeReport(k.db, T0 - DAY, T0 + DAY)
    const v = (id: string) => r.measures.find((m) => m.id === id)!.value
    expect(v('complaints-per-1000')).toBe(1000) // one dispute, one household
    expect(v('complaints-upheld')).toBe(1)
    expect(v('payments-held-or-refused')).toBe(50)
    expect(v('payments-refused')).toBe(1)
    expect(v('operator-wait-median')).toBeNull()
  })
  it('the wait of a released payment is read from its record', () => {
    const k = makeKit()
    k.db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, result_json, created_at, updated_at) VALUES ('a1', ?, 'owner', 'payment', 'paper-rail', 'e1', 'done', '{}', ?, ?, ?)`, k.userId, JSON.stringify({ heldFor: { since: T0 }, heldReleasedAt: T0 + 3 * 3_600_000 }), T0, T0)
    expect(outcomeReport(k.db, T0 - DAY, T0 + DAY).measures.find((m) => m.id === 'operator-wait-median')!.value).toBe(3 * 3_600_000)
  })
  it('vulnerability is "not recorded": QED does not guess who is vulnerable', () => {
    const m = outcomeReport(makeKit().db, T0 - DAY, T0 + DAY).measures.find((x) => x.id === 'vulnerable-customers')!
    expect(m).toMatchObject({ value: null, unit: 'not recorded' })
  })
  it('the checks say in plain words whether each is within its target, and "not enough data" is never a pass', () => {
    const k = makeKit()
    const empty = outcomeChecks(outcomeReport(k.db, T0 - DAY, T0 + DAY))
    expect(empty.filter((c) => c.words.startsWith('Not enough data')).every((c) => !c.ok)).toBe(true)
    const r = outcomeReport(k.db, T0 - DAY, T0 + DAY)
    r.measures.find((m) => m.id === 'complaints-per-1000')!.value = TARGETS.complaintsPer1000 + 1
    const bad = outcomeChecks(r).find((c) => c.id === 'complaints')!
    expect(bad.ok).toBe(false)
    expect(bad.words).toMatch(/against a target of 20 or fewer/)
    r.measures.find((m) => m.id === 'complaints-per-1000')!.value = TARGETS.complaintsPer1000
    expect(outcomeChecks(r).find((c) => c.id === 'complaints')!.ok).toBe(true)
  })
})

describe('fair practice in copy and design', () => {
  it('finds each pattern in a sample', () => {
    const f = fairPracticeFindings({
      'a.tsx': '<p>Hurry, only 3 left!</p>\n<p>Act now before it ends</p>\n<input type="checkbox" defaultChecked />\n<input type="checkbox" checked={true} onChange={f} />\n<button>No thanks, I don\'t want to save</button>\nconst [consentGiven, setConsent] = useState(true)\n<input type="checkbox" defaultChecked={false} />\n<p>Limited time offer</p>',
    })
    expect(f.map((x) => `${x.line}:${x.rule}`)).toEqual(['1:no hurry or countdown except a real expiry', '2:no hurry or countdown except a real expiry', '3:no box ticked for the person', '4:no box ticked for the person', '5:no guilt in a refusal', '6:no agreement defaulted on', '8:no hurry or countdown except a real expiry'])
  })
  it('finds none in the real interface and the words the server writes: no hurry, no guilt, no box ticked for the person', () => {
    const ROOT = join(import.meta.dirname, '..', '..')
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' ? [] : walk(p)) : /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : [] })
    const files = Object.fromEntries([...walk(join(ROOT, 'src')), ...walk(join(ROOT, 'server'))].filter((p) => !/server\/risk\/fair-practice\.ts$/.test(p)).map((p) => [relative(ROOT, p), readFileSync(p, 'utf8')]))
    expect(Object.keys(files).length).toBeGreaterThan(100)
    expect(fairPracticeFindings(files)).toEqual([])
  })
  it('a payment that waits says how to cancel it (no hidden way out)', async () => {
    const { PAYMENT_CHECK_WORDS } = await import('./assess.ts')
    expect(PAYMENT_CHECK_WORDS).toMatch(/cancel/)
  })
})
