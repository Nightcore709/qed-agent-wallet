/**
 * R15 FIN-A item 7: the protection floor as an invariant over random sequences (Indian exchange desk and the fund desk through
 * transit). Same-model-family reviewer, not an external audit. All inputs are SYNTHETIC.
 *
 * The invariant, stated exactly. Split time into MARKET steps (only prices change) and ENGINE steps (the engine decides, the desks
 * fill and settle, units are allotted; prices do not change). Then, with no action approved below the floor:
 *   for every ENGINE step, worst_after >= min(worst_before, floor)
 * i.e. what the engine does never takes the worst case below the floor, and never lowers it further once the market alone has.
 * The books reconcile after every step (the ledger balances; the paper bank's reconciliation finds no break).
 *
 * Today this fails through FA-24 (charges and spread at the edge of the room) and FA-25 (a fund purchase in transit counted as
 * cash). The test reports how often and by how much, and is kept for the fix (D-243).
 */
import { describe, expect, it } from 'vitest'
import { istInstant } from './core.ts'
import { stepAllActions } from './execute.ts'
import { DEFAULT_OPENING, getProfile } from './household.ts'
import { verifyLedger } from './ledger.ts'
import { reconcileUser } from './recon.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { ownerOrder } from './us-test-helpers.ts'
import { worstCase } from './valuation.ts'

const ETF = 'xchg:NIFTYBEES', FUND = 'amfi:120716'
function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let x = s; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296 } }
const worst = (k: Kit): bigint => BigInt(worstCase(k.db, k.ctx.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId)).gHat)
const floorOf = (k: Kit): bigint => BigInt(getProfile(k.db, k.userId).line)

/**
 * R17 (the floor lane, P8): these tests pin the first floor check on the example household (worst case ₹6,50,000, floor ₹5,00,000, room
 * ₹1,50,000), written before the second check existed. Their households' loans are made small enough that the instalments of 5 December
 * repay them: the worst case is exactly what it was, and nothing falls due after the next 30 days, so the second floor check is the first
 * over again and every edge is the one the test was written for. What must stay in the bank falls (₹1,42,125.56, not ₹1,73,882.01); no
 * test here pins it. The second check at these edges is tested in floor-reserve-claims.r17-floor.test.ts and the property file beside it.
 */
const ENDS_IN_DECEMBER = { ...DEFAULT_OPENING, personalLoan: 900_000, homeLoan: 1_900_000 }
describe('the floor is an invariant of the engine over random sequences (Indian exchange and fund desk)', () => {
  it('no ENGINE step takes the worst case below the floor or lowers it further once below (FAILS today through FA-24 and FA-25; frequency in the message)', async () => {
    const violations: string[] = []
    let engineSteps = 0, fills = 0
    for (let seed = 1; seed <= 25; seed++) {
      const r = rng(seed)
      let day = '2026-11-18'
      const k = makeKit({ start: istInstant(day, '10:30'), profile: { spending: 0 }, opening: ENDS_IN_DECEMBER })
      let p = 100
      const quote = () => { k.quote(ETF, 'bid', (p - 0.05).toFixed(2)); k.quote(ETF, 'ask', p.toFixed(2)) }
      quote(); k.nav(FUND, '2026-11-17', '205.0000')
      let n = 0
      const engine = async (): Promise<void> => {
        const before = worst(k), line = floorOf(k)
        // rows counted in JavaScript (the repository's scan forbids SQL sums; these count entries, not money)
        const kinds = () => { const ks = k.db.all<{ kind: string }>('SELECT kind FROM entries WHERE user_id = ?', k.userId).map((e) => e.kind); return { a: ks.filter((x) => x === 'fund-units-allotted').length, b: ks.filter((x) => x === 'buy').length } }
        const k0 = kinds()
        quote() // the same price, fresh (a quote must be recent to be used): not a market move
        await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await k.venues.funds.tick(); await stepAllActions(k.ctx); k.clock.advance(1000)
        engineSteps++
        const after = worst(k)
        const ledger = verifyLedger(k.db, k.userId), recon = reconcileUser(k.ctx, k.userId)
        if (ledger.length || recon.breaks.length) throw new Error(`seed ${seed}: books do not reconcile: ${JSON.stringify(ledger)} ${JSON.stringify(recon.breaks)}`)
        const floor = before < line ? before : line
        const k1 = kinds()
        const cause = (k1.a ?? 0) > (k0.a ?? 0) ? 'units allotted (FA-25)' : (k1.b ?? 0) > (k0.b ?? 0) ? 'an exchange fill (FA-24)' : 'other'
        if (after < floor) violations.push(`seed ${seed}: ${before} -> ${after} (floor ${line}, ${floor - after} below; ${cause})`)
      }
      for (let step = 0; step < 14; step++) {
        const x = r()
        if (x < 0.3) {
          const amount = BigInt(5_000_000 + Math.floor(r() * 30_000_000))
          ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: `s${seed}-${n++}`, params: { type: 'market', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: String(amount), maxSlippageBps: 100 } as OrderParams })
          await engine()
        } else if (x < 0.5) {
          const amount = BigInt(5_000_000 + Math.floor(r() * 30_000_000))
          ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: `s${seed}-${n++}`, params: { type: 'limit', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: String(amount), limitPrice: (p - 2).toFixed(2), validity: { kind: 'gtc' } } as OrderParams })
          await engine()
        } else if (x < 0.65) {
          const amount = BigInt(5_000_000 + Math.floor(r() * 30_000_000))
          ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-mf', economicId: `s${seed}-${n++}`, params: { type: 'nav', purpose: 'manual', instrumentId: FUND, side: 'buy', amount: String(amount) } as never })
          await engine()
        } else if (x < 0.85) {
          p = Math.max(60, Math.round((p + (r() < 0.5 ? -3 : 3)) * 100) / 100); quote() // MARKET step: prices only
        } else {
          // the next day: the fund's NAV for today is published and units are allotted (an ENGINE step at an unchanged NAV)
          k.nav(FUND, day, '205.0000')
          day = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
          if ([0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay())) continue
          k.clock.advance(istInstant(day, '10:30') - k.clock.now()); k.nav(FUND, day, '205.0000')
          await engine(); await engine()
        }
      }
      fills += k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills WHERE user_id = ? AND side = 'buy'", k.userId)!.n
    }
    expect(fills, 'not vacuous').toBeGreaterThan(20)
    expect(violations, `${violations.length} of ${engineSteps} engine steps took the worst case below the floor; largest ${violations.map((v) => Number(/, (\d+) below/.exec(v)![1])).reduce((m, v) => Math.max(m, v), 0)} paise: ${violations.slice(0, 8).join('; ')}`).toEqual([])
  }, 600_000)
})

