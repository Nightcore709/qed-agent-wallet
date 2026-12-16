/**
 * What the engine did during a load run (R17, ENGINE lane), read from its own tables once the stack has stopped: how many
 * households each sweep visited, how many reconciliation results are kept, how many salaries were posted, and the engine's
 * last heartbeat (its host name left out).
 *   node scripts/engine-load/engine-work.ts <dir>/qed.db
 */
import { openDb } from '../../server/core.ts'

const db = openDb(process.argv[2]!)
const hb = db.get<{ beat_at: number; detail_json: string }>(`SELECT beat_at, detail_json FROM heartbeats WHERE service = 'engine'`)
const { host: _host, ...beat } = JSON.parse(hb?.detail_json ?? '{}') as Record<string, unknown>
console.log(JSON.stringify({
  // each query written out (the database ratchet reads a query passed through a variable as a possible write)
  households: db.get<{ n: number }>('SELECT COUNT(*) n FROM users')!.n,
  bankVisited: db.get<{ n: number }>('SELECT COUNT(*) n FROM engine_households WHERE NOT (bank_seen IS NULL)')!.n,
  reconciled: db.get<{ n: number }>('SELECT COUNT(*) n FROM engine_households WHERE NOT (recon_seen IS NULL)')!.n,
  reconciliationsKept: db.get<{ n: number }>('SELECT COUNT(*) n FROM recon_runs')!.n,
  salariesPosted: db.get<{ n: number }>(`SELECT COUNT(*) n FROM entries WHERE kind = 'income-salary'`)!.n,
  heartbeat: hb ? { beatAt: hb.beat_at, ...beat } : null,
}))
db.close()
