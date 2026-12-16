/**
 * R17 hygiene, part 3: price ticks are thinned in the live table (server/quote-thinning.ts), so a backup of the database fits.
 * Every sample is kept for 24 hours; older than that, the LAST sample of each 5-minute window per instrument, price type and
 * provider; older than 14 days, none. These tests also show, reader by reader, that what reads quote_history gets the answer
 * its own rule asks for from the thinned data:
 *   - the price chart (views.ts history): hours of up to 24 are untouched; beyond that, each kept sample is the last of its window;
 *   - the day-start price (valuation.ts earlierPrice, "the last price received before the day began"): moved by less than 5 minutes;
 *   - the counts shown in the records export (views.ts counts.samples) fall, by design;
 *   - the purge script and the denied-provider scan (deployment.ts) work on whatever rows exist, so thinning changes nothing for them.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { dayStartIn, istDate } from '../shared/period.ts'
import { createBackup } from './backup.ts'
import { openDb } from './core.ts'
import { Engine } from './engine.ts'
import { FileKekProvider, Keyring } from './keys.ts'
import { deniedDataReport } from './deployment.ts'
import { THIN_WINDOW_MS, thinQuoteHistory, pruneQuoteHistory } from './quote-thinning.ts'
import { makeKit } from './testkit.ts'
import { history, systemView } from './views.ts'
import { ensureAccount, openLot, post } from './ledger.ts'
import { withHome } from './home-currency.ts'
import { overview } from './valuation.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const onlyFile = sqliteOnly('it measures the SQLite store file and its sealed backup')
const only = sqliteOnly('it reads SQLite\'s own query plan (EXPLAIN QUERY PLAN)')

const H = 3_600_000, D = 24 * H
const BTC = 'coindcx:BTCINR'
const ist = (local: string): number => Date.parse(`${local}+05:30`)
const made: string[] = []
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }) })

type Series = { id: string; type: 'bid' | 'ask' | 'last'; provider: string | null }
const SERIES: Series[] = [
  { id: BTC, type: 'bid', provider: 'coindcx' }, { id: BTC, type: 'ask', provider: 'coindcx' },
  { id: 'coindcx:ETHINR', type: 'bid', provider: 'coindcx' }, { id: 'coindcx:ETHINR', type: 'ask', provider: 'coindcx' },
  { id: 'binance:BTCUSDT', type: 'last', provider: 'binance' }, { id: 'amfi:old', type: 'last', provider: null },
]
type Db = ReturnType<typeof openDb>
/** One sample every `everyMs` from `from` (inclusive) to `to` (exclusive), for each series, in one transaction. The price is the sample's index, so every sample is distinct. */
function fill(db: Db, series: Series[], from: number, to: number, everyMs = 15_000): number {
  let n = 0
  const rows: (string | number | null)[][] = []
  for (const s of series) for (let t = from; t < to; t += everyMs) rows.push([s.id, s.type, String(1000 + n++), t, t, s.provider])
  // 500 rows to a statement, in the same order: a statement per row (80,000 for 14 days) ran past PostgreSQL's 10-second transaction limit (R17 PG5)
  db.tx(() => {
    for (let i = 0; i < rows.length; i += 500) {
      const part = rows.slice(i, i + 500)
      db.run(`INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES ${part.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')}`, ...part.flat())
    }
  })
  return n
}
const count = (db: Db): number => db.get<{ n: number }>('SELECT COUNT(*) n FROM quote_history')!.n
const rows = (db: Db, id: string, type: string, provider: string | null): { id: number; recv_ts: number; price: string }[] =>
  db.all<{ id: number; recv_ts: number; price: string }>('SELECT id, recv_ts, price FROM quote_history WHERE instrument_id = ? AND price_type = ? AND provider IS NOT DISTINCT FROM ? ORDER BY recv_ts, id', id, type, provider)
const align = (t: number): number => Math.floor(t / THIN_WINDOW_MS) * THIN_WINDOW_MS

