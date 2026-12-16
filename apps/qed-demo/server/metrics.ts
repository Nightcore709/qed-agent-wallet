/**
 * Monitoring (R17 platform lane): a metrics endpoint in Prometheus text format, GET /api/metrics, never public.
 *
 * Who may read it: the operator's credential, `Authorization: Bearer <QED_METRICS_TOKEN>` (at least 32 characters, or the service
 * refuses to start: assertMetricsToken; compared in constant time); and, ONLY where the service has no public origin (a local
 * build), a request that arrives on the loopback address and carries none of the forwarding headers (the ONE list in server/api.ts,
 * passed in by the caller: a proxy or a tunnel adds one, so a public request relayed from the same machine is not "loopback").
 * Under a public origin the token alone opens it, never the address. Everyone else gets the same 404 as any unknown path.
 *
 * What it measures:
 *   - requests: count by route class and status class, latency by route class (a histogram with a bucket at 0.4 s, the
 *     owner's p95 target), requests in flight;
 *   - the writer's wait: the time a write transaction waits for the write lock, and the time a whole write transaction
 *     takes (installWriterTiming wraps the connection's exec; it changes nothing it calls);
 *   - the engine's tick lag: the age of its heartbeat, and how long its last tick took;
 *   - the age of the newest backup, free disk, open incidents;
 *   - the projection's lag and the outbox's depth: other lanes register a collector (registerCollector) when their tables
 *     land; until one does, those two series are simply absent, and the alert for each says so (metric-alerts.json).
 * No label carries a person, a household, an account, a path with an id or any money value: route classes are a fixed list.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import type { Db } from './core.ts'
import { diskReading } from './disk-space.ts'
import { newestBackupMs } from './backup-status.ts'
import { engineStatus } from './engine.ts'

/** The fixed route classes (a closed list keeps the series count small and carries no identifier). */
export const ROUTE_CLASSES = ['static', 'probe', 'stream', 'auth', 'read', 'write', 'other'] as const
export type RouteClass = (typeof ROUTE_CLASSES)[number]

const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.4, 0.6, 1, 2.5, 5, 10]

/** Which class a request belongs to, from its method and path only. */
export function routeClass(method: string, pathname: string): RouteClass {
  if (pathname.startsWith('/hooks/')) return method === 'GET' || method === 'HEAD' ? 'read' : 'write'
  if (!pathname.startsWith('/api/')) return 'static'
  if (pathname === '/api/live' || pathname === '/api/ready' || pathname === '/api/health') return 'probe'
  if (pathname === '/api/events') return 'stream'
  if (/^\/api\/(auth|register|signin|recovery|passkeys?)\b/.test(pathname)) return 'auth'
  if (method === 'GET' || method === 'HEAD') return 'read'
  if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') return 'write'
  return 'other'
}

class Histogram {
  readonly counts = new Array<number>(BUCKETS.length + 1).fill(0)
  sum = 0
  n = 0
  observe(v: number): void {
    let i = 0
    while (i < BUCKETS.length && v > BUCKETS[i]!) i++
    this.counts[i]!++
    this.sum += v
    this.n++
  }
}

export interface Sample { name: string; help: string; type: 'gauge' | 'counter'; labels?: Record<string, string>; value: number }
export type Collector = () => Sample[]

class Registry {
  readonly requests = new Map<string, number>() // `${class}|${statusClass}`
  readonly latency = new Map<RouteClass, Histogram>()
  readonly inflight = new Map<RouteClass, number>()
  readonly writerWait = new Histogram()
  readonly writerTx = new Histogram()
  readonly collectors: Collector[] = []
  readonly startedAt = Date.now()
}
let reg = new Registry()

/** Tests start from nothing. */
export function resetMetrics(): void { reg = new Registry() }

/** Another lane's measure (the projection's lag, the outbox's depth): called at every scrape; a throw is skipped, never fatal. */
export function registerCollector(c: Collector): () => void {
  reg.collectors.push(c)
  return () => { const i = reg.collectors.indexOf(c); if (i >= 0) reg.collectors.splice(i, 1) }
}

