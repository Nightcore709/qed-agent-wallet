/**
 * Fixes from the independent pre-release review of QED's US shares and ETFs (R14). One describe per finding.
 * The helpers mirror us-equities.test.ts: the desk here is the paper US exchange on a fake clock, never a live feed.
 */
import { confirmPrepared } from './us-test-helpers.ts'
import { describe, expect, it } from 'vitest'
import { confirmApproval } from './approvals.ts'
import { createAction, getAction, stepAllActions } from './execute.ts'
import { balancesByCurrency, convertApproved, prepareConversion } from './fx.ts'
import { saveProfile } from './household.ts'
import { balance, verifyLedger } from './ledger.ts'
import { buildContext } from './ai.ts'
import { activateProgram, buildDraft, requestProgramApproval, saveDraft } from './programs.ts'
import { previewAction, submitApprovedAction } from './owner.ts'
import { sha256hex, verifyChain } from './receipts.ts'
import { runTick, schedulerTick, triggerTick } from './runner.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { Authority, OrderParams } from './types.ts'
import { clientReport } from './institutional.ts'
import { reconcileTax, taxStatement } from './tax.ts'
import { CALENDAR_STATUS, US_NOT_IN_STATEMENT, usSession, usSettlementDate } from './us-equities.ts'
import { FinnhubProvider, usPriceState } from './us-prices.ts'
import { holdings, overview, worstCase } from './valuation.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { referenceRates } from './fx-rates.ts'
import { divRound } from '../shared/instrument.ts'

