/**
 * R17 LEDGER lane, ADR-2 decision 11 and amendment A9: the reserved owner of the house books is left out of every loop over
 * households and every lookup by a typed handle, and included where every ledger owner is meant. A scan fails on a new query
 * over users that is none of the forms below and is not on the reviewed list.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { login } from './auth.ts'
import { openDb } from './core.ts'
import { checkStoreMode, bindStoreMode } from './mode.ts'
import { ensureHouseOwner, HOUSE_HANDLE, HOUSE_OWNER, households, ledgerOwners } from './owners.ts'
import { HANDLE_RE } from './auth.ts'
import { makeKit } from './testkit.ts'

const SERVER = import.meta.dirname
const APP = join(SERVER, '..')
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : f.endsWith('.ts') && !f.endsWith('.test.ts') ? [p] : [] })
}

/** Forms that cannot reach the reserved owner, each with why. */
const SAFE: readonly [RegExp, string][] = [
  [/\$\{NOT_HOUSE\}/, 'leaves the reserved owner out (owners.ts NOT_HOUSE)'],
  [/users\s+(\w+\s+)?WHERE\s+(\w+\.)?id\s*=\s*\?/, 'one row by its id: no session, route or person holds the reserved id'],
  [/FROM users \w+ (LEFT )?JOIN .* WHERE \w+\.id = \?/, 'one row by its id, through a join'],
  [/kind\s*=\s*'person'/, 'people only: the reserved owner is of its own kind'],
  [/JOIN users \w+ ON \w+\.id = \w+\.(workspace_id|person_id|contact_id)/, 'through a membership, a contact point or a scheduled change: the reserved owner has none'],
  [/FROM email_logins e JOIN users/, 'by an address\'s sign-in tag: the reserved owner has none'],
]
/** Queries over users that are none of the safe forms, each reviewed. A new one fails the scan until it is reviewed here or made safe. */
const REVIEWED: readonly { file: string; has: string; why: string }[] = [
  { file: 'server/access.ts', has: "db.get('SELECT 1 FROM users WHERE LOWER(handle) = LOWER(?)', chosen)", why: 'choosing a handle at sign-up: every existing handle, the reserved one included, stays taken (and the reserved handle is outside the handle pattern)' },
  { file: 'server/passkeys.ts', has: "db.get('SELECT 1 FROM users WHERE LOWER(handle) = LOWER(?)', c.handle)", why: 'the same, for a passkey sign-up' },
  { file: 'server/passkeys.ts', has: "db.get('SELECT 1 FROM users WHERE LOWER(handle) = LOWER(?)', handle)", why: 'the same, for a passkey sign-up' },
  { file: 'server/backup.ts', has: "raw.prepare('SELECT id FROM users ORDER BY id')", why: 'the backup\'s verification: every ledger owner, the reserved one included (A9); a literal, so the database lane\'s write ratchet can read it' },
  { file: 'server/ops/households.ts', has: 'FROM users WHERE id = ?', why: 'the operator console\'s exact lookup of one household: read-only, masked; an exact id of the reserved owner would show it as kind "house" (reported to the OPS lane: filter it)' },
  { file: 'server/ops/households.ts', has: 'FROM users WHERE email_key = ?', why: 'the same lookup by e-mail; the reserved owner has no e-mail' },
  { file: 'server/ops/households.ts', has: 'FROM users WHERE LOWER(handle) = LOWER(?)', why: 'the same lookup by handle; the reserved handle ("~house") is outside the handle pattern an operator can type as a household\'s' },
  { file: 'server/deployment.ts', has: 'LEFT JOIN users u ON u.id = f.user_id', why: 'fillKinds reads the kind of each fill\'s own household, only to tell QED\'s example households (kind "example") apart: the reserved owner, of its own kind, is judged exactly as before (16 Dec, deployment-example.r17-k.test.ts)' },
  { file: 'server/deployment.ts', has: "SELECT id FROM users WHERE kind = 'example'", why: 'the public start\'s refusal reads the example households only: the reserved owner is of its own kind and never selected (16 Dec, deployment-example.r17-k.test.ts)' },
]

