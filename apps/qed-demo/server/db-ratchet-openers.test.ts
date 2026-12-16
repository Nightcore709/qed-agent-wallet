/**
 * Ratchet (b): every `new DatabaseSync(` outside the SQLite engine (R17, ADR-4 decision 7). Each is a place that opens a
 * SQLite file without the port and so needs a Postgres path of its own before any move; none may be added. The SQLite
 * engine's own opener (server/core.ts) is the one allowed. Baseline: server/db-ratchet/openers.txt.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { APP, EXEMPT, ratchet, scanConstructs, scanOpeners, sourceFiles } from './db-ratchet-scan.ts'

const NEW = ['n', 'ew'].join('')

describe('the direct-opener ratchet', () => {
  const scan = scanOpeners()
  it('the scanner read every file to its end', () => { expect(scan.unlexable).toEqual([]) })
  it('no new direct opener, and none removed without the baseline shrinking', () => {
    expect(ratchet('openers', scan.entries)).toEqual([])
  })
  it('every construction form is seen: new, a member of a namespace, an alias, a dynamic import', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-openers-'))
    try {
      // the scanner reads files under the app; the forms are checked on text through its own regular expressions by a scan of a file written here
      const rel = relative(APP, join(dir, 'forms.ts'))
      writeFileSync(join(dir, 'forms.ts'), [
        "import { DatabaseSync } from 'node:sqlite'", "import * as s from 'node:sqlite'", "import { DatabaseSync as Handle } from 'node:sqlite'",
        // built from pieces so that this file does not count as an opener itself
        `const a = ${NEW} DatabaseSync(":memory:")`, `const b = ${NEW} s.DatabaseSync(":memory:")`, `const c = ${NEW} Handle(":memory:")`,
        `const d = ${NEW} (await import("node:sqlite")).DatabaseSync(":memory:")`, `// ${NEW} DatabaseSync(":memory:")`,
      ].join('\n'))
      const found = scanOpeners([rel]).entries.get(rel)
      expect(found?.count).toBe(4)
      expect(found?.lines).toEqual([4, 5, 6, 7])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  it('the exempt list is exact: each file exists, has a reason, and still has something to be exempt from', () => {
    for (const [file, { reason, from }] of Object.entries(EXEMPT)) {
      expect(reason.length, file).toBeGreaterThan(20)
      expect(sourceFiles(), file).toContain(file)
      for (const r of from) {
        const hits = r === 'constructs' ? scanConstructs([file]).entries.size : r === 'openers' ? scanOpeners([file]).entries.size : 1
        expect(hits, `${file} has nothing to be exempt from in ${r}`).toBeGreaterThan(0)
      }
    }
    // core.ts is exempt from the openers ratchet only: its constructs and writes are counted
    expect(EXEMPT['server/core.ts']!.from).toEqual(['openers'])
    expect(sourceFiles('constructs')).toContain('server/core.ts')
    expect(sourceFiles('writes')).toContain('server/core.ts')
    expect(sourceFiles('openers')).not.toContain('server/core.ts')
  })
  it('tests and browser/ are read, not skipped', () => {
    const files = sourceFiles()
    expect(files.some((f) => f.startsWith('browser/'))).toBe(true)
    expect(files.some((f) => f.endsWith('.test.ts'))).toBe(true)
    expect(files.some((f) => f.endsWith('.cjs') || f.endsWith('.mjs') || f.endsWith('.js'))).toBe(true)
  })
})
