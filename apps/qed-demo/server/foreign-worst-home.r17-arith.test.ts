/**
 * R17 (ADR-5 amendment A2, its fourth bullet; A11): what money held in another currency counts for in the worst case, by the
 * household's HOME currency.
 *
 * The rule, frozen as it is today: a rupee household's balance in another currency counts at its reference rate less the stated
 * allowance, rounded down. For every other home it counts NOTHING, and each such balance is listed as not counted with a plain
 * reason: the allowance is argued from the rupee's own history and nothing has been measured for another pair.
 *
 * Before this lane `foreignHeldWorst` took no home currency and counted in rupee paise, whoever asked. The decision recorded that
 * this "cannot happen yet" because the exchange is closed to other homes. One case CAN happen today and is pinned below: a Hong
 * Kong dollar household that sells a Hong Kong listing has the sale money in `recv:HKD` until it settles, beside an empty `bank:HKD`
 * the desk opened; it was counted at the rupee rate, in paise, and added to a figure in Hong Kong cents (a worst case above all the
 * money the household ever had). It now counts nothing until it reaches the bank, and says so.
 *
 * A rupee household's result is byte-identical: compared here with a frozen copy of the old function over generated balances.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { CnhkDesk, type OrderTermsIn } from './cn-hk-desk.ts'
import { setHoldingsFeed } from './cn-hk-holdings.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import type { Db } from './core.ts'
import { countedValue, haircutBps, FOREIGN_WORDS, type ForeignWorst, foreignHeldWorst } from './foreign-worst.ts'
import { ensureCurrencyAccounts } from './fx.ts'
import { rateUnusable, referenceRates } from './fx-rates.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { account, balance, ensureAccount, placeHold, post } from './ledger.ts'
import type { Market } from './market.ts'
import { type Kit, makeKit } from './testkit.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { waitingOrders, worstCase } from './valuation.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { type Currency, FOREIGN_CURRENCIES, minorUnit } from '../shared/currency.ts'
import { divRound, pow10 } from '../shared/instrument.ts'
import { zonedInstant } from '../shared/zone.ts'

type Foreign = Exclude<Currency, 'INR'>
const T = Date.parse('2026-11-25T05:00:00Z')
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `${x}n` : x)))

// ------------------------------------------------------------------------------------------------ the old functions, frozen (claude/r14 at 1a5a546b)
function frozenCountedValue(refs: ReturnType<typeof referenceRates>, c: Foreign, held: bigint, now: number): { counted: bigint; why: string | null } {
  const r = refs.get(c)
  const why = rateUnusable(r, c, now)
  if (why || !r) return { counted: 0n, why: why ?? `no reference rate for ${c}` }
  const paise = divRound(held * r.mid.n * pow10(minorUnit('INR')), r.mid.d * pow10(minorUnit(c)), 'floor')
  const bps = haircutBps(c) // R17 G-RATES (14 Dec): the frozen function with the measured haircut for each currency in place of the single 10%; none measured, nothing counted
  if (bps === null) return { counted: 0n, why: `no allowance has been measured for ${c}` }
  return { counted: (paise * BigInt(10_000 - bps)) / 10_000n, why: null }
}
function frozenForeignHeldWorst(db: Db, market: Market | null, userId: string, now: number): ForeignWorst {
  const lines: ForeignWorst['lines'] = []
  const abroad: ForeignWorst['abroad'] = []
  let total = 0n
  let refs: ReturnType<typeof referenceRates> | null = null
  for (const c of FOREIGN_CURRENCIES as readonly Foreign[]) {
    if (account(db, userId, `xb:${c}`)) { const a = balance(db, userId, `xb:${c}`); if (a > 0n) abroad.push({ currency: c, amount: a }) }
    if (!account(db, userId, `bank:${c}`)) continue
    const held = balance(db, userId, `bank:${c}`) + (account(db, userId, `recv:${c}`) ? balance(db, userId, `recv:${c}`) : 0n)
    if (held <= 0n) continue
    refs ??= referenceRates(market, now)
    const { counted, why } = frozenCountedValue(refs, c, held, now)
    total += counted
    lines.push({ currency: c, balance: held, counted: counted.toString(), why })
  }
  return { total, lines, words: FOREIGN_WORDS, abroad }
}

// ------------------------------------------------------------------------------------------------ helpers
let n = 0
/** Put `minor` of a currency into one of its accounts, balanced in that currency (as the desk books it, without the desk). */
function credit(k: Kit, userId: string, code: string, c: Foreign, minor: bigint): void {
  if (minor <= 0n) return
  ensureCurrencyAccounts(k.db, userId, c)
  if (code.startsWith('recv:')) ensureAccount(k.db, userId, code, 'asset', c, `${c} from a sale, on their way`, true)
  post(k.db, { userId, ts: k.clock.now(), kind: 'test', ref: `t:${n++}`, memo: 'a balance for the test', lines: [{ account: code, amount: minor }, { account: `fx:${c}`, amount: -minor }] })
}
/** The worst case by the home-money rule alone: nothing in another currency in it. */
const homeRule = (w: ReturnType<typeof worstCase>): number => w.cash + w.deposits + w.setAside + w.inTransit + w.holdingsWorst - w.card - w.reserves - w.waiting
const foreignPart = (w: ReturnType<typeof worstCase>) => w.parts.find((p) => p.label.startsWith('Money held in other currencies'))