const SPY = 'xus:SPY'
const WED_11_NY = Date.parse('2026-11-18T16:00:00Z')
const DAY = 86_400_000
const kitOpen = (opts: Parameters<typeof makeKit>[0] = {}): Kit => makeKit({ start: WED_11_NY, ...opts })
function px(k: Kit, id = SPY, bid = '500.00', ask = '500.05'): void {
  for (const [type, price] of [['bid', bid], ['ask', ask]] as const) k.market.update({ instrumentId: id, type, price, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' })
}
const approve = (k: Kit, q: { approvalId: string; docHash: string }): void => { confirmPrepared(k, q) }
function buyDollars(k: Kit, dollars: string): void {
  const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: dollars, fixed: 'buy' })
  approve(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
}
function order(k: Kit, eid: string, p: Partial<OrderParams> & { instrumentId: string; side: 'buy' | 'sell' }, origin: 'owner' | 'program' = 'owner') {
  const params: OrderParams = { type: 'market', currency: 'USD', purpose: 'manual', ...p } as OrderParams
  // R15 AUTHFIX: an owner's order under a passkey-signed document of exactly this order (server/testkit.ts ownerAction).
  // R17 (the floor lane, P8): signed knowingly that, counting the example household's ₹1,20,000 of instalments due after the next 30 days,
  // the purchase goes below its floor, as the sheet now asks of a US purchase this size; without it every purchase here is refused, and a
  // test of fills would pass with none. The first floor check and every other check are as they were.
  return origin === 'owner' ? k.ownerAction({ userId: k.userId, origin, kind: 'order', venue: 'paper-us-exchange', economicId: eid, params }, { acknowledged: { belowFloorWithLaterDues: true } })
    : createAction(k.ctx, { userId: k.userId, origin, kind: 'order', venue: 'paper-us-exchange', economicId: eid, params, approvalId: null })
}
const sound = (k: Kit) => { expect(verifyLedger(k.db, k.userId)).toEqual([]); expect(verifyChain(k.db, k.userId).ok).toBe(true) }
async function cycle(k: Kit, prices?: () => void): Promise<void> {
  prices?.()
  schedulerTick(k.ctx); triggerTick(k.ctx); runTick(k.ctx)
  await stepAllActions(k.ctx)
  await k.venues.crypto.tick(); await k.venues.funds.tick(); await k.venues.rail.tick(); await k.venues.usExchange!.tick()
  await stepAllActions(k.ctx)
  runTick(k.ctx)
}
async function run(k: Kit, ms: number, prices?: () => void, stepMs = 5000): Promise<void> {
  for (let t = 0; t < ms; t += stepMs) { k.clock.advance(stepMs); await cycle(k, prices) }
}
function start(k: Kit, kind: string, params: unknown, authority: Partial<Authority> = {}): string {
  const d = saveDraft(k.ctx, k.userId, { kind, params, authority: { expiresAt: k.clock.now() + 30 * DAY, runMode: 'auto', ...authority } })
  const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
  approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
  activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
  return d.programId
}
const runs = (k: Kit, id: string) => k.db.all<{ state: string; reason: string | null }>('SELECT state, reason FROM runs WHERE program_id = ? ORDER BY created_at, due_at', id)

describe('H1: the floor does not sell US shares, and says so', () => {
  it('a breach with SPY and an Indian holding plans only the Indian holding, places no US order, and the sheet says so', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00')
    order(k, 'spy1', { instrumentId: SPY, side: 'buy', amount: '120000' }); await settle(k, 4)
    expect(balance(k.db, k.userId, `pos:${SPY}`) > 0n).toBe(true)
    // R17 (P8): the instruction's purchase must also leave the worst case, less the ₹1,20,000 of instalments due after the next 30 days,
    // above the floor; after the SPY purchase the default ₹5,00,000 no longer leaves room for it. The floor is ₹2,00,000 while it buys (it
    // is raised above the worst case below, which is the test).
    saveProfile(k.db, k.userId, { line: 20_000_000 })
    k.btc(6_600_000)
    start(k, 'invest', { instrumentId: 'coindcx:BTCINR', amount: 9_000_000, schedule: { type: 'once', at: k.clock.now() } }, { maxPerRun: 9_000_000, maxPerMonth: 9_000_000, maxSlippageBps: 300 })
    await run(k, 10_000, () => k.btc(6_600_000))
    const keepUs = () => { px(k); k.btc(6_600_000) }
    const w = worstCase(k.db, k.market, k.userId, k.clock.now())
    expect(w.cushion).toBeGreaterThan(0)
    saveProfile(k.db, k.userId, { line: w.gHat + 1_000_000 })
    const d = buildDraft(k.ctx, k.userId, 'floor', {}, { expiresAt: k.clock.now() + DAY, runMode: 'auto' }, k.clock.now())
    expect(d.document).toMatch(/US shares and ETFs count as zero in your worst case, because the floor does not sell them/)
    expect(d.analysis.warnings.join(' ')).toMatch(/does not sell them: only you can place a US order\. Sell them yourself/)
    const id = start(k, 'floor', {})
    await run(k, 30_000, keepUs)
    expect(runs(k, id).some((r) => r.state === 'done')).toBe(true)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM actions WHERE program_id = ? AND venue = 'paper-us-exchange'", id)!.n).toBe(0)
    expect(balance(k.db, k.userId, `pos:${SPY}`) > 0n).toBe(true)
    // only the US share is left to sell: no run, no refused order, every minute
    const n0 = runs(k, id).length
    await run(k, 5 * 60_000, keepUs)
    expect(runs(k, id).length).toBe(n0)
    expect(runs(k, id).every((r) => r.state === 'done')).toBe(true)
    sound(k)
  })
})

/** A US sale at a gain: bought at 500.05, sold at 510.00. The realised row is stored in cents. */
async function usGain(k: Kit): Promise<void> {
  px(k); buyDollars(k, '2000.00')
  order(k, 'g-buy', { instrumentId: SPY, side: 'buy', amount: '120000' }); await settle(k, 4)
  px(k, SPY, '510.00', '510.05')
  order(k, 'g-sell', { instrumentId: SPY, side: 'sell', qty: String(balance(k.db, k.userId, `pos:${SPY}`)) }); await settle(k, 4)
}

describe('H2: the rupee statements leave US shares out, and say so', () => {
  it('a US gain adds nothing to the tax statement or the institutional report, and the line shows in both', async () => {
    const k = kitOpen(); await usGain(k)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM realised WHERE user_id = ? AND instrument_id = ?", k.userId, SPY)!.n).toBeGreaterThan(0)
    const t = taxStatement(k.db, k.userId, k.clock.now())
    expect(t.years).toEqual([])
    expect(t.assumptions).toContain(US_NOT_IN_STATEMENT)
    expect(US_NOT_IN_STATEMENT).toMatch(/US shares and ETFs are not in this statement/)
    expect(reconcileTax(k.db, k.userId, t).breaks).toEqual([])
    const r = clientReport(k.ctx, k.userId, 30, k.clock.now())
    expect(r.outcomes.realisedInPeriod).toBe(0)
    expect(r.attribution.method).toContain(US_NOT_IN_STATEMENT)
  })
})

