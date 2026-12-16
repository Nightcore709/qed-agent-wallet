/**
 * R17 K-FIX-EXAMPLE (the final walk of H18, F1 MAJOR): every record of the example's six months said "₹0.00 was paid", a fund bought "at a NAV of
 * ₹0", a share "at an average of ₹0", and an instruction's page "₹0 used" after six runs: the history's actions carried none of the figures the
 * engine writes on a real action's result (execute.ts). Each past action now carries them, from its own ledger entries and the price recorded
 * for its day, so a record reads what the statement says and an instruction's used-so-far is the sum of its runs. And (F9) the example's words
 * are true: its spending is counted from its opening, with no practice history before its six months, and a monthly payment made on the same
 * day each month is next expected on that day.
 */
import { describe, expect, it } from 'vitest'
import { FakeClock } from './core.ts'
import { Engine } from './engine.ts'
import { openExample } from './example-account.ts'
import { coverageLine } from './spending.ts'
import { SecuritiesProvider } from './securities.ts'
import { subscriptions } from './subscriptions.ts'
import { SyntheticProvider } from './synthetic.ts'

type Row = Record<string, unknown>
const T = '2026-12-16T02:30:00+05:30'

async function example() {
  const clock = new FakeClock(Date.parse(T))
  const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper', presentation: true }, { clock, live: false })
  const syn = new SyntheticProvider(e.ctx.market), sec = new SecuritiesProvider(e.ctx.market)
  syn.seedHistory(clock.now()); sec.seedHistory(clock.now()); syn.tick(clock.now()); sec.tick(clock.now()); e.ctx.market.flush()
  const ex = await openExample(e.ctx, 'paper', { ip: '192.0.2.95', ua: 'test' }, clock.now())
  const opened = e.db.get<{ t: number }>('SELECT created_at t FROM users WHERE id = ?', ex.personId)!.t
  return { e, db: e.db, id: ex.personId, opened, now: clock.now() }
}
/** What left the bank for an action, as the statement shows it: its own entries' bank lines (and, for a share, its fill's). */
const leftBank = (db: Engine['db'], userId: string, actionId: string): bigint => db.all<{ t: string; m: string }>(
  `SELECT p.amount_text t, e.meta_json m FROM postings p JOIN entries e ON e.id = p.entry_id JOIN accounts a ON a.id = p.account_id WHERE e.user_id = ? AND a.code = 'bank'`, userId)
  .filter((r) => (JSON.parse(r.m) as { actionId?: string }).actionId === actionId).reduce((s, r) => s - BigInt(r.t), 0n)

describe('the example\'s past records carry what moved, as the engine records a real action', () => {
  it('each past payment and order says what left the bank (what the statement says), at the price recorded for its day', async () => {
    const s = await example()
    try {
      const past = s.db.all<{ id: string; kind: string; params_json: string; result_json: string }>(`SELECT id, kind, params_json, result_json FROM actions WHERE user_id = ? AND state = 'done' AND created_at < ?`, s.id, s.opened)
      expect(past.length).toBeGreaterThan(60)
      for (const a of past) {
        const r = JSON.parse(a.result_json) as Row, p = JSON.parse(a.params_json) as Row
        // what moved is what left the bank account, to the paisa
        expect(BigInt(String(r.movedPaise)), `${a.kind} ${String(p.payeeName ?? p.instrumentId)}`).toBe(leftBank(s.db, s.id, a.id))
        if (a.kind === 'payment') { expect(r.railState).toBe('settled'); expect(String(r.railReference)).toMatch(/\S/); expect(String(r.movedPaise)).toBe(String(p.amount)) }
        else {
          const fill = s.db.get<{ price: string; qty: number; amount: number; fee: number; tax: number; effective_date: string | null }>('SELECT f.price, f.qty, f.amount, f.fee, f.tax, f.effective_date FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = (SELECT economic_id FROM actions WHERE id = ?)', a.id)!
          expect([r.venueState, r.filledQty, r.filledAmount, r.fees, r.taxes]).toEqual(['filled', String(fill.qty), String(fill.amount), String(fill.fee), String(fill.tax)])
          // the price the record states (its average, or a fund's NAV) is the one recorded for its day
          const fund = String(p.instrumentId).startsWith('amfi:')
          if (fund) expect([r.navPrice, r.navDate]).toEqual([fill.price, fill.effective_date])
          const avg = Number(r.filledAmount) / Number(r.filledQty)
          expect(Math.abs(avg - Number(fill.price) * (fund ? 100 / 1000 : 100))).toBeLessThan(fund ? 0.01 : 1)
        }
      }
    } finally { s.e.db.close() }
  }, 60_000)

  it('an instruction\'s used-so-far is the sum of its runs: the goal\'s set-aside, and each fund\'s purchases', async () => {
    const s = await example()
    try {
      for (const p of s.db.all<{ id: string; kind: string }>(`SELECT id, kind FROM programs WHERE user_id = ? AND kind IN ('goal', 'invest', 'bills')`, s.id)) {
        // what Instructions.tsx usedSoFar adds up: done payments and purchases of the instruction's runs, by their movedPaise
        const used = s.db.all<{ r: string }>(`SELECT result_json r FROM actions WHERE program_id = ? AND state = 'done'`, p.id).reduce((t, x) => t + BigInt(String((JSON.parse(x.r) as Row).movedPaise ?? 0)), 0n)
        const out = s.db.all<{ id: string }>(`SELECT id FROM actions WHERE program_id = ? AND state = 'done'`, p.id).reduce((t, x) => t + leftBank(s.db, s.id, x.id), 0n)
        expect(used, p.kind).toBe(out)
        if (p.kind !== 'invest' || s.db.get(`SELECT 1 FROM runs WHERE program_id = ? AND state = 'done'`, p.id)) expect(used, p.kind).toBeGreaterThan(0n)
      }
      const goal = s.db.get<{ id: string }>(`SELECT id FROM programs WHERE user_id = ? AND kind = 'goal'`, s.id)!.id
      const used = s.db.all<{ r: string }>(`SELECT result_json r FROM actions WHERE program_id = ? AND state = 'done'`, goal).reduce((t, x) => t + Number((JSON.parse(x.r) as Row).movedPaise ?? 0), 0)
      expect(used).toBe(6_000_000)
    } finally { s.e.db.close() }
  }, 60_000)

  it('F9: its spending is counted from its opening with no practice history before it; its rent is next expected on the 2nd', async () => {
    const s = await example()
    try {
      const c = coverageLine(s.db, s.id, 'Asia/Kolkata')
      expect(c.history).toEqual([])
      expect(c.short).toBe('Counts QED payments and paper-bank entries from 16 Jun.')
      const rent = subscriptions(s.db, s.id, s.now).find((x) => x.payeeName === 'Sunrise Apartments')!
      expect(new Date(rent.lastPaid + 19_800_000).toISOString().slice(0, 10)).toBe('2026-12-02')
      expect(new Date(rent.nextExpected + 19_800_000).toISOString().slice(0, 10)).toBe('2027-01-02')
      const meera = subscriptions(s.db, s.id, s.now).find((x) => x.payeeName === 'Meera Nair')!
      expect(new Date(meera.nextExpected + 19_800_000).toISOString().slice(0, 10)).toBe('2026-12-20')
    } finally { s.e.db.close() }
  }, 60_000)
})