/** Record one finished request. */
export function recordRequest(cls: RouteClass, status: number, seconds: number): void {
  const k = `${cls}|${Math.floor(status / 100)}xx`
  reg.requests.set(k, (reg.requests.get(k) ?? 0) + 1)
  let h = reg.latency.get(cls)
  if (!h) { h = new Histogram(); reg.latency.set(cls, h) }
  h.observe(seconds)
}

/**
 * The one line the API's handler calls at the top of every request: it counts the request in flight and, when the response
 * closes, records its class, status and time. A stream (/api/events) lives for minutes, so it is counted in flight but its
 * duration is not a latency and is left out of the histogram.
 */
export function observeRequest(req: IncomingMessage, res: ServerResponse): void {
  const t0 = performance.now()
  let pathname = '/'
  try { pathname = (req.url ?? '/').split('?')[0]!.slice(0, 200) } catch { /* keep "/" */ }
  const cls = routeClass(req.method ?? 'GET', pathname)
  reg.inflight.set(cls, (reg.inflight.get(cls) ?? 0) + 1)
  let done = false
  const end = (): void => {
    if (done) return
    done = true
    reg.inflight.set(cls, Math.max(0, (reg.inflight.get(cls) ?? 1) - 1))
    if (cls === 'stream') { const k = `stream|${Math.floor(res.statusCode / 100)}xx`; reg.requests.set(k, (reg.requests.get(k) ?? 0) + 1); return }
    recordRequest(cls, res.statusCode, (performance.now() - t0) / 1000)
  }
  res.once('close', end)
}

let timed = false
/**
 * Time the write lock through the Db port's own `tx` (so every engine behind the port is timed the same way): the writer's wait is the time
 * from the call until the transaction's body starts (the engine has then taken the write lock), the transaction is timed from there to its
 * commit or rollback. Wraps `tx` on `db`, once; the transaction runs unchanged.
 */
export function installWriterTiming(db: Db): void {
  const d = db as Db & { __qedTimed?: boolean }
  if (d.__qedTimed) return
  d.__qedTimed = true
  const tx = d.tx.bind(d) as <T>(fn: () => T) => T
  let open = 0 // only the outermost transaction is timed: a nested call is a savepoint inside it
  d.tx = (<T>(fn: () => T): T => {
    if (open > 0) return tx(fn)
    const t0 = performance.now()
    let txStart = 0
    open++
    try {
      return tx(() => { txStart = performance.now(); reg.writerWait.observe((txStart - t0) / 1000); return fn() }) // fn runs only once the write lock is held
    } finally {
      open--
      if (txStart) reg.writerTx.observe((performance.now() - txStart) / 1000)
    }
  }) as typeof d.tx
  timed = true
}
export const writerTimingInstalled = (): boolean => timed

export interface MetricsContext {
  db: Db
  dbPath: string
  /** The file the SUPERVISOR keeps with the newest backup's snapshot time (writeBackupStatus), in a place this process may read. In the
   *  image the backup folder itself is the supervisor's user's alone (mode 700), so the service never opens it. */
  backupStatusFile?: string | null
  /** A checkout with no supervisor: the backup folder itself, read when there is no status file. An unreadable folder is reported, never a 500. */
  backupDir?: string | null
  now?: number
}

export type BackupReading = { state: 'ok'; ms: number } | { state: 'none' } | { state: 'unreadable' }
/** The newest backup, read from the status file when there is one, else from the folder; every failure is "unreadable". */
export function backupReading(c: Pick<MetricsContext, 'backupStatusFile' | 'backupDir'>): BackupReading {
  try {
    if (c.backupStatusFile) {
      const j = JSON.parse(readFileSync(c.backupStatusFile, 'utf8')) as { newestSnapshotAtMs?: number | null }
      return typeof j.newestSnapshotAtMs === 'number' ? { state: 'ok', ms: j.newestSnapshotAtMs } : { state: 'none' }
    }
    if (c.backupDir) { const ms = newestBackupMs(c.backupDir); return ms === null ? { state: 'none' } : { state: 'ok', ms } }
    return { state: 'none' }
  } catch { return { state: 'unreadable' } }
}