describe('M1: a fill cannot overwrite a cancel', () => {
  it('a cancel that lands between the engine\'s read and the fill leaves no venue fill; cancel() never ends a closed order', () => {
    const k = kitOpen(); px(k, SPY, '490.00', '490.05')
    const desk = k.venues.usExchange!
    const o = desk.submit({ clientRef: 'm1', userId: k.userId, instrumentId: SPY, side: 'buy', type: 'limit', limitPrice: '495.00', amount: 100_000n })
    const stale = o // what the engine read before the cancel arrived
    expect(desk.cancel('m1')!.state).toBe('cancelled')
    ;(desk as unknown as { work(o: unknown): void }).work(stale)
    const after = desk.get('m1')!
    expect(after.state).toBe('cancelled'); expect(after.fills).toEqual([])
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills WHERE order_id = ?', o.id)!.n).toBe(0)
    // a second cancel, and a cancel of an order that has since filled, change nothing
    const f = desk.submit({ clientRef: 'm2', userId: k.userId, instrumentId: SPY, side: 'buy', type: 'market', amount: 100_000n })
    ;(desk as unknown as { work(o: unknown): void }).work(f)
    expect(desk.get('m2')!.state).toBe('filled')
    expect(desk.cancel('m2')!.state).toBe('filled')
    expect(desk.get('m2')!.fills.length).toBe(1)
  })
})

describe('M2, L4 and the Finnhub states: judged by the quote\'s own time, key in a header, classified, rate-limited', () => {
  type Init = { headers?: Record<string, string>; signal?: AbortSignal }
  const feed = (k: Kit, ageOf: (sym: string) => number | undefined, calls: { url: string; init?: Init }[] = [], status = 200) => async (url: string, init?: Init) => {
    calls.push({ url, init }); const sym = new URL(url).searchParams.get('symbol')!; const a = ageOf(sym)
    return { ok: status === 200, status, headers: { get: (n: string) => (n === 'retry-after' && status === 429 ? '120' : null) }, json: async () => ({ c: 100.5, ...(a === undefined ? {} : { t: Math.floor(k.clock.now() / 1000) - a }) }) }
  }
  const state = (k: Kit) => usPriceState(k.market, SPY, k.clock.now())
  it('sends the key in X-Finnhub-Token (never the URL) with a timeout, and stores a quote with its own time, never as received', async () => {
    const k = kitOpen(); const calls: { url: string; init?: Init }[] = []
    const p = new FinnhubProvider(k.market, 'SECRET-KEY', { fetch: feed(k, () => 3, calls) })
    expect(await p.poll()).toBe(6)
    for (const c of calls) { expect(c.url).not.toContain('SECRET-KEY'); expect(c.url).not.toMatch(/token=/); expect(c.init?.headers?.['X-Finnhub-Token']).toBe('SECRET-KEY'); expect(c.init?.signal).toBeDefined() }
    expect(k.market.get(SPY, 'ask')!.sourceTs).toBe(Math.floor(k.clock.now() / 1000) * 1000 - 3000)
    expect(JSON.stringify(k.db.all('SELECT * FROM provider_status'))).not.toContain('SECRET-KEY')
  })
  it('Live inside 15 s with the exchange open; Delayed (with its age) after; Last close when shut; Stale when the feed stopped; and the kernel relies only on Live', async () => {
    const k = kitOpen(); await new FinnhubProvider(k.market, 'k', { fetch: feed(k, () => 3) }).poll()
    let s = state(k); expect(s.label).toBe('Live'); expect(s.usable).toBe(true); expect(s.exchange).toBe('open'); expect(s.source).toBe('finnhub'); expect(s.sourceTs).not.toBeNull()
    k.clock.advance(30_000); s = state(k); expect(s.label).toBe('Delayed'); expect(s.usable).toBe(false); expect(s.text).toMatch(/Delayed by 33 s.*never used to place or decide/)
    // an order on a Delayed price is refused by the kernel and the desk
    const d = order(k, 'del', { instrumentId: SPY, side: 'buy', amount: '120000' }); await settle(k, 1)
    expect(getAction(k.db, d.id)!.state).toBe('blocked')
    k.clock.advance(5 * 60_000); expect(state(k).label).toBe('Stale')
    const k2 = kitOpen(); await new FinnhubProvider(k2.market, 'k', { fetch: feed(k2, () => 3) }).poll()
    k2.clock.set(Date.parse('2026-11-18T22:00:00Z')); await new FinnhubProvider(k2.market, 'k', { fetch: feed(k2, () => 3600) }).poll() // 5 pm New York: shut
    const c = state(k2); expect(c.label).toBe('Last close'); expect(c.exchange).toBe('closed'); expect(c.text).toMatch(/EST/)
  })
  it('no usable time (absent, in the future, older than 7 days) is never Live and is labelled source time unknown', async () => {
    for (const age of [undefined, -600, 8 * 86_400]) {
      const k = kitOpen(); await new FinnhubProvider(k.market, 'k', { fetch: feed(k, () => age) }).poll()
      expect(k.market.get(SPY, 'ask')!.sourceTs).toBeNull()
      const s = state(k); expect(s.label).not.toBe('Live'); expect(s.usable).toBe(false); expect(s.text).toMatch(/Source time unknown/)
    }
  })
  it('Unavailable when a key is set and the feed fails: no synthetic fallback, and no order; 429 backs off for Retry-After and stops calling', async () => {
    const k = kitOpen(); const calls: { url: string }[] = []
    const p = new FinnhubProvider(k.market, 'k', { fetch: feed(k, () => 3, calls, 429) })
    expect(await p.poll()).toBe(0); expect(calls.length).toBe(1) // one 429 ends the pass
    const s = state(k); expect(s.label).toBe('Unavailable'); expect(s.usable).toBe(false); expect(s.text).toMatch(/does not substitute synthetic/)
    k.clock.advance(60_000); await p.poll(); expect(calls.length).toBe(1) // inside the backoff (120 s from Retry-After): not asked
    k.clock.advance(70_000); await p.poll(); expect(calls.length).toBe(2)
    const u = order(k, 'unavail', { instrumentId: SPY, side: 'buy', amount: '120000' }); await settle(k, 1)
    expect(getAction(k.db, u.id)!.state).toBe('blocked'); expect((getAction(k.db, u.id)!.policy.checks ?? []).filter((c) => !c.ok).map((c) => c.name)).toContain('us-price-live')
  })
  it('Synthetic when there is no observed feed, and the polling stays inside its budget', async () => {
    const k = kitOpen(); px(k)
    const s = state(k); expect(s.label).toBe('Synthetic'); expect(s.usable).toBe(true)
    const calls: { url: string }[] = []
    const p = new FinnhubProvider(k.market, 'k', { fetch: feed(k, () => 3, calls), everyMs: 1000 }) // asked for 1 s: held to 15 s
    for (let i = 0; i < 8; i++) { await p.poll() } // eight passes inside one second of fake time: the budget of 30 a minute holds
    expect(calls.length).toBeLessThanOrEqual(30)
  })
})

