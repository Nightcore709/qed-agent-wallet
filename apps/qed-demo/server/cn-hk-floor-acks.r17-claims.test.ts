/**
 * R17 FIX-CLAIMS, item 1 (the claims review of claude/r14 at 1ab7b5a6, Major): the China and Hong Kong desk took the later-dues
 * acknowledgement for the floor's. Its sheet wrote `acknowledged: { belowFloor: accepted.floor.length > 0 }`, and that list held either
 * warning: the worst case itself below the floor, or the worst case less what falls due later below it. An owner shown and accepting
 * only the later-dues warning signed `belowFloor: true`, which skipped the worst-case check at placement and at every fill as well.
 *
 * The engine keeps the two apart (owner.ts previewAction, policy.ts acknowledgedLaterDues), and so does the desk now: each
 * acknowledgement is recorded only when its own warning was shown and accepted; the resting order carries both; at placement and at
 * every fill the worst-case check reads `belowFloor` alone, the later-dues check `belowFloor || belowFloorWithLaterDues` (one who
 * knowingly went below the floor on the worst case itself has accepted the later figure too, never the reverse). A document signed
 * before the change (only `belowFloor`) keeps meaning what it meant.
 *
 * Everything goes through the desk's own sheet, the passkey approval, placement and `tick`. Every figure is SYNTHETIC paper money.
 */
import { describe, expect, it } from 'vitest'
import { CnhkDesk, type OrderTermsIn } from './cn-hk-desk.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { AppError } from './core.ts'
import { countedValue } from './foreign-worst.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { referenceRates } from './fx-rates.ts'
import { ensureAccount, post, verifyLedger } from './ledger.ts'
import { sha256hex } from './receipts.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import { dueLater, worstCase } from './valuation.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { canonical } from '../shared/sha256.ts'
import { zonedInstant } from '../shared/zone.ts'

const DAY = 86_400_000
/** An Indian ETF the household holds: its bid is the price that falls. Its limit is a fall of 25%, so ₹80 off 1,000 units is ₹60,000 off the worst case. */
const ETF = 'xchg:NIFTYBEES'
/** The Tracker Fund (2800) on the Hong Kong exchange, 25.00 / 25.02: one lot of 500 at a limit of 25.02 sets aside HKD 12,523.60. */
class Feed implements PriceFeed {
  held(): boolean { return false }
  quote(id: string, now: number): CnhkQuote | null { return id === 'lst:XHKG:2800' ? { listingId: id, bid: parsePx('25.00')!, ask: parsePx('25.02')!, last: parsePx('25.02')!, prevClose: parsePx('25.00')!, bidSize: 1_000_000n, askSize: 1_000_000n, provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } : null }
}
const LOT: OrderTermsIn = { route: 'hk-direct', listingId: LISTINGS.find((l) => l.code === '2800')!.id, side: 'buy', type: 'limit', qty: '500', limitPrice: '25.02' }
const SET_ASIDE = 1_252_360n

const bid = (k: Kit, price: string): void => { k.clock.advance(1000); k.quote(ETF, 'bid', price) }
const worst = (k: Kit): bigint => BigInt(worstCase(k.db, k.market, k.userId, k.clock.now()).gHat)
/** The floor set in code and written back whole (plain SQL both engines read alike). Raising it loosens nothing. */
const setLine = (k: Kit, line: bigint): void => {
  const p = k.db.get<{ p: string | null }>('SELECT profile_json p FROM users WHERE id = ?', k.userId)?.p
  k.db.run('UPDATE users SET profile_json = ? WHERE id = ?', JSON.stringify({ ...(JSON.parse(p ?? '{}') as object), line: Number(line) }), k.userId)
}
const thrown = (f: () => unknown): { code?: string; message: string } => { try { f(); return { message: 'returned' } } catch (e) { const x = e as AppError; return { code: x.code, message: x.message } } }
const acknowledged = (document: string): unknown => (JSON.parse(document) as { acknowledged: unknown }).acknowledged

/**
 * A rupee household: ₹10,00,000 in the bank, nothing owed, no salary or spending on record. It buys HKD 15,000 at the paper FX desk,
 * holds 1,000 units of the ETF at a bid of ₹280.00, and has a bill of ₹50,000 due in 40 days (after the worst case's 30 days, inside the
 * reserve's 150: the second floor figure counts it, the first does not). `relative` places the floor against the worst case after
 * this buy: +₹10,000 puts the worst case itself below it; −₹10,000 leaves the worst case above it and only the later-dues figure below.
 */
