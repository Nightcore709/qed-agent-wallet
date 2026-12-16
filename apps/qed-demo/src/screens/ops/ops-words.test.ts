/**
 * R17 OPS: the console's words and its one way in. No household screen links to the console: the only place outside src/screens/ops/ that
 * names its address is App.tsx's one route line (and its lazy import's comment).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { dateWords, dueWords, KIND_WORDS, MISSING_WORDS, modeLabel, reasonOk, rolesText, STEP_WORDS, TABS, tabOf } from './ops-words.ts'

const SRC = join(import.meta.dirname, '..', '..')
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : [] })

describe('the operator console\'s words', () => {
  it('opens the section a path names, the queue otherwise', () => {
    expect(tabOf('/ops').view).toBe('proposals')
    expect(tabOf('/ops/claims/').view).toBe('claims')
    expect(tabOf('/ops/nothing-here').view).toBe('proposals')
    expect(TABS.map((t) => t.to)).toEqual(['/ops', '/ops/claims', '/ops/households', '/ops/recovery', '/ops/operators', '/ops/audit'])
  })
  it('says how near a duty is in plain words', () => {
    expect([dueWords(0), dueWords(1), dueWords(3), dueWords(-1), dueWords(-2)]).toEqual(['due today', 'in 1 day', 'in 3 days', '1 day late', '2 days late'])
  })
  it('writes a duty\'s date as the rest of QED writes dates', () => {
    expect([dateWords('2026-11-20'), dateWords('2027-02-01'), dateWords('not a date')]).toEqual(['20 Nov 2026', '1 Feb 2027', 'not a date'])
  })
  it('labels paper and test money, and nothing in live', () => {
    expect([modeLabel('paper'), modeLabel('sandbox'), modeLabel('live')]).toEqual(['Paper money', 'Test money', null])
  })
  it('names every kind, step and missing piece the server can send', () => {
    expect(Object.keys(KIND_WORDS).sort()).toEqual(['assisted-recovery', 'claim-duty-met', 'claim-reclassify', 'close-case', 'compensation', 'grant-role', 'outbox-settle', 'release-hold', 'remove-operator'])
    expect(Object.keys(STEP_WORDS).sort()).toEqual(['classified', 'decided-refund', 'decided-upheld', 'note', 'passed-to-partner', 'provisional-credit'])
    expect(Object.keys(MISSING_WORDS).sort()).toEqual(['enrolled', 'identity', 'listed', 'role'])
    expect(rolesText(['support', 'admin'])).toBe('Support, Admin')
    expect([reasonOk('too short'), reasonOk('  short  ')]).toEqual([true, false])
  })
  it('no household screen reaches the console: only App.tsx\'s one route line names /ops outside the console\'s own folder', () => {
    const outside = files(SRC).filter((f) => !relative(SRC, f).startsWith(join('screens', 'ops')))
    const hits = outside.flatMap((f) => readFileSync(f, 'utf8').split('\n').map((line, i) => ({ f: relative(SRC, f), i: i + 1, line })).filter((x) => /['"`]\/ops(\/|['"`])|\/ops\//.test(x.line)))
    expect(hits.map((h) => `${h.f}:${h.i}`)).toEqual(hits.filter((h) => h.f === join('app', 'App.tsx') && (/path === '\/ops'/.test(h.line) || /screens\/ops\/OpsConsole/.test(h.line))).map((h) => `${h.f}:${h.i}`))
    expect(hits.length).toBe(2)
  })
})
