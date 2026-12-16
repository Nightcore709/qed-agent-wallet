/**
 * R15-FA-35 (mandate, "Financial enforcement": "If the state changes, the refusal must identify what changed."). A refusal on the floor
 * after the state changed says what the price was when the order was decided or approved, what it is now, and what the worst case was
 * and is. It states facts, not a guessed cause: when the price did not move it says so, and names what the record shows did change
 * (the floor, the bank balance). The decision is untouched: only the words, and the figures the words need, kept in the action's own
 * stored decision (actions.policy_json, key `floor`). SYNTHETIC prices.
 *
 *   npx vitest run server/refusal-names-change.test.ts --maxWorkers=2
 */
import { describe, expect, it } from 'vitest'
import { istInstant } from './core.ts'
import { getAction, stepAllActions } from './execute.ts'
import { getProfile } from './household.ts'
import { householdHome } from './home-currency.ts'
import { post } from './ledger.ts'
import { decide } from './policy.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { worstCase } from './valuation.ts'
import { homeMoneyMinor } from '../shared/home-money.ts'

const ETF = 'xchg:NIFTYBEES'
const IST = istInstant('2026-11-18', '10:30')
const W = (k: Kit) => worstCase(k.db, k.ctx.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId))
const g = (k: Kit) => BigInt(W(k).gHat)
const setLine = (k: Kit, v: bigint) => k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', CAST(? AS BIGINT)) WHERE id = ?`, Number(v), k.userId)
const px = (k: Kit, id: string, bid: string, ask: string): void => { for (const [type, price] of [['bid', bid], ['ask', ask]] as const) k.market.update({ instrumentId: id, type, price, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' }) }
const pass = async (k: Kit): Promise<void> => { await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await k.venues.debt!.tick(); await k.venues.funds.tick(); await k.venues.rail.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
// R17 (the floor lane, P8): this file is about the first floor check with orders resting. The owner's purchases are signed knowingly for
// the second (the worst case less the example household's ₹1,20,000 of instalments due after the next 30 days), so each test exercises the
// first as written, with the order in fact resting; nothing here acknowledges the first.
const KNOWING = { acknowledged: { belowFloorWithLaterDues: true as const } }
const order = (k: Kit, eid: string, p: Partial<OrderParams> & { instrumentId: string }) => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(p.instrumentId).venue, economicId: eid, params: { side: 'buy', purpose: 'manual', ...p } as OrderParams }, KNOWING)
const note = (k: Kit, ref: string): string => (JSON.parse(k.db.get<{ m: string }>('SELECT meta_json m FROM pv_orders WHERE client_ref = ?', ref)!.m) as { lastNote?: string }).lastNote ?? ''
const fills = (k: Kit, ref: string): number => k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = ?', ref)!.n
/** What the action's stored decision kept for the words: the price and the worst case when it was approved or decided. */
const kept = (k: Kit, eid: string) => (JSON.parse(k.db.get<{ p: string }>('SELECT policy_json p FROM actions WHERE economic_id = ?', eid)!.p) as { floor?: { price?: string; worst: string; line: string; bank: string; after?: string } }).floor
const inr = (v: bigint | number | string): string => homeMoneyMinor(BigInt(v), 'INR')
const usdHome = (v: bigint | number | string): string => homeMoneyMinor(BigInt(v), 'USD')
const OLD_GATE = /^Not filled now: with this order counted as filled, your worst case is ₹[\d,.]+, below your floor of ₹[\d,.]+\. It keeps resting and fills when the worst case is back at or above the floor, or ends as its terms say\.$/
const OLD_SEND = /^Worst case ₹[\d,.]+, floor ₹[\d,.]+; buying ₹[\d,.]+ of [^;]+ puts ₹[\d,.]+ at risk \([^)]*\); after: ₹[\d,.]+\. When you approved this it stayed above your floor\. It no longer does, so it was not sent\. Review it again\.$/
/** Hold ₹2,00,000.00 of the ETF bought at 100.00, on a kit whose floor is then set `room` below its worst case. */
const holding = async (k: Kit, room: bigint): Promise<void> => {
  px(k, ETF, '99.95', '100.00')
  order(k, 'h1', { instrumentId: ETF, type: 'market', amount: '20000000', maxSlippageBps: 100 }); for (let i = 0; i < 6; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
  setLine(k, g(k) - room)
}
const marketBuy = (k: Kit, eid: string) => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: eid, params: { instrumentId: ETF, side: 'buy', type: 'market', amount: '10000000', maxSlippageBps: 100, purpose: 'manual' } as OrderParams }, KNOWING)

