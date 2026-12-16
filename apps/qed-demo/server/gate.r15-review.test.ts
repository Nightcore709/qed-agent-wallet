/**
 * R15 FIN-A review of b31cf553 (FA-35's words; the sheet against the gate). The harness (two processes over one database) is copied
 * from the lane's server/preview-gate-agree.test.ts so the review runs the same stage. Same-model-family reviewer, not an external
 * audit. SYNTHETIC prices.
 *
 *   npx vitest run server/gate.r15-review.test.ts --maxWorkers=2
 */
import { describe, expect, it } from 'vitest'
import { istInstant } from './core.ts'
import { getAction, stepAllActions } from './execute.ts'
import { getProfile } from './household.ts'
import { inHomeCurrency } from './home-currency.ts'
import { balance } from './ledger.ts'
import { Market } from './market.ts'
import { previewAction, submitApprovedAction } from './owner.ts'
import { decide } from './policy.ts'
import { bookFetcher, SYNTHETIC } from './synthetic.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { Ctx } from './types.ts'
import { worstCase } from './valuation.ts'
import { buildVenues } from './venues.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import type { OrderParams } from './types.ts'
import { buyAtRisk } from './valuation.ts'
import { instrument } from './registry.ts'
import { homeMoneyMinor } from '../shared/home-money.ts'
import { asNumber } from './pg-sql.fixtures.ts'

const USDT = 'coindcx:USDTINR'
const IST = istInstant('2026-11-18', '10:30')
const MID = 86.7066 // the generated best ask is then 86.75, as in QA's run
const BOOK_SENTENCE = (amount: number): string => `The order book as it stands cannot fill a purchase of ${inr(amount)}. Buy less, or wait for the book to deepen.`
const inr = (v: bigint | number): string => homeMoneyMinor(BigInt(v), 'INR')
const paise = (text: string): bigint => BigInt(Math.round(Number(text.replace(/[^\d.]/g, '')) * 100))

interface Stage { k: Kit; api: Ctx; engine: Ctx }
/** The engine's feed, as synthetic.ts writes it for a crypto pair: bid, ask and last, and ten levels a side of 500 USDT in its Market's memory. */
function feed(s: Stage, qty = '500'): void {
  const { k } = s, now = k.clock.now(), f = (v: number): string => v.toFixed(2), half = MID * 0.0005
  for (const [type, price] of [['bid', f(MID - half)], ['ask', f(MID + half)], ['last', f(MID)]] as const) k.market.update({ instrumentId: USDT, type, price, sourceTs: now, precision: 'ms', recvTs: now, provider: SYNTHETIC })
  const level = (i: number, side: 1 | -1) => ({ price: f(MID * (1 + side * 0.0005 * (i + 1))), qty })
  k.market.setBook({ instrumentId: USDT, bids: Array.from({ length: 10 }, (_, i) => level(i, -1)), asks: Array.from({ length: 10 }, (_, i) => level(i, 1)), sourceTs: now, recvTs: now, provider: SYNTHETIC })
  k.market.flush() // the prices reach the database, where the API process reads them; the book stays in the engine's memory
}
/** Two processes over one database: the engine (the kit's Market, fed) and the API (a Market of its own), each with the desk presentation mode builds. */
function stage(room?: bigint): Stage {
  const k = makeKit({ start: IST })
  const apiMarket = new Market(k.db, k.clock)
  const s: Stage = {
    k,
    engine: { db: k.db, clock: k.clock, market: k.market, venues: buildVenues(k.db, k.market, k.clock, bookFetcher(true)) },
    api: { db: k.db, clock: k.clock, market: apiMarket, venues: buildVenues(k.db, apiMarket, k.clock, bookFetcher(true)) },
  }
  feed(s)
  const w = worstCase(k.db, k.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId))
  const line = room === undefined ? 50_000_000 : w.gHat - Number(room)
  k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', ${asNumber(line)}) WHERE id = ?`, line, k.userId)
  return s
}
const tick = async (s: Stage): Promise<void> => { feed(s); await stepAllActions(s.engine); await s.engine.venues.crypto.tick(); await stepAllActions(s.engine); s.k.clock.advance(1000) }
const raw = (amount: number) => ({ kind: 'order', instrumentId: USDT, side: 'buy', type: 'market', amount, maxSlippageBps: 100 })
/** The sheet (API process), then the person's signature, then the gate's own decision on the action that signature makes (engine process), on the same state. */
async function both(s: Stage, amount: number) {
  const { k } = s
  const sheet = await previewAction(s.api, k.userId, raw(amount))
  approveWithPasskey(k.db, k.userId, sheet.approvalId, k.clock.now())
  const action = submitApprovedAction(s.api, k.userId, sheet.approvalId)
  const gate = decide(s.engine, getAction(k.db, action.id)!, k.clock.now())
  const failing = gate.checks.filter((c) => !c.ok)
  const floor = gate.checks.find((c) => c.name === 'worst-case-stays-above-floor')!
  return { sheet, action, gate, failing, floor, said: gate.checks.map((c) => c.detail).join(' | ') }
}
const leavesBank = (sheet: Awaited<ReturnType<typeof previewAction>>): bigint => paise(sheet.lines.find((l) => l.label === 'Leaves your bank')!.value)


