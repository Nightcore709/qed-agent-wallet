/**
 * R17 LEDGER lane: the house books, a projection of the movement register (ADR-2 decision 2 as amended by A4 and A5;
 * decisions 3, 4 and 11).
 *
 * Built by the engine off the request path (server/engine.ts calls `projectHouseBooks` on its tick): it reads the register's
 * events in their order and posts, into the books of the reserved owner (server/owners.ts), one house entry for each event
 * whose legs change what a holder holds for households. Each leg is booked on the holder's account, chosen by the holder's
 * model (decision 4: a paper desk's book, a partner's control account, the customer's own account, a rail in transit, tax
 * at source), against what customers are owed (or, for their own accounts, a memorandum: QED owes nothing there). The
 * ledger's own `post` writes each entry, so every check the ledger makes holds for these books too, `verifyLedger` included.
 *
 * Rebuildable to the byte (A4): an entry's id and reference come from its event's ordering number, its times from the
 * event, its sequence from the register's order, its accounts and their ids from the chart version in force at the event's
 * time. Nothing comes from the clock or a fresh id. `rebuildHouseBooks` builds them again from the register alone, into an
 * empty store, and `houseBooksImage` gives the canonical image both are compared by.
 *
 * What it proves (decision 3): that the house books equal the register is true by construction and is checked only to
 * catch a broken projection. The evidence that the books match the world is each counterparty's own statement
 * (server/statement-recon.ts). The projection never skips an event: one it cannot post stops it, records why, and the
 * supervisor's lag check (`checkHouseLag`, run by scripts/house-books-lag.ts) raises the alarm (A5), so it is heard when the
 * engine is fenced or in its storage-fault state.
 */
import { fromAmountText } from '../shared/amount-text.ts'
import { type Db, j, openDb, parse } from './core.ts'
import { openIncident, resolveIncident } from './incidents.ts'
import { type AccountKind, ensureAccount, post, verifyLedger } from './ledger.ts'
import { bindStoreMode, storeMode } from './mode.ts'
import { headOrd, type HoldingModel, type Leg, legsOf, type MovementState, partyModel } from './movements.ts'
import { ensureHouseOwner, HOUSE_OWNER, households } from './owners.ts'
import { sha256hex } from './receipts.ts'
import { placeAccount, placeOwed } from './cutover.ts'

// ------------------------------------------------------------------------------------------------ the chart, in versions

export interface ChartAccount { code: string; kind: AccountKind; name: string; nonneg: boolean }
/** A4: one version of the chart of house accounts, in force from `from` (the time of the event it books, never the clock). */
export interface ChartVersion { version: number; from: number; held(holder: string, model: HoldingModel, asset: string): ChartAccount; counter(holder: string, model: HoldingModel, asset: string): ChartAccount }

export const CHART_V1: ChartVersion = {
  version: 1,
  from: 0,
  held: (h, model, a) => {
    if (model === 'partner') return { code: `ctl:${h}:${a}`, kind: 'asset', name: `Control: what ${h} holds for QED's customers`, nonneg: true }
    if (model === 'own') return { code: `own:${h}:${a}`, kind: 'asset', name: `Customers' own accounts at ${h}: not held by QED`, nonneg: false }
    if (model === 'transit') return { code: `${h}:${a}`, kind: 'clearing', name: `In transit on ${h.slice('transit:'.length)}`, nonneg: true }
    if (model === 'tax') return { code: `${h}:${a}`, kind: 'asset', name: `Tax at source, a credit of customers (${h.slice('tax:'.length)})`, nonneg: true }
    return { code: `desk:${h}:${a}`, kind: 'asset', name: `Paper desk ${h}: what its own records hold for customers (no one holds money)`, nonneg: true }
  },
  counter: (h, model, a) => (model === 'own'
    ? { code: `memo:${h}:${a}`, kind: 'equity', name: `Memorandum: customers' own holdings at ${h}, which QED does not owe`, nonneg: false }
    : { code: `owed:${a}`, kind: 'liability', name: 'Owed to customers', nonneg: true }),
}
/**
 * The rest of decision 2's chart, named now and posted to by no code in stage 1: QED's own fee (zero today), suspense per rail (an
 * operator's adjustment, by two operators: ADR-1 A5, not built), and the named loss account per counterparty (A6, not built).
 */