describe('thinQuoteHistory: the rule', () => {
  const NOW = ist('2026-12-10T12:00:00')
  it('keeps every sample from the last 24 hours, one per 5-minute window and series from 24 hours to 14 days, none beyond 14 days', () => {
    const db = openDb(':memory:')
    fill(db, SERIES, NOW - 15 * D, NOW)
    const before = count(db)
    for (let guard = 0; !pruneQuoteHistory(db, NOW).thin.done; guard++) expect(guard).toBeLessThan(100)
    const cut = align(NOW - D)
    for (const s of SERIES) {
      const all = rows(db, s.id, s.type, s.provider)
      expect(all.length).toBeGreaterThan(0)
      expect(all[0]!.recv_ts).toBeGreaterThanOrEqual(NOW - 14 * D) // nothing older than 14 days
      const recent = all.filter((r) => r.recv_ts >= cut), old = all.filter((r) => r.recv_ts < cut)
      expect(recent.length).toBe((NOW - cut) / 15_000) // every sample of the last 24 hours (to the window edge), none thinned
      const windows = new Set(old.map((r) => Math.floor(r.recv_ts / THIN_WINDOW_MS)))
      expect(windows.size).toBe(old.length) // one per window
      for (const r of old) expect(r.recv_ts % THIN_WINDOW_MS).toBe(THIN_WINDOW_MS - 15_000) // the last of its window: samples every 15 s, so the last is 15 s before the next edge
    }
    expect(count(db)).toBeLessThan(before / 5)
  })

  it('the sample kept is the last of its window, a sample received at the same moment ties by arrival', () => {
    const db = openDb(':memory:')
    const w = align(NOW - 3 * D)
    for (const [dt, p] of [[0, 'a'], [1000, 'b'], [2000, 'c'], [THIN_WINDOW_MS - 1, 'd'], [THIN_WINDOW_MS, 'e']] as const) db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, 'bid', ?, 1, ?, 'coindcx')", BTC, p, w + dt)
    db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, 'bid', 'tie', 1, ?, 'coindcx')", BTC, w + THIN_WINDOW_MS - 1)
    thinQuoteHistory(db, NOW)
    expect(rows(db, BTC, 'bid', 'coindcx').map((r) => r.price)).toEqual(['tie', 'e'])
  })

  it('windows are per instrument, per price type and per provider: another series never removes a sample', () => {
    const db = openDb(':memory:')
    const w = align(NOW - 3 * D)
    const ins = (id: string, type: string, provider: string | null, dt: number, p: string): void => { db.run('INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, ?, ?, 1, ?, ?)', id, type, p, w + dt, provider) }
    ins(BTC, 'bid', 'coindcx', 0, 'x1'); ins(BTC, 'bid', 'coindcx', 5, 'x2')
    ins(BTC, 'ask', 'coindcx', 3, 'y1')
    ins(BTC, 'bid', 'binance', 4, 'z1')
    ins(BTC, 'bid', null, 6, 'n1'); ins(BTC, 'bid', null, 7, 'n2')
    ins('coindcx:ETHINR', 'bid', 'coindcx', 8, 'e1')
    thinQuoteHistory(db, NOW)
    expect(db.all<{ price: string }>('SELECT price FROM quote_history ORDER BY price').map((r) => r.price)).toEqual(['e1', 'n2', 'x2', 'y1', 'z1'])
  })

  it('running it again changes nothing, and a database with nothing old is left alone', () => {
    const db = openDb(':memory:')
    fill(db, SERIES.slice(0, 2), NOW - 6 * D, NOW)
    thinQuoteHistory(db, NOW)
    const n = count(db)
    expect(thinQuoteHistory(db, NOW).deleted).toBe(0)
    const later = thinQuoteHistory(db, NOW + 10 * 60_000) // ten minutes on, two more windows have aged past 24 hours: only those are thinned
    expect(later.deleted).toBe(2 * (20 - 1) * 2)
    expect(thinQuoteHistory(db, NOW + 10 * 60_000).deleted).toBe(0)
    expect(count(db)).toBe(n - later.deleted)
    const fresh = openDb(':memory:')
    fill(fresh, SERIES.slice(0, 1), NOW - 3 * H, NOW)
    expect(thinQuoteHistory(fresh, NOW).deleted).toBe(0)
  })
})

