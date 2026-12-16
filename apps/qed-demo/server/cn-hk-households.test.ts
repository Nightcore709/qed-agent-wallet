/**
 * Households of every home currency on the China and Hong Kong desk: INR, USD, CNH, CNY and HKD. Each household's figures are in its own
 * currency; what is not open to it is closed and said so; the symbol "¥" is never printed bare (CNY and JPY share it); rounding is
 * currency-specific; and two households in different currencies working at once do not alter one another's balances, orders, fills,
 * accounting or receipts (the isolation test the mandate asks for, extending server/d265-tick-scope.test.ts with this desk).
 */
import { describe, expect, it } from 'vitest'
import { CnhkDesk, type OrderTermsIn } from './cn-hk-desk.ts'
import { cnhkView } from './cn-hk-api.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { homeContextFaults, inHomeCurrency, inServerScope, resetHomeContextFaults } from './home-currency.ts'
import { balance, heldAmount, verifyLedger } from './ledger.ts'
import { makeKit } from './testkit.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { costsFor } from '../shared/cnhk/costs.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { zonedInstant } from '../shared/zone.ts'
import type { Ctx } from './types.ts'

const at = (d: string, t: string): number => zonedInstant(d, t, ZONE)
const L = (c: string) => LISTINGS.find((l) => l.code === c)!
class Feed implements PriceFeed {
  held(): boolean { return false }
  quote(id: string, now: number): CnhkQuote | null {
    const px: Record<string, [string, string, string]> = { 'lst:XHKG:2800': ['24.98', '25.02', '25.00'], 'lst:XHKG:700': ['479.60', '479.80', '480.00'], 'lst:XSHG:601318': ['49.99', '50.01', '50.00'], 'lst:XHKG:80016': ['9.99', '10.00', '10.00'] }
    const x = px[id]; return x ? { listingId: id, bid: parsePx(x[0])!, ask: parsePx(x[1])!, last: parsePx(x[1])!, prevClose: parsePx(x[2])!, bidSize: 1_000_000n, askSize: 1_000_000n, provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } : null
  }
}
const T = (route: string, code: string, side: string, qty: number, limit: string): OrderTermsIn => ({ route, listingId: L(code).id, side, type: 'limit', qty: String(qty), limitPrice: limit })
const START = at('2026-11-30', '10:00')
function world() {
  const k = makeKit({ start: START, profile: { line: 3_000_000 } })
  const feed = new Feed(); const desk = new CnhkDesk(k.db, k.clock, k.market, feed)
  const mk = (id: string, home: string, bank: number): string => {
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, id, id, 'x', k.clock.now())
    openHousehold(k.db, id, { ...DEFAULT_OPENING, bank, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, { homeCurrency: home as never, line: 0 }, k.clock.now())
    return id
  }
  return { k, feed, desk, mk }
}
const place = (k: ReturnType<typeof world>['k'], desk: CnhkDesk, userId: string, t: OrderTermsIn) => { const s = desk.prepare(userId, t); if (!s.approval) throw new Error(`${s.refusal?.code}: ${s.refusal?.text}`); approveWithPasskey(k.db, userId, s.approval.id, k.clock.now()); return desk.place(userId, s.approval.id) }
type V = { home: string; listings: { code: string; open: boolean; closedWhy: string | null }[] }
const open = (w: ReturnType<typeof world>, userId: string): string[] => (cnhkView({ ...w.k.ctx, db: w.k.db } as Ctx, userId) as unknown as V).listings.filter((l) => l.open).map((l) => l.code)

describe('which markets each home currency may use', () => {
  const w = world()
  const ids = { INR: w.k.userId, USD: w.mk('u_usd', 'USD', 5_000_000), CNH: w.mk('u_cnh', 'CNH', 50_000_000), CNY: w.mk('u_cny', 'CNY', 50_000_000), HKD: w.mk('u_hkd', 'HKD', 50_000_000) }
  it('INR: every listing is open (rupees are converted at the paper FX desk first)', () => { expect(open(w, ids.INR)).toHaveLength(16) })
  it('HKD: only the Hong Kong dollar listings; CNH: only the listings settled in CNH (Northbound and the RMB counter)', () => {
    expect(open(w, ids.HKD).sort()).toEqual(['16', '2800', '5', '700', '941'])
    expect(open(w, ids.CNH).sort()).toEqual(['000010', '000333', '159919', '200725', '300750', '510300', '510800', '600519', '601318', '688981', '80016'])
  })
  it('USD and CNY: nothing is open, with the reason, and an order is refused (CNY is the mainland domestic currency, which no household uses)', () => {
    for (const u of [ids.USD, ids.CNY]) {
      expect(open(w, u)).toEqual([])
      const s = w.desk.prepare(u, T('northbound-shanghai', '601318', 'buy', 100, '50.01'), false)
      expect(s.refusal).toMatchObject({ code: 'home-currency' }); expect(s.refusal!.text).toMatch(/never converts one foreign currency into another/)
    }
  })
})

