/**
 * R17 LEDGER lane, D-L1 (the lead, 10 Dec 2026): the register's 18 append-only triggers stay, and the constructs baseline says so
 * in a comment line above their entry. The ratchet reads past comment lines, and keeps each one above its entry when it rewrites
 * the baseline after a shrink, so a decision is not lost the next time the file is regenerated.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { baselineComments, formatBaseline, parseBaseline } from './db-ratchet-scan.ts'

describe('the ratchet baselines carry their decisions (D-L1)', () => {
  it('a comment line is not an entry, and a rewrite keeps it above the entry it named while that entry remains', () => {
    const text = 'a.sql\tcast\t2\n# D-X: why b grew\nb.sql\traise\t4\n'
    expect([...parseBaseline(text)]).toEqual([['a.sql\tcast', 2], ['b.sql\traise', 4]])
    const entries = new Map([['a.sql\tcast', { key: 'a.sql\tcast', count: 1, lines: [1] }], ['b.sql\traise', { key: 'b.sql\traise', count: 4, lines: [1] }]])
    expect(formatBaseline(entries, baselineComments(text))).toBe('a.sql\tcast\t1\n# D-X: why b grew\nb.sql\traise\t4\n')
    entries.delete('b.sql\traise')
    expect(formatBaseline(entries, baselineComments(text))).toBe('a.sql\tcast\t1\n')
  })
  it('the constructs baseline names D-L1 above the register\'s 18 triggers', () => {
    const text = readFileSync(join(import.meta.dirname, 'db-ratchet', 'constructs.txt'), 'utf8')
    expect(baselineComments(text).get('server/schema-ledger.sql\traise')?.[0]).toMatch(/^# D-L1 /)
    expect(parseBaseline(text).get('server/schema-ledger.sql\traise')).toBe(18)
  })
})