describe('(a) the price fell: both sentences name the price then and now, and the worst case then and now', () => {
  it('a resting buy not filled after a fall from 100.00 to 30.00', async () => {
    const k = makeKit({ start: IST, profile: { line: 30_000_000 } }); await holding(k, 10_000_000n)
    const r = order(k, 'r2', { instrumentId: ETF, type: 'limit', amount: '20000000', limitPrice: '30.00', validity: { kind: 'gtc' } } as never); await pass(k)
    expect(getAction(k.db, r.id)!.state).toBe('working')
    const then = kept(k, 'r2')!
    expect(then.price, 'the price a buyer paid when it was decided, kept in the stored decision').toBe('100.00')
    px(k, ETF, '29.95', '30.00'); for (let i = 0; i < 10; i++) await pass(k)
    const said = note(k, 'r2')
    expect(fills(k, 'r2'), 'not filled').toBe(0)
    expect(said).toMatch(/^Not filled now: with this order counted as filled, your worst case is ₹[\d,.]+, below your floor of ₹[\d,.]+\. Since this order was placed, /)
    expect(said).toMatch(/ It keeps resting and fills when the worst case is back at or above the floor, or ends as its terms say\.$/)
    const now = /your worst case is (₹[\d,.]+), below your floor/.exec(said)![1]!.replace(/\.$/, '')
    expect(said).toContain(`the price of ${k.inst(ETF).name} fell from ₹100.00 to ₹30.00`)
    expect(said, 'the worst case with this order counted as filled, when it was decided and now').toContain(`that worst case fell from ${inr(then.after!)} to ${now}`)
    expect(BigInt(then.after!), 'it fitted when it was decided').toBeGreaterThanOrEqual(BigInt(then.line))
  }, 120_000)

  it('an approved market buy refused at sending after a fall from 100.00 to 80.00', async () => {
    const k = makeKit({ start: IST, profile: { line: 30_000_000 } }); await holding(k, 5_000_000n)
    const m = marketBuy(k, 'm2'); const w1 = g(k)
    expect(kept(k, 'm2'), 'kept when the approved action was recorded').toMatchObject({ price: '100.00', worst: String(w1) })
    px(k, ETF, '79.95', '80.00'); const w2 = g(k)
    for (let i = 0; i < 3; i++) await pass(k)
    const a = getAction(k.db, m.id)!
    expect(a.state, a.error ?? '').toBe('blocked')
    expect(a.error).toContain(' When you approved this it stayed above your floor. It no longer does, so it was not sent.')
    expect(a.error).toContain(` Since you approved it, the price of ${k.inst(ETF).name} fell from ₹100.00 to ₹80.00, and your worst case fell from ${inr(w1)} to ${inr(w2)}.`)
    expect(a.error).toMatch(/ Review it again\.$/)
    expect(w2).toBeLessThan(w1)
    // the same words are the failing check's detail on the record, and the receipt's reason
    expect(a.policy.checks!.find((c) => c.name === 'worst-case-stays-above-floor')).toMatchObject({ ok: false, detail: a.error })
  }, 120_000)
})

