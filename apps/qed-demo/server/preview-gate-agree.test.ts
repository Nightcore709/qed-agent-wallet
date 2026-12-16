/**
 * R15 (the mandate, "Financial enforcement": "A preview and execution gate must agree when evaluated against the same state.").
 *
 * QA's fault, set up as it ran: presentation mode, two processes over one database. The API process prices the sheet (owner.ts
 * previewAction) with a Market of its own: it reads prices from the database and holds no order book in memory. The engine process
 * decides and fills (policy.ts decide, the crypto desk) with the generated book its feed sets on every tick. The floor's figure for
 * a crypto buy (valuation.ts buyAtRisk) walks the book its Market holds: the sheet's process held none, so the sheet judged a buy
 * larger than the book as if it filled whole at the best prices, and the engine then refused the same order on the same state.
 *
 * The rule itself is recorded (D-246 (c); R15-FA-26, floor-d243.r15-finfix.test.ts): a purchase the book as it stands cannot fill is
 * refused at the sheet, with that reason, before anything is signed. These tests hold the sheet to it in the API process too.
 * SYNTHETIC prices.
 *
 *   npx vitest run server/preview-gate-agree.test.ts --maxWorkers=2
 */
import { describe, expect, it } from 'vitest'
import { istInstant } from './core.ts'
import { createAction, DATA_WAIT_MS, getAction, stepAllActions } from './execute.ts'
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

describe('a market buy larger than the generated book (QA: ₹6,00,000.00 of USDT, the book holds about ₹4,34,000; floor ₹5,00,000.00)', () => {
  it('the household is QA\'s: ₹8,00,000.00 in the bank, a worst case of ₹6,50,000.00 before the order', () => {
    const { k } = stage()
    expect(balance(k.db, k.userId, 'bank')).toBe(80_000_000n)
    expect(worstCase(k.db, k.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId)).gHat).toBe(65_000_000)
  })

  it('the sheet refuses it before anything is signed, in the gate\'s own sentence and with the gate\'s own figures; it does not say it would fill in part', async () => {
    const s = stage()
    const r = await both(s, 60_000_000)
    expect(r.failing.map((c) => c.name)).toContain('book-can-fill')
    const book = r.gate.checks.find((c) => c.name === 'book-can-fill')!
    expect(book.detail).toBe(BOOK_SENTENCE(60_000_000))
    expect(r.sheet.refusal ?? '(the sheet refused nothing)', 'the same sentence, before the person signs').toContain(book.detail)
    // one figure for what it does to the worst case: all of it counted at risk, as the engine counts an order the book cannot fill
    expect(r.floor.detail).toContain(`Worst case ${inr(r.sheet.worst.before)}, floor ${inr(r.sheet.worst.line)};`)
    expect(r.floor.detail).toContain(`after: ${inr(r.sheet.worst.after)}.`)
    expect(r.sheet.worst).toEqual({ before: 65_000_000, after: 5_000_000, line: 50_000_000 })
    expect(r.sheet.warnings.join(' | ')).not.toMatch(/would fill in part/)
  })

  it('signed and sent all the same, it is blocked with that sentence and nothing leaves the bank', async () => {
    const s = stage(), { k } = s
    const bank0 = balance(k.db, k.userId, 'bank')
    const r = await both(s, 60_000_000)
    for (let i = 0; i < 4; i++) await tick(s)
    const a = getAction(k.db, r.action.id)!
    expect(a.state, a.error ?? '').toBe('blocked')
    expect(a.error).toBe(BOOK_SENTENCE(60_000_000))
    expect(balance(k.db, k.userId, 'bank')).toBe(bank0)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_orders WHERE user_id = ?', k.userId)!.n, 'nothing reached the desk').toBe(0)
  })

  it('the gate does not say "When you approved this it stayed above your floor. It no longer does" on a state that did not change', async () => {
    const r = await both(stage(), 60_000_000)
    expect(r.said).not.toMatch(/It no longer does/)
  })
})

