/**
 * Price ticks in the live table, thinned (R17 hygiene). quote_history was 185 MB of a 196 MB database on the public site, and
 * every hourly backup copies it whole. The rule, run by the engine's hourly prune:
 *
 *   newer than 24 hours   every sample is kept;
 *   24 hours to 14 days   the LAST sample of each 5-minute window is kept, per instrument, price type and provider;
 *   older than 14 days    none (the delete the engine has always done).
 *
 * Who reads quote_history, and what thinning does to each (tested in server/quote-thinning.test.ts):
 *   - the price chart (views.ts history) reads up to 14 days. Up to 24 hours it is exactly as before; beyond that it has fewer
 *     points, each the last of its window. A chart that asks at an instant INSIDE a window can differ from the original: the original's value at that instant is a sample that may have been dropped, and the kept one is at most one window (5 minutes) away, later;
 *   - the day-start price (valuation.ts earlierPrice): the last sample received before the household's day began. A day begins on
 *     a window edge (windows are multiples of 5 minutes from the epoch, and every time zone's offset is a whole number of 5-minute
 *     steps), so no window crosses it, and the last sample of the window just before it is kept. The thinned price and time are
 *     therefore EXACTLY those read from unthinned data, for any series, in any zone (tested: Asia/Kolkata, Asia/Kathmandu, UTC,
 *     America/New_York, random series). Only samples within the last 24 hours are untouched either way;
 *   - the records export's sample count (views.ts systemView), which falls by design;
 *   - scripts/purge-denied-provider-data.ts, deployment.ts deniedDataReport and us-prices.ts, which act on whatever rows exist.
 * Windows are per provider as well as per instrument and type, so a window never removes the only sample of a provider a reader
 * may use while keeping another's (valuation.ts passes over denied providers when it looks for the earlier price).
 *
 * Work is bounded: one transaction covers one chunk of time (an hour by default), all of its series, and moves the watermark
 * `quote_history.thinned_to` (a row of `meta`) with it. A run stops after a time budget and the next hour's run resumes at the
 * watermark. Nothing older than the watermark is read again. No schema change.
 */
import type { Db } from './core.ts'

export const THIN_WINDOW_MS = 5 * 60_000
export const FULL_DETAIL_MS = 24 * 3_600_000
export const KEEP_MS = 14 * 24 * 3_600_000
const MARK = 'quote_history.thinned_to'
const DEFAULT_CHUNK_MS = 3_600_000
const DEFAULT_BUDGET_MS = 1_500

const align = (t: number): number => Math.floor(t / THIN_WINDOW_MS) * THIN_WINDOW_MS

export interface ThinResult { deleted: number; /** the watermark after this run */ upTo: number; /** nothing is left to thin up to the cut-off */ done: boolean }

/** One price series: an instrument and a price type (quote_history_i's first two columns). */
export interface Series { instrument_id: string; price_type: string }

/**
 * Every series that has ticks, read through quote_history_i a step at a time (R17 ENGINE lane, at the lead's request): each step
 * is a seek to the next instrument or the next price type, so the list costs a few index lookups per series, never a scan of the
 * table (the SELECT DISTINCT it replaces read every tick).
 */
export function quoteSeries(db: Db): Series[] {
  const out: Series[] = []
  let inst = db.get<{ i: string }>('SELECT instrument_id i FROM quote_history WHERE instrument_id >= ? ORDER BY instrument_id LIMIT 1', '')?.i
  while (inst !== undefined) {
    let type = db.get<{ t: string }>('SELECT price_type t FROM quote_history WHERE instrument_id = ? AND price_type >= ? ORDER BY price_type LIMIT 1', inst, '')?.t
    while (type !== undefined) {
      out.push({ instrument_id: inst, price_type: type })
      type = db.get<{ t: string }>('SELECT price_type t FROM quote_history WHERE instrument_id = ? AND price_type > ? ORDER BY price_type LIMIT 1', inst, type)?.t
    }
    inst = db.get<{ i: string }>('SELECT instrument_id i FROM quote_history WHERE instrument_id > ? ORDER BY instrument_id LIMIT 1', inst)?.i
  }
  return out
}