describe('thinQuoteHistory: bounded work', () => {
  const NOW = ist('2026-12-10T12:00:00')
  it('no single transaction deletes more than the stated number of rows; a stopped run resumes where it left off and ends in the same state', () => {
    const one = openDb(':memory:'), many = openDb(':memory:')
    for (const db of [one, many]) fill(db, SERIES, NOW - 10 * D, NOW)
    thinQuoteHistory(one, NOW)
    const sizes: number[] = []
    let guard = 0, last = -1
    for (;;) {
      const r = thinQuoteHistory(many, NOW, { maxChunkMs: H, budgetMs: 0 }) // a zero budget: one chunk per call, so each call is one short transaction
      sizes.push(r.deleted)
      if (r.done) break
      expect(++guard).toBeLessThan(500)
      expect(r.upTo).toBeGreaterThan(last); last = r.upTo
    }
    expect(Math.max(...sizes)).toBeLessThanOrEqual(SERIES.length * 240) // an hour is 240 samples of a series at one a quarter-minute
    expect(sizes.length).toBeGreaterThan(100) // many small transactions, not one
    expect(rows(many, BTC, 'bid', 'coindcx')).toEqual(rows(one, BTC, 'bid', 'coindcx'))
    expect(count(many)).toBe(count(one))
  })

  it('the watermark is kept in meta, so an hourly run reads only what is new', () => {
    const db = openDb(':memory:')
    fill(db, SERIES.slice(0, 1), NOW - 3 * D, NOW)
    thinQuoteHistory(db, NOW)
    const mark = Number(db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'quote_history.thinned_to'")!.value)
    expect(mark).toBe(align(NOW - D))
    // samples slipped in below the mark are not touched again (they were never part of a thinned window): the work is bounded by what is new
    db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, 'bid', 'late', 1, ?, 'coindcx')", BTC, mark - 2 * H + 1)
    const r = thinQuoteHistory(db, NOW + H)
    expect(r.deleted).toBeGreaterThan(0)
    expect(db.get('SELECT 1 FROM quote_history WHERE price = ?', 'late')).toBeTruthy()
  })
})