describe('at the edge of the book', () => {
  it('well inside it: the sheet and the gate both allow it, it fills whole, and the money that leaves the bank is what the sheet said, to the paisa', async () => {
    const s = stage(), { k } = s
    const bank0 = balance(k.db, k.userId, 'bank')
    const r = await both(s, 30_000_000)
    expect(r.sheet.refusal).toBeUndefined()
    expect(r.failing).toEqual([])
    expect(r.floor.detail).toContain(`after: ${inr(r.sheet.worst.after)}.`)
    for (let i = 0; i < 4; i++) await tick(s)
    expect(getAction(k.db, r.action.id)!.state).toBe('done')
    expect(bank0 - balance(k.db, k.userId, 'bank')).toBe(leavesBank(r.sheet))
  }, 60_000)

  it('the largest amount the book can fill is allowed by both; one paisa more is refused by both with the same sentence', async () => {
    const probe = stage()
    const refusedForBook = async (amount: number): Promise<boolean> => /order book as it stands cannot fill/.test((await previewAction(probe.api, probe.k.userId, raw(amount))).refusal ?? '')
    let lo = 40_000_000, hi = 46_000_000
    expect(await refusedForBook(lo), '₹4,00,000.00 is inside the book').toBe(false)
    expect(await refusedForBook(hi), '₹4,60,000.00 is past it').toBe(true)
    while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if (await refusedForBook(mid)) hi = mid; else lo = mid }

    const inside = stage(), bank0 = balance(inside.k.db, inside.k.userId, 'bank')
    const a = await both(inside, lo)
    expect(a.sheet.refusal).toBeUndefined()
    expect(a.failing).toEqual([])
    expect(a.floor.detail).toContain(`after: ${inr(a.sheet.worst.after)}.`)
    for (let i = 0; i < 4; i++) await tick(inside)
    // the desk fills what the book offers inside the worst price and cancels what is left, as the sheet says of a market order
    expect(['done', 'partial']).toContain(getAction(inside.k.db, a.action.id)!.state)
    expect(bank0 - balance(inside.k.db, inside.k.userId, 'bank')).toBe(leavesBank(a.sheet))

    const past = stage()
    const b = await both(past, hi)
    expect(b.failing[0]).toMatchObject({ name: 'book-can-fill', detail: BOOK_SENTENCE(hi) })
    expect(b.sheet.refusal).toContain(BOOK_SENTENCE(hi))
    expect(b.floor.detail).toContain(`after: ${inr(b.sheet.worst.after)}.`)
  }, 120_000)
})

