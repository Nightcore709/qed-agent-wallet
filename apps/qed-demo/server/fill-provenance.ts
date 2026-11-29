/**
 * Whose price a fill carries (R15, B-1). A fill's price comes from a provider's book or NAV, recorded in the snapshot the fill points to
 * (`snapshots.body_json` provider or source). On a public installation a figure computed from a fill priced by a provider the installation may not
 * display is not shown, and nothing is computed from it: the owner's own record of the trade stays as it is (the ledger, the receipt, the export:
 * Q-111), but a screen does not recompute a cost basis, a "bought at" price or a gain from it. On the owner's own local review nothing is hidden.
 */
import type { Db } from './core.ts'
import { boundaryContextFrom, fillKinds } from './deployment.ts'

export const PRICED_BY_DENIED = 'not shown: priced by a source this installation may not display'

/** The provider of the price a ledger entry's fill used, or null when it cannot be told (no fill, no snapshot, no provider): unknown, so denied on a public installation. */
export function fillProviderOfEntry(db: Pick<Db, 'get'>, entryRef: string | null): string | null {
  if (!entryRef?.startsWith('fill:')) return null
  const r = db.get<{ body: string }>('SELECT s.body_json body FROM pv_fills f JOIN snapshots s ON s.id = f.snapshot_id WHERE f.id = ?', entryRef.slice(5))
  if (!r) return null
  try { const b = JSON.parse(r.body) as { provider?: string | null; source?: string | null }; return b.provider ?? b.source ?? null } catch { return null }
}

/**
 * THE decision, for every view that works a figure out afresh on a request (D-232 (a)): the instruments of this household that have a fill priced by a
 * provider this installation may not display, or whose fill names none (unknown: denied). Instrument-level and conservative: a cost basis, a realised
 * gain, a charge or a benchmark comparison that would need such a fill's price is not shown, whether the lot is still open or not. Maps the instrument
 * id to the reason. Local review: empty, nothing is hidden. No view restates the rule; each asks this.
 */
export function instrumentsPricedByDenied(db: Pick<Db, 'all'>, userId: string, env: Record<string, string | undefined> = process.env): Map<string, string> {
  const out = new Map<string, string>()
  for (const k of fillKinds(db, env, userId).values()) if (k.denied) out.set(k.instrument, PRICED_BY_DENIED)
  return out
}
/** The instrument a ledger entry's fill traded (entry ref `fill:<id>`), or null. */
export function entryInstrument(db: Pick<Db, 'get'>, ref: string | null): string | null {
  if (!ref?.startsWith('fill:')) return null
  return db.get<{ i: string }>('SELECT instrument_id i FROM pv_fills WHERE id = ?', ref.slice(5))?.i ?? null
}
/** SQL leaving out the rows of these instruments (an empty list is always true). */
export const notInstrumentsSql = (column: string, hidden: ReadonlyMap<string, string>): string => (hidden.size ? `${column} NOT IN (${[...hidden.keys()].map((i) => `'${i.replace(/'/g, "''")}'`).join(', ')})` : '1 = 1')
/** Whether this holding's figures (cost, bought-at price, gain) are not shown on this installation. */
export const holdingPricedByDenied = (db: Pick<Db, 'all'>, userId: string, instrumentId: string, env: Record<string, string | undefined> = process.env): boolean => instrumentsPricedByDenied(db, userId, env).has(instrumentId)
/** What a view says in place of such a line, and of its totals. */
export const TOTALS_SKIP = 'Totals leave these out; they are not counted as zero.'
export function notShownLines(db: Pick<Db, 'get'>, hidden: ReadonlyMap<string, string>): { instrumentId: string; name: string; why: string }[] {
  return [...hidden].map(([id, why]) => ({ instrumentId: id, name: db.get<{ name: string }>('SELECT name FROM instruments WHERE id = ?', id)?.name ?? id, why: `${why}. ${TOTALS_SKIP}` }))
}
