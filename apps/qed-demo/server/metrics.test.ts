/**
 * Monitoring (R17 platform lane): the metrics text, who may read it, the alert rules, and that a rule can fail.
 * QED_SEED_FAIL=1 makes the last test fail on purpose (every suite shows it can fail).
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from './core.ts'
import { FORWARDING_HEADERS, routeTable } from './api.ts'
import { assertMetricsToken, backupReading, installWriterTiming, metricsAllowed, metricsToken, newestBackupMs, recordRequest, registerCollector, renderMetrics, resetMetrics, routeClass, serveMetrics, observeRequest, writeBackupStatus } from './metrics.ts'
import { judge, parseMetrics, quantile, windowed, type Rule } from './metrics-rules.ts'
import { spawnSync } from 'node:child_process'

const RULES = (JSON.parse(readFileSync(join(import.meta.dirname, '..', 'deploy', 'monitoring', 'metric-alerts.json'), 'utf8')) as { alerts: Rule[] }).alerts
const NOW = 1_800_000_000_000
const TOKEN = 'a'.repeat(40)
let dir: string
beforeEach(() => { resetMetrics(); dir = mkdtempSync(join(tmpdir(), 'qed-metrics-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const beat = (db: ReturnType<typeof openDb>, at: number): void => { db.run(`INSERT INTO heartbeats (service, pid, started_at, beat_at, detail_json) VALUES ('engine', 1, ?, ?, '{"ticks":5,"lastTickMs":12}')`, at - 1000, at) }
const verdictOf = (text: string, name: string) => judge(parseMetrics(text), RULES).find((v) => v.rule.name === name)!

describe('route classes', () => {
  it('puts a request in a fixed class from its method and path alone', () => {
    expect([routeClass('GET', '/'), routeClass('GET', '/assets/x.js'), routeClass('GET', '/api/ready'), routeClass('GET', '/api/events'), routeClass('GET', '/api/accounts'), routeClass('POST', '/api/transfers'), routeClass('POST', '/api/auth/login'), routeClass('POST', '/hooks/p')])
      .toEqual(['static', 'static', 'probe', 'stream', 'read', 'write', 'auth', 'write'])
  })
})

describe('the exposition', () => {
  it('has the requests, the latency histogram, the engine lag, backups, disk and incidents, and no identifier in any label', () => {
    const db = openDb(':memory:')
    beat(db, NOW - 3000)
    mkdirSync(join(dir, 'b'))
    writeFileSync(join(dir, 'b', 'one.manifest.json'), JSON.stringify({ snapshotAtMs: NOW - 600_000 }))
    recordRequest('read', 200, 0.03); recordRequest('read', 200, 0.5); recordRequest('write', 500, 0.02)
    const text = renderMetrics({ db, dbPath: join(dir, 'qed.db'), backupDir: join(dir, 'b'), now: NOW })
    const s = parseMetrics(text)
    const val = (n: string, l: Record<string, string> = {}) => s.find((x) => x.name === n && Object.entries(l).every(([k, v]) => x.labels[k] === v))?.value
    expect(val('qed_http_requests_total', { class: 'read', status: '2xx' })).toBe(2)
    expect(val('qed_http_requests_total', { class: 'write', status: '5xx' })).toBe(1)
    expect(val('qed_http_request_duration_seconds_count', { class: 'read' })).toBe(2)
    expect(val('qed_engine_tick_lag_seconds')).toBe(3)
    expect(val('qed_engine_up')).toBe(1)
    expect(val('qed_engine_last_tick_seconds')).toBe(0.012)
    expect(val('qed_backup_newest_age_seconds')).toBe(600)
    expect(val('qed_incidents_open')).toBe(0)
    expect(val('qed_disk_free_ratio')).toBeGreaterThan(0)
    for (const x of s) for (const [k, v] of Object.entries(x.labels)) expect(['class', 'status', 'le']).toContain(k), expect(v).not.toMatch(/usr_|@|\d{5,}/)
    expect(quantile(s, 'qed_http_request_duration_seconds', { class: 'read' }, 0.5)).toBe(0.05)
  })

  it('counts an open incident, and a collector from another lane adds its own series; a collector that throws is skipped', () => {
    const db = openDb(':memory:')
    db.run(`INSERT INTO incidents (id, key, source, title, opened_at) VALUES ('i1', 'k', 'api', 't', ?)`, NOW)
    registerCollector(() => [{ name: 'qed_outbox_depth', help: 'Rows waiting.', type: 'gauge', value: 7 }])
    registerCollector(() => { throw new Error('boom') })
    const s = parseMetrics(renderMetrics({ db, dbPath: join(dir, 'x.db'), now: NOW }))
    expect(s.find((x) => x.name === 'qed_incidents_open')?.value).toBe(1)
    expect(s.find((x) => x.name === 'qed_outbox_depth')?.value).toBe(7)
  })

  it('times the writer: the wait for the write lock and the whole transaction', () => {
    const p = join(dir, 'w.db')
    const a = openDb(p), b = openDb(p)
    installWriterTiming(a)
    installWriterTiming(a) // twice changes nothing
    a.tx(() => a.run(`INSERT INTO heartbeats (service, pid, started_at, beat_at) VALUES ('x', 1, 1, 1)`))
    expect(() => a.tx(() => { throw new Error('rolled back') })).toThrow('rolled back')
    a.tx(() => { a.tx(() => a.run(`UPDATE heartbeats SET beat_at = 2 WHERE service = 'x'`)) }) // a nested call joins the outer one: one transaction, not two
    const s = parseMetrics(renderMetrics({ db: b, dbPath: p, now: NOW }))
    expect(s.find((x) => x.name === 'qed_writer_wait_seconds_count')?.value).toBe(3)
    expect(s.find((x) => x.name === 'qed_writer_tx_seconds_count')?.value).toBe(3)
    expect(a.get<{ n: number }>(`SELECT COUNT(*) n FROM heartbeats WHERE service = 'x'`)!.n).toBe(1)
  })

  it('finds the newest backup by manifest time, and none when the folder has none', () => {
    mkdirSync(join(dir, 'b'))
    expect(newestBackupMs(join(dir, 'b'))).toBeNull()
    expect(newestBackupMs(null)).toBeNull()
    writeFileSync(join(dir, 'b', 'a.manifest.json'), JSON.stringify({ snapshotAtMs: 5 })); writeFileSync(join(dir, 'b', 'b.manifest.json'), JSON.stringify({ snapshotAtMs: 9 })); writeFileSync(join(dir, 'b', 'c.manifest.json'), '{broken')
    expect(newestBackupMs(join(dir, 'b'))).toBeGreaterThan(8)
  })
})

describe('who may read it', () => {
  const fake = (addr: string, headers: Record<string, string> = {}) => ({ headers, socket: { remoteAddress: addr } }) as never
  const local = { forwarding: FORWARDING_HEADERS, publicOrigin: false }, pub = { forwarding: FORWARDING_HEADERS, publicOrigin: true }
  it('loopback yes (local build); a relayed request, another address, or a wrong token no; a good token yes', () => {
    const env = { QED_METRICS_TOKEN: TOKEN }
    expect(metricsAllowed(fake('127.0.0.1'), env, local)).toBe(true)
    expect(metricsAllowed(fake('::1'), env, local)).toBe(true)
    expect(metricsAllowed(fake('10.0.0.5'), env, local)).toBe(false)
    expect(metricsAllowed(fake('10.0.0.5', { authorization: `Bearer ${TOKEN}x` }), env, local)).toBe(false)
    expect(metricsAllowed(fake('10.0.0.5', { authorization: `Bearer ${TOKEN}` }), env, local)).toBe(true)
    expect(metricsAllowed(fake('10.0.0.5', { authorization: 'Bearer short' }), { QED_METRICS_TOKEN: 'short' }, local)).toBe(false)
    expect(metricsToken({ QED_METRICS_TOKEN: 'short' })).toBeNull()
  })

  it('M3: EVERY header of the ONE forwarding list in api.ts makes a loopback request not loopback, X-Forwarded-Proto and -Port included', () => {
    expect(FORWARDING_HEADERS).toEqual(expect.arrayContaining(['x-forwarded-proto', 'x-forwarded-port', 'x-forwarded-for', 'forwarded', 'via']))
    for (const h of FORWARDING_HEADERS) expect(metricsAllowed(fake('127.0.0.1', { [h]: 'x' }), {}, local), h).toBe(false)
  })

  it('M3: under a public origin the token alone opens it, never loopback', () => {
    const env = { QED_METRICS_TOKEN: TOKEN }
    expect(metricsAllowed(fake('127.0.0.1'), env, pub)).toBe(false)
    expect(metricsAllowed(fake('127.0.0.1', { authorization: `Bearer ${TOKEN}` }), env, pub)).toBe(true)
    expect(metricsAllowed(fake('127.0.0.1', { authorization: 'Bearer nope' }), env, pub)).toBe(false)
  })

  it('m4: a token set but under 32 characters stops the start; unset or long is fine', () => {
    expect(() => assertMetricsToken({ QED_METRICS_TOKEN: 'short' })).toThrow(/at least 32 characters/)
    expect(() => assertMetricsToken({})).not.toThrow()
    expect(() => assertMetricsToken({ QED_METRICS_TOKEN: TOKEN })).not.toThrow()
  })

  it('the route is in the table, public by session, with its declared part confirmed', () => {
    const r = routeTable().find((x) => x.method === 'GET' && x.path === '/api/metrics')!
    expect(r.part).toBe('metrics')
    expect(r.session).toBe(false)
  })

  it('answers over HTTP: 200 text on loopback, the standard 404 to a relayed request, and the same request is observed', async () => {
    const db = openDb(':memory:')
    beat(db, Date.now())
    const server: Server = createServer((req, res) => { observeRequest(req, res); if (req.url === '/api/metrics') return serveMetrics(req, res, { db, dbPath: join(dir, 'q.db'), ...local, headers: { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } }); res.writeHead(200).end('ok') })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as AddressInfo).port
    const get = (path: string, headers: Record<string, string> = {}) => new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((ok, bad) => { const q = request({ host: '127.0.0.1', port, path, headers }, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => ok({ status: r.statusCode!, body: b, headers: r.headers })) }); q.on('error', bad); q.end() })
    try {
      expect((await get('/api/accounts')).status).toBe(200)
      const m = await get('/api/metrics')
      expect(m.status).toBe(200)
      expect(m.headers['x-content-type-options']).toBe('nosniff') // m4: the standard security headers ride on the answer
      expect(m.body).toContain('qed_engine_up 1')
      const relayed = await get('/api/metrics', { 'X-Forwarded-For': '8.8.8.8' })
      expect(relayed.status).toBe(404)
      expect(relayed.body).not.toContain('qed_')
      await new Promise((r) => setTimeout(r, 20))
      const again = parseMetrics((await get('/api/metrics')).body)
      expect(again.find((x) => x.name === 'qed_http_requests_total' && x.labels.class === 'read' && x.labels.status === '2xx')?.value).toBeGreaterThanOrEqual(2)
      expect(again.find((x) => x.name === 'qed_http_requests_total' && x.labels.status === '4xx')?.value).toBe(1)
    } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)) }
  })
})

describe('the alert rules', () => {
  const ctx = (db: ReturnType<typeof openDb>, extra: object = {}) => ({ db, dbPath: join(dir, 'q.db'), now: NOW, ...extra })
  it('every rule carries a plain sentence, a threshold and a severity', () => {
    expect(RULES.length).toBeGreaterThanOrEqual(10)
    for (const r of RULES) { expect(r.sentence.length).toBeGreaterThan(30); expect(['page', 'ticket']).toContain(r.severity); expect(typeof r.threshold).toBe('number') }
    expect(new Set(RULES.map((r) => r.name)).size).toBe(RULES.length)
  })

  it('a healthy scrape fires nothing that is published; the not-yet-published series are absent, not firing', () => {
    const db = openDb(':memory:')
    beat(db, NOW - 2000)
    mkdirSync(join(dir, 'b')); writeFileSync(join(dir, 'b', 'a.manifest.json'), JSON.stringify({ snapshotAtMs: NOW - 60_000 }))
    const v = judge(parseMetrics(renderMetrics(ctx(db, { backupDir: join(dir, 'b') }))), RULES.filter((r) => r.name !== 'disk-low' && r.name !== 'disk-critical'))
    expect(v.filter((x) => x.state === 'firing').map((x) => x.rule.name)).toEqual([])
    expect(v.filter((x) => x.state === 'absent').map((x) => x.rule.name).sort()).toEqual(['outbox-deep', 'outbox-old', 'projection-lag', 'read-latency-slow', 'server-errors', 'write-latency-slow', 'writer-wait-slow'].sort())
  })

  it('fires, with its sentence, on a stalled engine, a stale or missing backup, an open incident, slow reads and a burst of 5xx', () => {
    const db = openDb(':memory:')
    beat(db, NOW - 90_000)
    db.run(`INSERT INTO incidents (id, key, source, title, opened_at) VALUES ('i1', 'k', 'api', 't', ?)`, NOW)
    for (let i = 0; i < 150; i++) recordRequest('read', 200, 0.9)
    for (let i = 0; i < 5; i++) recordRequest('write', 500, 0.01)
    const noBackup = renderMetrics(ctx(db))
    for (const n of ['engine-stalled', 'backup-missing', 'incident-open', 'read-latency-slow', 'server-errors']) expect(verdictOf(noBackup, n).state, n).toBe('firing')
    mkdirSync(join(dir, 'b')); writeFileSync(join(dir, 'b', 'a.manifest.json'), JSON.stringify({ snapshotAtMs: NOW - 4 * 3600_000 }))
    expect(verdictOf(renderMetrics(ctx(db, { backupDir: join(dir, 'b') })), 'backup-stale').state).toBe('firing')
    expect(verdictOf(noBackup, 'engine-stalled').rule.sentence).toMatch(/engine/)
  })

  it('treats an engine with no heartbeat as stalled', () => {
    expect(verdictOf(renderMetrics(ctx(openDb(':memory:'))), 'engine-stalled').state).toBe('firing')
  })

  it('M2: the backup time is read from the supervisor\'s status file; an unreadable folder or file publishes "unreadable" and its rule fires, never a throw', () => {
    const db = openDb(':memory:')
    beat(db, NOW - 1000)
    mkdirSync(join(dir, 'b'))
    writeFileSync(join(dir, 'b', 'a.manifest.json'), JSON.stringify({ snapshotAtMs: NOW - 60_000 }))
    const status = join(dir, 'backup-status.json')
    writeBackupStatus(status, join(dir, 'b'), NOW)
    expect(backupReading({ backupStatusFile: status, backupDir: join(dir, 'nope') })).toEqual({ state: 'ok', ms: NOW - 60_000 }) // metrics read ONLY the status file when there is one
    expect(verdictOf(renderMetrics(ctx(db, { backupStatusFile: status })), 'backup-status-unreadable').state).toBe('ok')
    // a backup folder the service may not open (the image: mode 700, another user's), and a status file that is gone or broken
    chmodSync(join(dir, 'b'), 0o000)
    try {
      expect(backupReading({ backupDir: join(dir, 'b') })).toEqual({ state: 'unreadable' }) // EACCES, as the image's mode-700 folder gives the service
      const text = renderMetrics(ctx(db, { backupDir: join(dir, 'b') })) // and the scrape is still a scrape
      expect(verdictOf(text, 'backup-status-unreadable').state).toBe('firing')
    } finally { chmodSync(join(dir, 'b'), 0o700) }
    for (const bad of [join(dir, 'missing.json'), (writeFileSync(join(dir, 'broken.json'), '{nope'), join(dir, 'broken.json'))]) {
      const text = renderMetrics(ctx(db, { backupStatusFile: bad }))
      expect(verdictOf(text, 'backup-status-unreadable').state, bad).toBe('firing')
    }
  })

  it('m6: the rules judge a window: slow requests from before it do not fire now; slow ones inside it do', () => {
    const db = openDb(':memory:')
    beat(db, NOW - 1000)
    for (let i = 0; i < 200; i++) recordRequest('read', 200, 3) // an hour of trouble, long gone
    const earlier = renderMetrics(ctx(db))
    for (let i = 0; i < 200; i++) recordRequest('read', 200, 0.01) // the last two minutes are fine
    const later = renderMetrics(ctx(db))
    const allTime = judge(parseMetrics(later), RULES).find((v) => v.rule.name === 'read-latency-slow')!
    const recent = judge(windowed(parseMetrics(earlier), parseMetrics(later)), RULES).find((v) => v.rule.name === 'read-latency-slow')!
    expect(allTime.state).toBe('firing')
    expect(recent.state).toBe('ok')
    for (let i = 0; i < 200; i++) recordRequest('read', 200, 3)
    expect(judge(windowed(parseMetrics(later), parseMetrics(renderMetrics(ctx(db)))), RULES).find((v) => v.rule.name === 'read-latency-slow')!.state).toBe('firing')
  })

  it('m5: a scrape that cannot be parsed exits 2, not 0 or 1', () => {
    const f = join(dir, 'bad.prom')
    writeFileSync(f, 'this is not prometheus text\n')
    const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'metrics-check.ts'), '--file', f], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), QED_DB: join(dir, 'x.db'), HOME: join(dir, 'home') } })
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/could not be read/)
  })

  it('the SEEDED FAILURE: with QED_SEED_FAIL=1 this expectation is false, proving the suite can fail', () => {
    const db = openDb(':memory:')
    beat(db, NOW - 90_000) // stalled
    const state = verdictOf(renderMetrics(ctx(db)), 'engine-stalled').state
    expect(state).toBe(process.env.QED_SEED_FAIL === '1' ? 'ok' : 'firing')
  })
})
