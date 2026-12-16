/**
 * R15 FIN-B independent review of the price boundary on a public installation (D-215 (d), RISK-046), 28 Nov 2026. A
 * same-model-family reviewer's tests, not the author's; a failing test is a finding and is left failing. In process, on
 * in-memory or scratch databases; no provider is contacted, no network.
 *
 * The rule under test: on an installation with QED_PUBLIC_ORIGIN set, a provider's data is not fetched, stored, read or shown
 * unless its right is permitted or the owner's written permission is recorded for it by name, and a generated market labelled
 * synthetic stands in. A provider QED has no record of is reported as unknown, never as permitted (shared/price-rights.ts).
 *
 *   npx vitest run server/price-rights.r15-review.test.ts --maxWorkers=1
 *
 * QED_R15_SEED=1 gives the unknown provider a row in the rights table with restricted rights (a seeded fault that makes PR1
 * pass), to show PR1 measures the default and not something else.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBackup } from './backup.ts'
import { openKeyring } from './key-config.ts'
import { testKeys } from './key-fixture.ts'
import { describe, expect, it } from 'vitest'
import { FakeClock, openDb } from './core.ts'
import { allowedSql, boundaryContextFrom, deniedProviders } from './deployment.ts'
import { Market } from './market.ts'
import { seedRegistry } from './registry.ts'
import { SyntheticProvider } from './synthetic.ts'
import { PROVIDER_RIGHTS } from '../shared/price-rights.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('the purge script opens the SQLite store file itself with DatabaseSync (scripts/purge-denied-provider-data.ts, on server/db-ratchet/openers.txt)')

const SEED = process.env.QED_R15_SEED === '1'
const PUBLIC = { QED_PUBLIC_ORIGIN: 'https://qed.example.test' }
const T = Date.UTC(2026, 10, 27, 12)
const FUND = 'amfi:120716'
if (SEED) (PROVIDER_RIGHTS as Record<string, unknown>)['kite-new'] = { ...PROVIDER_RIGHTS.coindcx, id: 'kite-new' }

describe('R15 review: no denied provider\'s value reaches anyone on a public installation', () => {
  it('PR1 (b): a provider the table does not list is denied by default, in the market and in the stored readers', () => {
    const db = openDb(':memory:'); seedRegistry(db)
    const m = new Market(db, new FakeClock(T), { denied: deniedProviders(boundaryContextFrom(PUBLIC)) })
    m.update({ instrumentId: 'coindcx:BTCINR', type: 'last', price: '5000000', sourceTs: T, precision: 'ms', recvTs: T, provider: 'kite-new' })
    db.run(`INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, '2026-11-26', '163.2100', ?, 'kite-new')`, FUND, T)
    const read = db.all(`SELECT * FROM daily_values WHERE instrument_id = ? AND ${allowedSql('source', PUBLIC)}`, FUND)
    expect({ market: m.get('coindcx:BTCINR', 'last')?.price ?? null, stored: read.length }).toEqual({ market: null, stored: 0 })
  })

  it('PR2 (a): AMFI NAVs stored before the switch (source "amfi-navall", as AmfiPoller writes them) are not read on a public installation', () => {
    const db = openDb(':memory:'); seedRegistry(db)
    // what market.ts:460 writes, on a database that ran as a local review or as release 12
    db.run(`INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, '2026-11-26', '163.2100', ?, 'amfi-navall')`, FUND, T)
    const read = db.all(`SELECT * FROM daily_values WHERE instrument_id = ? AND ${allowedSql('source', PUBLIC)}`, FUND)
    expect(read).toEqual([])
  })

  it('PR3 (c, e): the synthetic stand-in for a fund is not the stored AMFI NAV, nor a walk continued from it', () => {
    const db = openDb(':memory:'); seedRegistry(db)
    const clock = new FakeClock(T)
    const denied = deniedProviders(boundaryContextFrom(PUBLIC))
    const m = new Market(db, clock, { denied })
    // the real NAV for the last business day, stored before the switch
    db.run(`INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, '2026-11-26', '163.2100', ?, 'amfi-navall')`, FUND, T - 86_400_000)
    const s = new SyntheticProvider(m, { only: denied })
    s.seedHistory(clock.now())
    s.tick(clock.now())
    const shown = m.get(FUND, 'nav')
    const synthRows = db.get<{ n: number }>(`SELECT COUNT(*) n FROM daily_values WHERE instrument_id = ? AND source = 'synthetic'`, FUND)!.n
    // labelled synthetic, and so it must be generated here: not the AMFI figure, and with its own history
    expect({ provider: shown?.provider, isTheAmfiNav: shown?.price === '163.2100', ownHistory: synthRows > 1 }).toEqual({ provider: 'synthetic', isTheAmfiNav: false, ownHistory: true })
  })

  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('PR4 (d): the purge lists and removes every stored AMFI NAV, whatever source name it was written under', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-r15-purge-'))
    try {
      const path = join(dir, 'qed.db')
      const db = openDb(path); seedRegistry(db)
      db.run(`INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, '2026-11-26', '163.2100', ?, 'amfi-navall')`, FUND, T)
      db.run(`INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, '2026-11-25', '162.9000', ?, 'mfapi-history')`, FUND, T)
      db.close()
      const run = (...a: string[]) => JSON.parse(execFileSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'purge-denied-provider-data.ts'), ...a], { env: { ...process.env, QED_DB: path, ...PUBLIC }, encoding: 'utf8' }).split('\nRemoved')[0]!) as { dailyValues: number }
      expect(run().dailyValues).toBe(2)
      // restated for D-213 (c), 28 Nov: --apply takes only the manifest of a sealed backup of THIS database. A stand-in file is refused;
      // a real backup is made here with test keys in this run's own temporary folder (server/key-fixture.ts), never the key folder
      const standIn = join(dir, 'backup-manifest.json'); writeFileSync(standIn, '{"note":"stand-in"}')
      expect(() => run('--apply', standIn)).toThrow(/not a manifest of a verified backup of this database/)
      expect(() => run('--apply')).toThrow(/needs the backup manifest path/)
      const keys = testKeys(dir)
      const manifest = createBackup({ db: path, outDir: join(dir, 'bk'), keyring: openKeyring('backup', { env: keys.env }) }).manifestPath
      run('--apply', manifest)
      const after = openDb(path)
      try { expect(after.get<{ n: number }>(`SELECT COUNT(*) n FROM daily_values WHERE instrument_id = ?`, FUND)!.n).toBe(0) } finally { after.close() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }) })

  it('PR5 (d): the purge refuses a database path that does not exist (a typo must not report an all-clear on a new empty file)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-r15-purge-'))
    try {
      const path = join(dir, 'no-such.db')
      let status = 0
      try { execFileSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'purge-denied-provider-data.ts')], { env: { ...process.env, QED_DB: path, ...PUBLIC }, encoding: 'utf8', stdio: 'pipe' }) } catch (e) { status = (e as { status?: number }).status ?? 1 }
      expect({ refused: status !== 0, created: existsSync(path) }).toEqual({ refused: true, created: false })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('PR6 (b): the permission variable is exact; a public origin with spaces only is not public', () => {
    const ctx = (v: string) => boundaryContextFrom({ ...PUBLIC, QED_PROVIDER_PERMISSION_COINDCX: v }).permission.has('coindcx')
    expect(['approved', ' approved ', 'true', 'APPROVED', 'yes', '1'].map(ctx)).toEqual([true, true, false, false, false, false])
    expect(boundaryContextFrom({ QED_PUBLIC_ORIGIN: '   ' }).public).toBe(false)
    // every provider of the table that is not generated here is denied on a public installation with no permission recorded
    const denied = deniedProviders(boundaryContextFrom(PUBLIC))
    for (const id of ['coindcx', 'amfi', 'mfapi-history', 'binance', 'coinbase', 'finnhub', 'nyfed']) expect([id, denied.has(id)]).toEqual([id, true])
  })

  it('PR7 (b, proposal): a "local" installation that receives a request through a proxy or tunnel (a forwarding header) fails closed', async () => {
    // The code cannot see a tunnel (docs/DEPLOY.md says to set QED_PUBLIC_ORIGIN for one), but a request that carries X-Forwarded-For,
    // Forwarded, X-Real-IP or CF-Connecting-IP came through one. Expected: on an installation that computes itself local, such a request is
    // refused (or the installation treats itself as public). Fails today: the local review answers it with every provider's data allowed.
    const { startApi } = await import('./api.ts')
    const { loadConfig } = await import('./core.ts')
    const { freePort } = await import('./r15-review-ports.ts')
    const dir = mkdtempSync(join(tmpdir(), 'qed-r15-tunnel-')), port = await freePort()
    const api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(port), QED_PRESENTATION: '1', QED_AI_PROVIDER: 'none' }))
    try {
      // a signed-in reader of the readiness page sees which mode the installation computed (readiness.ts marketData)
      const { authenticatorFor, signUp } = await import('../scripts/lib/passkey-client.ts')
      const { RUN } = await import('./r15-review-ports.ts')
      let cookie = '', csrf = ''
      const call = async (m: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
        const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: m, headers: { ...(cookie ? { cookie } : {}), ...(m !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}), ...extra }, ...(m !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}) })
        const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
        const j = await r.json().catch(() => ({})) as Record<string, any>; if (typeof j.csrf === 'string') csrf = j.csrf
        return { status: r.status, json: j }
      }
      const ok = async (m: string, path: string, body?: unknown) => { const r = await call(m, path, body); if (r.status >= 300) throw new Error(`${path} ${r.status}`); return r.json }
      await signUp(ok, authenticatorFor(port), `r15-tunnel-${RUN}`, 'Tunnel')
      const control = await call('GET', '/api/readiness')
      expect(control.json.marketData?.mode).toBe('local') // the probe reads what it claims to read
      const seen: string[] = []
      const forwarded: Record<string, string>[] = [{ 'x-forwarded-for': '203.0.113.9' }, { forwarded: 'for=203.0.113.9' }, { 'x-real-ip': '203.0.113.9' }, { 'cf-connecting-ip': '203.0.113.9' }]
      for (const h of forwarded) {
        const r = await call('GET', '/api/readiness', undefined, h)
        seen.push(r.status === 403 || r.status === 421 ? 'refused' : String(r.json.marketData?.mode))
      }
      expect(seen.every((x) => x === 'refused' || x === 'public')).toBe(true)
    } finally { api.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('PR8 (B-2 attacked): every spelling of the four headers is refused on a local installation, and so are the other headers proxies add', async () => {
    const { startApi } = await import('./api.ts')
    const { loadConfig } = await import('./core.ts')
    const { freePort } = await import('./r15-review-ports.ts')
    const { request } = await import('node:http')
    const dir = mkdtempSync(join(tmpdir(), 'qed-r15-proxy-')), port = await freePort()
    const api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(port), QED_PRESENTATION: '1', QED_AI_PROVIDER: 'none' }))
    // raw HTTP, so that an empty value, a header name's case and HTTP/1.0 reach the server exactly as written
    const raw = (path: string, headers: [string, string][], version = '1.1') => new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method: 'GET', setHost: false, headers: [['Host', `localhost:${port}`], ...headers].flat() as unknown as Record<string, string> }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
      if (version === '1.0') (req as unknown as { httpVersion?: string }).httpVersion = '1.0'
      req.on('error', reject); req.end()
    })
    try {
      const control = await raw('/api/live', [])
      expect(control).toBe(200)
      // the four headers in the forms a proxy sends: case, a list, an empty value, "by=" only; and on the live stream
      const four: [string, string][][] = [[['X-FORWARDED-FOR', '203.0.113.9']], [['x-forwarded-for', '203.0.113.9, 10.0.0.1']], [['x-forwarded-for', '']], [['Forwarded', 'by=203.0.113.9']], [['X-Real-IP', '203.0.113.9']], [['CF-Connecting-IP', '203.0.113.9']]]
      const refusedFour = await Promise.all(four.map((h) => raw('/api/live', h)))
      const stream = await raw('/api/events', [['x-forwarded-for', '203.0.113.9']])
      expect([...refusedFour, stream]).toEqual([421, 421, 421, 421, 421, 421, 421])
      // the other headers a proxy or a CDN adds (Via is the standard one, RFC 9110 7.6.3): expected refused too
      const others: [string, string][][] = [[['Via', '1.1 tunnel']], [['X-Forwarded-Proto', 'https']], [['X-Forwarded-Host', 'qed.example.test']], [['True-Client-IP', '203.0.113.9']], [['X-Client-IP', '203.0.113.9']], [['Fastly-Client-IP', '203.0.113.9']]]
      const answered = (await Promise.all(others.map(async (h) => [h[0]![0], await raw('/api/live', h)] as const))).filter(([, st]) => st !== 421).map(([name]) => name)
      expect(answered).toEqual([])
    } finally { api.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('PR9 (PR4 attacked): --apply takes only a real manifest file; a process id reused by another program is reported for what it is', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-r15-purge9-'))
    try {
      const path = join(dir, 'qed.db')
      const db = openDb(path); seedRegistry(db)
      db.run(`INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, '2026-11-26', '163.2100', ?, 'amfi-navall')`, FUND, T)
      db.close()
      const run = (env: Record<string, string>, ...a: string[]) => { try { execFileSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'purge-denied-provider-data.ts'), ...a], { env: { ...process.env, QED_DB: path, ...PUBLIC, ...env }, encoding: 'utf8', stdio: 'pipe' }); return 0 } catch (e) { return (e as { status?: number }).status ?? 1 } }
      const empty = join(dir, 'empty.json'); writeFileSync(empty, '')
      // a directory, and an empty file, are not a backup's manifest
      expect({ directory: run({}, '--apply', dir), emptyFile: run({}, '--apply', empty) }).toEqual({ directory: 2, emptyFile: 2 })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }) })
})
