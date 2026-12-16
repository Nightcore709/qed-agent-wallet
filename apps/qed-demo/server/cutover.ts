/**
 * R17 LEDGER lane: the recorded cut-over and the opening baseline (ADR-2 decision 15, amendment A10; the lead's O-26).
 *
 * The register starts at a recorded cut-over: one row, written once, with one opening row per household, holder and asset:
 * what the household held there, from every entry that has no register step. Every movement after it is registered, so the
 * house books (baseline plus movements) start from the households' real positions, and a later compensation of an older
 * movement cannot drive a control account below zero (A10). An account the baseline cannot place at a holder is named in the
 * cut-over row, never guessed.
 *
 * O-26: the baseline reads every household's books (4,582 ms in one transaction at 10,000 households, the engine lane measured),
 * so it is recorded by `main.ts migrate` (`recordCutover`), before the API and the engine start; never on a request and never in
 * an engine pass. The cut-over row is the mark the engine checks (`cutoverRecorded`): while it is missing the engine runs no pass
 * and opens an incident (wired by the ENGINE lane). A register write asks `requireCutover`: in a store with books from before the
 * register and no mark it is refused, and nothing is recorded; a store with no such books (a new one) has nothing to place, so its
 * first register write records the empty mark, in constant time.
 */
import { fromAmountText } from '../shared/amount-text.ts'
import { type Db, j, parse } from './core.ts'
import { storeMode } from './mode.ts'
import { CutoverRefusal, headOrd, type Leg, openMovement, partyModel } from './movements.ts'
import { HOUSE_KIND, households } from './owners.ts'