export const HOUSE_ONLY_ACCOUNTS = {
  fee: (asset: string) => `fee:qed:${asset}`,
  suspense: (rail: string, asset: string) => `suspense:${rail}:${asset}`,
  loss: (counterparty: string, asset: string) => `loss:${counterparty}:${asset}`,
} as const

export const CHART: readonly ChartVersion[] = [CHART_V1]
/** The version in force at `at`: the newest whose `from` is not after it. */
export function chartAt(chart: readonly ChartVersion[], at: number): ChartVersion {
  const v = [...chart].filter((c) => c.from <= at).sort((a, b) => b.from - a.from)[0]
  if (!v) throw new Error(`No chart version is in force at ${at}.`)
  return v
}

// ------------------------------------------------------------------------------------------------ derived ids and lines

const hex = (s: string, n: number): string => sha256hex(s).slice(0, n)
export const houseAccountId = (code: string): string => `hac_${hex(code, 24)}`
export const houseEntryId = (ord: number): string => `hen_${String(ord).padStart(12, '0')}`
export const HOUSE_KIND_OF_ENTRY = 'house-books'

/** The lines one event's legs give under a chart version: each leg on its holder's account and against what is owed; one line per account, zeros dropped. */
export function houseLines(legs: readonly Leg[], v: ChartVersion): { acc: ChartAccount; asset: string; amount: bigint }[] {
  const m = new Map<string, { acc: ChartAccount; asset: string; amount: bigint }>()
  const add = (acc: ChartAccount, asset: string, amount: bigint): void => {
    const have = m.get(acc.code)
    if (have) have.amount += amount; else m.set(acc.code, { acc, asset, amount })
  }
  for (const l of legs) {
    const model = partyModel(l.holder)
    if (model === null) throw new Error(`The holder "${l.holder}" has no holding model.`)
    add(v.held(l.holder, model, l.asset), l.asset, l.amount)
    add(v.counter(l.holder, model, l.asset), l.asset, -l.amount)
  }
  return [...m.values()].filter((x) => x.amount !== 0n)
}

// ------------------------------------------------------------------------------------------------ projecting

interface Cursor { ord: number; at: number; stalled_at: number | null; stalled_json: string | null }
export const houseCursor = (db: Pick<Db, 'get'>): Cursor => db.get<Cursor>('SELECT ord, at, stalled_at, stalled_json FROM house_cursor WHERE id = 1') ?? { ord: 0, at: 0, stalled_at: null, stalled_json: null }

interface PendingEvent { ord: number; movement_id: string; state: MovementState; at: number; effective_at: number; legs_json: string; mkind: string }

function projectOne(db: Db, ev: PendingEvent, chart: readonly ChartVersion[]): void {
  const v = chartAt(chart, ev.at)
  const lines = houseLines(legsOf(ev.legs_json), v)
  if (lines.length >= 2) {
    ensureHouseOwner(db, ev.at)
    for (const l of lines) ensureAccount(db, HOUSE_OWNER, l.acc.code, l.acc.kind, l.asset, l.acc.name, l.acc.nonneg, { chart: v.version }, houseAccountId(l.acc.code))
    post(db, {
      userId: HOUSE_OWNER, id: houseEntryId(ev.ord), ts: ev.at, effectiveTs: ev.effective_at, kind: 'house-books', ref: `house:${ev.ord}`,
      memo: `${ev.state}: ${ev.mkind} ${ev.movement_id}`, meta: { ord: ev.ord, movementId: ev.movement_id, state: ev.state, chart: v.version },
      lines: lines.map((l) => ({ account: l.acc.code, amount: l.amount })), movement: { exempt: 'house-books' },
    })
  }
  db.tx(() => db.run('INSERT INTO house_cursor (id, ord, at, stalled_at, stalled_json) VALUES (1, ?, ?, NULL, NULL) ON CONFLICT(id) DO UPDATE SET ord = excluded.ord, at = excluded.at, stalled_at = NULL, stalled_json = NULL WHERE excluded.ord > house_cursor.ord', ev.ord, ev.at))
}