describe('each household\'s figures are in its own currency, the symbol is never bare, and rounding is the currency\'s', () => {
  const w = world()
  const hkd = w.mk('u_hkd', 'HKD', 50_000_000)
  it('an HKD household pays from its bank account in HKD, sees no rupee figure, and the floor counts the money spent in full', async () => {
    const o = place(w.k, w.desk, hkd, T('hk-direct', '2800', 'buy', 500, '25.02')); await w.desk.tick()
    expect(w.desk.get(o.clientRef)!.state).toBe('filled')
    expect(balance(w.k.db, hkd, 'bank')).toBe(50_000_000n - 1_252_358n) // HKD 500,000.00 less 12,510.00 and 13.58 of charges
    expect(w.desk.cash(hkd, 'HKD')).toMatchObject({ settled: 50_000_000n - 1_252_358n, setAside: 0n })
    const s = w.desk.prepare(hkd, T('hk-direct', '2800', 'buy', 500, '25.02'), false)
    expect(s.lines.map((l) => l.label)).not.toContain('In rupees, about')
    expect(s.lines.find((l) => l.label === 'Leaves your balance')!.value).toBe('HKD 12,523.58')
    expect(w.desk.reconcile(hkd)).toEqual({ state: 'reconciled', breaks: [] }); expect(verifyLedger(w.k.db, hkd)).toEqual([])
  })
  it('no figure the desk gives is written with a bare yen sign: CNH and CNY are named by their codes', () => {
    const big = (_k: string, x: unknown): unknown => (typeof x === 'bigint' ? x.toString() : x)
    const v = JSON.stringify(cnhkView(w.k.ctx, w.k.userId)) + JSON.stringify(w.desk.prepare(w.k.userId, T('northbound-shanghai', '601318', 'buy', 100, '50.01'), false), big)
    expect(v).not.toMatch(/[¥￥円]/)
    expect(v).toContain('CNH')
  })
  it('currency-specific rounding: the same gross pays mainland stamp duty to the nearest fen but Hong Kong stamp duty up to the next whole unit', () => {
    const cn = costsFor(L('601318'), 'northbound-shanghai', 'sell', 499_900n, 'CNH').lines.find((l) => l.id === 'cn.stamp')!.amount
    const hk = costsFor(L('700'), 'hk-direct', 'sell', 499_900n, 'HKD').lines.find((l) => l.id === 'hk.stamp')!.amount
    const rmb = costsFor(L('80016'), 'hk-direct', 'sell', 499_900n, 'CNH').lines.find((l) => l.id === 'hk.stamp')!.amount
    expect([cn, hk, rmb]).toEqual([250n, 500n, 500n]) // 249.95 -> 250 (nearest); 499.9 -> 500 (up to 5.00)
  })
  it('the conversion\'s attribution: a rupee household\'s HKD cost is the rupees paid, and an HKD household has none to attribute', async () => {
    const r = world()
    const q = prepareConversion(r.k.ctx, r.k.userId, { sell: 'INR', buy: 'HKD', amount: '20000.00', fixed: 'buy' })
    approveWithPasskey(r.k.db, r.k.userId, q.approvalId, r.k.clock.now()); convertApproved(r.k.ctx, r.k.userId, q.approvalId)
    const { cnhkReturns } = await import('./cn-hk-returns.ts')
    place(r.k, r.desk, r.k.userId, T('hk-direct', '2800', 'buy', 500, '25.02')); await r.desk.tick()
    const rupee = cnhkReturns(r.desk, r.k.db, r.k.market, r.k.userId, r.k.clock.now(), 'HKD') as { total: { inr: { costInr: string; fxInr: string; securityInr: string; gainInr: string } | null } }
    expect(rupee.total.inr).not.toBeNull(); expect(BigInt(rupee.total.inr!.fxInr) + BigInt(rupee.total.inr!.securityInr)).toBe(BigInt(rupee.total.inr!.gainInr))
    const h = cnhkReturns(w.desk, w.k.db, w.k.market, hkd, w.k.clock.now(), 'HKD') as { total: { inr: unknown; costUsd: string } }
    expect(h.total.inr).toBeNull(); expect(h.total.costUsd).toBe('1252358')
  })
})

