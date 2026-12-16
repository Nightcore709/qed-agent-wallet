/**
 * R17 round K (the cross-browser walk of H18, F1 MAJOR): every evidence case of the example's six months failed with HTTP 500 ("Provided value
 * cannot be bound to SQLite parameter 2"), and each past record listed its ledger entries as "[object Object]": the history wrote a receipt's
 * ledgerEntries as {id, ref} objects, where the engine (execute.ts, goals.ts) writes the entries' numbers, which evidence.ts and Record.tsx read.
 * A past receipt now lists its entries by number, as a real one does, so its case opens and its record names its entries.
 */
import { describe, expect, it } from 'vitest'
import { FakeClock } from './core.ts'
import { Engine } from './engine.ts'
import { assembleCase } from './evidence.ts'
import { openExample } from './example-account.ts'
import { SecuritiesProvider } from './securities.ts'
import { SyntheticProvider } from './synthetic.ts'

const T = '2026-12-16T03:40:00+05:30'

async function example() {
  const clock = new FakeClock(Date.parse(T))
  const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper', presentation: true }, { clock, live: false })
  const syn = new SyntheticProvider(e.ctx.market), sec = new SecuritiesProvider(e.ctx.market)
  syn.seedHistory(clock.now()); sec.seedHistory(clock.now()); syn.tick(clock.now()); sec.tick(clock.now()); e.ctx.market.flush()
  const ex = await openExample(e.ctx, 'paper', { ip: '192.0.2.96', ua: 'test' }, clock.now())
  const opened = e.db.get<{ t: number }>('SELECT created_at t FROM users WHERE id = ?', ex.personId)!.t
  return { e, db: e.db, id: ex.personId, opened, now: clock.now() }
}

describe('the example\'s past receipts name their ledger entries as a real receipt does', () => {
  it('every past receipt lists its entries by number, and each number is one of the household\'s entries', async () => {
    const s = await example()
    try {
      const past = s.db.all<{ body_json: string }>(`SELECT r.body_json FROM actions a JOIN receipts r ON r.id = a.receipt_id WHERE a.user_id = ? AND a.created_at < ?`, s.id, s.opened)
      expect(past.length).toBeGreaterThan(60)
      const seqs = new Set(s.db.all<{ seq: number }>('SELECT seq FROM entries WHERE user_id = ?', s.id).map((r) => Number(r.seq)))
      for (const r of past) {
        const entries = (JSON.parse(r.body_json) as { ledgerEntries?: unknown }).ledgerEntries
        expect(Array.isArray(entries) && entries.length > 0).toBe(true)
        for (const n of entries as unknown[]) {
          expect(Number.isInteger(n)).toBe(true)
          expect(seqs.has(n as number)).toBe(true)
        }
      }
    } finally { s.e.db.close() }
  })

  it('the evidence case of a past run opens, with its ledger entries and the balances they changed', async () => {
    const s = await example()
    try {
      const runs = s.db.all<{ run_id: string; kind: string }>(`SELECT run_id, kind FROM actions WHERE user_id = ? AND created_at < ? AND run_id IS NOT NULL ORDER BY created_at`, s.id, s.opened)
      expect(runs.length).toBeGreaterThan(60)
      const pick = [runs[0]!, runs.find((r) => r.kind === 'order')!, runs[runs.length - 1]!]
      for (const r of pick) {
        const c = await assembleCase({ db: s.db, workspaceId: s.id, vault: null, now: s.now }, `run.${r.run_id}`)
        const s5 = c.sections['5'] as unknown as { entries: { seq: number }[]; balances: unknown[] }
        expect(s5.entries.length).toBeGreaterThan(0)
        expect(s5.balances.length).toBeGreaterThan(0)
      }
    } finally { s.e.db.close() }
  })
})