export type Placement = { holder: string } | 'not-a-holding' | 'split' | 'unmapped'
/** Where a household account's balance is held, by its code and its asset's canonical id (a holding's id names its venue). */
export function placeAccount(code: string, kind: string, instrumentId: string | null): Placement {
  if (!['asset', 'clearing'].includes(kind)) return 'not-a-holding'
  if (code === 'bank' || code === 'fd' || /^bank:[A-Z]{3}$/.test(code) || code.startsWith('goal:')) return { holder: 'paper-bank' }
  if (code === 'clear:pay') return { holder: 'transit:paper-rail' }
  if (code === 'clear:mf') return { holder: 'transit:mf' }
  if (/^xb:[A-Z]{3}$/.test(code)) return { holder: 'transit:abroad' }
  if (code === 'tds' || code === 'tcs') return { holder: `tax:${code}` }
  if (code.startsWith('pos:')) { const v = /^claim:([a-z0-9-]+)\//.exec(instrumentId ?? '')?.[1]; return v && partyModel(v) ? { holder: v } : 'unmapped' }
  if (code === 'recv:mf' || /^recv:[A-Z]{3}$/.test(code)) return 'split'
  if (/^chain:(treasury|reserve|owner):/.test(code)) return { holder: 'chain:eip155:31337' }
  if (code.startsWith('chain:escrow:')) return { holder: 'chain-escrow:eip155:31337' }
  if (/^chain:(received|work-received):/.test(code)) return 'not-a-holding' // the other side of a receipt, as income is
  return 'unmapped'
}

/**
 * A sum owed from sales (recv:mf, recv:USD, recv:<currency>), placed at the venue of each sale not yet settled, from the venues'
 * own fills: what each venue owes, as its settlement will book it (the US and China and Hong Kong desks also withhold the tax).
 * `unregisteredOnly`: only sales whose fill entry has no register step (the baseline at the cut-over, which `exclude` is part of).
 */
export function placeOwed(db: Pick<Db, 'all'>, userId: string, code: string, o: { unregisteredOnly: boolean; exclude?: string | null } = { unregisteredOnly: false }): Map<string, bigint> {
  const out = new Map<string, bigint>(), exclude = o.exclude ?? null
  for (const r of db.all<{ venue: string; amount: number | bigint; fee: number | bigint; tax: number | bigint }>(
    `SELECT o.venue, f.amount, f.fee, f.tax
       FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id
      WHERE f.user_id = ? AND f.side = 'sell' AND f.cash_done = 0
        AND EXISTS (SELECT 1 FROM entries e WHERE e.user_id = f.user_id AND e.ref IN ('fill:' || f.id, 'cnhk:fill:' || f.id) AND (CAST(? AS TEXT) IS NULL OR e.id <> ?)
                    AND (? = 0 OR NOT EXISTS (SELECT 1 FROM movement_events v WHERE v.entry_id = e.id)))`, userId, exclude, exclude, o.unregisteredOnly ? 1 : 0)) {
    const withheld = ['paper-us-exchange', 'paper-cnhk'].includes(r.venue)
    const owesHere = code === 'recv:mf' ? !withheld : code === 'recv:USD' ? r.venue === 'paper-us-exchange' : r.venue === 'paper-cnhk'
    if (!owesHere || !partyModel(r.venue)) continue
    out.set(r.venue, (out.get(r.venue) ?? 0n) + BigInt(r.amount) - BigInt(r.fee) - (withheld ? BigInt(r.tax) : 0n))
  }
  return out
}

/** R17 G-START: the incident's title, which Protect shows a person: plain words, the same whether the engine or a refused request opened it. */
export const CUTOVER_INCIDENT_TITLE = 'QED cannot save changes to money until its operator completes an update'

export const cutoverRow = (db: Pick<Db, 'get'>): { at: number; last_ord: number; households: number; baseline_rows: number; written_mode: string; unmapped_json: string } | undefined =>
  db.get('SELECT at, last_ord, households, baseline_rows, written_mode, unmapped_json FROM register_cutover WHERE id = 1')

/** The mark (O-26): whether the cut-over is recorded. The engine runs no pass while it is not (the ENGINE lane wires that). */
export const cutoverRecorded = (db: Pick<Db, 'get'>): boolean => cutoverRow(db) !== undefined

/**
 * What a register write asks before its first step (server/movements.ts openMovement, server/compensations.ts): the mark, or the right
 * to make it now. One primary-key row read, every time (a cached answer could outlive a transaction that rolled the mark back). Without
 * the mark, one indexed look for a book the register does not hold (`exclude`: the entry this write belongs to): if there is one, the
 * baseline is migrate's to record and this write is refused; if there is none, there is nothing to place, and the empty mark is written.
 */
export function requireCutover(db: Db, at: number, exclude: string | null): void {
  if (cutoverRow(db)) return
  const older = db.get('SELECT 1 FROM entries e WHERE (CAST(? AS TEXT) IS NULL OR e.id <> ?) AND NOT EXISTS (SELECT 1 FROM movement_events v WHERE v.entry_id = e.id) LIMIT 1', exclude, exclude)
  if (older) throw new CutoverRefusal('The register\'s cut-over is not recorded, and this store has books from before the register: run `node server/main.ts migrate` (it records the cut-over and the opening baseline once) before the API and the engine start (O-26). Nothing was recorded.')
  db.tx(() => {
    if (cutoverRow(db)) return
    const nHouseholds = households(db).filter((h) => db.get('SELECT 1 FROM accounts WHERE user_id = ?', h.id)).length
    db.run('INSERT INTO register_cutover (id, at, last_ord, households, baseline_rows, written_mode, unmapped_json) VALUES (1, ?, ?, ?, 0, ?, ?)', at, headOrd(db), nHouseholds, storeMode(db), '[]')
  })
}

/**
 * Record the cut-over and the opening baseline, once: `main.ts migrate`, before the API and the engine start (O-26). A second call
 * changes nothing. Returns whether this call recorded it, with what it recorded.
 */
export function recordCutover(db: Db, at: number): { recorded: boolean; households: number; baselineRows: number; unmapped: number } {
  const have = cutoverRow(db)
  if (have) return { recorded: false, households: have.households, baselineRows: have.baseline_rows, unmapped: parse<unknown[]>(have.unmapped_json, []).length }
  const exclude: string | null = null
  return db.tx(() => {
    const again = cutoverRow(db)
    if (again) return { recorded: false, households: again.households, baselineRows: again.baseline_rows, unmapped: parse<unknown[]>(again.unmapped_json, []).length }
    const rows: { userId: string; leg: Leg }[] = []
    const unmapped: { household: string; account: string; amount: string }[] = []
    let count = 0
    for (const h of households(db)) {
      const pos = new Map<string, Leg>()
      const add = (holder: string, asset: string, amount: bigint): void => {
        if (amount === 0n) return
        const k = `${holder}|${asset}`
        pos.set(k, { holder, asset, amount: (pos.get(k)?.amount ?? 0n) + amount })
      }
      // every holding's balance from the entries no register step names (one account at a time, summed exactly in code)
      const accounts = db.all<{ id: string; code: string; kind: string; asset_id: string; instrument_id: string | null }>('SELECT a.id, a.code, a.kind, a.asset_id, a.instrument_id FROM accounts a WHERE a.user_id = ? ORDER BY a.code', h.id)
      if (accounts.length) count++
      for (const a of accounts) {
        // one account's own postings, in its own asset, summed exactly here (never a total across accounts or assets)
        const amount = db.all<{ t: string }>(`SELECT p.amount_text t FROM postings p JOIN entries e ON e.id = p.entry_id
          WHERE p.account_id = ? AND (CAST(? AS TEXT) IS NULL OR e.id <> ?) AND NOT EXISTS (SELECT 1 FROM movement_events v WHERE v.entry_id = e.id)`, a.id, exclude, exclude)
          .reduce((s, r) => s + fromAmountText(r.t, `a posting of ${a.code}`), 0n)
        if (amount === 0n) continue
        const p = placeAccount(a.code, a.kind, a.instrument_id)
        if (p === 'not-a-holding') continue
        if (p === 'unmapped') { unmapped.push({ household: h.id, account: a.code, amount: amount.toString() }); continue }
        if (p !== 'split') { add(p.holder, a.asset_id, amount); continue }
        // a sum owed from a sale: placed at the venue of each sale not yet settled, from the venue's own fills
        let placed = 0n
        for (const [venue, net] of placeOwed(db, h.id, a.code, { unregisteredOnly: true, exclude })) { add(venue, a.asset_id, net); placed += net }
        if (placed !== amount) unmapped.push({ household: h.id, account: a.code, amount: (amount - placed).toString() })
      }
      for (const leg of pos.values()) rows.push({ userId: h.id, leg })
    }
    db.run('INSERT INTO register_cutover (id, at, last_ord, households, baseline_rows, written_mode, unmapped_json) VALUES (1, ?, ?, ?, ?, ?, ?)', at, headOrd(db), count, rows.length, storeMode(db), j(unmapped))
    for (const r of rows) {
      openMovement(db, r.userId, { source: 'cutover', key: `${r.leg.holder}|${r.leg.asset}`, kind: 'opening-baseline', counterparty: r.leg.holder, rail: 'cutover', legs: [r.leg] }, { state: 'booked', at, legs: [r.leg], detail: { cutover: true } })
    }
    return { recorded: true, households: count, baselineRows: rows.length, unmapped: unmapped.length }
  })
}