describe('M3: an instruction cannot name a US share', () => {
  it('"Invest regularly" refuses a US instrument with a plain reason, and an Indian one still passes', () => {
    const k = kitOpen(); px(k)
    const sched = { type: 'every', minutes: 60 }
    let fields: Record<string, string> | undefined
    try { buildDraft(k.ctx, k.userId, 'invest', { instrumentId: SPY, amount: 500_000, schedule: sched }, { expiresAt: k.clock.now() + DAY, runMode: 'auto' }, k.clock.now()) } catch (e) { fields = (e as { fields?: Record<string, string> }).fields }
    expect(fields?.instrumentId).toMatch(/US shares and ETFs can only be bought or sold by an order you place and approve yourself/)
    expect(() => buildDraft(k.ctx, k.userId, 'invest', { instrumentId: 'coindcx:BTCINR', amount: 500_000, schedule: sched }, { expiresAt: k.clock.now() + DAY, runMode: 'auto' }, k.clock.now())).not.toThrow()
  })
})

// R15-FA-07 (lead's decision, 28 Nov): the net position counts dollar balances and dollar proceeds at the US dollar's reference
// rate, as it counts US shares (holdings() values them at that rate). Until then both were left out, and this test asserted
// that a trade left the figure exactly unchanged. With both counted, a trade moves it by what it cost or earned and nothing
// else: the dollars paid less the share held (spread and fees) on a purchase, and the dollars gained on the round trip.
describe('M4: a US trade moves the net position only by what it cost or earned', () => {
  it('a US purchase lowers it by exactly the dollars paid less the share held; the round trip by the dollars it lost or gained', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00')
    const net = (): number => overview(k.db, k.market, k.userId, k.clock.now()).netWorth
    const dollars = (): bigint => balance(k.db, k.userId, 'bank:USD') + balance(k.db, k.userId, 'recv:USD')
    const r = referenceRates(k.market, k.clock.now()).get('USD')!
    const home = (cents: bigint): number => Number(divRound(cents * r.mid.n, r.mid.d, 'halfExpand'))
    const n0 = net(), u0 = dollars()
    order(k, 'n-buy', { instrumentId: SPY, side: 'buy', amount: '120000' }); await settle(k, 4)
    const share = holdings(k.db, k.market, k.userId, k.clock.now()).find((h) => h.instrumentId === SPY)
    expect(share).toBeDefined()
    const cost = home(u0 - dollars()) - share!.value!
    expect(cost).toBeGreaterThan(0) // a purchase at the ask, valued at the bid, with its fee, is never a gain
    expect(cost).toBeLessThan(home(120_000n) / 100) // and costs well under 1% here
    expect(Math.abs(n0 - net() - cost)).toBeLessThanOrEqual(1) // one rounding of the dollars' total
    px(k, SPY, '510.00', '510.05')
    order(k, 'n-sell', { instrumentId: SPY, side: 'sell', qty: String(balance(k.db, k.userId, `pos:${SPY}`)) }); await settle(k, 4)
    expect(holdings(k.db, k.market, k.userId, k.clock.now()).some((h) => h.instrumentId === SPY)).toBe(false)
    expect(Math.abs(net() - n0 - home(dollars() - u0))).toBeLessThanOrEqual(1)
  })
})