describe('every reader of quote_history, on thinned data', () => {
  const NOW = ist('2026-12-10T12:00:00')
  const same = (a: unknown, b: unknown): void => { expect(a).toEqual(b) }

  it('the price chart: up to 24 hours it reads exactly what it read; beyond, a kept sample is the last of its 5-minute window and every original sample has one at most 5 minutes after it', () => {
    const k = makeKit({ start: NOW })
    const db = k.db
    fill(db, [{ id: BTC, type: 'bid', provider: 'coindcx' }], NOW - 14 * D, NOW)
    const realNow = Date.now
    Date.now = () => NOW // history() measures hours from the wall clock
    try {
      const day = history(db, BTC, { hours: 24 }), week = history(db, BTC, { hours: 24 * 7 })
      const originalWeek = rows(db, BTC, 'bid', 'coindcx')
      thinQuoteHistory(db, NOW)
      same(history(db, BTC, { hours: 24 }).points, day.points) // untouched
      same(history(db, BTC, { hours: 6 }).observations, (NOW - (NOW - 6 * H)) / 15_000 - 0)
      const thin = history(db, BTC, { hours: 24 * 7 })
      expect(thin.observations).toBeLessThan((week.observations as number) / 4)
      const kept = rows(db, BTC, 'bid', 'coindcx')
      let j = 0 // both lists are in time order: the first kept sample at or after each original one, found in one pass
      for (const s of originalWeek) {
        if (s.recv_ts < NOW - 7 * D) continue
        while (j < kept.length - 1 && kept[j]!.recv_ts < s.recv_ts) j++
        expect(kept[j]!.recv_ts - s.recv_ts).toBeLessThan(THIN_WINDOW_MS) // a chart asking inside a window sees a sample at most one window later
      }
      expect(thin.to).toBe(week.to) // the newest point is the newest sample
    } finally { Date.now = realNow }
  })

  it('the day-start price: the last price received before the day began is read exactly as before (the day starts on a window edge, so no window crosses it)', () => {
    // A market that has been silent since the evening (a closed exchange): the last sample before the day began is old enough to be thinned.
    const WED_START = ist('2026-12-09T00:00:00'), SILENT_FROM = ist('2026-12-08T19:58:00')
    expect(WED_START % THIN_WINDOW_MS).toBe(0) // IST, like every real time zone, is a whole number of 5-minute steps from UTC
    const now = ist('2026-12-09T23:50:00')
    const k = makeKit({ start: ist('2026-12-08T10:00:00') })
    const db = k.db
    ensureAccount(db, k.userId, `pos:${BTC}`, 'asset', k.inst(BTC).base_asset, 'BTC', true)
    // the household holds BTC bought before every sample below
    const buy = (at: number): void => {
      const inst = k.inst(BTC)
      ensureAccount(db, k.userId, `trade:${inst.base_asset}`, 'trading', inst.base_asset, 'Trade BTC')
      const e = post(db, { userId: k.userId, ts: at, effectiveTs: at, kind: 'buy', ref: 'fill:thin1', memo: 'a purchase (test)', meta: { fillId: 'thin1', price: '1000', navDate: null, paper: true }, lines: [{ account: `pos:${BTC}`, amount: 1_000_000n }, { account: `trade:${inst.base_asset}`, amount: -1_000_000n }] })
      openLot(db, k.userId, BTC, 1_000_000n, 10_000n, at, e.id)
    }
    buy(ist('2026-12-08T09:00:00'))
    fill(db, [{ id: BTC, type: 'bid', provider: 'coindcx' }], ist('2026-12-08T10:00:00'), SILENT_FROM, 20_000)
    const lastBefore = rows(db, BTC, 'bid', 'coindcx').at(-1)!
    expect(lastBefore.recv_ts).toBeLessThan(WED_START)
    k.clock.set(now)
    k.quote(BTC, 'bid', '999999') // the price now, received at 23:50 today
    k.market.flush()
    const read = (): { price: string; at: number } => {
      const o = withHome(db, k.userId, () => overview(db, k.market, k.userId, k.clock.now()))
      const basis = o.holdings.find((h) => h.instrumentId === BTC)!.dayChange!.basis!
      return { price: basis.price, at: basis.at }
    }
    const before = read()
    expect(before.at).toBe(lastBefore.recv_ts)
    thinQuoteHistory(db, now)
    const after = read()
    expect(after).toEqual(before) // EXACTLY the price and time read before thinning: the last sample of the window before the day start is kept
    expect(istDate(after.at)).toBe(istDate(before.at))
    // on a day with the market running, nothing before the day began is thinned yet: the figure is exactly as before
    const live = makeKit({ start: now })
    fill(live.db, [{ id: BTC, type: 'bid', provider: 'coindcx' }], WED_START - 2 * H, now, 15_000)
    const b0 = rows(live.db, BTC, 'bid', 'coindcx').filter((r) => r.recv_ts < WED_START).at(-1)!
    thinQuoteHistory(live.db, now)
    expect(rows(live.db, BTC, 'bid', 'coindcx').filter((r) => r.recv_ts < WED_START).at(-1)).toEqual(b0)
  })

  it('the earlier price reads the same provider after thinning: a window never removes the only sample of a provider that may be used', () => {
    const k = makeKit({ start: NOW })
    const w = align(NOW - 3 * D)
    for (const [dt, provider] of [[0, 'binance'], [1000, 'coindcx']] as const) k.db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, 'bid', 'p', 1, ?, ?)", BTC, w + dt, provider)
    thinQuoteHistory(k.db, NOW)
    expect(k.db.all<{ provider: string }>('SELECT provider FROM quote_history ORDER BY provider NULLS FIRST').map((r) => r.provider)).toEqual(['binance', 'coindcx'])
  })

  it('the counts in the records export and the denied-provider scan read whatever rows exist: they see fewer rows, and the same providers', () => {
    const db = openDb(':memory:')
    fill(db, SERIES, NOW - 5 * D, NOW)
    const providers = (): string[] => deniedDataReport(db, {}).rows.filter((r) => r.table === 'quote_history').map((r) => r.provider).sort()
    const samples = (): number => (systemView(db, 'nobody', NOW).counts as { samples: number }).samples
    const before = providers(), n0 = samples()
    thinQuoteHistory(db, NOW)
    expect(providers()).toEqual(before)
    expect(before.length).toBeGreaterThan(0)
    expect(samples()).toBeLessThan(n0)
  })
})