describe('(b) the price did not move: the sentence does not blame it, and names what the record shows did change', () => {
  it('money was spent after approval: the price is unchanged, the bank balance then and now is named', async () => {
    const k = makeKit({ start: IST, profile: { line: 30_000_000 } }); await holding(k, 5_000_000n)
    const m = marketBuy(k, 'm3'); const w1 = g(k), b1 = BigInt(W(k).cash)
    post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'spend', ref: 'rent', memo: 'Rent', lines: [{ account: 'exp:spend', amount: 4_000_000n }, { account: 'bank', amount: -4_000_000n }] })
    px(k, ETF, '99.95', '100.00'); const w2 = g(k)
    for (let i = 0; i < 3; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
    const a = getAction(k.db, m.id)!
    expect(a.state, a.error ?? '').toBe('blocked')
    expect(a.error).toContain(` Since you approved it, the price of ${k.inst(ETF).name} is unchanged at ₹100.00, and your worst case fell from ${inr(w1)} to ${inr(w2)}.`)
    expect(a.error).toContain(` Your bank balance went from ${inr(b1)} to ${inr(b1 - 4_000_000n)}.`)
    expect(a.error, 'the price is not said to have moved').not.toMatch(/price of [^.]* (?:fell|rose) from/)
  }, 120_000)

  it('another holding fell after approval: the price is unchanged and nothing the record names moved, so it says something other than this price changed', async () => {
    const OTHER = 'xchg:GOLDBEES'
    const k = makeKit({ start: IST, profile: { line: 30_000_000 } }); px(k, OTHER, '59.95', '60.00')
    order(k, 'h0', { instrumentId: OTHER, type: 'market', amount: '20000000', maxSlippageBps: 100 }); for (let i = 0; i < 6; i++) { px(k, OTHER, '59.95', '60.00'); px(k, ETF, '99.95', '100.00'); await pass(k) }
    await holding(k, 5_000_000n)
    px(k, OTHER, '59.95', '60.00'); const m = marketBuy(k, 'm4'); const w1 = g(k)
    px(k, OTHER, '29.95', '30.00'); px(k, ETF, '99.95', '100.00'); const w2 = g(k)
    await pass(k)
    const a = getAction(k.db, m.id)!
    expect(a.state, a.error ?? '').toBe('blocked')
    expect(a.error).toContain(` Since you approved it, the price of ${k.inst(ETF).name} is unchanged at ₹100.00, and your worst case fell from ${inr(w1)} to ${inr(w2)}. Something other than this price changed since.`)
    expect(a.error).not.toMatch(/bank balance|Your floor went/)
  }, 120_000)

  it('the floor was raised while a buy rested: the price is unchanged, the floor then and now is named', async () => {
    const k = makeKit({ start: IST, profile: { line: 30_000_000 } }); await holding(k, 10_000_000n)
    const r = order(k, 'r5', { instrumentId: ETF, type: 'limit', amount: '5000000', limitPrice: '100.00', validity: { kind: 'gtc' } } as never)
    await stepAllActions(k.ctx) // decided and sent at 100.00; the desk has not tried to fill it yet
    expect(getAction(k.db, r.id)!.state).toBe('working')
    const then = kept(k, 'r5')!, l1 = BigInt(then.line), l2 = l1 + 20_000_000n
    setLine(k, l2)
    await k.venues.exchange!.tick()
    const said = note(k, 'r5')
    expect(fills(k, 'r5'), 'not filled').toBe(0)
    expect(said).toMatch(/below your floor/)
    expect(said).toContain(`Since this order was placed, the price of ${k.inst(ETF).name} is unchanged at ₹100.00, and that worst case `)
    expect(said).toContain(` Your floor went from ${inr(l1)} to ${inr(l2)}.`)
    expect(said, 'the price is not said to have moved').not.toMatch(/price of [^.]* (?:fell|rose) from/)
  }, 120_000)
})

describe('(c) the price rose and the order is still not filled for the floor: the sentence says it rose', () => {
  it('a resting buy, the price up from 100.00 to 105.00, the floor raised meanwhile', async () => {
    const k = makeKit({ start: IST, profile: { line: 30_000_000 } }); await holding(k, 10_000_000n)
    const r = order(k, 'r6', { instrumentId: ETF, type: 'limit', amount: '5000000', limitPrice: '110.00', validity: { kind: 'gtc' } } as never)
    await stepAllActions(k.ctx)
    expect(getAction(k.db, r.id)!.state).toBe('working')
    const then = kept(k, 'r6')!, l1 = BigInt(then.line), l2 = l1 + 40_000_000n
    px(k, ETF, '104.95', '105.00'); setLine(k, l2)
    await k.venues.exchange!.tick()
    const said = note(k, 'r6')
    expect(fills(k, 'r6'), 'not filled').toBe(0)
    expect(said).toMatch(/below your floor/)
    expect(said).toContain(`the price of ${k.inst(ETF).name} rose from ₹100.00 to ₹105.00`)
    expect(said).not.toMatch(/fell from ₹100\.00/)
    const now = /your worst case is (₹[\d,.]+), below your floor/.exec(said)![1]!.replace(/\.$/, '')
    expect(said, 'the worst case then and now, whichever way it went').toMatch(new RegExp(`that worst case (?:fell|rose) from ${inr(then.after!).replace(/[.]/g, '\\.')} to ${now.replace(/[.]/g, '\\.')}`))
    expect(said).toContain(` Your floor went from ${inr(l1)} to ${inr(l2)}.`)
  }, 120_000)
})

