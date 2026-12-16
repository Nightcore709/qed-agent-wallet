/**
 * R17 I-GROW: inside the example, Grow opens with holdings. They are bought when the example opens, through QED's own paper order
 * path (the order sheet, the example's own approval, the engine carrying each out as it does a person's order), and only those that
 * the desks' own rules complete at once: a fund at a NAV already on record, a share or an ETF at the paper exchange's price while it
 * is open; at an hour when neither can complete, nothing is bought (no crypto as a household's only holding). Each is
 * filled and settled on paper with its receipt, so Grow, Home's net worth and Activity show it and the books verify, and nothing is
 * left in flight once the engine's passes after the opening have run. Nothing that would wait is ever placed.
 *
 * Every stack here is in memory with a clock the test sets and the installation's own synthetic feed: no port, no network.
 */
import { describe, expect, it } from 'vitest'
import { FakeClock } from './core.ts'
import { Engine } from './engine.ts'
import { openExample, seedExampleActivity, startExample } from './example-account.ts'
import { saveProfile } from './household.ts'
import { verifyLedger } from './ledger.ts'
import { verifyChain } from './receipts.ts'
import { moneyInFlight } from './records.ts'
import { registerChecks } from './register-tick.ts'
import { SecuritiesProvider } from './securities.ts'
import { SyntheticProvider } from './synthetic.ts'
import { homeView, listActions } from './views.ts'

type Row = Record<string, unknown>
const ETF = 'xchg:NIFTYBEES', FUND = 'amfi:118701'

/** An engine at an India time, with the synthetic feed publishing as it does on a presentation installation. */
function stack(istTime: string) {
  const clock = new FakeClock(Date.parse(istTime))
  const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper', presentation: true }, { clock, live: false })
  const syn = new SyntheticProvider(e.ctx.market), sec = new SecuritiesProvider(e.ctx.market)
  syn.seedHistory(clock.now()); sec.seedHistory(clock.now())
  const feed = (): void => { syn.tick(clock.now()); sec.tick(clock.now()); e.ctx.market.flush() }
  feed()
  /** The engine's passes, a second apart, with the feed publishing between them: 15 s spans the fund desk's 10-second pass. */
  const passes = async (seconds = 15): Promise<void> => { for (let i = 0; i < seconds; i++) { await e.tick(); clock.advance(1000); feed() } }
  return { e, db: e.db, clock, passes, close: () => e.db.close() }
}

/** What the example holds, as Grow and Home read it (GET /api/home), and its orders, as Activity reads them (GET /api/activity). */
function seen(s: ReturnType<typeof stack>, personId: string) {
  const home = homeView(s.db, s.e.ctx.market, personId, s.clock.now()) as { overview: { holdings: { instrumentId: string; qtyAtomsText: string; value: number | null }[]; holdingsValue: number; netWorth: number }; inFlight: Row[] }
  // R17 K-EXAMPLE: the orders placed when it opened today (its months' orders, written at the opening, are older; example-months.r17-k.test.ts)
  const since = s.db.get<{ t: number }>('SELECT created_at t FROM users WHERE id = ?', personId)!.t
  const orders = listActions(s.db, personId, { limit: 300, now: s.clock.now() }).filter((a) => a.kind === 'order' && Number(a.createdAt) >= since)
    .map((a) => ({ instrumentId: String((a.params as Row).instrumentId), state: a.state, receipt: !!a.receiptId, approval: s.db.get<{ method: string | null }>('SELECT method FROM approvals WHERE id = ?', String(a.approvalId))?.method ?? null }))
    .sort((x, y) => x.instrumentId.localeCompare(y.instrumentId))
  const held = home.overview.holdings.filter((h) => BigInt(h.qtyAtomsText) > 0n).map((h) => h.instrumentId).sort()
  return { home, orders, held }
}

/** The books, checked as `node server/main.ts verify` checks every household. */
function booksVerify(s: ReturnType<typeof stack>, personId: string): void {
  expect(verifyLedger(s.db, personId)).toEqual([])
  expect(verifyChain(s.db, personId)).toMatchObject({ ok: true })
  expect(registerChecks(s.db, s.clock.now()).ok).toBe(true)
}