describe('settlement skips the Federal Reserve holidays on which NYSE is open', () => {
  it('a sale on Fri 9 Oct 2026 settles Tue 13 Oct (Columbus Day skipped); a sale on Tue 10 Nov 2026 settles Thu 12 Nov (Veterans Day skipped)', () => {
    expect(usSettlementDate('2026-10-09', 1)).toBe('2026-10-13')
    expect(usSettlementDate('2026-11-10', 1)).toBe('2026-11-12')
    expect(usSettlementDate('2027-10-08', 1)).toBe('2027-10-12'); expect(usSettlementDate('2027-11-10', 1)).toBe('2027-11-12')
    expect(usSettlementDate('2026-11-17', 1)).toBe('2026-11-18') // an ordinary day is unchanged
    // NYSE itself is open on both days: only the money waits
    expect(usSession(Date.parse('2026-10-12T15:00:00Z')).open).toBe(true); expect(usSession(Date.parse('2026-11-11T16:00:00Z')).open).toBe(true)
  })
  it('the calendar is labelled with its source and date, no longer NOT VERIFIED', () => {
    expect(CALENDAR_STATUS).toMatch(/nyse\.com\/markets\/hours-calendars.*checked 26 Nov 2026/); expect(CALENDAR_STATUS).not.toMatch(/NOT VERIFIED/)
    expect(CALENDAR_STATUS).toMatch(/SEC release 2023-29/); expect(CALENDAR_STATUS).toMatch(/modelling choice/)
  })
})

describe('L1 and L2: a sale is not blocked by a missing reference rate, and the sheet warns of the cap', () => {
  it('a sale goes through when the dollar rate is out of date, while a purchase is still refused', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00')
    order(k, 'r-buy', { instrumentId: SPY, side: 'buy', amount: '120000' }); await settle(k, 4)
    const qty = String(balance(k.db, k.userId, `pos:${SPY}`))
    k.clock.set(Date.parse('2027-12-20T16:00:00Z')); px(k) // the recorded rate is out of date
    const sell = order(k, 'r-sell', { instrumentId: SPY, side: 'sell', qty }); await settle(k, 4)
    const failures = (getAction(k.db, sell.id)!.policy.checks ?? []).filter((c) => !c.ok).map((c) => c.name)
    expect(failures).not.toContain('reference-rate-usable')
    expect(['working', 'done']).toContain(getAction(k.db, sell.id)!.state); expect(balance(k.db, k.userId, `pos:${SPY}`)).toBe(0n)
    const buy = order(k, 'r-buy2', { instrumentId: SPY, side: 'buy', amount: '100000' }); await settle(k, 2)
    expect((getAction(k.db, buy.id)!.policy.checks ?? []).filter((c) => !c.ok).map((c) => c.name)).toContain('reference-rate-usable')
  })
  it('the sheet previews a sale without a usable rate, and warns before submit that a sale over USD 50,000 is refused', async () => {
    const k = kitOpen(); px(k, SPY, '500.00', '500.05'); buyDollars(k, '2000.00')
    order(k, 'w-buy', { instrumentId: SPY, side: 'buy', amount: '120000' }); await settle(k, 4)
    const held = balance(k.db, k.userId, `pos:${SPY}`)
    // 2,400 shares are not held, but the preview of a big sale states the cap before the refusal: price it so the held shares cross USD 50,000
    px(k, SPY, '30000.00', '30000.05')
    const pv = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'sell', qty: String(held) })
    expect(pv.warnings.join(' ')).toMatch(/over USD.50,000\.00.*will be refused/)
    k.clock.set(Date.parse('2027-12-20T16:00:00Z')); px(k)
    const pv2 = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'sell', qty: String(held) })
    expect(pv2.lines.some((l) => l.label === 'In rupees, about')).toBe(false)
  })
})