describe('against the floor', () => {
  it('an order the book can fill but which takes the worst case below the floor: the sheet and the gate give the same figure, and the same answer (the owner may, knowingly; the document says so)', async () => {
    const s = stage(2_000_000n) // room for ₹20,000.00 of risk
    const r = await both(s, 30_000_000)
    expect(r.sheet.worst.after).toBeLessThan(r.sheet.worst.line)
    expect(r.sheet.warnings[0]).toMatch(/^This takes your worst case to ₹[\d,.]+, below your floor of ₹[\d,.]+\. You may do it yourself; QED's instructions may not\.$/)
    expect(r.sheet.requiresStepUp).toBe(true)
    expect(JSON.parse(r.sheet.document).acknowledged.belowFloor).toBe(true)
    expect(r.sheet.refusal).toBeUndefined()
    expect(r.failing).toEqual([])
    expect(r.floor.detail).toContain(`after: ${inr(r.sheet.worst.after)}. Below your floor. Allowed: you were shown this and approved it yourself.`)
    expect(r.said).not.toMatch(/It no longer does/)
  })
})

describe('on an unchanged state, whatever the size and the room, the sheet and the gate give one verdict and one figure', () => {
  it('six sizes across the book\'s edge, two floors: refused by the gate exactly when the sheet refused; the same worst case after; never "It no longer does"', async () => {
    const seen: string[] = []
    for (const room of [15_000_000n, 3_000_000n]) {
      for (const amount of [5_000_000, 20_000_000, 40_000_000, 43_600_000, 44_000_000, 60_000_000]) {
        const r = await both(stage(room), amount)
        const where = `${inr(amount)} with room ${inr(room)}`
        expect(r.failing.length > 0, `${where}: gate ${r.failing.map((c) => c.name).join(',') || 'allows'}; sheet ${r.sheet.refusal ?? 'allows'}`).toBe(r.sheet.refusal !== undefined)
        if (r.failing.length) expect(r.sheet.refusal, where).toContain(r.failing[0]!.detail)
        expect(r.floor.detail, where).toContain(`after: ${inr(r.sheet.worst.after)}.`)
        expect(r.said, where).not.toMatch(/It no longer does/)
        seen.push(r.failing.length ? 'refused' : 'allowed')
      }
    }
    expect(seen.filter((x) => x === 'refused').length, 'the sweep crosses the edge: some are refused').toBeGreaterThan(0)
    expect(seen.filter((x) => x === 'allowed').length, 'and some are allowed').toBeGreaterThan(0)
  }, 120_000)
})

describe('when the state does change after the approval, the gate says what stands in the way', () => {
  it('the book thins between the approval and the sending: the order is not sent, and the reason on its record is the book', async () => {
    const s = stage(), { k } = s
    const bank0 = balance(k.db, k.userId, 'bank')
    const sheet = await previewAction(s.api, k.userId, raw(30_000_000))
    expect(sheet.refusal).toBeUndefined()
    approveWithPasskey(k.db, k.userId, sheet.approvalId, k.clock.now())
    const action = submitApprovedAction(s.api, k.userId, sheet.approvalId)
    feed(s, '100') // ten levels of 100 USDT: about ₹86,900 in all
    await stepAllActions(s.engine)
    const a = getAction(k.db, action.id)!
    expect(a.state, a.error ?? '').toBe('blocked')
    expect(a.error).toBe(BOOK_SENTENCE(30_000_000))
    expect(balance(k.db, k.userId, 'bank')).toBe(bank0)
  })
})

describe('R15-FA-44: a deciding process that holds no order book yet (the engine before its feed\'s first tick after a restart)', () => {
  /** An engine process just started over the same database: prices from the database, no book in its Market's memory. */
  const restarted = (s: Stage, fetch = bookFetcher(true)): Ctx => { const market = new Market(s.k.db, s.k.clock); return { db: s.k.db, clock: s.k.clock, market, venues: buildVenues(s.k.db, market, s.k.clock, fetch) } }
  const signed = async (s: Stage, amount: number) => { const sheet = await previewAction(s.api, s.k.userId, raw(amount)); approveWithPasskey(s.k.db, s.k.userId, sheet.approvalId, s.k.clock.now()); return { sheet, action: submitApprovedAction(s.api, s.k.userId, sheet.approvalId) } }
  const NO_BOOK = /^No order book for .+ has reached QED yet, so it is not known whether the book can fill a purchase of ₹[\d,.]+\. It is asked again in a moment; nothing is sent meanwhile\.$/

  it('its decision does not pass on the missing book: it holds the order (a wait, not a refusal on the merits)', async () => {
    const s = stage(), { k } = s, engine2 = restarted(s)
    const { action } = await signed(s, 60_000_000)
    const failing = decide(engine2, getAction(k.db, action.id)!, k.clock.now()).checks.filter((c) => !c.ok)
    expect(failing.map((c) => [c.name, c.transient])).toEqual([['book-can-fill', true]])
    expect(failing[0]!.detail).toMatch(NO_BOOK)
  })

  it('its next step obtains the desk\'s book and decides on it: QA\'s order is refused with the plain sentence, as the sheet refused it; nothing moves', async () => {
    const s = stage(), { k } = s, engine2 = restarted(s), bank0 = balance(k.db, k.userId, 'bank')
    const { sheet, action } = await signed(s, 60_000_000)
    await stepAllActions(engine2)
    const a = getAction(k.db, action.id)!
    expect(a.state, a.error ?? '').toBe('blocked')
    expect(a.error).toBe(BOOK_SENTENCE(60_000_000))
    expect(sheet.refusal).toContain(a.error!)
    expect(balance(k.db, k.userId, 'bank')).toBe(bank0)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_orders WHERE user_id = ?', k.userId)!.n).toBe(0)
  })

  it('an order the book can fill: obtained at the step, decided on it, filled; what leaves the bank is what the sheet said, to the paisa', async () => {
    const s = stage(), { k } = s, engine2 = restarted(s), bank0 = balance(k.db, k.userId, 'bank')
    const { sheet, action } = await signed(s, 30_000_000)
    for (let i = 0; i < 4; i++) { feed(s); await stepAllActions(engine2); await engine2.venues.crypto.tick(); await stepAllActions(engine2); k.clock.advance(1000) }
    expect(getAction(k.db, action.id)!.state).toBe('done')
    expect(bank0 - balance(k.db, k.userId, 'bank')).toBe(leavesBank(sheet))
  }, 60_000)

  it('an owner\'s order with no approval attached still waits for its approval, book or no book (the hold is for orders that could otherwise be sent)', async () => {
    const s = stage(), { k } = s, engine2 = restarted(s, async () => { throw new Error('order book unavailable (test)') })
    const a = createAction(engine2, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'unapproved', params: { instrumentId: USDT, side: 'buy', type: 'market', amount: '3000000', maxSlippageBps: 100, purpose: 'manual' } })
    await stepAllActions(engine2)
    expect(getAction(k.db, a.id)!.state).toBe('awaiting_approval')
    k.clock.advance(1000); feed(s); await stepAllActions(engine2)
    expect(getAction(k.db, a.id)!.state).toBe('awaiting_approval')
  })

  it('no book can be had (the desk\'s fetch fails): the order waits, nothing set aside or sent; when the wait for data runs out it is refused with that reason', async () => {
    const s = stage(), { k } = s, engine2 = restarted(s, async () => { throw new Error('order book unavailable (test)') }), bank0 = balance(k.db, k.userId, 'bank')
    const { action } = await signed(s, 30_000_000)
    await stepAllActions(engine2)
    const waiting = getAction(k.db, action.id)!
    expect(waiting.state).toBe('planned')
    expect(String(waiting.result.waitingFor)).toMatch(NO_BOOK)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM holds WHERE user_id = ? AND released_at IS NULL', k.userId)!.n).toBe(0)
    k.clock.advance(DATA_WAIT_MS + 1000); feed(s) // the prices stay fresh; only the book is missing
    await stepAllActions(engine2)
    const a = getAction(k.db, action.id)!
    expect(a.state, a.error ?? '').toBe('blocked')
    expect(a.error).toMatch(NO_BOOK)
    expect(balance(k.db, k.userId, 'bank')).toBe(bank0)
  })
})