describe('a rupee household: byte-identical to the function it replaces', () => {
  const amount = fc.bigInt({ min: 0n, max: 10n ** 12n })
  const holdings = fc.array(fc.tuple(fc.constantFrom(...(FOREIGN_CURRENCIES as readonly Foreign[])), fc.constantFrom('bank', 'recv', 'xb'), amount), { minLength: 1, maxLength: 8 })

  it('foreignHeldWorst, its lines, its words and the worst case built on it, over generated balances in every currency', () => {
    fc.assert(fc.property(holdings, (hs) => {
      const k = makeKit({ start: T })
      for (const [c, kind, minor] of hs) credit(k, k.userId, `${kind}:${c}`, c, minor)
      const old = frozenForeignHeldWorst(k.db, k.market, k.userId, T)
      expect(plain(foreignHeldWorst(k.db, k.market, k.userId, T))).toEqual(plain(old))
      expect(plain(foreignHeldWorst(k.db, k.market, k.userId, T, 'INR'))).toEqual(plain(old))
      const w = worstCase(k.db, k.market, k.userId, T)
      expect(w.foreign).toBe(Number(old.total))
      expect(w.gHat).toBe(homeRule(w) + Number(old.total))
      // the line a rupee household reads, rebuilt from the frozen result with the sentence as it has always been
      const note = `${old.words}${old.lines.some((l) => l.why) ? ` Not counted: ${old.lines.filter((l) => l.why).map((l) => `${l.currency} (${l.why})`).join('; ')}.` : ''}`
      expect(foreignPart(w)).toEqual(old.lines.length ? { label: 'Money held in other currencies', amount: Number(old.total), note } : undefined)
    }), { seed: 20261210, numRuns: 40 })
  })

  it('countedValue with the rupee named is the old countedValue, for every currency', () => {
    const refs = referenceRates(null, T)
    fc.assert(fc.property(fc.constantFrom(...(FOREIGN_CURRENCIES as readonly Foreign[])), amount, (c, held) => {
      expect(countedValue(refs, c, held, T, 'INR')).toEqual(frozenCountedValue(refs, c, held, T))
      expect(countedValue(refs, c, held, T, 'INR')).toEqual(frozenCountedValue(refs, c, held, T))
    }), { seed: 20261210, numRuns: 2000 })
  })

  it('money set aside in another currency for a resting order lowers the worst case by exactly what it counted for, as before', () => {
    fc.assert(fc.property(fc.constantFrom('USD', 'HKD', 'CNH', 'JPY', 'BHD') as fc.Arbitrary<Foreign>, fc.bigInt({ min: 2n, max: 10n ** 10n }), (c, held) => {
      const k = makeKit({ start: T })
      credit(k, k.userId, `bank:${c}`, c, held)
      const before = worstCase(k.db, k.market, k.userId, T)
      placeHold(k.db, k.userId, `bank:${c}`, held / 2n, 'a resting order (test)', 'cnhk:lst:test', T)
      const refs = referenceRates(null, T)
      const lowers = frozenCountedValue(refs, c, held / 2n, T).counted
      expect(waitingOrders(k.db, k.market, k.userId, T).total).toBe(lowers)
      expect(worstCase(k.db, k.market, k.userId, T).gHat).toBe(before.gHat - Number(lowers))
    }), { seed: 20261210, numRuns: 25 })
  })
})

