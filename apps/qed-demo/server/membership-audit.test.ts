/**
 * AR5 (review of D-260): a member's signature ends at any break since signing, and the break is read from the append-only audit
 * trail (approval-proof.ts sinceSigned). So no code, in the server or in the scripts, may end a membership or change a member's
 * role without writing the audit row in the same function (the same transaction): every UPDATE of memberships, and every insert
 * that overwrites a row (ON CONFLICT ... DO UPDATE), is followed by audit(...) or by narrowed(...), which writes it. A plain
 * INSERT makes a first membership (a new workspace's owner, a fixture, the migration that made personal workspaces): it ends
 * nothing, and is allowed only where listed here.
 *
 *   npx vitest run server/membership-audit.test.ts --maxWorkers=2
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '..')
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); if (n === 'node_modules' || n === 'data') return []; return statSync(p).isDirectory() ? files(p) : /\.(ts|mjs|js)$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : [] })
}
const WRITE = /(UPDATE\s+memberships\b|INSERT\s+(?:OR\s+\w+\s+)?INTO\s+memberships\b|DELETE\s+FROM\s+memberships\b)/
/** First memberships: a plain INSERT, nothing overwritten. file -> how many such sites. */
const FIRST: Record<string, number> = { 'server/workspaces.ts': 1, 'server/google.ts': 1, 'server/core.ts': 1, 'server/example-account.ts': 1 /* R17 H-DEMO: an example account's membership of its own workspace, created once (reviewed by the lead, 14 Dec) */, 'server/access.ts': 1, 'server/passkeys.ts': 2, 'server/test-passkey.ts': 1, 'server/backup-fixture.ts': 1, 'scripts/security.ts': 1 }

describe('every change to a membership writes its audit row (D-260 rests on a complete audit trail)', () => {
  it('no UPDATE or overwriting INSERT of memberships without audit(...) or narrowed(...) after it in the same function; plain INSERTs only where listed', () => {
    const bad: string[] = [], first: Record<string, number> = {}
    for (const f of [...files(join(ROOT, 'server')), ...files(join(ROOT, 'scripts'))]) {
      const rel = relative(ROOT, f), lines = readFileSync(f, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (!WRITE.test(line)) return
        const overwrites = /UPDATE\s+memberships|DELETE\s+FROM\s+memberships|DO\s+UPDATE/.test(line)
        if (!overwrites) { first[rel] = (first[rel] ?? 0) + 1; return }
        // the rest of the function: up to the next top-level declaration
        const rest: string[] = []
        for (let k = i + 1; k < lines.length && !/^(export\s+)?(async\s+)?function\s|^\}/.test(lines[k]!); k++) rest.push(lines[k]!)
        if (!rest.some((l) => /\baudit\(|\bnarrowed\(/.test(l))) bad.push(`${rel}:${i + 1}`)
      })
    }
    expect(bad, 'a membership changed with no audit row after it').toEqual([])
    expect(first).toEqual(FIRST)
  })
})