describe('the example opens with holdings bought through its own paper order path', () => {
  it("a weekday morning: a liquid fund at the NAV on record and the Nifty 50 ETF at the exchange's price, each with its receipt; nothing in flight; the books verify; the start under two seconds", async () => {
    const s = stack('2026-12-15T10:00:00+05:30') // a Tuesday: the exchange is open, and the fund's NAV day (Monday) is on record
    try {
      const t0 = performance.now()
      const ex = await openExample(s.e.ctx, 'paper', { ip: '192.0.2.70', ua: 'test' }, s.clock.now())
      expect(performance.now() - t0).toBeLessThan(2000)
      await s.passes()
      const v = seen(s, ex.personId)
      // placed through QED's own path: an order each, approved as the example's, carried out by the engine, with its receipt
      expect(v.orders).toEqual([
        { instrumentId: FUND, state: 'done', receipt: true, approval: 'example' },
        { instrumentId: ETF, state: 'done', receipt: true, approval: 'example' },
      ])
      // Grow and Home show them, valued; Home's net worth counts them
      expect(v.held).toEqual(expect.arrayContaining([FUND, ETF]))
      expect(v.home.overview.holdingsValue).toBeGreaterThan(0)
      for (const h of v.home.overview.holdings.filter((x) => v.held.includes(x.instrumentId))) expect(h.value).toBeGreaterThan(0)
      // the venue filled each on paper: units allotted at a published NAV, and a fill at the desk's displayed price
      const fills = s.db.all<{ instrument_id: string }>('SELECT instrument_id FROM pv_fills WHERE user_id = ? AND ts >= ? ORDER BY instrument_id', ex.personId, s.db.get<{ t: number }>('SELECT created_at t FROM users WHERE id = ?', ex.personId)!.t).map((r) => r.instrument_id)
      expect(fills).toEqual([FUND, ETF].sort())
      // nothing in flight, and nothing waiting on Home
      expect(moneyInFlight(s.db, ex.personId)).toEqual([])
      expect(v.home.inFlight).toEqual([])
      booksVerify(s, ex.personId)
    } finally { s.close() }
  }, 30_000)

  it("a weekday evening, with the exchange shut and the fund's NAV day not yet published: nothing that would wait is placed, and nothing else is bought in its place", async () => {
    const s = stack('2026-12-15T20:00:00+05:30')
    try {
      const ex = await openExample(s.e.ctx, 'paper', { ip: '192.0.2.71', ua: 'test' }, s.clock.now())
      await s.passes()
      const v = seen(s, ex.personId)
      expect(v.orders).toEqual([])
      // R17 K-EXAMPLE: Grow holds what its months bought; nothing was bought today (the ETF is bought only at an opening)
      expect(v.held).not.toContain(ETF)
      expect(moneyInFlight(s.db, ex.personId)).toEqual([])
      expect(v.home.inFlight).toEqual([])
      booksVerify(s, ex.personId)
    } finally { s.close() }
  }, 30_000)

  it("a Saturday: the same: no order placed, none waiting, the books verify", async () => {
    const s = stack('2026-12-19T12:00:00+05:30')
    try {
      const ex = await openExample(s.e.ctx, 'paper', { ip: '192.0.2.72', ua: 'test' }, s.clock.now())
      await s.passes()
      const v = seen(s, ex.personId)
      expect(v.orders).toEqual([])
      expect(v.held).not.toContain(ETF)
      expect(moneyInFlight(s.db, ex.personId)).toEqual([])
      booksVerify(s, ex.personId)
    } finally { s.close() }
  }, 30_000)

  it("a Monday morning, where the desks' own rules decide: the ETF while the exchange is open, but no liquid fund, whose NAV day (Sunday) has no NAV on record", async () => {
    const s = stack('2026-12-14T10:00:00+05:30')
    try {
      const ex = await openExample(s.e.ctx, 'paper', { ip: '192.0.2.73', ua: 'test' }, s.clock.now())
      await s.passes()
      const v = seen(s, ex.personId)
      expect(v.orders).toEqual([{ instrumentId: ETF, state: 'done', receipt: true, approval: 'example' }])
      expect(v.held).toEqual(expect.arrayContaining([ETF]))
      expect(moneyInFlight(s.db, ex.personId)).toEqual([])
      booksVerify(s, ex.personId)
    } finally { s.close() }
  }, 30_000)

  it('never signs a risk knowingly on its own: a purchase that would take it below its floor is not placed, and its audit says why', async () => {
    const s = stack('2026-12-15T10:00:00+05:30')
    try {
      const ex = startExample(s.db, 'paper', { ip: '192.0.2.75', ua: 'test' }, s.clock.now())
      saveProfile(s.db, ex.personId, { line: 1_000_000_000 }) // a floor of ₹1 crore, above everything the example is worth
      await seedExampleActivity(s.e.ctx, ex.personId)
      expect(s.db.get<{ n: number }>("SELECT COUNT(*) n FROM actions WHERE user_id = ? AND kind = 'order' AND created_at >= ?", ex.personId, s.clock.now())!.n).toBe(0)
      const said = JSON.parse(s.db.get<{ detail_json: string }>("SELECT detail_json FROM audit WHERE user_id = ? AND action = 'example.invest'", ex.personId)!.detail_json) as { bought: string[]; notBought: { instrumentId: string; why: string }[] }
      expect(said.bought).toEqual([])
      expect(said.notBought.map((n) => n.instrumentId)).toEqual([ETF, FUND])
      for (const n of said.notBought) expect(n.why).toBe('It would take the example below its floor or into what its bank must keep.')
    } finally { s.close() }
  }, 30_000)

  it('with no price on record at all, the example still opens, with nothing bought, nothing refused and no order book fetched', async () => {
    const clock = new FakeClock(Date.parse('2026-12-15T10:00:00+05:30'))
    const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper' }, { clock, live: false })
    // a local installation may fetch a crypto order book from its provider (synthetic.ts bookFetcher): the example never asks for one
    // without a fresh price already on record, so nothing goes out for it
    let fetched = 0
    e.ctx.venues.crypto.book = async () => { fetched++; throw new Error('no order book in this test') }
    try {
      const ex = await openExample(e.ctx, 'paper', { ip: '192.0.2.74', ua: 'test' }, clock.now())
      expect(ex.fresh).toBe(true)
      expect(fetched).toBe(0)
      expect(e.db.get<{ n: number }>("SELECT COUNT(*) n FROM actions WHERE user_id = ? AND kind = 'order'", ex.personId)!.n).toBe(0)
      expect(e.db.get<{ n: number }>('SELECT COUNT(*) n FROM sessions WHERE user_id = ? AND revoked_at IS NULL', ex.personId)!.n).toBe(1)
    } finally { e.db.close() }
  }, 30_000)
})