describe('a household whose home is not the rupee: a balance in another currency counts nothing, and says so', () => {
  for (const home of ['USD', 'EUR', 'GBP', 'HKD'] as const) {
    it(`${home}: its worst case is its home-money rule, with and without the other currencies`, () => {
      const k = makeKit({ start: T, profile: { homeCurrency: home } })
      const before = worstCase(k.db, k.market, k.userId, T)
      expect(before.gHat).toBe(homeRule(before))
      const others = (['USD', 'GBP', 'JPY', 'BHD', 'HKD', 'AED'] as const).filter((c) => c !== home)
      for (const c of others) credit(k, k.userId, `bank:${c}`, c, 5_000_000n)
      credit(k, k.userId, `recv:${others[0]}`, others[0]!, 1_234_567n)
      const fw = foreignHeldWorst(k.db, k.market, k.userId, T)
      expect(fw.total).toBe(0n)
      expect(fw.lines.map((l) => l.currency)).toEqual(FOREIGN_CURRENCIES.filter((c) => (others as readonly string[]).includes(c)))
      for (const l of fw.lines) {
        expect(l.counted, l.currency).toBe('0')
        expect(l.why, l.currency).toMatch(new RegExp(`how far ${l.currency} can fall against ${home} has not been measured`))
      }
      expect(fw.words).not.toBe(FOREIGN_WORDS) // the sentence about the 10% allowance is not said where nothing counts
      expect(fw.words).not.toMatch(/rupee/i)
      const w = worstCase(k.db, k.market, k.userId, T)
      expect(w.foreign).toBe(0)
      expect(w.gHat).toBe(homeRule(w))
      expect(w.gHat).toBe(before.gHat) // money in another currency added nothing; the old function added rupee paise to this figure
      const part = foreignPart(w)!
      expect(part.amount).toBe(0)
      expect(part.note).toMatch(/Not counted: /)
      for (const c of others) expect(part.note, c).toContain(`${c} (how far ${c} can fall against ${home} has not been measured`)
    })
  }

  it('the yen and the dinar as homes, named to the function: nothing counted, each balance listed with the reason', () => {
    const k = makeKit({ start: T })
    for (const c of ['USD', 'EUR', 'HKD'] as const) credit(k, k.userId, `bank:${c}`, c, 100_000n)
    for (const home of ['JPY', 'BHD'] as const) {
      const fw = foreignHeldWorst(k.db, k.market, k.userId, T, home)
      expect(fw.total, home).toBe(0n)
      expect(fw.lines.map((l) => [l.currency, l.counted])).toEqual([['USD', '0'], ['EUR', '0'], ['HKD', '0']])
      for (const l of fw.lines) expect(l.why).toMatch(new RegExp(`against ${home} has not been measured`))
    }
  })

  it('countedValue: only the rupee counts another currency; every other home gets nothing and the reason', () => {
    const refs = referenceRates(null, T)
    for (const home of ['USD', 'EUR', 'JPY', 'BHD', 'HKD'] as const) for (const c of ['USD', 'GBP', 'JPY', 'BHD', 'HKD'] as const) {
      const got = countedValue(refs, c, 100_000n, T, home)
      expect(got.counted, `${c} for a ${home} household`).toBe(0n)
      expect(got.why, `${c} for a ${home} household`).toMatch(c === home ? /your own currency/ : new RegExp(`how far ${c} can fall against ${home} has not been measured`))
    }
  })

  it('money set aside in another currency for a resting order lowers the worst case by nothing, as nothing was counted for it', () => {
    const k = makeKit({ start: T, profile: { homeCurrency: 'USD' } })
    credit(k, k.userId, 'bank:HKD', 'HKD', 2_000_000n)
    const before = worstCase(k.db, k.market, k.userId, T)
    placeHold(k.db, k.userId, 'bank:HKD', 1_000_000n, 'a resting order (test)', 'cnhk:lst:test', T)
    expect(waitingOrders(k.db, k.market, k.userId, T).total).toBe(0n)
    const w = worstCase(k.db, k.market, k.userId, T)
    expect(w.gHat).toBe(before.gHat)
    expect(w.gHat).toBe(homeRule(w))
  })
})