describe('sweep: sizes across the book\'s depth and rooms across the floor\'s edge, one verdict and one figure', () => {
  it('24 sizes x 3 rooms (ample; exactly the order\'s own risk; one paisa less): same verdict, same worst case after, same acknowledgement; allowed ones leave the bank what the sheet said', async () => {
    const out: string[] = []
    let rnd = 11; const next = () => { rnd = (rnd * 48271) % 2147483647; return rnd / 2147483647 }
    const sizes = Array.from({ length: 24 }, (_, i) => i < 4 ? [43_590_000, 43_600_000, 43_610_000, 43_650_000][i]! : Math.round(1_000_000 + next() * 59_000_000))
    for (const amount of sizes) {
      const probe = stage()
      const risk = buyAtRisk(probe.k.db, probe.api.market, instrument(probe.k.db, USDT)!, BigInt(amount))
      await previewAction(probe.api, probe.k.userId, raw(amount)) // the API process now holds the book, as the lane's fix does
      const r0 = buyAtRisk(probe.k.db, probe.api.market, instrument(probe.k.db, USDT)!, BigInt(amount))
      for (const room of [100_000_000n, r0.atRisk, r0.atRisk - 1n]) {
        const s = stage(room), { k } = s, bank0 = balance(k.db, k.userId, 'bank')
        const r = await both(s, amount)
        const where = `${inr(amount)} room ${inr(room)} (risk before the sheet ${risk.atRisk}, after ${r0.atRisk})`
        expect(r.failing.length > 0, `${where}: gate ${r.failing.map((c) => c.name + ' ' + c.detail).join(',') || 'allows'}; sheet ${r.sheet.refusal ?? 'allows'}`).toBe(r.sheet.refusal !== undefined)
        expect(r.floor.detail, where).toContain(`after: ${inr(r.sheet.worst.after)}.`)
        expect(r.said, where).not.toMatch(/It no longer does/)
        const below = JSON.parse(r.sheet.document).acknowledged.belowFloor as boolean
        if (!r.failing.length) {
          expect(/Below your floor\. Allowed/.test(r.floor.detail), `${where}: the gate's acknowledgement`).toBe(below)
          for (let i = 0; i < 4; i++) await tick(s)
          expect(bank0 - balance(k.db, k.userId, 'bank'), `${where}: what left the bank`).toBe(leavesBank(r.sheet))
        }
        out.push(r.failing.length ? 'refused' : below ? 'below' : 'clean')
      }
    }
    expect(new Set(out).size, out.join(',')).toBe(3)
  }, 300_000)
})