describe('(d) a dollar household reads dollars throughout', () => {
  it('an approved buy on the US desk refused at sending: the price fell and the floor was raised; prices and money are in US dollars, and the worst case, which a US share does not move, is said to be unchanged', async () => {
    const NY = Date.parse('2026-11-18T16:00:00Z'), SPY = 'xus:SPY' // 11:00 in New York on a Wednesday: the exchange is open
    const k = makeKit({ start: NY, profile: { homeCurrency: 'USD' } as never })
    expect(householdHome(k.db, k.userId)).toBe('USD')
    px(k, SPY, '500.00', '500.05')
    const l1 = g(k) - 150_000n; setLine(k, l1) // room for USD 1,500.00
    const m = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-us-exchange', economicId: 'm7', params: { instrumentId: SPY, side: 'buy', type: 'market', amount: '100000', currency: 'USD', purpose: 'manual' } as OrderParams })
    const w1 = g(k), l2 = l1 + 100_000n
    setLine(k, l2); px(k, SPY, '480.00', '480.05')
    expect(g(k), 'a US share counts as nothing toward the floor, so its price does not move the worst case').toBe(w1)
    await stepAllActions(k.ctx)
    const a = getAction(k.db, m.id)!
    expect(a.state, a.error ?? '').toBe('blocked')
    const said = a.policy.checks!.find((c) => c.name === 'worst-case-stays-above-floor')!
    expect(said.ok).toBe(false)
    // the listing's price and the household's money both through the money formatter: "USD 500.05" (as the reviewer's gate.r15-review.test.ts reads it)
    expect(said.detail).toContain(` Since you approved it, the price of ${k.inst(SPY).name} fell from USD 500.05 to USD 480.05, and your worst case is unchanged at ${usdHome(w1)}. Your floor went from ${usdHome(l1)} to ${usdHome(l2)}.`)
    expect(usdHome(w1)).toMatch(/^USD [\d,]+\.\d\d$/)
    expect(said.detail).not.toMatch(/₹|rupee|paise/)
  }, 120_000)
})

describe('(e) a record made before this change has no stored price: it reads the old sentence, unchanged', () => {
  it('a resting buy whose stored decision has no such figures', async () => {
    const k = makeKit({ start: IST, profile: { line: 30_000_000 } }); await holding(k, 10_000_000n)
    order(k, 'r8', { instrumentId: ETF, type: 'limit', amount: '20000000', limitPrice: '30.00', validity: { kind: 'gtc' } } as never); await pass(k)
    k.db.run(`UPDATE actions SET policy_json = json_remove(policy_json, '$.floor') WHERE economic_id = 'r8'`)
    px(k, ETF, '29.95', '30.00'); for (let i = 0; i < 10; i++) await pass(k)
    expect(fills(k, 'r8')).toBe(0)
    expect(note(k, 'r8')).toMatch(OLD_GATE)
  }, 120_000)

  it('an approved buy whose record has no such figures; and the figures never change a verdict', async () => {
    const k = makeKit({ start: IST, profile: { line: 30_000_000 } }); await holding(k, 5_000_000n)
    const m = marketBuy(k, 'm9')
    px(k, ETF, '79.95', '80.00')
    const verdict = (): [boolean, [string, boolean][]] => { const d = decide(k.ctx, getAction(k.db, m.id)!, k.clock.now()); return [d.allowed, d.checks.map((c) => [c.name, c.ok])] }
    const withFigures = verdict()
    k.db.run(`UPDATE actions SET policy_json = '{}' WHERE economic_id = 'm9'`)
    expect(verdict(), 'the same verdict, check by check, with the figures and without').toEqual(withFigures)
    for (let i = 0; i < 3; i++) await pass(k)
    const a = getAction(k.db, m.id)!
    expect(a.state, a.error ?? '').toBe('blocked')
    expect(a.error).toMatch(OLD_SEND)
  }, 120_000)
})