function dbSamples(c: MetricsContext): Sample[] {
  const now = c.now ?? Date.now()
  const out: Sample[] = []
  const g = (name: string, help: string, value: number, labels?: Record<string, string>): void => { out.push({ name, help, type: 'gauge', value, ...(labels ? { labels } : {}) }) }
  try {
    const e = engineStatus(c.db, now)
    g('qed_engine_up', 'Whether the engine\'s heartbeat is fresh (1) or not (0).', e.running ? 1 : 0)
    // No heartbeat at all is reported as a very large lag, never as a missing series, so the alert fires.
    g('qed_engine_tick_lag_seconds', 'Age of the engine\'s last heartbeat. The engine beats every tick.', e.ageMs === null ? 86_400 * 365 : Math.max(0, e.ageMs) / 1000)
    if (e.lastTickMs !== null) g('qed_engine_last_tick_seconds', 'How long the engine\'s last tick took.', e.lastTickMs / 1000)
  } catch { g('qed_engine_up', 'Whether the engine\'s heartbeat is fresh (1) or not (0).', 0) }
  try { g('qed_incidents_open', 'Open incidents (the operators\' list).', Number(c.db.get<{ n: number }>('SELECT COUNT(*) n FROM incidents WHERE resolved_at IS NULL')?.n ?? 0)) } catch { /* table missing: no series */ }
  const bk = backupReading(c)
  g('qed_backup_status_readable', 'Whether the newest backup\'s time could be read (1) or not (0): when 0, nothing is known about backups.', bk.state === 'unreadable' ? 0 : 1)
  g('qed_backup_present', 'Whether a backup exists (1) or none is known (0).', bk.state === 'ok' ? 1 : 0)
  if (bk.state === 'ok') g('qed_backup_newest_age_seconds', 'Age of the newest backup\'s snapshot.', Math.max(0, now - bk.ms) / 1000)
  const d = diskReading(c.dbPath)
  if (d) {
    g('qed_disk_free_bytes', 'Free bytes on the file system holding the database.', d.freeMb * 1024 * 1024)
    g('qed_disk_free_ratio', 'Free fraction of that file system.', d.freePercent / 100)
  }
  try { g('qed_database_bytes', 'Size of the database file.', statSync(c.dbPath).size) } catch { /* not there */ }
  g('qed_process_uptime_seconds', 'Seconds since this process began collecting metrics.', (now - reg.startedAt) / 1000)
  return out
}

const esc = (s: string): string => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')
const lab = (l?: Record<string, string>): string => (l && Object.keys(l).length ? `{${Object.entries(l).map(([k, v]) => `${k}="${esc(v)}"`).join(',')}}` : '')
const num = (v: number): string => (Number.isFinite(v) ? String(v) : Number.isNaN(v) ? 'NaN' : v > 0 ? '+Inf' : '-Inf')

function histogramLines(name: string, help: string, items: [Record<string, string>, Histogram][]): string[] {
  const lines = [`# HELP ${name} ${help}`, `# TYPE ${name} histogram`]
  for (const [l, h] of items) {
    let cum = 0
    BUCKETS.forEach((b, i) => { cum += h.counts[i]!; lines.push(`${name}_bucket${lab({ ...l, le: String(b) })} ${cum}`) })
    cum += h.counts[BUCKETS.length]!
    lines.push(`${name}_bucket${lab({ ...l, le: '+Inf' })} ${cum}`, `${name}_sum${lab(l)} ${num(h.sum)}`, `${name}_count${lab(l)} ${h.n}`)
  }
  return lines
}

