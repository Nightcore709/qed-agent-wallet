/**
 * D-232 (a): every view worked out afresh on a request is a new computation. On a public installation, a household with a fill priced by a source
 * the installation may not display (here a crypto buy and sale filled against a book whose provider is not one it may use, and an Indian ETF whose
 * fill is relabelled to CoinDCX) gets, in the lab, the institutional report, the tax statement and its reconciliation, the benchmark comparison and the
 * returns, no line from it, a "not shown" entry that says so, and totals that skip it (never zero). On the owner's own local review every view shows it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { compare, EQUAL_WEIGHT } from './benchmark.ts'
import { instrumentsPricedByDenied, PRICED_BY_DENIED, TOTALS_SKIP } from './fill-provenance.ts'
import { clientReport } from './institutional.ts'
import { labBooks } from './lab.ts'
import { reconcileTax, taxStatement } from './tax.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { securityReturnsView } from './us-returns-data.ts'
import { ownerOrder } from './us-test-helpers.ts'
import { holdings } from './valuation.ts'

const PUBLIC = 'https://qed.example.test'
afterEach(() => { delete process.env.QED_PUBLIC_ORIGIN })
const BTC = 'coindcx:BTCINR', ETF = 'xchg:NIFTYBEES'
async function household(): Promise<Kit> {
  const k = makeKit(); k.btc(6_600_000)
  k.book(BTC, [['6599000', '0.5'], ['6598000', '0.5']], [['6601000', '0.5'], ['6602000', '0.5']])
  ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'b1', params: { instrumentId: BTC, side: 'buy', type: 'market', purpose: 'manual', amount: '500000', maxSlippageBps: 100 } as never })
  await settle(k, 6)
  k.clock.advance(120_000); k.btc(6_700_000); k.book(BTC, [['6699000', '0.5']], [['6701000', '0.5']])
  const qty = String(k.db.get<{ q: string }>(`SELECT CAST(amount_sum(qty) AS TEXT) q FROM pv_fills WHERE side = 'buy'`)!.q)
  ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 's1', params: { instrumentId: BTC, side: 'sell', type: 'market', purpose: 'manual', qty: String(Math.floor(Number(qty) / 2)), maxSlippageBps: 100 } as never })
  await settle(k, 6)
  k.quote(ETF, 'bid', '99.95'); k.quote(ETF, 'ask', '100.05')
  ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-exchange', economicId: 'e1', params: { instrumentId: ETF, side: 'buy', type: 'market', purpose: 'manual', amount: '1000000' } as never })
  await settle(k, 6)
  k.db.run(`UPDATE snapshots SET body_json = json_set(body_json, '$.provider', 'synthetic-markets') WHERE instrument_id = ?`, ETF) // the ETF's fill is generated here: allowed
  return k
}
const hs = (k: Kit) => holdings(k.db, k.market, k.userId, k.clock.now())

describe('views worked out afresh, over a fill priced by a source this installation may not display', () => {
  it('local review: every view shows the crypto holding, its realised gain and its charges', async () => {
    const k = await household()
    expect(instrumentsPricedByDenied(k.db, k.userId).size).toBe(0)
    expect(labBooks(k.ctx, k.userId, k.clock.now()).holdings.map((h) => h.instrumentId)).toContain(BTC)
    expect(taxStatement(k.db, k.userId, k.clock.now()).years.length).toBeGreaterThan(0)
    expect(clientReport(k.ctx, k.userId, 90, k.clock.now()).holdings.map((h) => h.instrumentId)).toContain(BTC)
  })
  it('public: the one function names the instrument; the lab, the institutional report, the tax statement, the benchmark and the returns leave it out and say so', async () => {
    const k = await household()
    process.env.QED_PUBLIC_ORIGIN = PUBLIC
    expect([...instrumentsPricedByDenied(k.db, k.userId).keys()]).toEqual([BTC]) // the ETF's fill is generated here
    const now = k.clock.now()
    // lab
    const lab = labBooks(k.ctx, k.userId, now)
    expect(lab.holdings.map((h) => h.instrumentId)).not.toContain(BTC); expect(lab.holdings.map((h) => h.instrumentId)).toContain(ETF)
    expect(lab.books.notShown).toEqual([{ instrumentId: BTC, name: expect.stringContaining('Bitcoin'), why: `${PRICED_BY_DENIED}. ${TOTALS_SKIP}` }])
    // institutional report
    const rep = clientReport(k.ctx, k.userId, 90, now) as { holdings: { instrumentId: string }[]; notShown?: { instrumentId: string }[] }
    expect(rep.holdings.map((h) => h.instrumentId)).not.toContain(BTC); expect(rep.notShown?.map((n) => n.instrumentId)).toEqual([BTC])
    // tax statement and its reconciliation: no line, charge or deduction from the denied sale; the books still reconcile on what is shown
    const stmt = taxStatement(k.db, k.userId, now)
    expect(stmt.years.flatMap((y) => y.lines)).toEqual([])
    expect(stmt.assumptions.join(' ')).toMatch(/Not shown: .*Bitcoin.*priced by a source this installation may not display\)\. Totals leave these out; they are not counted as zero/)
    expect(reconcileTax(k.db, k.userId, stmt)).toMatchObject({ ok: true })
    // the response bodies, not the screens: the denied fill's cost figure is not in any of them
    const cost = k.db.get<{ c: string }>("SELECT CAST(cost AS TEXT) c FROM lots WHERE instrument_id = ? ORDER BY opened_at LIMIT 1", BTC)!.c
    const j = (v: unknown): string => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))
    for (const [name, body] of [['lab', j(lab)], ['institutional', j(rep)], ['tax', j(stmt)]] as const) expect(body, `${name} body carries the denied fill's cost ${cost}`).not.toMatch(new RegExp(`[:\\[,"]${cost}[,}\\]"]`))
    // benchmark comparison
    const cmp = compare(k.db, k.userId, hs(k), EQUAL_WEIGHT, now)
    expect(cmp.notShown?.map((n) => n.instrumentId)).toEqual([BTC])
    // returns (Indian desks): the ETF is allowed and shown; nothing of the crypto is in them
    const ret = securityReturnsView(k.db, k.market, k.userId, now) as { holdings: { instrumentId: string }[]; notShown?: unknown[] }
    expect(ret.holdings.map((h) => h.instrumentId)).toEqual([ETF]); expect(ret.notShown).toHaveLength(1)
  })
  it('public: when the ETF fill is the denied one, the returns leave it out and say so', async () => {
    const k = await household()
    k.db.run(`UPDATE snapshots SET body_json = json_set(body_json, '$.provider', 'coindcx') WHERE instrument_id = ?`, ETF)
    process.env.QED_PUBLIC_ORIGIN = PUBLIC
    const ret = securityReturnsView(k.db, k.market, k.userId, k.clock.now()) as { holdings: unknown[]; notShown?: { instrumentId: string }[] }
    expect(ret.holdings).toEqual([]); expect(ret.notShown?.map((n) => n.instrumentId).sort()).toEqual([BTC, ETF].sort())
  })
})
