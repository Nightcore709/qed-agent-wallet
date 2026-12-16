/**
 * R17 K-EXAMPLE (the owner, 16 Dec 2026: "have it like someone used it properly end to end for 6 months"): the example opens as a
 * household that has used QED for six months. Its salary arrives every month; rent, electricity, phone and internet are paid as bills
 * by its bills instruction; the card is spent on and paid in full every month; both loans take their instalments; monthly investing
 * instructions buy five funds and three shares, each at the price recorded for its own day; the goal "Holiday in Kerala" is set aside
 * month by month; the fixed deposit is there from the opening. The books, the receipts and the register still verify, the start stays
 * fast, and its payees were added at the opening, so the first-payment caution and the new-payee wait apply only to one added today.
 *
 * Every stack here is in memory with a clock the test sets and the installation's own synthetic feed: no port, no network.
 */
import { describe, expect, it } from 'vitest'
import { FakeClock } from './core.ts'
import { Engine } from './engine.ts'
import { openExample } from './example-account.ts'
import { EXAMPLE_GOAL, EXAMPLE_MONTHS } from './example-months.ts'
import { balance, verifyLedger } from './ledger.ts'
import { firstPaymentCaution } from './new-payee.ts'
import { addPayee, previewAction } from './owner.ts'
import { verifyChain } from './receipts.ts'
import { registerChecks } from './register-tick.ts'
import { SecuritiesProvider } from './securities.ts'
import { SyntheticProvider } from './synthetic.ts'
import { holdings } from './valuation.ts'
import { homeView, listActions } from './views.ts'

type Row = Record<string, unknown>

function stack(istTime: string) {
  const clock = new FakeClock(Date.parse(istTime))
  const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper', presentation: true }, { clock, live: false })
  const syn = new SyntheticProvider(e.ctx.market), sec = new SecuritiesProvider(e.ctx.market)
  syn.seedHistory(clock.now()); sec.seedHistory(clock.now())
  const feed = (): void => { syn.tick(clock.now()); sec.tick(clock.now()); e.ctx.market.flush() }
  feed()
  const passes = async (seconds = 15): Promise<void> => { for (let i = 0; i < seconds; i++) { await e.tick(); clock.advance(1000); feed() } }
  return { e, db: e.db, clock, passes, close: () => e.db.close() }
}
const months = (rows: { t: number }[]): string[] => [...new Set(rows.map((r) => new Date(r.t + 19_800_000).toISOString().slice(0, 7)))].sort()

