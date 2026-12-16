/**
 * The database meter of paid provider calls (R17 BANKING, S2): one row per key and day, incremented BEFORE the call by one guarded statement, so two workers cannot both take the last
 * one and a restart cannot reset it. The table is in server/schema.sql (a small table of its own, written by nothing else).
 */
import type { Db } from './core.ts'

/**
 * The meter of PAID provider calls (an account-aggregator data session is charged per fetch): `take` counts one BEFORE the call is made (whether or not the call then succeeds) and says whether it is
 * within the limit for that day. With none set (adapters/banking-support.ts), nothing is taken and no paid call is made.
 */
export interface FetchMeter { take(key: string, day: string, limit: number): boolean }

export function dbFetchMeter(db: Db): FetchMeter {
  return {
    take(key, day, limit) {
      return db.tx(() => {
        db.run('INSERT INTO provider_fetches (key, day, n) VALUES (?, ?, 0) ON CONFLICT (key, day) DO NOTHING', key, day)
        return db.run('UPDATE provider_fetches SET n = n + 1 WHERE key = ? AND day = ? AND n < ?', key, day, limit).changes === 1
      })
    },
  }
}
