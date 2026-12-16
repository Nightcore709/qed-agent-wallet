/**
 * R17 round K (the .tech switch, 16 Dec 2026 08:02 IST): the live start refused and nothing was served ("2 households hold 8 instruments whose
 * market it may not show"). Both were example households. The example's months of history book their fills with no snapshot (no provider
 * quoted them: QED made them from this installation's own stored values), and a fill naming no provider was judged DENIED: on a public start,
 * which refused, and in every view that hides a figure priced by a source the installation may not display. An example household's fill that
 * names no provider is QED's own stand-in now; a real household's is still denied, and an example's fill that names a denied provider still is.
 */
import { describe, expect, it } from 'vitest'
import { FakeClock } from './core.ts'
import { deniedHoldingsReport } from './deployment.ts'
import { Engine } from './engine.ts'
import { openExample } from './example-account.ts'
import { instrumentsPricedByDenied } from './fill-provenance.ts'
import { SecuritiesProvider } from './securities.ts'
import { SyntheticProvider } from './synthetic.ts'

const T = '2026-12-16T08:02:00+05:30'
const PUBLIC = { QED_PUBLIC_ORIGIN: 'https://qedwallet.tech', QED_HOST: '0.0.0.0' }

async function example() {
  const clock = new FakeClock(Date.parse(T))
  const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper', presentation: true }, { clock, live: false })
  const syn = new SyntheticProvider(e.ctx.market), sec = new SecuritiesProvider(e.ctx.market)
  syn.seedHistory(clock.now()); sec.seedHistory(clock.now()); syn.tick(clock.now()); sec.tick(clock.now()); e.ctx.market.flush()
  const ex = await openExample(e.ctx, 'paper', { ip: '192.0.2.97', ua: 'test' }, clock.now())
  const held = e.db.all<{ code: string; amount_text: string }>('SELECT a.code, b.amount_text FROM accounts a JOIN balances b ON b.account_id = a.id WHERE a.user_id = ?', ex.personId)
    .filter((r) => r.code.toLowerCase().startsWith('pos:') && r.amount_text !== '0').length
  return { e, db: e.db, id: ex.personId, held, now: clock.now() }
}

describe('an example household does not stop a public start, and a public installation shows its figures', () => {
  it('a public start counts no example household among those holding what it may not show', async () => {
    const s = await example()
    try {
      expect(s.held).toBeGreaterThan(3) // the example holds funds and shares
      expect(deniedHoldingsReport(s.db, PUBLIC)).toEqual({ households: 0, instruments: [], mixed: [] })
    } finally { s.e.db.close() }
  })

  it('no view hides the example\'s figures as priced by a source the installation may not display', async () => {
    const s = await example()
    try {
      expect([...instrumentsPricedByDenied(s.db, s.id, PUBLIC).keys()]).toEqual([])
    } finally { s.e.db.close() }
  })

  it('the same holdings in a real household still refuse a public start and are still hidden (a fill naming no provider is denied)', async () => {
    const s = await example()
    try {
      s.db.run("UPDATE users SET kind = 'person' WHERE id = ?", s.id)
      const r = deniedHoldingsReport(s.db, PUBLIC)
      expect(r.households).toBe(1)
      expect(r.instruments.length).toBeGreaterThan(3)
      expect(instrumentsPricedByDenied(s.db, s.id, PUBLIC).size).toBeGreaterThan(3)
    } finally { s.e.db.close() }
  })

  it('an example\'s fill whose snapshot names a provider the installation may not use is still denied', async () => {
    const s = await example()
    try {
      const f = s.db.get<{ id: string; instrument_id: string }>('SELECT id, instrument_id FROM pv_fills WHERE user_id = ? ORDER BY ts LIMIT 1', s.id)!
      s.db.run('INSERT INTO snapshots (id, ts, instrument_id, kind, body_json) VALUES (?, ?, ?, ?, ?)', 'snap-denied-test', s.now, f.instrument_id, 'nav', JSON.stringify({ provider: 'amfi' }))
      s.db.run('UPDATE pv_fills SET snapshot_id = ? WHERE id = ?', 'snap-denied-test', f.id)
      expect([...instrumentsPricedByDenied(s.db, s.id, PUBLIC).keys()]).toEqual([f.instrument_id])
    } finally { s.e.db.close() }
  })
})
