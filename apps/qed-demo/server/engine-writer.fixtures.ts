/**
 * The second writer of server/engine-writer.test.ts (R17, ENGINE lane; scripts/engine-cost.ts runs the same in a process), on a worker thread of its
 * own: it opens the database through the app's own wrapper, as the API does (so the same busy timeout and the same
 * one-writer transaction), makes the write the API makes on every request (a rate counter) every `every` ms, and when told to
 * stop answers with how long each write waited.
 * workerData: { path, every }.
 */
import { parentPort, workerData } from 'node:worker_threads'
import { openDb } from './core.ts'

const { path, every } = workerData as { path: string; every: number }
const db = openDb(path)
const waits: number[] = []
let failed = 0
// the write the API makes on every request: a rate counter (a table of the schema's: only migrations make tables)
const timer = setInterval(() => {
  const t0 = performance.now()
  try { db.tx(() => db.run(`INSERT INTO rate_limits (key, window_start, count) VALUES ('engine-writer-probe', ?, 1) ON CONFLICT(key) DO UPDATE SET count = count + 1`, Date.now())); waits.push(performance.now() - t0) } catch { failed++ }
}, every)
parentPort!.on('message', () => { clearInterval(timer); db.close(); parentPort!.postMessage({ waits, failed }) })
