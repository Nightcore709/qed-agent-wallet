/**
 * R15 FIN-B review of the boundary's round 3 (claude/r15-us c18b721d, merged e40ccc58), 28 Nov 2026: D-241 (a public start refused
 * over holdings of a denied market) against a public installation's own practice trades, and fill provenance (server/fill-provenance.ts)
 * read over HTTP from the real API started as a public installation. A same-model-family reviewer's tests; a FINDING fails until fixed.
 * In process; each run's database in its own temporary folder; a loopback port the system chooses; scripted prices only; no network.
 *
 *   npx vitest run server/boundary-r4.r15-review.test.ts --maxWorkers=1
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { declareDeployment } from './deployment.ts'
import { instrumentsPricedByDenied } from './fill-provenance.ts'
import { openSession } from './passkeys.ts'
import { freePort } from './r15-review-ports.ts'
import { SyntheticProvider } from './synthetic.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { ownerOrder } from './us-test-helpers.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it copies the store with SQLite\'s VACUUM INTO and starts an API on the copy')

const ORIGIN = 'https://qed.example.test'
const PUBLIC = { QED_PUBLIC_ORIGIN: ORIGIN }
const BTC = 'coindcx:BTCINR'
const starts = (k: Kit, env: Record<string, string>): string => { try { declareDeployment(k.db, 'engine', env, () => undefined); return 'starts' } catch (e) { return `refused: ${(e as Error).message.slice(0, 200)}` } }
const buy = (k: Kit, eid: string, amount = '1000000') => ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: eid, params: { instrumentId: BTC, side: 'buy', type: 'market', purpose: 'manual', amount, maxSlippageBps: 200 } as never })

describe('D-241 against a public installation\'s own trades at the stand-in price', () => {
  it('FINDING BR1 (High, availability): a public installation that started empty, where a household bought Bitcoin at the generated price, starts again', async () => {
    const k = makeKit({ user: true })
    expect(starts(k, PUBLIC)).toBe('starts') // an empty public installation starts
    // what its engine does for the denied market: the stand-in feed (engine.ts), here on the kit's market
    const stand = new SyntheticProvider(k.market, { only: new Set(['coindcx']) })
    stand.seedHistory(k.clock.now()); stand.tick(k.clock.now())
    expect(k.market.book(BTC)?.provider).toMatch(/synthetic/)
    buy(k, 'pub-1'); await settle(k, 4)
    const provider = k.db.get<{ b: string }>("SELECT s.body_json b FROM pv_fills f JOIN snapshots s ON s.id = f.snapshot_id WHERE f.user_id = ?", k.userId)?.b ?? ''
    expect(provider).toMatch(/synthetic/) // the trade was priced by the generator, on this installation
    // its next restart (a deploy, a crash): the holding is of a market it may not show, though no real price ever touched it
    expect(starts(k, PUBLIC)).toBe('starts')
  }, 60_000)

  it('BR2: such a fill is not marked "priced by a denied source" (unknown marks only a fill with no recorded provider)', async () => {
    const k = makeKit()
    const stand = new SyntheticProvider(k.market, { only: new Set(['coindcx']) })
    stand.seedHistory(k.clock.now()); stand.tick(k.clock.now())
    buy(k, 'pub-2'); await settle(k, 4)
    expect([...instrumentsPricedByDenied(k.db, k.userId, PUBLIC).keys()]).toEqual([])
    // a fill with no snapshot at all (a release-12 style row) is marked: conservative
    k.db.run('UPDATE pv_fills SET snapshot_id = NULL WHERE user_id = ?', k.userId)
    expect([...instrumentsPricedByDenied(k.db, k.userId, PUBLIC).keys()]).toEqual([BTC])
  }, 60_000)
})

describe('fill provenance over HTTP: a household whose Bitcoin was bought and sold at CoinDCX prices, on a public installation', () => {
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('the lab, the institutional report, the tax statement, Home and Grow send no figure of those fills', async () => {
    const k = makeKit()
    // a real provider's book (CoinDCX), with prices no other source of this test writes
    k.market.setBook({ instrumentId: BTC, bids: [{ price: '6543200', qty: '0.5' }], asks: [{ price: '6543210', qty: '0.5' }], sourceTs: k.clock.now(), recvTs: k.clock.now(), provider: 'coindcx' } as never)
    k.market.update({ instrumentId: BTC, type: 'bid', price: '6543200', sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'coindcx' } as never)
    k.market.update({ instrumentId: BTC, type: 'ask', price: '6543210', sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'coindcx' } as never)
    buy(k, 'cdx-buy'); await settle(k, 4)
    const units = k.db.get<{ t: string }>("SELECT b.amount_text t FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = ?", k.userId, `pos:${BTC}`)!.t
    k.clock.advance(60_000)
    k.market.setBook({ instrumentId: BTC, bids: [{ price: '6612340', qty: '0.5' }], asks: [{ price: '6612350', qty: '0.5' }], sourceTs: k.clock.now(), recvTs: k.clock.now(), provider: 'coindcx' } as never)
    for (const [t, p] of [['bid', '6612340'], ['ask', '6612350']] as const) k.market.update({ instrumentId: BTC, type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'coindcx' } as never)
    ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'cdx-sell', params: { instrumentId: BTC, side: 'sell', type: 'market', purpose: 'manual', qty: units, maxSlippageBps: 200 } as never })
    await settle(k, 4)
    const held = k.db.get<{ t: string }>("SELECT b.amount_text t FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = ?", k.userId, `pos:${BTC}`)?.t ?? '0'
    const sell = k.db.get<{ state: string; error: string | null; policy_json: string }>("SELECT state, error, policy_json FROM actions WHERE economic_id = 'cdx-sell'")
    expect(held, `sell ${sell?.state}: ${sell?.error ?? ''} ${(sell?.policy_json ?? '').slice(0, 300)}`).toBe('0') // sold out: D-241 does not refuse the start
    // the stored rows go as the purge removes them (harness write, labelled: the purge's own path is tested in price-rights PR4)
    k.market.flush(); for (const t of ['quotes', 'quote_history', 'daily_values']) k.db.run(`DELETE FROM ${t}`)
    const dir = mkdtempSync(join(tmpdir(), 'qed-r15-br3-')), path = join(dir, 'qed.db')
    k.db.exec(`VACUUM INTO '${path}'`)
    const port = await freePort(), was = { ...process.env }
    Object.assign(process.env, PUBLIC, { QED_TEST_STACK: '1' })
    const api = startApi(loadConfig({ QED_DB: path, QED_API_PORT: String(port), ...PUBLIC, QED_AI_PROVIDER: 'none', QED_TEST_STACK: '1', QED_REQUESTS_PER_MINUTE: '100000' }))
    try {
      const s = openSession(api.ctx.db, k.userId, { ua: 'r15-review', method: 'password', credentialId: null }, Date.now()) // a session for the owner (harness write, labelled)
      const get = (p: string) => new Promise<{ status: number; text: string }>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path: p, method: 'GET', headers: { host: 'qed.example.test', cookie: `${loadConfig({ ...PUBLIC }).cookieName}=${s.token}` } }, (res) => { let t = ''; res.on('data', (d) => (t += d)); res.on('end', () => resolve({ status: res.statusCode ?? 0, text: t })) })
        req.on('error', reject); req.end()
      })
      const FIGS = ['6543210', '65,43,210', '6612340', '66,12,340', '6543200', '6612350']
      const paths = ['/api/lab', '/api/desk/report', '/api/tax', '/api/home', '/api/grow/returns']
      const seen: Record<string, { status: number; figures: string[] }> = {}
      for (const p of paths) { const r = await get(p); seen[p] = { status: r.status, figures: FIGS.filter((f) => r.text.includes(f)) } }
      // the control: the owner's own records of the trade keep its figures (Q-111, D-232), so the figures do reach HTTP where they may
      const own = await get('/api/data/export')
      seen['/api/data/export (control)'] = { status: own.status, figures: FIGS.filter((f) => own.text.includes(f)) }
      console.log(`BR3 over HTTP: ${JSON.stringify(seen)}`)
      expect(seen['/api/data/export (control)']!.figures.length, 'control: the export carries the trade').toBeGreaterThan(0)
      delete seen['/api/data/export (control)']
      expect(Object.values(seen).every((v) => v.status === 200 || v.status === 404), JSON.stringify(seen)).toBe(true)
      expect(Object.entries(seen).filter(([, v]) => v.figures.length).map(([p, v]) => `${p}: ${v.figures.join(', ')}`)).toEqual([])
    } finally { api.close(); process.env = was; rmSync(dir, { recursive: true, force: true }) }
  }, 120_000) })
})