describe('the floor invariant, extended: crypto against thin books and the US desk (FAILS today through FA-26; frequency in the message)', () => {
  it('no ENGINE step takes the worst case below the floor or lowers it further once below', async () => {
    const { convertApproved, prepareConversion } = await import('./fx.ts')
    const { confirmPrepared } = await import('./us-test-helpers.ts')
    const violations: string[] = []
    let engineSteps = 0, fills = 0
    for (let seed = 1; seed <= 20; seed++) {
      const r = rng(1000 + seed)
      const k = makeKit({ start: Date.parse('2026-11-18T16:00:00Z'), profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }) // 21:30 IST, 11:00 New York
      let btc = 6_500_000, spy = 500
      const quote = () => {
        // a thin book: 0.01 BTC at the touch, then 0.05 a step up (a buy walks it)
        k.book('coindcx:BTCINR', [[(btc - 500).toFixed(2), '0.01']], [[(btc + 500).toFixed(2), '0.01'], [(btc + 10_000).toFixed(2), '0.05']])
        k.quote('coindcx:USDTINR', 'bid', '99.95'); k.quote('coindcx:USDTINR', 'ask', '100.05'); k.quote('binance:BTCUSDT', 'bid', String(btc / 100 - 6)); k.quote('binance:BTCUSDT', 'ask', String(btc / 100 + 6))
        for (const [t, p] of [['bid', spy.toFixed(2)], ['ask', (spy + 0.05).toFixed(2)]] as const) k.market.update({ instrumentId: 'xus:SPY', type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' })
      }
      quote()
      const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '1500.00', fixed: 'buy' }); confirmPrepared(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
      let n = 0
      const engine = async (): Promise<string> => {
        const before = worst(k), line = floorOf(k)
        const f0 = k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills WHERE user_id = ? AND side = 'buy'", k.userId)!.n
        quote(); await stepAllActions(k.ctx); await k.venues.crypto.tick(); await k.venues.usExchange!.tick(); await stepAllActions(k.ctx); k.clock.advance(1000)
        engineSteps++
        const after = worst(k), floor = before < line ? before : line
        const f1 = k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills WHERE user_id = ? AND side = 'buy'", k.userId)!.n
        if (verifyLedger(k.db, k.userId).length) throw new Error(`seed ${seed}: ledger`)
        if (after < floor) violations.push(`seed ${seed}: ${before} -> ${after} (${floor - after} below; ${f1 > f0 ? 'a fill' : 'no fill'})`)
        return ''
      }
      for (let step = 0; step < 12; step++) {
        const x = r()
        if (x < 0.4) {
          const amount = 1_000_000 + Math.floor(r() * 40_000_000)
          ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst('coindcx:BTCINR').venue, economicId: `c${seed}-${n++}`, params: { type: 'market', purpose: 'manual', instrumentId: 'coindcx:BTCINR', side: 'buy', amount: String(amount), maxSlippageBps: 200 } as OrderParams })
          await engine()
        } else if (x < 0.6) {
          const cents = 20_000 + Math.floor(r() * 60_000)
          ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-us-exchange', economicId: `u${seed}-${n++}`, params: { type: 'limit', purpose: 'manual', instrumentId: 'xus:SPY', side: 'buy', amount: String(cents), limitPrice: (spy - 5).toFixed(2), currency: 'USD' } as OrderParams })
          await engine()
        } else if (x < 0.85) {
          btc = Math.round(btc * (r() < 0.5 ? 0.97 : 1.03)); spy = Math.round(spy * (r() < 0.5 ? 0.99 : 1.01) * 100) / 100; quote() // MARKET step
        } else await engine()
      }
      fills += k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills WHERE user_id = ? AND side = 'buy'", k.userId)!.n
    }
    expect(fills, 'not vacuous').toBeGreaterThan(10)
    expect(violations, `${violations.length} of ${engineSteps} engine steps; ${violations.slice(0, 8).join('; ')}`).toEqual([])
  }, 600_000)
})