describe('the scan: no query over users can reach the reserved owner unless it is reviewed', () => {
  it('every query over users in the server is a safe form, a named helper, or reviewed', () => {
    const offenders: string[] = []
    for (const p of files(SERVER)) {
      const file = relative(APP, p)
      if (file === 'server/owners.ts') continue // the helpers themselves
      readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
        if (!/\b(FROM|JOIN)\s+users\b/.test(line) || /^\s*(\/\/|\*)/.test(line)) return
        if (SAFE.some(([re]) => re.test(line))) return
        if (REVIEWED.some((r) => r.file === file && line.includes(r.has))) return
        offenders.push(`${file}:${i + 1}: ${line.trim().slice(0, 160)}`)
      })
    }
    expect(offenders).toEqual([])
  })
  it('the A9 sites use the helpers: the engine\'s two loops and the bank\'s are households; verify and the backup\'s check are every ledger owner', () => {
    const read = (f: string): string => readFileSync(join(APP, f), 'utf8')
    // R17 H-DEMO2: the loops read liveHouseholds, which is households' own query (NOT_HOUSE) less the examples that have ended
    expect(read('server/engine.ts').match(/liveHouseholds\(this\.db\)/g)).toHaveLength(2)
    expect(read('server/bank.ts')).toContain('const users = liveHouseholds(ctx.db)')
    expect(read('server/owners.ts')).toMatch(/export const liveHouseholds = [^\n]*\$\{NOT_HOUSE\} AND \$\{notEndedExample\(\)\}/)
    expect(read('server/main.ts')).toContain('for (const u of ledgerOwners(db))')
    expect(read('server/backup.ts')).toContain("raw.prepare('SELECT id FROM users ORDER BY id').all() as { id: string }[] // every ledger owner, the reserved one included (ADR-2 A9)")
    for (const f of ['server/institutional.ts', 'server/access.ts', 'server/auth.ts', 'server/netting.ts', 'server/ownership.ts']) expect(read(f), f).toContain('${NOT_HOUSE}')
  })
})

describe('the reserved owner', () => {
  it('is in no household loop and in every ledger-owner loop', () => {
    const k = makeKit()
    ensureHouseOwner(k.db, k.clock.now())
    expect(households(k.db).map((h) => h.id)).not.toContain(HOUSE_OWNER)
    expect(households(k.db).map((h) => h.id)).toContain(k.userId)
    expect(ledgerOwners(k.db).map((h) => h.id)).toContain(HOUSE_OWNER)
  })
  it('cannot sign in: its handle is outside the pattern and its lookup leaves it out; it has no password, passkey or membership', async () => {
    const k = makeKit()
    ensureHouseOwner(k.db, k.clock.now())
    expect(HANDLE_RE.test(HOUSE_HANDLE)).toBe(false)
    await expect(login(k.db, { handle: HOUSE_HANDLE, password: 'anything at all' }, { ip: '127.0.0.1', ua: 'test' }, k.clock.now())).rejects.toThrow()
    expect(k.db.get<{ pw_hash: string; failed_logins: number }>('SELECT pw_hash, failed_logins FROM users WHERE id = ?', HOUSE_OWNER)).toEqual({ pw_hash: '!', failed_logins: 0 })
    expect(k.db.get('SELECT 1 FROM memberships WHERE person_id = ? OR workspace_id = ?', HOUSE_OWNER, HOUSE_OWNER)).toBeUndefined()
    expect(k.db.get('SELECT 1 FROM webauthn_credentials WHERE person_id = ?', HOUSE_OWNER)).toBeUndefined()
  })
  it('is made only when the house books first post, so a fresh store stays fresh and can still become sandbox', () => {
    const db = openDb(':memory:')
    expect(db.get('SELECT 1 FROM users WHERE id = ?', HOUSE_OWNER)).toBeUndefined()
    checkStoreMode(db, 'sandbox')
    expect(bindStoreMode(db, 'sandbox')).toBe('sandbox')
  })
})
