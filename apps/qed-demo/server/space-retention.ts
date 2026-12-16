/**
 * Retention for the wallet-service archives (`<backup folder>/wallet-service/ar-*`) and the migration copies
 * (`<database folder>/migration-copies/mc-*`), separate from the rule for backups (server/backup-retention.ts) and stated as such
 * (R17 hygiene, docs/DEPLOY.md section 27.5). Both kinds hold what cannot be made again, so the rule only ever removes what exists
 * in another kept place:
 *
 *   base rule       keep the newest THREE of the kind and every one younger than 14 DAYS; older ones are candidates;
 *   wallet archives a candidate goes only if a NEWER archive that stays holds byte-identical sealed key entries (master key,
 *                   co-signer key, keyring: the digests recorded in each manifest, compared entry by entry, and the covering archive's sealed files
 *                   verified first by the archive's own verification: if that fails or cannot run, the older one stays). An archive whose keys exist in no other
 *                   kept archive, or whose manifest cannot be read, or which has no key entries, is kept for ever, on the schedule and on the no-room path;
 *   migration copies the newest copy made from each schema version is kept for ever (a copy is the only way back across that step,
 *                   and none is sent off-host); an unreadable manifest is kept for ever;
 *   clock           if the newest stamp of a kind is later than the clock, nothing of that kind is pruned (server/clock-guard.ts).
 * Callers run it only when retention is on. Nothing else in either folder is touched.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { clockRefusal } from './clock-guard.ts'
import type { PruneResult } from './offsite.ts'

export const OLD_COPIES_KEPT = 3
export const OLD_COPIES_MIN_AGE_MS = 14 * 86_400_000

const AT = /^(?:mc|ar)-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{6}/
const timeOf = (id: string): number | null => { const m = AT.exec(id); return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) : null }
const MC_FILE = /^(mc-\d{8}T\d{6}Z-[0-9a-f]{6})\.(qedbak|manifest\.json)$/
const AR_DIR = /^ar-\d{8}T\d{6}Z-[0-9a-f]{6}$/
/** The sealed key entries of the wallet service (scripts/deploy/supervise.ts WALLET_FILES). */
const KEY_ENTRIES = new Set(['master.key', 'master.key.sealed', 'cosigner.key', 'cosigner.key.sealed', 'keyring.json'])

/** The ids to remove by the base rule: older than 14 days and not among the newest three. */
export function selectOldCopies(items: { id: string; atMs: number }[], now: number, keepNewest = OLD_COPIES_KEPT, minAgeMs = OLD_COPIES_MIN_AGE_MS): string[] {
  const newest = new Set([...items].sort((a, b) => b.atMs - a.atMs || b.id.localeCompare(a.id)).slice(0, keepNewest).map((i) => i.id))
  return items.filter((i) => !newest.has(i.id) && now - i.atMs > minAgeMs).map((i) => i.id)
}

const readJson = (p: string): Record<string, unknown> | null => { try { const v = JSON.parse(readFileSync(p, 'utf8')) as unknown; return typeof v === 'object' && v !== null ? v as Record<string, unknown> : null } catch { return null } }

/** The digests of an archive's key entries, by entry name; null when its manifest cannot be read (then it is never removed). */
export function archiveKeyDigests(dir: string, id: string): Map<string, string> | null {
  const m = readJson(join(dir, id, 'archive.json'))
  if (!m || !Array.isArray(m.entries)) return null
  const out = new Map<string, string>()
  for (const e of m.entries as { path?: unknown; sha256?: unknown }[]) {
    if (typeof e?.path !== 'string' || !KEY_ENTRIES.has(basename(e.path))) continue
    if (typeof e.sha256 !== 'string') return null
    out.set(basename(e.path), e.sha256)
  }
  return out
}