describe('a process that holds no book', () => {
  // The engine's feed sets its book on every tick, so the window is a decision before the first tick after a restart. What then happens is
  // safe (the desk fetches the book at the fill, fills what it offers, and the fill gate checks the floor on that fill), but D-246 (c)
  // (refuse what the book cannot fill) is skipped, and the sheet and the gate differ.
  it('FINDING R15-FA-44 (Low; no wrong figure charged, the fill gate still holds the floor): the engine process restarted, its Market holding prices but no book yet: its decision on a buy larger than the book is the sheet\'s (refused), not a pass on a missing book (FAILS today: allowed)', async () => {
    const s = stage(), { k } = s
    const fresh = new Market(k.db, k.clock)
    const engine2: Ctx = { db: k.db, clock: k.clock, market: fresh, venues: buildVenues(k.db, fresh, k.clock, bookFetcher(true)) }
    const sheet = await previewAction(s.api, k.userId, raw(60_000_000))
    expect(sheet.refusal ?? '').toMatch(/order book as it stands cannot fill/)
    approveWithPasskey(k.db, k.userId, sheet.approvalId, k.clock.now())
    const action = submitApprovedAction(s.api, k.userId, sheet.approvalId)
    const gate = decide(engine2, getAction(k.db, action.id)!, k.clock.now())
    const bank0 = balance(k.db, k.userId, 'bank'), line = BigInt(getProfile(k.db, k.userId).line)
    const tick2 = async () => { feed(s); await stepAllActions(engine2); await engine2.venues.crypto.tick(); await stepAllActions(engine2); k.clock.advance(1000) }
    for (let i = 0; i < 4; i++) await tick2()
    const spent = bank0 - balance(k.db, k.userId, 'bank'), w = worstCase(k.db, fresh, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId))
    expect(spent, 'never more than signed').toBeLessThanOrEqual(60_000_000n)
    expect(BigInt(w.gHat), 'the floor holds after whatever filled').toBeGreaterThanOrEqual(line)
    expect(gate.checks.filter((c) => !c.ok).map((c) => c.name), `${gate.checks.map((c) => `${c.name}:${c.ok}`).join(' ')}; then ${getAction(k.db, action.id)!.state}, ${inr(spent)} spent`).toContain('book-can-fill')
  }, 60_000)
})

describe('FA-35 words: a rupee household on the US desk', () => {
  it('an approved US buy refused at sending after the floor was raised: the price is in US dollars, the worst case and floor in rupees, and the price is not blamed (unchanged)', async () => {
    const k = makeKit({ start: Date.parse('2026-11-18T16:00:00Z'), profile: { spending: 0 } })
    const usPx = (b: string, a: string) => { for (const [t, p] of [['bid', b], ['ask', a]] as const) k.market.update({ instrumentId: 'xus:SPY', type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' }) }
    usPx('500.00', '500.05')
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '3000.00', fixed: 'buy' }); approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    const a = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-us-exchange', economicId: 'us1', params: { instrumentId: 'xus:SPY', side: 'buy', type: 'market', amount: '100000', maxSlippageBps: 100, currency: 'USD', purpose: 'manual' } as OrderParams })
    const w = worstCase(k.db, k.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId))
    k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', ${asNumber(w.gHat - 1000)}) WHERE id = ?`, w.gHat - 1000, k.userId) // too little room for $1,000
    usPx('500.00', '500.05')
    await stepAllActions(k.ctx)
    const e = getAction(k.db, a.id)!.error ?? ''
    expect(getAction(k.db, a.id)!.state, e).toBe('blocked')
    expect(e).toMatch(/unchanged at USD 500\.05/)
    expect(e).not.toMatch(/₹\s?500\.05/)
    expect(e).toMatch(/Your floor went from ₹[\d,]+\.\d\d to ₹[\d,]+\.\d\d\./)
  }, 60_000)
})
