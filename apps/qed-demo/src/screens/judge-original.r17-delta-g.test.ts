/**
 * R17 DELTA-G D-08 (W-16 in part): /judge writes no command and no source-file name a person reads. The interface's own sentences
 * ("npm run verify", "forge test", "npx tsx benchmarks/run.ts") say it in words, with a link where there was a file; the names
 * the server sends with its records (GET /api/judge/demo) are the server's to change.
 */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const source = readFileSync(new URL('./judge-original.tsx', import.meta.url), 'utf8')
// what a person reads: the source less its comments, imports and the link targets (src('…'), href)
const shown = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(\/\/|import ).*$/gm, '').replace(/src\('[^']*'\)/g, '').replace(/href=\{[^}]*\}/g, '')

it('D-08: no command a person reads', () => {
  expect(shown).not.toMatch(/<code>\s*(npm|npx|forge|node)\b/)
})
it('D-08: no source-file name a person reads', () => {
  expect(shown).not.toMatch(/\b[\w-]+\/[\w./-]+\.(ts|tsx|json)\b/)
})