export interface Projected { projected: number; head: number; cursor: number; stalled: string | null }
/**
 * Project the events not yet projected, oldest first, at most `limit` in one call, each in its own transaction with the cursor.
 * Never throws: an event that cannot be projected stops the projection where it is, and why is recorded once.
 */
export function projectHouseBooks(db: Db, now: number, opts: { limit?: number; chart?: readonly ChartVersion[] } = {}): Projected {
  const chart = opts.chart ?? CHART
  let projected = 0
  try {
    const from = houseCursor(db).ord
    const evs = db.all<PendingEvent>('SELECT e.ord, e.movement_id, e.state, e.at, e.effective_at, e.legs_json, m.kind mkind FROM movement_events e JOIN movements m ON m.id = e.movement_id WHERE e.ord > ? ORDER BY e.ord LIMIT ?', from, opts.limit ?? 500)
    for (const ev of evs) {
      if (ev.ord !== from + projected + 1) throw new Error(`The register has no event ${from + projected + 1} before ${ev.ord}; the projection waits rather than skip one.`)
      db.tx(() => projectOne(db, ev, chart))
      projected++
    }
    return { projected, head: headOrd(db), cursor: houseCursor(db).ord, stalled: null }
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e)
    try {
      const c = houseCursor(db)
      if (c.stalled_json === null || parse<{ why?: string }>(c.stalled_json, {}).why !== why) db.tx(() => db.run('INSERT INTO house_cursor (id, ord, at, stalled_at, stalled_json) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET stalled_at = excluded.stalled_at, stalled_json = excluded.stalled_json', c.ord, c.at, now, j({ why, at: c.ord + 1 })))
    } catch { /* the store refuses even this (a full disk): the lag check sees the cursor stand still */ }
    return { projected, head: headOrd(db), cursor: houseCursor(db).ord, stalled: why }
  }
}

// ------------------------------------------------------------------------------------------------ lag (A5): measured here, alarmed by the supervisor

/** How far behind the register the house books may fall before the supervisor raises the alarm. */
export const HOUSE_LAG_LIMIT_MS = 5 * 60_000
export interface Lag { head: number; cursor: number; behind: number; oldestAt: number | null; lagMs: number; stalled: string | null }
export function houseLag(db: Pick<Db, 'get'>, now: number): Lag {
  const head = headOrd(db), c = houseCursor(db)
  const oldestAt = head > c.ord ? db.get<{ at: number }>('SELECT at FROM movement_events WHERE ord = ?', c.ord + 1)?.at ?? null : null
  return { head, cursor: c.ord, behind: head - c.ord, oldestAt, lagMs: oldestAt === null ? 0 : Math.max(0, now - oldestAt), stalled: c.stalled_json ? parse<{ why?: string }>(c.stalled_json, {}).why ?? 'stalled' : null }
}
export const HOUSE_LAG_INCIDENT = 'house-books-lag'
/**
 * The supervisor's check (A5): an incident while the house books are more than `limitMs` behind the register, or stopped on an
 * event they cannot post; resolved when they have caught up. It reads the register and the cursor only, so it works whether or
 * not the engine is running, fenced or in its storage-fault state.
 */
export function checkHouseLag(db: Db, now: number, limitMs = HOUSE_LAG_LIMIT_MS): Lag & { alarm: boolean } {
  const l = houseLag(db, now)
  const alarm = l.stalled !== null || l.lagMs > limitMs
  if (alarm) {
    openIncident(db, now, { key: HOUSE_LAG_INCIDENT, source: 'reconciliation', title: 'QED\'s own books are behind the record of movements',
      detail: l.stalled ? `They stopped at movement step ${l.cursor + 1}: ${l.stalled}` : `${l.behind} movement step${l.behind === 1 ? '' : 's'} not yet in them; the oldest is ${Math.round(l.lagMs / 1000)} s old.`,
      affected: { differences: l.behind } }) // the register steps not yet in the house books
  } else if (l.behind === 0) resolveIncident(db, now, HOUSE_LAG_INCIDENT, 'QED\'s own books have caught up with the record of movements.')
  return { ...l, alarm }
}

