/**
 * The heartbeat watcher of server/engine-live.r17-engine.test.ts (R17 round I, I-ENGINE), on a worker thread of its own so that a
 * held event loop in the test's thread cannot hide a stale heartbeat. It opens the database through the app's own wrapper, reads
 * the engine's heartbeat row every `every` ms, and when told to stop answers with the greatest age it saw (a stopped engine's last
 * beat is not counted).
 * workerData: { path, every }.
 */
import { parentPort, workerData } from 'node:worker_threads'
import { openDb } from './core.ts'

const { path, every } = workerData as { path: string; every: number }
const db = openDb(path)
let oldest = 0
const timer = setInterval(() => {
  try {
    const r = db.get<{ beat_at: number; detail_json: string }>(`SELECT beat_at, detail_json FROM heartbeats WHERE service = 'engine'`)
    if (r && !(JSON.parse(r.detail_json) as { stopped?: boolean }).stopped) oldest = Math.max(oldest, Date.now() - Number(r.beat_at))
  } catch { /* the engine has not written its first beat yet */ }
}, every)
parentPort!.on('message', () => { clearInterval(timer); db.close(); parentPort!.postMessage(oldest) })
