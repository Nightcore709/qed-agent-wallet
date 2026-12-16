/**
 * Lists, and with --apply removes, every stored value of a provider a PUBLIC installation may not use (R15, RISK-046). Run it on a COPY first.
 *
 *   QED_DB=/path/qed.db QED_PUBLIC_ORIGIN=https://... node scripts/purge-denied-provider-data.ts                      lists; changes nothing (the default)
 *   QED_DB=/path/qed.db QED_PUBLIC_ORIGIN=https://... node scripts/purge-denied-provider-data.ts --apply <manifest>   removes, and writes an audit row (the manifest is REQUIRED)
 *
 * The test is the boundary's own (server/deployment.ts): a stored provider or source string is kept only if it maps to a canonical provider id that
 * is allowed for every use, so an unknown string, or a name like "amfi-navall" (AMFI's), is removed with the rest. It removes what holds such
 * values by itself: quotes, daily_values, and quote_history (v11 names the provider of each sample; a sample made before has NULL, an unknown origin,
 * and is removed too). It NEVER touches a person's own records: ledger entries, receipts, evidence
 * cases, orders, fills, dispute packs, Ask's stored turns, and the order-book `snapshots` that priced their fills, which the owner decides about
 * (Q-111; docs/PROVIDERS.md lists them). It refuses a database path that does not exist (a typo must not read as an all-clear). With --apply, the backup
 * manifest path is REQUIRED and must exist; the audit row records it. It refuses to run while an engine or an API holds the database (each records its
 * process id in `meta` at start; a process that still exists counts, EPERM included).
 * Set the same QED_PROVIDER_PERMISSION_<ID> variables the installation runs with. Not run by the build or the application.
 */
import { existsSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { audit, openDb } from '../server/core.ts'
import { allowedSql, boundaryContextFrom, deniedDataReport, liveHolders } from '../server/deployment.ts'
import { checkSealed, readManifest } from '../server/sealed.ts'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const manifest = apply ? args.find((a, i) => i > args.indexOf('--apply') && !a.startsWith('--')) ?? null : null
const path = process.env.QED_DB
const stop = (msg: string, code = 2): never => { console.error(msg); process.exit(code) }
if (!path) stop('Set QED_DB to the database file (a copy first).')
if (!existsSync(path!)) stop(`No database at ${path}: nothing was opened or created. Check the path.`)
if (apply && manifest === null) stop('--apply needs the backup manifest path: node scripts/purge-denied-provider-data.ts --apply <manifest>. Take and verify a backup first. Nothing was changed.')
const bc = boundaryContextFrom(process.env)
if (!bc.public) { console.error(`This is the owner's own local review (${bc.why}), where nothing is denied. Nothing to do.`); process.exit(0) }

// 1. BEFORE the database is opened for writing (opening migrates it): read it read-only, and refuse while an engine or an API holds it. Each records its process id in
//    `meta` at start; a process that still exists holds it (EPERM counts: another user's process).
const ro = new DatabaseSync(path!, { readOnly: true })
let schemaVersion: string | null = null
try {
  schemaVersion = (ro.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined)?.value ?? null
  const holders = liveHolders({ get: <T,>(sql: string, ...p: unknown[]) => ro.prepare(sql).get(...(p as never[])) as T | undefined })
  if (holders.length) stop(`The ${holders.map((h) => `${h.who} (process ${h.pid})`).join(' and ')} still hold${holders.length === 1 ? 's' : ''} this database. Stop them first; the purge never runs beside a running installation. Nothing was changed.`)
} finally { ro.close() }

// 2. --apply takes the manifest of a backup of THIS database, as server/sealed.ts writes it. Checked: it is a regular file that parses as the sealed-backup manifest format
//    (format, id, purpose, algorithm, sizes and digests); it names its backup file (`<id>.qedbak`, in the manifest's own folder), which exists and whose size and SHA-256 match the manifest;
//    its `source` is this database's file name; and its `schemaVersion` is the schema this database records. Nothing is decrypted.
if (apply && manifest !== null) {
  try {
    if (!statSync(manifest).isFile()) throw new Error('it is not a file')
    const { m, backupPath } = readManifest(manifest)
    checkSealed(m, backupPath)
    if (m.source !== basename(path!)) throw new Error(`it is the manifest of a backup of "${m.source}", not of ${basename(path!)}`)
    if (m.schemaVersion !== schemaVersion) throw new Error(`it records schema ${m.schemaVersion}, and this database records ${schemaVersion}`)
  } catch (e) { stop(`The backup manifest ${manifest} is not a manifest of a verified backup of this database: ${e instanceof Error ? e.message : String(e)}. Nothing was changed.`) }
}
const db = openDb(path!)
const report = deniedDataReport(db, process.env)
const sum = (t: string): number => report.rows.filter((r) => r.table === t).reduce((n, r) => n + r.rows, 0)
console.log(JSON.stringify({ mode: apply ? 'apply' : 'list only', quotes: sum('quotes'), dailyValues: sum('daily_values'), quoteHistory: sum('quote_history'), byTableAndProvider: report.rows, notTouched: ['ledger', 'receipts', 'evidence cases', 'orders and fills', 'dispute packs', 'Ask turns', 'order-book snapshots'] }, null, 2))
if (apply) {
  db.tx(() => {
    db.run(`DELETE FROM quotes WHERE NOT (${allowedSql('provider', process.env)})`)
    db.run(`DELETE FROM daily_values WHERE NOT (${allowedSql('source', process.env)})`)
    db.run(`DELETE FROM quote_history WHERE provider IS NULL OR NOT (${allowedSql('provider', process.env)})`)
    audit(db, Date.now(), null, 'operator', 'provider-data.purged', null, { removed: report.rows, backupManifest: manifest, mode: bc.why })
  })
  console.log(`Removed. Audit row written (backup manifest ${manifest}). The ledger, receipts, orders and fills were not touched.`)
}
db.close()