describe('L3: the signed document says dollars for a US order', () => {
  it('its top-level currency is USD (thresholds stay in the home currency), an Indian order still says INR, and the signed order is accepted', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00'); k.btc(6_600_000)
    const pv = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', amount: 120_000 })
    const doc = JSON.parse(pv.document) as { v: number; currency: string; instrumentId: string; thresholds: { currency: string }; what: string }
    expect(doc.currency).toBe('USD'); expect(doc.instrumentId).toBe('iso4217:USD'); expect(doc.thresholds.currency).toBe('INR'); expect(doc.what).toMatch(/^Buy USD.1,200\.00/)
    approve(k, pv)
    const a = submitApprovedAction(k.ctx, k.userId, pv.approvalId)
    await settle(k, 4)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    const inr = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'coindcx:BTCINR', side: 'buy', amount: 500_000 })
    expect((JSON.parse(inr.document) as { currency: string }).currency).toBe('INR')
  })
  it('the assistant\'s list does not call a US share a digital asset traded in rupees', () => {
    const k = kitOpen(); px(k)
    const list = buildContext(k.ctx, k.userId, k.clock.now()).instruments as { instrumentId: string; type: string }[]
    const spy = list.find((i) => i.instrumentId === SPY)!
    expect(spy.type).toMatch(/US share or ETF.*US dollars/); expect(spy.type).not.toMatch(/digital asset/)
    expect(list.find((i) => i.instrumentId === 'coindcx:BTCINR')!.type).toBe('digital asset traded in rupees')
  })
})

describe('a market order that would be refused cannot be approved', () => {
  it('on a shut exchange the sheet carries a refusal that says why and offers a limit order; open, it carries none; a limit order never does', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00')
    const open = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', amount: 120_000 })
    expect((open as { refusal?: string }).refusal).toBeUndefined()
    k.clock.set(Date.parse('2026-11-18T23:00:00Z')); px(k) // 6 pm New York
    const shut = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', amount: 120_000 })
    expect((shut as { refusal?: string }).refusal).toMatch(/closed.*A market order is refused while the exchange is shut\. Choose a limit order/)
    const lim = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', type: 'limit', limitPrice: '450.00', amount: 120_000, validity: 'day' })
    expect((lim as { refusal?: string }).refusal).toBeUndefined()
    expect(shut.lines.find((l) => l.label === 'Price status')!.value).toMatch(/closed/)
  })
})

describe('a US sale waits for T+1 like the Indian desks, and the record says so', () => {
  it('the venue fills the sale at once, the action stays working until the settlement day at 10:00 New York time, and then is done', async () => {
    const k = makeKit({ start: Date.parse('2026-11-23T16:00:00Z') }); px(k); buyDollars(k, '2000.00') // Monday 23 Nov (after the dollar's reference was observed, 18 Nov: R15-FA-15)
    order(k, 'ts-buy', { instrumentId: SPY, side: 'buy', amount: '120000' }); await settle(k, 4)
    const sell = order(k, 'ts-sell', { instrumentId: SPY, side: 'sell', qty: String(balance(k.db, k.userId, `pos:${SPY}`)) }); await settle(k, 4)
    const a = getAction(k.db, sell.id)!
    expect(a.state).toBe('working') // designed: the proceeds are due on the next US business day
    expect(k.venues.usExchange!.get(a.economic_id)!.state).toBe('filled')
    expect(a.result.payoutAt).toBe(Date.parse('2026-11-24T15:00:00Z')) // 10:00 New York on Tuesday: what the record states
    k.clock.set(Date.parse('2026-11-24T15:30:00Z')); px(k); await settle(k, 4) // 10:30 Tuesday in New York
    expect(getAction(k.db, sell.id)!.state).toBe('done')
  })
})

