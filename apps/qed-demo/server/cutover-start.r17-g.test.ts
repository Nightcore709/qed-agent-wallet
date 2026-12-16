/**
 * R17 G-START (O-26, found by the lead on 14 Dec 2026): a store with books from before the movement register that is started
 * without `node server/main.ts migrate` has no cut-over mark, so every register write is refused (server/cutover.ts
 * requireCutover) and the engine runs no pass (server/engine.ts cutoverReady). The owner met the operator's sentence on household
 * setup while /api/ready still answered ready. Here:
 *
 *   - /api/ready is not ready while such a store has no cut-over, nor while the engine holds its passes for that reason, and its
 *     detail names the fix for an operator;
 *   - a person who meets the refusal is told plainly (nothing was saved; QED has recorded the fault; try again later), never a
 *     command, a file or an internal code; the operator's detail stays in the log and the incident;
 *   - once migrate has recorded the cut-over, the same request is saved.
 *
 *   npx vitest run server/cutover-start.r17-g.test.ts --maxWorkers=1
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { startApi } from './api.ts'
import { type Db, FakeClock, loadConfig, openDb } from './core.ts'
import { cutoverRecorded, recordCutover } from './cutover.ts'
import { Engine } from './engine.ts'
import { openIncident, resolveIncident } from './incidents.ts'
import { ensureAccount, post } from './ledger.ts'
import { type Check, publicReport, readinessReport, type ReadyReport } from './probes.ts'
import { freePort, RUN } from './r15-review-ports.ts'
import { seedRegistry } from './registry.ts'
import { authenticatorFor, signUp } from '../scripts/lib/passkey-client.ts'
import { T0 } from './testkit.ts'
import { exampleSetup } from './household.ts'

type J = Record<string, any>
/** What a person may never be shown: a command, a file, an internal code, or the register's own words. */
const OPERATOR_WORDS = /node |npm |main\.ts|server\/|migrate|`|O-26|cut-over|cutover|register/i

/** Books from before the register: a household's entries with no register step, and no mark (as a build before R17 posted them). */
function olderBooks(db: Db, id: string, at: number): void {
  db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, id, 'A household from before the register', 'x', at)
  for (const [code, kind] of [['bank', 'asset'], ['eq:opening', 'equity']] as const) ensureAccount(db, id, code, kind, 'INR', code)
  post(db, { userId: id, ts: at, kind: 'opening', ref: 'opening', memo: 'Opening', lines: [{ account: 'bank', amount: 500_000n }, { account: 'eq:opening', amount: -500_000n }] })
}
const check = (r: ReadyReport, name: string): Check | undefined => r.checks.find((c) => c.name === name)

describe('readiness and the register\'s cut-over (O-26)', () => {
  it('is not ready while a store with books from before the register has no cut-over; the detail names the fix; ready once migrate has recorded it', () => {
    const db = openDb(':memory:')
    try {
      seedRegistry(db) // the assets a household's accounts name, as the engine and the API seed them
      const now = Date.parse('2026-12-14T08:00:00Z')
      db.run(`INSERT INTO heartbeats (service, pid, started_at, beat_at, detail_json) VALUES ('engine', 1, ?, ?, '{}')`, now, now)
      const ask = (): ReadyReport => readinessReport({ db, now, draining: false, wallet: 'not configured', requireWallet: false })

      // a new store has nothing to place: ready, and the check says why
      const fresh = ask()
      expect(check(fresh, 'register')).toMatchObject({ ok: true, gating: true })
      expect(fresh.ready).toBe(true)

      olderBooks(db, 'usr_older1', now - 86_400_000)
      const held = ask()
      expect(held.ready).toBe(false)
      const c = check(held, 'register')!
      expect(c).toMatchObject({ ok: false, gating: true })
      expect(c.detail).toContain('node server/main.ts migrate')
      expect(c.detail).toMatch(/refused/)
      // under a public origin: the check's name and result only, never its detail
      expect(publicReport(held).checks.register).toBe(false)
      expect(JSON.stringify(publicReport(held))).not.toContain('migrate')

      recordCutover(db, now) // what `node server/main.ts migrate` does
      expect(cutoverRecorded(db)).toBe(true)
      expect(ask().ready).toBe(true)

      // the engine still holding its passes for that reason (its incident open until its next pass finds the mark): not ready
      openIncident(db, now, { key: 'engine-cutover', source: 'engine', title: 'held', detail: 'held' })
      const waiting = ask()
      expect(waiting.ready).toBe(false)
      expect(check(waiting, 'register')!.detail).toMatch(/next pass/)
      resolveIncident(db, now, 'engine-cutover', 'resumed')
      expect(ask().ready).toBe(true)
    } finally { db.close() }
  })
})

describe('a person who meets the refusal (O-26)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-g-start-'))
  let api: ReturnType<typeof startApi>
  let port = 0
  beforeAll(async () => {
    port = await freePort()
    api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(port) }))
    olderBooks(api.ctx.db, 'usr_older2', Date.now() - 86_400_000)
  })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  function client() {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: J }> => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}) })
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const json = (await res.json().catch(() => ({}))) as J
      if (typeof json.csrf === 'string') csrf = json.csrf
      return { status: res.status, json }
    }
    return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json } }
  }

  it('is told plainly what happened, what was kept and what to do; the operator\'s detail is in the log and the incident; after migrate the same setup is saved', async () => {
    const person = client(), key = authenticatorFor(port)
    await signUp(person.ok, key, `gstart-${RUN}`, 'Cut-over check')
    // every set-up field is required since G-SETUP: the example household, with this test's own two figures
    const setup = exampleSetup('INR', { opening: { bank: 90_000_000 }, profile: { income: 18_000_000 } })

    const lines: string[] = []
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => { lines.push(String(chunk)); return true })
    let refused: { status: number; json: J }
    try { refused = await person.call('POST', '/api/household', setup) } finally { spy.mockRestore() }
    expect(refused.status).toBe(409)
    const said = String(refused.json.error?.message ?? '')
    expect(said).toMatch(/Nothing was saved/)
    expect(said).toMatch(/QED has recorded the fault\. Please try again later\./) // R17 G-WORDS: an incident alerts no one
    expect(said).toMatch(/try again later/i)
    expect(said, 'a person never sees the operator\'s instruction').not.toMatch(OPERATOR_WORDS)
    expect(api.ctx.db.get('SELECT 1 x FROM accounts a JOIN users u ON u.id = a.user_id WHERE LOWER(u.handle) = LOWER(?)', `gstart-${RUN}`), 'nothing was saved').toBeUndefined()

    // the operator's detail: in the log, and in the incident (whose title, which Protect shows a person, is plain too)
    expect(lines.join('')).toContain('node server/main.ts migrate')
    const inc = api.ctx.db.get<{ title: string; detail: string }>(`SELECT i.title, e.detail FROM incidents i JOIN incident_events e ON e.incident_id = i.id WHERE i.key = 'engine-cutover' AND i.resolved_at IS NULL ORDER BY e.id DESC LIMIT 1`)
    expect(inc?.detail).toContain('node server/main.ts migrate')
    expect(inc?.title).not.toMatch(OPERATOR_WORDS)

    // and the operator's readiness says so, with the fix
    const ready = await fetch(`http://127.0.0.1:${port}/api/ready`)
    const body = await ready.json() as { ready: boolean; checks: Check[] }
    expect(ready.status).toBe(503)
    expect(body.checks.find((c) => c.name === 'register')).toMatchObject({ ok: false, gating: true })

    recordCutover(api.ctx.db, Date.now()) // what `node server/main.ts migrate` does
    const saved = await person.call('POST', '/api/household', setup)
    expect(saved.status, JSON.stringify(saved.json)).toBe(200)
  }, 60_000)
})

describe('what Protect shows a person of the engine\'s incident (O-26)', () => {
  it('its title while the engine holds its passes, and its resolution once migrate has recorded the cut-over, are plain words', async () => {
    const clock = new FakeClock(T0)
    const engine = new Engine({ dbPath: ':memory:', moneyMode: 'paper' }, { live: false, clock, space: () => ({ freeBytes: 400 * 2 ** 30, totalBytes: 460 * 2 ** 30 }), requireCutover: true })
    try {
      olderBooks(engine.db, 'usr_older3', clock.now())
      clock.advance(10_000); await engine.tick()
      const open = engine.db.get<{ title: string }>(`SELECT title FROM incidents WHERE key = 'engine-cutover' AND resolved_at IS NULL`)
      expect(open?.title).toBeTruthy()
      expect(open!.title).not.toMatch(OPERATOR_WORDS)
      recordCutover(engine.db, clock.now())
      clock.advance(10_000); await engine.tick()
      const done = engine.db.get<{ resolution: string | null }>(`SELECT resolution FROM incidents WHERE key = 'engine-cutover'`)
      expect(done?.resolution).toBeTruthy()
      expect(done!.resolution).not.toMatch(OPERATOR_WORDS)
    } finally { engine.stop() }
  })
})
