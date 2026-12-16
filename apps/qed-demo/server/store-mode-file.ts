/**
 * The store's money mode for a database FILE that is not the API's own (R17 stage 2 item 4): the wallet service's registry (rail.db) and the supervisor's look at the main
 * database. The same rule as server/mode.ts bindStoreMode (one row, written once, a fresh store takes the first start's mode, a store with data and no row is paper), over a
 * plain SQLite file. The row is not signed until the stamp work (item 7).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { bindStoreMode, checkStoreMode, DEFAULT_MONEY_MODE, type MoneyMode, type StoreWrite } from './mode.ts'

type Param = string | number | bigint | null
function adapt(db: DatabaseSync): StoreWrite {
  return {
    get: <T>(sql: string, ...p: unknown[]): T | undefined => db.prepare(sql).get(...(p as Param[])) as T | undefined,
    all: <T>(sql: string, ...p: unknown[]): T[] => db.prepare(sql).all(...(p as Param[])) as T[],
    run: (sql: string, ...p: unknown[]) => db.prepare(sql).run(...(p as Param[])) as { changes: number },
    tx: <T>(f: () => T): T => { db.exec('BEGIN IMMEDIATE'); try { const r = f(); db.exec('COMMIT'); return r } catch (e) { db.exec('ROLLBACK'); throw e } },
  } as StoreWrite
}
/** Opens the file (creating its key-value table if it has none), binds the mode once or refuses a mismatch, closes it. */
export function bindModeInFile(path: string, mode: MoneyMode): MoneyMode {
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    // the wallet registry's own freshness: only its key-value table may hold rows; the API schema's reference tables are not exempt here
    return bindStoreMode(adapt(db), mode, ['meta'])
  } finally { db.close() }
}
/** Read-only: refuses when the file records another mode than this process's; a file with no row, or no file, agrees (the process that creates it binds it). */
export function agreeWithStore(path: string, mode: MoneyMode): void {
  if (path !== ':memory:' && !existsSync(path)) return
  const db = new DatabaseSync(path, { readOnly: true } as never) // (cast: the wallet service's type package does not know the option)
  try {
    if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get()) return
    checkStoreMode(adapt(db), mode)
  } finally { db.close() }
}

/**
 * The wallet service's other stores carry the mode too (R17 stage 2 review, M3): the key files, the per-workspace stores and the chain state folder each have a marker beside them,
 * written once with the mode. A store that is PRESENT without a marker is paper's material (made before any binding existed, or with its binding deleted): only a paper start may
 * use it, and it then gets its marker. A deleted binding therefore never lets paper's material be reused under another mode. A marker is not signed until the stamps are (server/stamp.ts).
 */
export function bindArtifactMode(label: string, marker: string, present: boolean, mode: MoneyMode): MoneyMode {
  const refuse = (was: MoneyMode, why: string): Error => new Error(`Configuration: the wallet service's ${label} ${why} (it is a ${was} store and this start is ${mode}, QED_MONEY_MODE=${mode}). Start a new data folder for ${mode}, or start this one as ${was}.`)
  if (existsSync(marker)) {
    let was: MoneyMode
    try { was = (JSON.parse(readFileSync(marker, 'utf8')) as { mode: MoneyMode }).mode } catch { throw new Error(`Configuration: the mode marker of the wallet service's ${label} (${marker}) cannot be read; it is not started.`) }
    if (was !== mode) throw refuse(was, `belong to the ${was} money mode for life`)
    return mode
  }
  if (present && mode !== DEFAULT_MONEY_MODE) throw refuse(DEFAULT_MONEY_MODE, 'already exist with no recorded mode, so they are paper material (a deleted binding does not make them new)')
  mkdirSync(dirname(marker), { recursive: true })
  writeFileSync(marker, `${JSON.stringify({ v: 1, mode })}\n`, { flag: 'wx', mode: 0o600 })
  return mode
}
const hasFiles = (dir: string): boolean => { try { return readdirSync(dir).length > 0 } catch { return false } }
/** Binds EVERY wallet store: the registry, the key files, the per-workspace stores and the chain state. Called before any of them is opened. */
export function bindWalletStores(dbPath: string, railDir: string, mode: MoneyMode): void {
  bindModeInFile(dbPath, mode)
  const names = (() => { try { return readdirSync(railDir) } catch { return [] as string[] } })()
  bindArtifactMode('key files', `${railDir}/keys.mode`, names.some((n) => /^(master|cosigner)\.key/.test(n)), mode)
  bindArtifactMode('per-workspace stores', `${railDir}/workspaces.mode`, hasFiles(`${railDir}/workspaces`), mode)
  bindArtifactMode('chain state', `${railDir}/chain.mode`, names.some((n) => /^anvil[.-]/.test(n)), mode)
}