describe('the example opens with six months of life', () => {
  it('salary, bills, card, instalments, monthly investing into five funds and three shares, the goal month by month; the books verify; fast', async () => {
    const s = stack('2026-12-15T10:00:00+05:30') // a Tuesday
    try {
      const t0 = performance.now()
      const ex = await openExample(s.e.ctx, 'paper', { ip: '192.0.2.80', ua: 'test' }, s.clock.now())
      const took = performance.now() - t0
      expect(took).toBeLessThan(3000)
      await s.passes()
      const id = ex.personId, db = s.db
      // the household opened six months ago, its fixed deposit with it
      const opening = db.get<{ t: number }>(`SELECT effective_ts t FROM entries WHERE user_id = ? AND ref = 'opening'`, id)!
      expect(new Date(opening.t + 19_800_000).toISOString().slice(0, 10)).toBe('2026-06-15')
      expect(balance(db, id, 'fd')).toBe(180_000_000n)
      // a salary in each of the six months, and both instalments in each
      const salaries = db.all<{ t: number }>(`SELECT effective_ts t FROM entries WHERE user_id = ? AND kind = 'income-salary'`, id)
      expect(months(salaries)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'])
      expect(db.get<{ n: number }>(`SELECT COUNT(*) n FROM entries WHERE user_id = ? AND kind = 'loan-instalment'`, id)!.n).toBe(2 * EXAMPLE_MONTHS)
      // rent, phone, internet and electricity paid as bills by the bills instruction, each month, each with its receipt
      const acts = listActions(db, id, { limit: 300, now: s.clock.now() })
      const bills = acts.filter((a) => a.kind === 'payment' && (a.params as Row).purpose === 'bill' && a.state === 'done')
      for (const who of ['Sunrise Apartments', 'Airtel Postpaid', 'ACT Fibernet', 'BESCOM Electricity']) expect(bills.filter((a) => (a.params as Row).payeeName === who).length).toBeGreaterThanOrEqual(5)
      expect(bills.every((a) => a.origin === 'program' && !!a.receiptId)).toBe(true)
      // card spending every month, and the card paid in full each month by the household's own approved payment
      const card = acts.filter((a) => a.kind === 'payment' && (a.params as Row).purpose === 'card' && a.state === 'done')
      expect(card.length).toBe(EXAMPLE_MONTHS)
      expect(card.every((a) => a.origin === 'owner' && db.get<{ method: string }>('SELECT method FROM approvals WHERE id = ?', String(a.approvalId))?.method === 'example')).toBe(true)
      expect(new Set(db.all<{ ref: string }>(`SELECT ref FROM entries WHERE user_id = ? AND kind = 'card-purchase'`, id).map((r) => r.ref.slice(5, 12))).size).toBe(EXAMPLE_MONTHS + 1)
      // monthly investing: five funds and three shares held, each bought at the price recorded for its day, each with its gain or loss
      const held = holdings(db, s.e.ctx.market, id, s.clock.now()).filter((h) => BigInt(h.qtyAtomsText) > 0n)
      const funds = held.filter((h) => h.kind === 'mutual_fund').map((h) => h.instrumentId), shares = held.filter((h) => h.kind === 'equity').map((h) => h.instrumentId)
      expect(funds).toEqual(expect.arrayContaining(['amfi:120716', 'amfi:122639', 'amfi:119788', 'amfi:148381', 'amfi:118701']))
      expect(shares.sort()).toEqual(['xchg:HDFCBANK', 'xchg:RELIANCE', 'xchg:TCS'])
      for (const h of held) { expect(h.value).toBeGreaterThan(0); expect(h.cost).toBeGreaterThan(0) }
      const sipRuns = db.all<{ t: number }>(`SELECT r.due_at t FROM runs r JOIN programs p ON p.id = r.program_id WHERE r.user_id = ? AND p.kind = 'invest' AND r.state = 'done'`, id)
      expect(months(sipRuns).length).toBe(EXAMPLE_MONTHS)
      for (const f of db.all<{ instrument_id: string; effective_date: string; price: string }>(`SELECT instrument_id, effective_date, price FROM pv_fills WHERE user_id = ? AND ts < ?`, id, s.clock.now() - 86_400_000)) {
        expect(db.get<{ value: string }>('SELECT value FROM daily_values WHERE instrument_id = ? AND value_date = ?', f.instrument_id, f.effective_date)?.value).toBe(f.price)
      }
      // the goal, signed at the opening, set aside month by month: six contributions of its monthly figure, on track
      const goal = db.get<{ id: string }>(`SELECT id FROM programs WHERE user_id = ? AND kind = 'goal' AND state = 'active'`, id)!
      const goalPays = acts.filter((a) => a.kind === 'payment' && (a.params as Row).goalId === goal.id && a.state === 'done')
      expect(goalPays.length).toBe(EXAMPLE_MONTHS)
      expect(goalPays.every((a) => (a.params as Row).amount === '1000000')).toBe(true)
      expect(balance(db, id, `goal:${goal.id}`)).toBe(BigInt(EXAMPLE_MONTHS) * 1_000_000n)
      expect(EXAMPLE_GOAL.target).toBe(12_000_000)
      // no instruction has a run waiting from the past: each one's next run is after now
      for (const p of db.all<{ next_due_at: number | null }>(`SELECT next_due_at FROM programs WHERE user_id = ? AND state = 'active'`, id)) if (p.next_due_at !== null) expect(p.next_due_at).toBeGreaterThan(s.clock.now())
      // Home and the statement read it: net worth positive, and the bank never below zero (the books' own check)
      const home = homeView(db, s.e.ctx.market, id, s.clock.now()) as { overview: { netWorth: number; holdingsValue: number } }
      expect(home.overview.holdingsValue).toBeGreaterThan(0)
      expect(home.overview.netWorth).toBeGreaterThan(0)
      // the books, the receipt chain and the register verify
      expect(verifyLedger(db, id)).toEqual([])
      expect(verifyChain(db, id)).toMatchObject({ ok: true })
      expect(registerChecks(db, s.clock.now()).ok).toBe(true)
    } finally { s.close() }
  })

  it('its payees were added at the opening and paid before; a payee added today still waits its first 24 hours', async () => {
    const s = stack('2026-12-15T10:00:00+05:30')
    try {
      const ex = await openExample(s.e.ctx, 'paper', { ip: '192.0.2.81', ua: 'test' }, s.clock.now())
      await s.passes()
      const id = ex.personId, db = s.db, now = s.clock.now()
      const opening = db.get<{ t: number }>(`SELECT effective_ts t FROM entries WHERE user_id = ? AND ref = 'opening'`, id)!.t
      for (const p of db.all<{ created_at: number; handle: string }>('SELECT created_at, handle FROM payees WHERE user_id = ?', id)) { expect(p.created_at).toBe(opening); expect(now - p.created_at).toBeGreaterThan(150 * 86_400_000) }
      // Meera Nair has been paid before: no "Added today, and never paid before", and a larger payment to her does not wait
      expect(firstPaymentCaution(db, id, 'meera.nair@upi', now)).toBeNull()
      const meera = db.get<{ id: string }>('SELECT id FROM payees WHERE user_id = ? AND handle = ?', id, 'meera.nair@upi')!.id
      expect(JSON.stringify(await previewAction(s.e.ctx, id, { kind: 'payment', purpose: 'spend', payeeId: meera, amount: 2_000_000 }))).not.toMatch(/was added today|not before/)
      // a payee added today: the first-payment caution and the 24-hour wait above the household's amount
      const ravi = addPayee(db, id, { name: 'Ravi Kumar', handle: 'ravi.kumar@upi', category: 'family' }, now)
      expect(firstPaymentCaution(db, id, 'ravi.kumar@upi', now)).toMatch(/^Added today, and never paid before\./)
      const pv = await previewAction(s.e.ctx, id, { kind: 'payment', purpose: 'spend', payeeId: ravi.id, amount: 2_000_000 })
      expect(JSON.stringify(pv)).toMatch(/is sent at .*, not before: Ravi Kumar was added today/)
    } finally { s.close() }
  })
})