/** Ticks deleted by one expiry statement at most. */
export const EXPIRE_CHUNK = 2000
/**
 * Up to `limit` ticks of one series received before `cutoff`, deleted in one statement of its own through quote_history_i
 * (R17 ENGINE lane): the write lock is held for a bounded index range, never for a scan of the table. The number deleted.
 */
export function expireSeries(db: Db, s: Series, cutoff: number, limit: number = EXPIRE_CHUNK): number {
  return db.tx(() => db.run('DELETE FROM quote_history WHERE id IN (SELECT id FROM quote_history WHERE instrument_id = ? AND price_type = ? AND recv_ts < ? ORDER BY recv_ts LIMIT ?)', s.instrument_id, s.price_type, cutoff, limit).changes)
}

/** Thins samples between the watermark and the cut-off (24 hours ago, on a window edge). One transaction per chunk of time. */
export function thinQuoteHistory(db: Db, now: number, o: { maxChunkMs?: number; budgetMs?: number; series?: Series[] } = {}): ThinResult {
  const chunk = Math.max(THIN_WINDOW_MS, align(o.maxChunkMs ?? DEFAULT_CHUNK_MS))
  const budget = o.budgetMs ?? DEFAULT_BUDGET_MS
  const cut = align(now - FULL_DETAIL_MS)
  const floor = align(now - KEEP_MS)
  const stored = Number(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', MARK)?.value)
  let from = Math.max(Number.isFinite(stored) ? align(stored) : 0, floor)
  if (from >= cut) return { deleted: 0, upTo: from, done: true }
  const series = o.series ?? quoteSeries(db)
  const t0 = performance.now()
  let deleted = 0
  while (from < cut) {
    const to = Math.min(from + chunk, cut)
    const lo = from
    db.tx(() => {
      for (const s of series) {
        // Every sample of the chunk but the last (by time, then id) of its window and provider. The chunk is whole windows (lo, to and
        // the window are aligned), so a window never reaches outside it. R17 PG5: this replaced an EXISTS over a later sample in the
        // same window, which kept the same rows; on PostgreSQL its plan rested on the table's statistics, and with none (a bulk load,
        // the move) it read the series once per sample, 2.9 s a chunk and series (measured), past PgDb's 10 s transaction limit.
        // Numbered over the chunk's own rows, read through quote_history_i, it is the same work with statistics or without.
        deleted += db.run(
          `DELETE FROM quote_history WHERE id IN (
             SELECT id FROM (
               SELECT id, ROW_NUMBER() OVER (PARTITION BY provider, recv_ts / ${THIN_WINDOW_MS} ORDER BY recv_ts DESC, id DESC) AS later
               FROM quote_history WHERE instrument_id = ? AND price_type = ? AND recv_ts >= ? AND recv_ts < ?
             ) w WHERE later > 1)`,
          s.instrument_id, s.price_type, lo, to).changes
      }
      db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', MARK, String(to))
    })
    from = to
    if (from < cut && performance.now() - t0 >= budget) break // the next hour's run resumes at the watermark
  }
  return { deleted, upTo: from, done: from >= cut }
}

/**
 * The hourly work on quote_history: the 14-day delete, then thinning (within its time budget). R17 ENGINE lane: the delete is made
 * one series and EXPIRE_CHUNK ticks at a time through the index (one statement deleting every old tick scanned the whole table
 * under the write lock, since no index starts with recv_ts); what is left is the same. The engine itself runs these pieces with
 * its pauses between them (server/engine.ts prune).
 */
export function pruneQuoteHistory(db: Db, now: number, o: { maxChunkMs?: number; budgetMs?: number } = {}): { expired: number; thin: ThinResult } {
  const series = quoteSeries(db)
  let expired = 0
  for (const s of series) for (;;) { const n = expireSeries(db, s, now - KEEP_MS); expired += n; if (n < EXPIRE_CHUNK) break }
  return { expired, thin: thinQuoteHistory(db, now, { ...o, series }) }
}