describe('REACHABLE TODAY: a Hong Kong dollar household\'s sale money on its way (recv:HKD)', () => {
  const etf = LISTINGS.find((l) => l.code === '2800')!
  class Feed implements PriceFeed {
    held(): boolean { return false }
    quote(id: string, now: number): CnhkQuote | null { return id === etf.id ? { listingId: id, bid: parsePx('24.98')!, ask: parsePx('25.02')!, last: parsePx('25.02')!, prevClose: parsePx('25.00')!, bidSize: 1_000_000n, askSize: 1_000_000n, provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } : null }
  }
  const order = (side: 'buy' | 'sell'): OrderTermsIn => ({ route: 'hk-direct', listingId: etf.id, side, type: 'limit', qty: '500', limitPrice: side === 'buy' ? '25.02' : '24.98' })

  it('is not counted at the rupee rate in paise: the worst case never exceeds the money the household has', async () => {
    const k = makeKit({ start: zonedInstant('2026-11-30', '10:00', ZONE) })
    const feed = new Feed(); setHoldingsFeed(feed)
    const desk = new CnhkDesk(k.db, k.clock, k.market, feed)
    const u = 'u_hkd'
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', u, u, u, 'x', k.clock.now())
    openHousehold(k.db, u, { ...DEFAULT_OPENING, bank: 50_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, { homeCurrency: 'HKD', line: 0 }, k.clock.now())
    const opened = worstCase(k.db, k.market, u, k.clock.now())
    expect(opened.gHat).toBe(50_000_000) // HKD 500,000.00 in the bank and nothing else
    for (const side of ['buy', 'sell'] as const) {
      const s = desk.prepare(u, order(side)); approveWithPasskey(k.db, u, s.approval!.id, k.clock.now()); desk.place(u, s.approval!.id); await desk.tick()
      k.clock.advance(60_000)
    }
    const now = k.clock.now()
    const bank = balance(k.db, u, 'bank'), onItsWay = balance(k.db, u, 'recv:HKD')
    expect(onItsWay).toBeGreaterThan(1_200_000n) // about HKD 12,476 from the sale, due on its settlement day
    expect(balance(k.db, u, 'bank:HKD')).toBe(0n) // the desk opened this account; the household's own dollars are in `bank`

    // what the old function did with it: the rupee rate less 10%, in paise, added to a figure in Hong Kong cents
    const old = frozenForeignHeldWorst(k.db, k.market, u, now)
    expect(old.total).toBeGreaterThan(10n * onItsWay)
    expect(Number(bank) + Number(old.total)).toBeGreaterThan(opened.gHat) // a "worst case" above everything the household ever had

    // R17 EXCHANGE (ADR-5 A2; the lead's finding 3 to the exchange lane, 10 Dec): the lead decided the question this lane left open. Sale
    // money on its way in the household's OWN currency counts in full, as money in transit (valuation.ts worstCase), as a dollar household's
    // recv:USD always did: it is the household's own money, not a foreign balance, so it is not listed here and nothing counts it twice
    const fw = foreignHeldWorst(k.db, k.market, u, now)
    expect(fw.total).toBe(0n)
    expect(fw.lines).toEqual([])
    const w = worstCase(k.db, k.market, u, now)
    expect(w.foreign).toBe(0)
    expect(w.inTransit).toBe(Number(onItsWay))
    expect(w.gHat).toBe(Number(bank) + Number(onItsWay))
    expect(w.gHat).toBeLessThanOrEqual(opened.gHat)
    expect(foreignPart(w)?.note ?? '').not.toMatch(/Not counted: HKD/)
  })
})
