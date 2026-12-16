/**
 * The call-site codemod's command (R17, ADR-4 decision 6; the library is server/pg-codemod.ts).
 *
 *   node scripts/pg-codemod.ts                 dry run: what would change, by rewrite, and what is left for a person; writes nothing
 *   node scripts/pg-codemod.ts --apply         rewrites the files in place, and writes server/pg-rowid-tables.json
 *   --no-tests                                 leave the test files alone
 *   --json                                     the summary as JSON
 *
 * It commits nothing and runs no other program (the egress scan allows no child process here): the person who applies it reads `git diff` and commits.
 * It is re-runnable: run it again on the newest tree and it changes only what has come in since. A second run on its own output changes nothing.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { APP, isTest } from '../server/db-ratchet-scan.ts'
import { codemodFiles, runCodemod } from '../server/pg-codemod.ts'

const args = process.argv.slice(2)
const flag = (n: string): boolean => args.includes(n)
const files = codemodFiles().filter((f) => !(flag('--no-tests') && isTest(f)))
const s = runCodemod({ write: flag('--apply'), files })
if (flag('--apply')) writeFileSync(join(APP, 'server', 'pg-rowid-tables.json'), `${JSON.stringify(s.rowidTables, null, 2)}\n`)
if (flag('--json')) console.log(JSON.stringify({ changed: s.changed, counts: s.counts, manual: s.manual, rowidTables: s.rowidTables, linesChanged: s.linesChanged }, null, 1))
else {
  console.log(`${flag('--apply') ? 'rewrote' : 'would rewrite'} ${s.changed.length} files, ${s.linesChanged} lines`)
  console.log('rewrites:', Object.entries(s.counts).map(([k, v]) => `${k} ${v}`).join(', '))
  console.log('left for a person (MANUAL):', Object.entries(s.manual).map(([k, v]) => `${k} ${v}`).join(', '))
  console.log(`tables ordered by their implicit rowid (they get an identity column of that name): ${s.rowidTables.length}`)
  if (s.unlexable.length) console.log('could not read:', s.unlexable.join(', '))
}