// ------------------------------------------------------------------------------------------------ rebuild and compare (A4)

/** The canonical image of the house books: every row of the reserved owner's books that a rebuild must reproduce (posting rowids are the file's, not the books'). */
export function houseBooksImage(db: Pick<Db, 'all' | 'get'>): string {
  const owner = db.get('SELECT id, handle, display_name, pw_hash, created_at, kind, profile_json FROM users WHERE id = ?', HOUSE_OWNER) ?? null
  const accounts = db.all('SELECT id, code, kind, asset_id, instrument_id, name, nonneg, meta_json FROM accounts WHERE user_id = ? ORDER BY code', HOUSE_OWNER)
  const balances = db.all('SELECT a.code, b.amount, b.amount_text FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? ORDER BY a.code', HOUSE_OWNER)
  const entries = db.all('SELECT id, seq, ts, effective_ts, kind, ref, memo, meta_json FROM entries WHERE user_id = ? ORDER BY seq', HOUSE_OWNER)
  const postings = db.all('SELECT p.entry_id, a.code, p.asset_id, p.instrument_id, p.amount, p.amount_text FROM postings p JOIN entries e ON e.id = p.entry_id JOIN accounts a ON a.id = p.account_id WHERE e.user_id = ? ORDER BY e.seq, p.id', HOUSE_OWNER)
  const cursor = db.get<{ ord: number }>('SELECT ord FROM house_cursor WHERE id = 1')?.ord ?? 0
  return JSON.stringify({ owner, accounts, balances, entries, postings, cursor }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
}
export const houseBooksDigest = (db: Pick<Db, 'all' | 'get'>): string => sha256hex(houseBooksImage(db))

/** Every row of one of the register's tables (or the asset table), copied as it is; the columns are the rows' own. */
const copyRows = (from: Db, to: Db, table: 'assets' | 'movements' | 'movement_events', order: string): void => {
  const rows = from.all<Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY ${order}`)
  to.tx(() => {
    for (const r of rows) {
      const cols = Object.keys(r)
      to.run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) ON CONFLICT DO NOTHING`, ...cols.map((c) => r[c] as never))
    }
  })
}
/**
 * The house books built again from the register alone, into an empty store of the same mode: the register and the asset
 * table are copied, nothing else, and the projection runs to the end. The caller closes the store it gets.
 */
export function rebuildHouseBooks(source: Db, chart: readonly ChartVersion[] = CHART): Db {
  const target = openDb(':memory:')
  bindStoreMode(target, storeMode(source))
  target.tx(() => { copyRows(source, target, 'assets', 'id'); copyRows(source, target, 'movements', 'opened_ord'); copyRows(source, target, 'movement_events', 'ord') })
  for (let guard = 0; guard < 1_000_000; guard++) {
    const r = projectHouseBooks(target, 0, { chart, limit: 5_000 })
    if (r.stalled) throw new Error(`The rebuild stopped: ${r.stalled}`)
    if (r.cursor >= r.head) break
  }
  return target
}

// ------------------------------------------------------------------------------------------------ verifying

export interface HouseBreak { check: string; detail: string }
const add = (m: Map<string, bigint>, k: string, x: bigint): void => { m.set(k, (m.get(k) ?? 0n) + x) }
/**
 * The house books' own checks (the review of stage 1 asked for them per household and per holder, not in totals per asset):
 * - the ledger's (`verifyLedger` on the reserved owner), and that they have caught up with the register;
 * - the projection: each house account a holder's holdings are booked on holds what the register's legs put there (true by
 *   construction; it catches a broken projection);
 * - each household: what its own books hold at each holder, in each asset, is what the register's legs say it holds there. This is
 *   not true by construction: it fails when a posting site changes a holding with no register step, names a leg its entry did not
 *   change, or books a leg at the wrong holder (every total per asset can agree while two holders are each wrong).
 * A household's account is placed at its holder by its code and asset (server/cutover.ts placeAccount; a sum owed from sales by the
 * venues' own fills, placeOwed); one the cut-over could not place is named in the cut-over row and left out of its books' side, and
 * one no rule places is compared as `unplaced:<code>`. A purged household's rows (pseudonymised, server/movements.ts) have no books
 * left to compare with: they are in the projection's check only.
 */