describe('the day-start price from thinned data equals the one from unthinned data, exactly', () => {
  // the rule valuation.ts earlierPrice applies: the last sample received before the day's start
  const dayStartPrice = (db: Db, dayStart: number): { price: string; at: number } | undefined =>
    db.get<{ price: string; at: number }>("SELECT price, recv_ts at FROM quote_history WHERE instrument_id = ? AND price_type = 'bid' AND recv_ts < ? ORDER BY recv_ts DESC, id DESC LIMIT 1", BTC, dayStart)
  let seed = 12345
  const rnd = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
  it('random series with gaps and ties, day starts in Asia/Kolkata, Asia/Kathmandu, UTC and America/New_York', () => {
    let checked = 0
    for (const zone of ['Asia/Kolkata', 'Asia/Kathmandu', 'UTC', 'America/New_York']) {
      for (const date of ['2026-12-03', '2026-12-05', '2026-12-07']) {
        const dayStart = dayStartIn(date, zone)
        expect(dayStart % THIN_WINDOW_MS, `${zone} ${date}`).toBe(0)
        const NOW = dayStart + 30 * H // the day start is already older than 24 hours, so the samples around it are in the thinned part
        const a = openDb(':memory:'), b = openDb(':memory:')
        const times: number[] = []
        let t = NOW - 12 * D
        while (t < NOW) { t += Math.floor(rnd() * 3 * 60_000) + (rnd() < 0.02 ? Math.floor(rnd() * 6 * H) : 0) + 1; if (t < NOW) times.push(t) } // irregular gaps, some of hours
        for (const db of [a, b]) db.tx(() => { times.forEach((tt, i) => { db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, 'bid', ?, 1, ?, 'coindcx')", BTC, String(i), tt); if (i % 7 === 0) db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, 'bid', ?, 1, ?, 'coindcx')", BTC, `${i}b`, tt) }) })
        // a sample right at the edge on both sides, so the window before the day start has a known last sample
        for (const db of [a, b]) { db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, 'bid', 'edge-', 1, ?, 'coindcx')", BTC, dayStart - 1); db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, 'bid', 'edge+', 1, ?, 'coindcx')", BTC, dayStart) }
        const before = dayStartPrice(a, dayStart)
        while (!thinQuoteHistory(b, NOW).done) { /* bounded runs until done */ }
        expect(count(b)).toBeLessThan(count(a))
        expect(dayStartPrice(b, dayStart), `${zone} ${date}`).toEqual(before)
        expect(before!.price).toBe('edge-')
        // and with the edge samples removed, the last sample of an earlier window (a gap before the day start)
        for (const db of [a, b]) db.run("DELETE FROM quote_history WHERE LOWER(price) LIKE LOWER('edge%')")
        a.run('DELETE FROM quote_history WHERE recv_ts >= ? AND recv_ts < ?', dayStart - 3 * H, dayStart) // a silence of three hours before the day start (a closed market)
        const b2 = openDb(':memory:')
        b2.tx(() => { for (const r of a.all<{ price: string; recv_ts: number }>('SELECT price, recv_ts FROM quote_history ORDER BY id')) b2.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, 'bid', ?, 1, ?, 'coindcx')", BTC, r.price, r.recv_ts) })
        const before2 = dayStartPrice(a, dayStart)
        while (!thinQuoteHistory(b2, NOW).done) { /* until done */ }
        expect(dayStartPrice(b2, dayStart), `${zone} ${date} after a silence`).toEqual(before2)
        checked += 2
      }
    }
    expect(checked).toBe(24)
  })
  it('a reader asking at an instant INSIDE a window can differ, by less than one window, and later: the honest remainder (the chart)', () => {
    const db = openDb(':memory:')
    const w = align(NOW0 - 3 * D)
    for (const [dt, p] of [[1000, 'x'], [200_000, 'y']] as const) db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, 'bid', ?, 1, ?, 'coindcx')", BTC, p, w + dt)
    expect(dayStartPrice(db, w + 100_000)).toEqual({ price: 'x', at: w + 1000 })
    thinQuoteHistory(db, NOW0)
    expect(dayStartPrice(db, w + 100_000)).toBeUndefined() // 'x' is gone; the window's last sample ('y', 200 s in) is after this instant
    expect(dayStartPrice(db, w + THIN_WINDOW_MS)).toEqual({ price: 'y', at: w + 200_000 })
  })
})
const NOW0 = Date.parse('2026-12-10T06:30:00Z')