describe('duplicate submissions and the venue never part-fills', () => {
  it('two submits of one approval make one action and one fill', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00')
    const pv = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', amount: 120_000 })
    approve(k, pv)
    const results = await Promise.allSettled([Promise.resolve().then(() => submitApprovedAction(k.ctx, k.userId, pv.approvalId)), Promise.resolve().then(() => submitApprovedAction(k.ctx, k.userId, pv.approvalId))])
    // the second is the same economic action returned again (or refused as used): never a second one
    const ids = new Set(results.flatMap((r) => (r.status === 'fulfilled' ? [r.value.id] : [])))
    expect(ids.size).toBe(1)
    await settle(k, 6)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills WHERE instrument_id = ?', SPY)!.n).toBe(1)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM actions WHERE kind = 'order'")!.n).toBe(1)
    sound(k)
  })
  it('a restart mid-execution (a new engine over the same database) resumes: no lost hold, no second fill', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00')
    const a = order(k, 'rs', { instrumentId: SPY, side: 'buy', amount: '120000' })
    await stepAllActions(k.ctx) // the order reaches the venue; the process "stops" here
    await settle(k, 6) // the same actions, stepped again as after a restart, finish once
    await settle(k, 3)
    expect(getAction(k.db, a.id)!.state).toBe('done')
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills WHERE instrument_id = ?', SPY)!.n).toBe(1)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM holds h JOIN accounts a ON a.id = h.account_id WHERE a.user_id = ? AND h.released_at IS NULL", k.userId)!.n).toBe(0)
    sound(k)
  })
  it('the US desk fills whole or not at all: its order states never include partial', async () => {
    const k = kitOpen(); px(k); buyDollars(k, '2000.00')
    order(k, 'p1', { instrumentId: SPY, side: 'buy', amount: '120000' }); order(k, 'p2', { instrumentId: SPY, side: 'buy', type: 'limit', limitPrice: '10.00', amount: '120000' })
    await settle(k, 6)
    const states = k.db.all<{ state: string }>("SELECT DISTINCT state FROM pv_orders WHERE venue = 'paper-us-exchange'").map((r) => r.state)
    expect(states).not.toContain('partially_filled')
    expect(k.db.all<{ state: string }>("SELECT DISTINCT state FROM actions WHERE venue = 'paper-us-exchange'").map((r) => r.state)).not.toContain('partial')
  })
})

describe('the corporate-action guard fails closed', () => {
  it('a price 90% below the last one on a new day is held for checking, never usable, and an ordinary move is not', async () => {
    const k = kitOpen(); let c = 500
    const f = async (url: string) => ({ ok: true, status: 200, json: async () => ({ c: new URL(url).searchParams.get('symbol') === 'SPY' ? c : 100, t: Math.floor(k.clock.now() / 1000) - 2 }) })
    const p = new FinnhubProvider(k.market, 'k', { fetch: f }); await p.poll()
    expect(usPriceState(k.market, SPY, k.clock.now()).label).toBe('Live')
    k.clock.advance(DAY); c = 505; await p.poll() // a 1% move overnight
    expect(usPriceState(k.market, SPY, k.clock.now()).label).toBe('Live')
    k.clock.advance(DAY); c = 50; await p.poll() // a possible 10-for-1 split, or bad data
    const s = usPriceState(k.market, SPY, k.clock.now()); expect(s.label).toBe('Held for checking'); expect(s.usable).toBe(false); expect(s.text).toMatch(/may be a split or a data error. Orders in SPY are paused/)
    const o = order(k, 'held', { instrumentId: SPY, side: 'sell', qty: '1' }); await settle(k, 1)
    expect(getAction(k.db, o.id)!.state).not.toBe('done')
    k.clock.advance(DAY); c = 51; await p.poll(); expect(usPriceState(k.market, SPY, k.clock.now()).label).toBe('Held for checking') // it stays held
  })
})