/** The whole exposition, as text. */
export function renderMetrics(c: MetricsContext): string {
  const lines: string[] = []
  lines.push('# HELP qed_http_requests_total Requests answered, by route class and status class.', '# TYPE qed_http_requests_total counter')
  for (const cls of ROUTE_CLASSES) for (const sc of ['2xx', '3xx', '4xx', '5xx', '1xx']) { const v = reg.requests.get(`${cls}|${sc}`); if (v !== undefined) lines.push(`qed_http_requests_total${lab({ class: cls, status: sc })} ${v}`) }
  lines.push(...histogramLines('qed_http_request_duration_seconds', 'Request time by route class (streams excluded).', ROUTE_CLASSES.filter((k) => reg.latency.has(k)).map((k) => [{ class: k }, reg.latency.get(k)!] as [Record<string, string>, Histogram])))
  lines.push('# HELP qed_http_requests_in_flight Requests being answered now, by route class (open event streams count under stream).', '# TYPE qed_http_requests_in_flight gauge')
  for (const cls of ROUTE_CLASSES) lines.push(`qed_http_requests_in_flight${lab({ class: cls })} ${reg.inflight.get(cls) ?? 0}`)
  lines.push(...histogramLines('qed_writer_wait_seconds', 'Time a write transaction waited for the write lock.', [[{}, reg.writerWait]]))
  lines.push(...histogramLines('qed_writer_tx_seconds', 'Time a write transaction held the write lock.', [[{}, reg.writerTx]]))
  const samples = [...dbSamples(c)]
  for (const col of reg.collectors) { try { samples.push(...col()) } catch { /* a lane's collector must not break the scrape */ } }
  const seen = new Set<string>()
  for (const s of samples) {
    if (!seen.has(s.name)) { seen.add(s.name); lines.push(`# HELP ${s.name} ${s.help}`, `# TYPE ${s.name} ${s.type}`) }
    lines.push(`${s.name}${lab(s.labels)} ${num(s.value)}`)
  }
  return `${lines.join('\n')}\n`
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const digest = (s: string): Buffer => createHash('sha256').update(s).digest()

/** The operator's credential, from QED_METRICS_TOKEN; unset, or shorter than 32 characters, means no token works (and a short one stops the start: assertMetricsToken). */
export function metricsToken(env: Record<string, string | undefined> = process.env): string | null {
  const t = env.QED_METRICS_TOKEN
  return typeof t === 'string' && t.length >= 32 ? t : null
}
/** A QED_METRICS_TOKEN that is set but shorter than 32 characters is refused at start, never silently ignored. */
export function assertMetricsToken(env: Record<string, string | undefined> = process.env): void {
  const t = env.QED_METRICS_TOKEN
  if (t !== undefined && t !== '' && t.length < 32) throw new Error('Configuration: QED_METRICS_TOKEN must be at least 32 characters (it is the operator\'s credential for /api/metrics); unset it to have no token.')
}

export interface Access { forwarding: readonly string[]; publicOrigin: boolean }
export function metricsAllowed(req: Pick<IncomingMessage, 'headers' | 'socket'>, env: Record<string, string | undefined>, a: Access): boolean {
  const token = metricsToken(env)
  const auth = req.headers.authorization
  if (token && typeof auth === 'string' && auth.startsWith('Bearer ') && timingSafeEqual(digest(auth.slice(7)), digest(token))) return true
  if (a.publicOrigin) return false // under a public origin the token alone opens it, never the address
  const proxied = a.forwarding.some((h) => req.headers[h] !== undefined)
  return !proxied && LOOPBACK.has(req.socket.remoteAddress ?? '')
}

/** Answer GET /api/metrics: the text, or the standard 404 for anyone not allowed. */
export function serveMetrics(req: IncomingMessage, res: ServerResponse, c: MetricsContext & Access & { headers?: Record<string, string> }, env: Record<string, string | undefined> = process.env): void {
  if (!metricsAllowed(req, env, c)) {
    const body = JSON.stringify({ error: { code: 'not_found', message: 'There is nothing at that address.' } })
    res.writeHead(404, { ...c.headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) })
    res.end(body)
    return
  }
  const body = renderMetrics(c)
  res.writeHead(200, { ...c.headers, 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) })
  res.end(body)
}

export { newestBackupMs, writeBackupStatus } from './backup-status.ts'