describe('what the thinning saves: two weeks of generated ticks', () => {
  describe.skipIf(onlyFile.skip)('SQLite file' + onlyFile.note, () => { it('reports the size of the database and of its SEALED backup before and after (the engine\'s hourly prune: the 14-day delete, then thinning)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-thin-'))
    made.push(dir)
    const path = join(dir, 'data', 'qed.db')
    mkdirSync(join(dir, 'data'), { mode: 0o700 })
    const NOW = ist('2026-12-10T12:00:00')
    const db = openDb(path)
    fill(db, SERIES, NOW - 14 * D, NOW)
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const out = join(dir, 'backups')
    const kek = FileKekProvider.generate(join(dir, 'keys', 'qed.kek'), { forbiddenFolders: [join(dir, 'data'), out] }).load()
    const ring = Keyring.create(join(dir, 'keys', 'keyring.json'), kek)
    const sealed = (): number => { const r = createBackup({ db: path, outDir: out, keyring: ring, log: () => {} }); return statSync(r.backupPath).size }
    const rowsBefore = count(db), sealedBefore = sealed()
    db.exec('VACUUM')
    const bytesBefore = statSync(path).size
    pruneQuoteHistory(db, NOW) // the same order as the engine's prune: expire, then thin
    let guard = 0
    while (!thinQuoteHistory(db, NOW).done) expect(++guard).toBeLessThan(1000)
    const fileAfterThin = statSync(path).size
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const rowsAfter = count(db), sealedAfter = sealed(), fileNoVacuum = statSync(path).size
    db.exec('VACUUM')
    const bytesAfter = statSync(path).size
    db.close()
    const mb = (b: number): string => (b / 1048576).toFixed(1)
    console.log(`THINNING SIZES (6 series, one sample every 15 s for 14 days): ${rowsBefore} rows -> ${rowsAfter} rows; SEALED backup ${mb(sealedBefore)} MB -> ${mb(sealedAfter)} MB (${(100 * sealedAfter / sealedBefore).toFixed(0)}%); database file ${mb(bytesBefore)} MB -> ${mb(fileNoVacuum)} MB without a VACUUM (it does not shrink), ${mb(bytesAfter)} MB after one`)
    void fileAfterThin
    expect(rowsAfter).toBeLessThan(rowsBefore * 0.2)
    expect(sealedAfter).toBeLessThan(sealedBefore * 0.3)
    expect(fileNoVacuum).toBeGreaterThan(bytesBefore * 0.9) // thinning stops growth; it does not give the file's space back
  }) })
})