export function verifyHouseBooks(db: Db, now: number, chart: readonly ChartVersion[] = CHART): HouseBreak[] {
  const out: HouseBreak[] = verifyLedger(db, HOUSE_OWNER).map((b) => ({ check: `ledger:${b.check}`, detail: b.detail }))
  const lag = houseLag(db, now)
  if (lag.behind > 0) { out.push({ check: 'caught-up', detail: `${lag.behind} register steps are not projected${lag.stalled ? `: ${lag.stalled}` : ''}` }); return out }
  // what the register's legs put at each house account, and at each household's holder
  const held = new Map<string, bigint>(), legs = new Map<string, bigint>()
  for (const e of db.all<{ at: number; legs_json: string; user_id: string }>('SELECT e.at, e.legs_json, m.user_id FROM movement_events e JOIN movements m ON m.id = e.movement_id ORDER BY e.ord')) {
    const v = chartAt(chart, e.at) // the chart the projection used (A4)
    for (const l of legsOf(e.legs_json)) {
      const model = partyModel(l.holder)
      if (model === null) continue // the projection stops on it, and says so (caught-up, above)
      add(held, v.held(l.holder, model, l.asset).code, l.amount)
      add(legs, `${e.user_id}|${l.holder}|${l.asset}`, l.amount)
    }
  }
  const house = new Map<string, bigint>()
  for (const r of db.all<{ code: string; t: string }>(`SELECT a.code, b.amount_text t FROM accounts a JOIN balances b ON b.account_id = a.id WHERE a.user_id = ? AND a.kind IN ('asset', 'clearing')`, HOUSE_OWNER)) house.set(r.code, fromAmountText(r.t, r.code))
  for (const code of [...new Set([...house.keys(), ...held.keys()])].sort()) {
    const x = house.get(code) ?? 0n, y = held.get(code) ?? 0n
    if (x !== y) out.push({ check: 'projection', detail: `${code}: the house books hold ${x}; the register's legs put ${y} there` })
  }
  const unmapped = new Set(parse<{ household: string; account: string }[]>(db.get<{ u: string }>('SELECT unmapped_json u FROM register_cutover WHERE id = 1')?.u, []).map((u) => `${u.household}|${u.account}`))
  for (const h of households(db)) {
    const books = new Map<string, bigint>()
    for (const a of db.all<{ code: string; kind: string; asset_id: string; instrument_id: string | null; t: string }>('SELECT a.code, a.kind, a.asset_id, a.instrument_id, b.amount_text t FROM accounts a JOIN balances b ON b.account_id = a.id WHERE a.user_id = ? ORDER BY a.code', h.id)) {
      const p = placeAccount(a.code, a.kind, a.instrument_id)
      if (p === 'not-a-holding' || unmapped.has(`${h.id}|${a.code}`)) continue
      const bal = fromAmountText(a.t, a.code)
      if (p === 'unmapped') { if (bal !== 0n) add(books, `unplaced:${a.code}|${a.asset_id}`, bal); continue }
      if (p === 'split') {
        let placed = 0n
        for (const [venue, net] of placeOwed(db, h.id, a.code)) { add(books, `${venue}|${a.asset_id}`, net); placed += net }
        if (bal !== placed) add(books, `unplaced:${a.code}|${a.asset_id}`, bal - placed)
        continue
      }
      add(books, `${p.holder}|${a.asset_id}`, bal)
    }
    const mine = new Map([...legs].filter(([k]) => k.startsWith(`${h.id}|`)).map(([k, x]) => [k.slice(h.id.length + 1), x] as const))
    for (const k of [...new Set([...books.keys(), ...mine.keys()])].sort()) {
      const x = mine.get(k) ?? 0n, y = books.get(k) ?? 0n
      if (x === y) continue
      const [holder, asset] = k.split('|') as [string, string]
      out.push({ check: 'agrees-with-household', detail: `${h.id} at ${holder} in ${asset}: the register's legs say ${x}; the household's own books hold ${y}` })
    }
  }
  return out
}