function household(relative: bigint): { k: Kit; desk: CnhkDesk; after: bigint; line: bigint } {
  const k = makeKit({ start: zonedInstant('2026-11-30', '10:00', ZONE), opening: { bank: 100_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { income: 0, spending: 0, personalLoanEmi: 0, homeLoanEmi: 0, lateDays: 0, lostSalaries: 0, line: 0 } })
  const fx = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'HKD', amount: '15000.00', fixed: 'buy' })
  approveWithPasskey(k.db, k.userId, fx.approvalId, k.clock.now())
  convertApproved(k.ctx, k.userId, fx.approvalId)
  // a labelled test position (how it was bought is not what this file is about)
  const i = k.inst(ETF)
  ensureAccount(k.db, k.userId, `pos:${ETF}`, 'asset', i.base_asset, i.name, true, { instrumentId: ETF })
  ensureAccount(k.db, k.userId, `trade:${i.base_asset}`, 'trading', i.base_asset, `${i.base_asset} exchanged for rupees`, false)
  post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'test', ref: 'fixture:etf', memo: 'A test position in an Indian ETF', meta: { fixture: true }, lines: [{ account: `pos:${ETF}`, amount: 1000n }, { account: `trade:${i.base_asset}`, amount: -1000n }] })
  bid(k, '280.00')
  k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'pay_school', k.userId, 'School fees', 'school@upi', 'education', k.clock.now() - 30 * DAY, k.clock.now())
  k.db.run("INSERT INTO bills (id, user_id, payee_id, amount, due_at, memo, state, created_at) VALUES (?, ?, ?, ?, ?, ?, 'due', ?)", 'bill_term', k.userId, 'pay_school', 5_000_000, k.clock.now() + 40 * DAY, 'Term fees', k.clock.now())
  const now = k.clock.now()
  expect(dueLater(k.db, k.userId, now).total).toBe(5_000_000)
  // the worst case after this buy, as the fill counts it: the HKD set aside counts at the reference rate less its measured haircut now, and as nothing once it is a Hong Kong share
  const after = worst(k) - countedValue(referenceRates(k.market, now), 'HKD', SET_ASIDE, now, 'INR').counted
  const line = after + relative
  setLine(k, line)
  return { k, desk: new CnhkDesk(k.db, k.clock, k.market, new Feed()), after, line }
}