describe('the engine\'s hourly prune calls the thinning', () => {
  it('a first tick expires samples older than 14 days, then thins those older than 24 hours, and leaves the last 24 hours whole', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-engprune-')); made.push(dir)
    const path = join(dir, 'qed.db')
    const seed = openDb(path)
    const now = Date.now()
    const edge = align(now)
    seed.tx(() => { for (const [from, to] of [[edge - 16 * D, edge - 15 * D], [edge - 4 * D, edge - 3 * D], [edge - 2 * H, edge]] as const) for (let t = from; t < to; t += 15_000) seed.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, 'bid', '1', 1, ?, 'coindcx')", BTC, t) })
    seed.close()
    const engine = new Engine({ dbPath: path, moneyMode: 'paper' }, { live: false })
    engine.start()
    const reader = openDb(path)
    try {
      // start() begins its own first tick, so a call to tick() can find it busy: wait for the prune's effect
      // (R17 round 1 review: the prune now works in paced steps, so the thinning that follows the delete finishes a little after it)
      const left = (): number => reader.get<{ n: number }>('SELECT COUNT(*) n FROM quote_history WHERE recv_ts < ? OR (recv_ts >= ? AND recv_ts < ?)', edge - 14 * D, edge - 4 * D, edge - 3 * D)!.n
      for (let n = 0; n < 300 && left() !== 288; n++) await new Promise((r) => setTimeout(r, 100))
      const all = reader.all<{ recv_ts: number }>('SELECT recv_ts FROM quote_history ORDER BY recv_ts').map((r) => r.recv_ts)
      expect(all.filter((t) => t < edge - 14 * D).length).toBe(0) // the 14-day delete ran
      const mid = all.filter((t) => t >= edge - 4 * D && t < edge - 3 * D)
      expect(mid.length).toBe(288) // 24 hours of 5-minute windows: thinned from 5,760 samples
      expect(all.filter((t) => t >= edge - 2 * H).length).toBe(480) // the last two hours, every sample
    } finally { reader.close(); await engine.stopGracefully(2_000) }
  })
})

describe('R17 round 1 review, item 5: the price history is never scanned under the write lock', () => {
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('listing the series and expiring a series read quote_history through its index, never the whole table', () => {
    const db = openDb(':memory:')
    const plan = (sql: string, ...p: (string | number)[]): string => db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...p).map((r) => r.detail).join(' | ')
    // the same statements as quoteSeries and expireSeries
    for (const [sql, params] of [
      ['SELECT instrument_id i FROM quote_history WHERE instrument_id >= ? ORDER BY instrument_id LIMIT 1', ['']],
      ['SELECT price_type t FROM quote_history WHERE instrument_id = ? AND price_type > ? ORDER BY price_type LIMIT 1', ['x', '']],
      ['SELECT id FROM quote_history WHERE instrument_id = ? AND price_type = ? AND recv_ts < ? ORDER BY recv_ts LIMIT ?', ['x', 'last', 1, 5]],
    ] as [string, (string | number)[]][]) {
      const p = plan(sql, ...params)
      expect(p, sql).toMatch(/quote_history_i/)
      expect(p, sql).not.toMatch(/SCAN quote_history(?! USING)/)
    }
    db.close()
  }) })

  it('expiring in steps deletes exactly what the single statement deleted, one series and one bounded step at a time', () => {
    const db = openDb(':memory:')
    const now = Date.parse('2026-12-10T06:30:00Z')
    fill(db, SERIES, now - 20 * D, now - 13 * D, 60_000)
    const before = count(db)
    const old = db.get<{ n: number }>('SELECT COUNT(*) n FROM quote_history WHERE recv_ts < ?', now - 14 * D)!.n
    const r = pruneQuoteHistory(db, now, { budgetMs: 0 })
    expect(r.expired).toBe(old)
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM quote_history WHERE recv_ts < ?', now - 14 * D)!.n).toBe(0)
    expect(count(db) + r.thin.deleted).toBe(before - old)
    db.close()
  })
})
