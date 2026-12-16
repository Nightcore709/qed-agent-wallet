/**
 * The outbox worker's entry point (R17, ADR-3 amendment A1): `node server/outbox-worker-main.ts`. Its OWN process, started by the supervisor beside the API and the
 * engine (scripts/deploy/supervise.ts), with its own lock on `<database>.outbox-lock`. It is not stopped when the engine is fenced, and a fenced engine does not
 * stop it. It reads the money mode like every process, and a store of another mode refuses it.
 *
 *   QED_SIM_ORIGIN         where the simulator host is (paper and sandbox without a test key): `http://127.0.0.1:<port>`
 *   QED_ADAPTER_<ID>_SECRET (or _FILE)   the provider's credential: read by THIS process's user only, proved by its documented format before use
 *   QED_WORKER_EVERY_MS    the pass interval (default 2000)
 */
import { loadConfig, openDb, systemClock } from './core.ts'
import { log } from './log.ts'
import { bindStoreMode } from './mode.ts'
import { closeSync, openSync } from 'node:fs'
import { OutboxWorker, WorkerLocked } from './outbox-worker.ts'
import { ADAPTERS } from './adapters/registry.generated.ts'

process.title = 'outbox-worker' // the image gate's role probe finds this process by this exact name
const cfg = loadConfig()
const every = Number(process.env.QED_WORKER_EVERY_MS ?? 2000)
if (!Number.isInteger(every) || every < 100 || every > 600_000) { console.error('Configuration: QED_WORKER_EVERY_MS is whole milliseconds from 100 to 600000.'); process.exit(2) }
// the marker the image's ownership, backup and isolation steps look for; the exclusion itself is the lease in the database (holdWorkerLease)
if (cfg.dbPath !== ':memory:') { try { closeSync(openSync(`${cfg.dbPath}.outbox-lock`, 'a', 0o600)) } catch { /* not ours to make: the lease still excludes */ } }
const db = openDb(cfg.dbPath)
bindStoreMode(db, cfg.moneyMode)
let worker: OutboxWorker
try { worker = new OutboxWorker({ db, mode: cfg.moneyMode, adapters: ADAPTERS, env: process.env, simulatorOrigin: process.env.QED_SIM_ORIGIN, clock: () => systemClock.now() }) } catch (e) { if (e instanceof WorkerLocked) { console.error(e.message); process.exit(3) } throw e }
try { worker.holdLease() } catch (e) { if (e instanceof WorkerLocked) { console.error(e.message); process.exit(3) } throw e }
log('worker', 'info', 'outbox worker started', { mode: cfg.moneyMode, instance: worker.instance, every, unavailable: [...worker.broken.keys()] })
let stopping = false
// one pass at a time: runOnce returns at once while another is running (a slow provider never sees a key twice)
const timer = setInterval(() => {
  if (stopping) return
  void worker.runOnce().then((r) => { if (r.claimed || r.settled || r.operator || r.inDoubt || r.errors) log('worker', 'info', 'pass', { ...r }) }).catch((e) => log('worker', 'error', 'pass failed', { error: e instanceof Error ? e : String(e) }))
}, every)
// SIGTERM finishes the call in flight (up to QED_WORKER_STOP_MS, default 25 s), then closes: a row left `sending` by a harder stop is made in doubt by the next worker
const stop = (): void => {
  if (stopping) process.exit(1)
  stopping = true; clearInterval(timer)
  const limit = new Promise((r) => setTimeout(r, Number(process.env.QED_WORKER_STOP_MS ?? 25_000)).unref())
  void Promise.race([worker.drain(), limit]).then(() => { try { db.close() } catch { /* closed */ } process.exit(0) })
}
process.on('SIGTERM', stop); process.on('SIGINT', stop); process.on('SIGHUP', stop)