describe('R17 FIX-CLAIMS item 1: at the China and Hong Kong desk, the later-dues acknowledgement is not the floor\'s', () => {
  it('the review\'s failure: worst case above the floor, later dues below it; the owner accepts the later-dues warning only; the price falls before the fill so the worst case itself goes below the floor: the fill is refused and the order rests; once the price is back it fills', async () => {
    const { k, desk, after, line } = household(-1_000_000n)
    expect(after - line).toBe(1_000_000n)                                   // ₹10,000 above the floor after this buy
    expect(after - 5_000_000n < line).toBe(true)                             // and ₹40,000 below it with the later dues counted
    // as it stands the sheet refuses, on the later-dues figure
    expect(desk.prepare(k.userId, LOT).refusal).toMatchObject({ code: 'floor', text: expect.stringMatching(/^Counting the ₹50,000\.00 on record that falls due after the next 30 days, this buy would take your worst case/) })
    // asked for knowingly: the one warning that is so is said, and the document records that one acknowledgement, not the floor's
    const s = desk.prepare(k.userId, LOT, true, { acknowledgeFloor: true })
    expect(s.refusal).toBeNull()
    expect(s.lines.find((l) => l.label === 'Set aside for this order')!.value).toBe('HKD 12,523.60')
    expect(s.warnings.filter((w) => w.includes('below your floor'))).toEqual([expect.stringMatching(/^With the ₹50,000 on record that falls due after the next 30 days counted, this takes your worst case to /)])
    // (soft: what is recorded is checked, and the test goes on to the money either way)
    expect.soft(acknowledged(s.approval!.document)).toEqual({ belowFloor: false, belowFloorWithLaterDues: true })
    approveWithPasskey(k.db, k.userId, s.approval!.id, k.clock.now())
    const o = desk.place(k.userId, s.approval!.id)
    expect.soft(desk.get(o.clientRef)!.meta).toMatchObject({ acknowledgedFloor: false, acknowledgedLaterDues: true })
    // the price falls before the fill: ₹80 off 1,000 units, a quarter of it kept as the limit, is ₹60,000 off the worst case
    const before = worst(k)
    bid(k, '200.00')
    expect(before - worst(k)).toBe(6_000_000n)
    await desk.tick()
    expect(desk.get(o.clientRef)).toMatchObject({ state: 'new', filledQty: 0n, meta: { lastCode: 'floor' } })
    expect(String(desk.get(o.clientRef)!.meta.lastNote)).toMatch(/^Not filled now: with this order counted as filled, your worst case is ₹[\d,.]+, below your floor of ₹[\d,.]+\./)
    // the price comes back: the worst case is above the floor again, the later-dues figure is still below it and was accepted, so it fills
    bid(k, '280.00')
    await desk.tick()
    expect(desk.get(o.clientRef)!.state).toBe('filled')
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })

  it('at placement too: the later-dues acknowledgement signed, then the price falls before the order is placed: placement is refused on the worst case itself, nothing set aside', () => {
    const { k, desk } = household(-1_000_000n)
    const s = desk.prepare(k.userId, LOT, true, { acknowledgeFloor: true })
    expect.soft(acknowledged(s.approval!.document)).toEqual({ belowFloor: false, belowFloorWithLaterDues: true })
    approveWithPasskey(k.db, k.userId, s.approval!.id, k.clock.now())
    bid(k, '200.00')
    expect(thrown(() => desk.place(k.userId, s.approval!.id))).toMatchObject({ code: 'floor', message: expect.stringMatching(/^This buy would take your worst case \(₹[\d,.]+\) below your floor \(₹[\d,.]+\) once HKD that counts toward it is spent\. You were not shown and did not accept going below your floor\.$/) })
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_orders WHERE venue = 'paper-cnhk'")!.n).toBe(0)
    expect(k.db.all<{ ref: string }>('SELECT ref FROM holds WHERE released_at IS NULL').filter((h) => h.ref.startsWith('cnhk:'))).toEqual([])   // plain SQL both engines read alike (db-ratchet-constructs)
  })

  it('the floor\'s own acknowledgement still waives both: the worst case itself below the floor on the sheet, both warnings said and both recorded; it places, and fills after the price falls too', async () => {
    const { k, desk, after, line } = household(1_000_000n)
    expect(line - after).toBe(1_000_000n)                                   // this buy takes the worst case ₹10,000 below the floor
    expect(desk.prepare(k.userId, LOT).refusal).toMatchObject({ code: 'floor', text: expect.stringMatching(/^This buy would take your worst case/) })
    const s = desk.prepare(k.userId, LOT, true, { acknowledgeFloor: true })
    expect(s.refusal).toBeNull()
    expect(s.warnings.filter((w) => w.includes('below your floor'))).toEqual([
      expect.stringMatching(/^This takes your worst case to ₹[\d,.]+, below your floor of ₹[\d,.]+\./),
      expect.stringMatching(/^With the ₹50,000 on record that falls due after the next 30 days counted, this takes your worst case to /),
    ])
    expect(acknowledged(s.approval!.document)).toEqual({ belowFloor: true, belowFloorWithLaterDues: true })
    approveWithPasskey(k.db, k.userId, s.approval!.id, k.clock.now())
    const o = desk.place(k.userId, s.approval!.id)
    expect(desk.get(o.clientRef)!.meta).toMatchObject({ acknowledgedFloor: true, acknowledgedLaterDues: true })
    bid(k, '200.00')
    await desk.tick()
    expect(desk.get(o.clientRef)!.state).toBe('filled')
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })

  it('a document signed before this change (only `belowFloor`, written for either warning) keeps meaning what it meant: both checks waived at placement and at the fill', async () => {
    const { k, desk } = household(-1_000_000n)
    const s = desk.prepare(k.userId, LOT, true, { acknowledgeFloor: true })
    // the document as the sheet wrote it until this change, for the same later-dues warning, before the owner signs it
    const old = canonical({ ...(JSON.parse(s.approval!.document) as object), acknowledged: { belowFloor: true } })
    k.db.run('UPDATE approvals SET document = ?, doc_hash = ? WHERE id = ?', old, sha256hex(old), s.approval!.id)
    approveWithPasskey(k.db, k.userId, s.approval!.id, k.clock.now())
    const o = desk.place(k.userId, s.approval!.id)
    expect(desk.get(o.clientRef)!.meta).toMatchObject({ acknowledgedFloor: true })
    expect(desk.get(o.clientRef)!.meta.acknowledgedLaterDues).toBeUndefined()
    bid(k, '200.00')
    await desk.tick()
    expect(desk.get(o.clientRef)!.state).toBe('filled')
  })

  it('without any acknowledgement nothing changes: the sheet refuses on the later-dues figure, and asking for the reserve accepts no floor', () => {
    const { k, desk } = household(-1_000_000n)
    expect(desk.prepare(k.userId, LOT).approval).toBeNull()
    expect(desk.prepare(k.userId, LOT, true, { acknowledgeReserve: true }).refusal).toMatchObject({ code: 'floor' })
  })
})