describe('a dollar household on the US desk (it fills whole or not at all; no order book is read): the sheet and the gate agree there too', () => {
  it('a market buy of USD 1,000.00 with room to spare, and with too little: one verdict, one figure in dollars, never "It no longer does"', async () => {
    const SPY = 'xus:SPY', NY = Date.parse('2026-11-18T16:00:00Z') // 11:00 in New York on a Wednesday: the exchange is open
    for (const room of [500_000n, 50_000n]) {
      const k = makeKit({ start: NY, profile: { homeCurrency: 'USD' } as never })
      for (const [type, price] of [['bid', '500.00'], ['ask', '500.05']] as const) k.market.update({ instrumentId: SPY, type, price, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' })
      const w = worstCase(k.db, k.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId))
      k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', ${asNumber(w.gHat - Number(room))}) WHERE id = ?`, w.gHat - Number(room), k.userId)
      // each in the household's own currency context, as a request and the engine's step run them (D-265)
      const sheet = await inHomeCurrency('USD', () => previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: SPY, side: 'buy', amount: 100_000 }))
      approveWithPasskey(k.db, k.userId, sheet.approvalId, k.clock.now())
      const action = submitApprovedAction(k.ctx, k.userId, sheet.approvalId)
      const gate = await inHomeCurrency('USD', () => decide(k.ctx, getAction(k.db, action.id)!, k.clock.now()))
      const failing = gate.checks.filter((c) => !c.ok), floor = gate.checks.find((c) => c.name === 'worst-case-stays-above-floor')!
      const where = `room ${homeMoneyMinor(room, 'USD')}`
      expect(failing.length > 0, `${where}: gate ${failing.map((c) => `${c.name}: ${c.detail}`).join(' | ') || 'allows'}; sheet ${sheet.refusal ?? 'allows'}`).toBe(sheet.refusal !== undefined)
      expect(floor.detail, where).toContain(`after: ${homeMoneyMinor(sheet.worst.after, 'USD')}.`)
      expect(JSON.parse(sheet.document).acknowledged.belowFloor, where).toBe(room < 100_000n)
      expect(gate.checks.map((c) => c.detail).join(' | '), where).not.toMatch(/It no longer does|₹/)
    }
  }, 60_000)
})
