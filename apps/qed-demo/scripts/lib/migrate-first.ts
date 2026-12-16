/**
 * R17 G-START (O-26): every path that starts QED's engine and API runs `node server/main.ts migrate` to completion first, as the
 * supervisor does (scripts/deploy/supervise.ts). It opens the database (migrating it after its sealed copy if it is at an older
 * schema, or creating it), records the movement register's cut-over once, and closes it. Without it a store with books from before
 * the register has no cut-over: every change to money is refused and the engine runs no pass. Idempotent: on a store that has its
 * mark it changes nothing. A failure throws, so the caller starts nothing.
 */
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

/** Runs migrate with the settings the engine and the API will have (`env`, its QED_DB among them); returns what it printed. */
export function migrateFirst(app: string, env: NodeJS.ProcessEnv): string {
  const r = spawnSync(process.execPath, [join(app, 'server', 'main.ts'), 'migrate'], { cwd: app, env, encoding: 'utf8', timeout: 180_000 })
  if (r.status !== 0) throw new Error(`node server/main.ts migrate failed (exit ${r.status ?? r.signal ?? 'unknown'}), so the engine and the API were not started:\n${`${r.stderr ?? ''}${r.stdout ?? ''}`.trim().slice(-2000)}`)
  return r.stdout
}
