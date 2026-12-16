/**
 * Seed a local database for the load and soak tests: N households (default 10,000) with their ledgers and receipt chains, and
 * S session tokens (default 200) for the first S of them. Paper data only, in a NEW folder; it refuses a folder that holds a
 * database and any folder under the review build's or the app's own data folder.
 *
 *   node scripts/load/seed.ts --dir <new folder> [--households 10000] [--entries 40] [--sessions 200]
 *
 * Writes <dir>/qed.db and <dir>/sessions.json (mode 600: the tokens are credentials for THIS scratch database only). Prints
 * counts and timings, never a token.
 */
import '../lib/scratch-first.ts'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { buildFixture, FIXTURE_T0 } from '../../server/backup-fixture.ts'
import { APP_ROOT, openDb } from '../../server/core.ts'
import { projectHouseBooks } from '../../server/house-books.ts'
import { requireScratch } from '../lib/scratch-only.ts'

requireScratch('seed')
const { values: v } = parseArgs({ options: { dir: { type: 'string' }, households: { type: 'string' }, entries: { type: 'string' }, sessions: { type: 'string' } } })
if (!v.dir) { console.error('seed: --dir <new folder> is required'); process.exit(2) }
const dir = resolve(v.dir)
if (dir.startsWith(join(APP_ROOT, 'data')) || dir.includes('/.qed')) { console.error(`seed: refusing ${dir}: not beside the app's or the owner's data`); process.exit(2) }
if (existsSync(dir) && readdirSync(dir).length) { console.error(`seed: ${dir} is not empty; give a new folder`); process.exit(2) }
const households = Number(v.households ?? 10_000), entries = Number(v.entries ?? 40), sessions = Number(v.sessions ?? 200)
if (!Number.isInteger(households) || households < 1 || !Number.isInteger(sessions) || sessions < 0 || sessions > households) { console.error('seed: --households and --sessions must be whole numbers, sessions no more than households'); process.exit(2) }
mkdirSync(dir, { recursive: true, mode: 0o700 })
const dbPath = join(dir, 'qed.db')
if (resolve(process.env.QED_DB!) !== dbPath) { console.error(`seed: QED_DB (${process.env.QED_DB}) must be ${dbPath}`); process.exit(2) }
const t0 = performance.now()
const fx = buildFixture(dbPath, { households, entries, start: FIXTURE_T0, presentation: true }) // the load stack runs presentation mode (stack.sh), which refuses a database holding calibrated limits
const buildS = (performance.now() - t0) / 1000
const db = openDb(dbPath)
const now = Date.now()
// QED's own books as a running service keeps them: every register step of the fixture projected (server/house-books.ts), so the
// load and the soak measure the service in its steady state, not a first catch-up of every household's history (R17, 14 Dec)
const p0 = performance.now()
for (;;) {
  const p = projectHouseBooks(db, now)
  if (p.stalled) { console.error(`seed: QED's own books did not project: ${p.stalled}`); process.exit(1) }
  if (p.cursor >= p.head || p.projected === 0) break
}
const projectS = (performance.now() - p0) / 1000
const out: { userId: string; token: string; csrf: string }[] = []
db.tx(() => {
  for (let i = 0; i < sessions; i++) {
    const token = randomBytes(32).toString('hex'), csrf = randomBytes(16).toString('hex')
    // password sessions with a fresh step-up: ordinary reads and the everyday saves need no passkey; no money moves
    db.run('INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at, csrf, ua, stepup_at, auth_method) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', createHash('sha256').update(token).digest('hex'), fx.users[i]!, now, now, now + 24 * 3_600_000, csrf, 'k6-load-seed', now, 'password')
    out.push({ userId: fx.users[i]!, token, csrf })
  }
})
const rows = Number(db.get<{ n: number }>('SELECT COUNT(*) n FROM receipts')!.n)
db.close()
writeFileSync(join(dir, 'sessions.json'), JSON.stringify(out), { mode: 0o600 })
chmodSync(join(dir, 'sessions.json'), 0o600)
console.log(JSON.stringify({ dir, households, entriesEach: entries, receipts: rows, sessions: out.length, buildSeconds: Math.round(buildS * 10) / 10, projectSeconds: Math.round(projectS * 10) / 10, dbBytes: (await import('node:fs')).statSync(dbPath).size }))