describe('two households in different currencies working at once do not alter one another', () => {
  it('a rupee household and an HKD household trade the same ETF in one tick, interleaved with a request inside the other\'s context: each ledger, order, fill and receipt is its own', async () => {
    resetHomeContextFaults()
    const w = world()
    const hkd = w.mk('u_hkd', 'HKD', 50_000_000)
    const q = prepareConversion(w.k.ctx, w.k.userId, { sell: 'INR', buy: 'HKD', amount: '20000.00', fixed: 'buy' })
    approveWithPasskey(w.k.db, w.k.userId, q.approvalId, w.k.clock.now()); convertApproved(w.k.ctx, w.k.userId, q.approvalId)
    const rupee = w.k.userId
    const before = { rBank: balance(w.k.db, rupee, 'bank'), rHkd: balance(w.k.db, rupee, 'bank:HKD'), hBank: balance(w.k.db, hkd, 'bank') }
    const a = place(w.k, w.desk, rupee, T('hk-direct', '2800', 'buy', 500, '25.02'))
    const b = place(w.k, w.desk, hkd, T('hk-direct', '2800', 'buy', 500, '25.02'))
    expect(heldAmount(w.k.db, rupee, 'bank:HKD')).toBeGreaterThan(0n); expect(heldAmount(w.k.db, hkd, 'bank')).toBeGreaterThan(0n)
    await inServerScope('request', 'GET /api/cnhk', () => inHomeCurrency('USD', () => w.desk.tick())) // another household's request ticks the desk
    await inServerScope('run', 'the China and Hong Kong desk timer', () => w.desk.tick())
    expect(homeContextFaults()).toEqual([])
    for (const [u, o] of [[rupee, a], [hkd, b]] as const) {
      const rec = w.desk.record(u, o.clientRef) as { state: string; fills: { amount: string; fee: string; entryId: string | null }[] }
      expect(rec.state).toBe('filled'); expect(rec.fills[0]!).toMatchObject({ amount: '1251000', fee: '1358' }) // the same HKD figures for both, in HKD
      expect(rec.fills[0]!.entryId).not.toBeNull()
    }
    expect(w.desk.record(hkd, a.clientRef)).toBeNull(); expect(w.desk.record(rupee, b.clientRef)).toBeNull() // a receipt is only its own household's
    // each household's money moved only on its own accounts, by exactly its own order
    expect(balance(w.k.db, rupee, 'bank')).toBe(before.rBank); expect(balance(w.k.db, rupee, 'bank:HKD')).toBe(before.rHkd - 1_252_358n)
    expect(balance(w.k.db, hkd, 'bank')).toBe(before.hBank - 1_252_358n)
    expect(w.k.db.get('SELECT count(*) n FROM entries WHERE user_id = ? AND LOWER(ref) LIKE LOWER(?)', rupee, 'cnhk:fill:%')).toMatchObject({ n: 1 })
    expect(w.k.db.get('SELECT count(*) n FROM entries WHERE user_id = ? AND LOWER(ref) LIKE LOWER(?)', hkd, 'cnhk:fill:%')).toMatchObject({ n: 1 })
    for (const u of [rupee, hkd]) { expect(w.desk.reconcile(u)).toEqual({ state: 'reconciled', breaks: [] }); expect(verifyLedger(w.k.db, u)).toEqual([]) }
    expect(heldAmount(w.k.db, rupee, 'bank:HKD')).toBe(0n); expect(heldAmount(w.k.db, hkd, 'bank')).toBe(0n)
  })
})

describe('a resting buy refused for the floor says what changed since it was placed (R15-FA-35, the mandate: the refusal identifies what changed)', () => {
  /** A feed whose 2800 price the test moves. */
  class Moving implements PriceFeed {
    ask = '25.02'
    held(): boolean { return false }
    quote(id: string, now: number): CnhkQuote | null { return id === 'lst:XHKG:2800' ? { listingId: id, bid: parsePx('24.00')!, ask: parsePx(this.ask)!, last: parsePx(this.ask)!, prevClose: parsePx('25.00')!, bidSize: 1_000_000n, askSize: 1_000_000n, provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } : null }
  }
  for (const home of ['INR', 'HKD'] as const) {
    it(`${home} household: the price fell from 25.02 to 24.00 and the floor went up, so the fill is refused and the sentence names the price then and now, the worst case then and now and the floor`, async () => {
      const w = world()
      const feed = new Moving(); const desk = new CnhkDesk(w.k.db, w.k.clock, w.k.market, feed)
      let u = w.k.userId
      if (home === 'HKD') u = w.mk('u_hkd', 'HKD', 50_000_000)
      else { const q = prepareConversion(w.k.ctx, u, { sell: 'INR', buy: 'HKD', amount: '20000.00', fixed: 'buy' }); approveWithPasskey(w.k.db, u, q.approvalId, w.k.clock.now()); convertApproved(w.k.ctx, u, q.approvalId) }
      const o = place(w.k, desk, u, T('hk-direct', '2800', 'buy', 500, '24.00'))
      expect((desk.get(o.clientRef)!.meta.floor as { price: string; after: string }).price).toBe('25.02')
      feed.ask = '24.00' // the price falls to the limit, so it could fill
      w.k.db.run(`UPDATE users SET profile_json = json_set(COALESCE(profile_json, '{}'), '$.line', 90000000000) WHERE id = ?`, u)
      await desk.tick()
      const waiting = desk.get(o.clientRef)!
      expect(waiting.filledQty).toBe(0n)
      expect(waiting.meta.lastCode).toBe('floor')
      const text = String(waiting.meta.lastNote)
      expect(text).toMatch(/Since this order was placed, the price of TRACKER FUND OF HONG KONG fell from 25\.02 HKD to 24\.00 HKD/)
      expect(text).toMatch(/that worst case (is unchanged at|fell from|rose from)/)
      expect(text).toMatch(/Your floor went from/)
    })
  }
})