export function pruneMigrationCopies(dir: string, now: number, remove: (path: string) => void): PruneResult {
  const names = existsSync(dir) ? readdirSync(dir) : []
  const ids = [...new Set(names.map((n) => MC_FILE.exec(n)?.[1]).filter((x): x is string => !!x))]
  const items = ids.flatMap((id) => { const t = timeOf(id); return t === null ? [] : [{ id, atMs: t }] })
  const refused = clockRefusal(items.map((i) => i.atMs), now, 'migration copy')
  if (refused) return { kept: items.length, deleted: [], failed: [], refused }
  // the newest copy of each schema version stays for ever; a copy whose manifest cannot be read stays for ever
  const protectedIds = new Set<string>()
  const newestOf = new Map<string, { id: string; atMs: number }>()
  for (const i of items) {
    const from = ((readJson(join(dir, `${i.id}.manifest.json`))?.migration) as { from?: unknown } | undefined)?.from
    if (typeof from !== 'string') { protectedIds.add(i.id); continue }
    const cur = newestOf.get(from)
    if (!cur || i.atMs > cur.atMs || (i.atMs === cur.atMs && i.id > cur.id)) newestOf.set(from, i)
  }
  for (const i of newestOf.values()) protectedIds.add(i.id)
  const drop = selectOldCopies(items, now).filter((id) => !protectedIds.has(id))
  const r: PruneResult = { kept: items.length - drop.length, deleted: [], failed: [] }
  for (const id of drop) for (const ext of ['manifest.json', 'qedbak']) { // the manifest first: a half-deleted copy never looks complete
    const p = join(dir, `${id}.${ext}`)
    if (!existsSync(p)) continue
    try { remove(p); r.deleted.push(p) } catch (e) { r.failed.push({ what: p, why: e instanceof Error ? e.message : String(e) }) }
  }
  return r
}

/**
 * `verify(id)` runs the archive's own verification (verifyArchive: the manifest's record and every sealed entry against its digest)
 * on an archive that is about to stand in for an older one. Without it, or when it fails or throws, the older archive is kept.
 */
export function pruneWalletArchives(dir: string, now: number, removeDir: (path: string) => void, verify?: (id: string) => boolean): PruneResult {
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => AR_DIR.test(n)) : []
  const items = names.flatMap((id) => { const t = timeOf(id); return t === null ? [] : [{ id, atMs: t }] })
  const refused = clockRefusal(items.map((i) => i.atMs), now, 'wallet-service archive')
  if (refused) return { kept: items.length, deleted: [], failed: [], refused }
  const candidates = new Set(selectOldCopies(items, now))
  const kept = items.filter((i) => !candidates.has(i.id))
  const drop: string[] = []
  const seen = new Map<string, boolean>()
  const verified = (id: string): boolean => { if (!verify) return false; if (!seen.has(id)) { let ok = false; try { ok = verify(id) === true } catch { ok = false } seen.set(id, ok) } return seen.get(id)! }
  // newest candidate first: a candidate goes only if a NEWER archive that stays (decided already) holds identical key entries
  for (const c of items.filter((i) => candidates.has(i.id)).sort((a, b) => b.atMs - a.atMs || b.id.localeCompare(a.id))) {
    const mine = archiveKeyDigests(dir, c.id)
    // an archive with no key entries is kept (nothing shows what it covers); one with keys goes only behind a newer kept archive
    // whose manifest digests are identical AND whose sealed files verify
    const covered = mine !== null && mine.size > 0 && kept.some((k) => {
      if (k.atMs <= c.atMs) return false
      const theirs = archiveKeyDigests(dir, k.id)
      if (theirs === null || ![...mine].every(([name, sha]) => theirs.get(name) === sha)) return false
      return verified(k.id)
    })
    if (covered) drop.push(c.id); else kept.push(c)
  }
  const r: PruneResult = { kept: items.length - drop.length, deleted: [], failed: [] }
  for (const id of drop) { const p = join(dir, id); try { removeDir(p); r.deleted.push(p) } catch (e) { r.failed.push({ what: p, why: e instanceof Error ? e.message : String(e) }) } }
  return r
}
