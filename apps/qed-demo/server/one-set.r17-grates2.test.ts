/**
 * R17 G-RATES2 (the owner's decision of 14 Dec 2026, via the lead): ONE COMPLETE reference set prices every conversion at an instant.
 * The fresh ECB day (via Frankfurter) is used only when the market carries every currency of the set (USD, EUR, GBP, JPY) fresh, from
 * one provider and one ECB date; otherwise every one comes from the recorded set. Never a mix. A12's refusal of a cross of two sets
 * (server/pair-table.ts) stays for any mix handed to it: referenceRates no longer makes one.
 *
 * Nothing is fetched: the market's lines are written by the test, and the poller is given recorded answers in Frankfurter's shape.
 * The expected figures are worked by hand from the ECB's row of 9 Dec 2026 (units for one euro: USD 1.088, JPY 175.38, GBP 0.8339):
 *   pounds in dollars 1.088 / 0.8339 = 1.30471279529...  -> nine figures 1.30471280
 *   yen in dollars    1.088 / 175.38 = 0.00620367202645... -> nine figures 0.00620367203
 * and, for a fresh day of USD 90, EUR 99, GBP 120, JPY 0.6 rupees: 120 / 90 = 1.33333333, 0.6 / 90 = 0.00666666667, 99 / 90 = 1.10000000.
 *
 *   npx vitest run server/one-set.r17-grates2.test.ts --maxWorkers=1
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppError } from './core.ts'
import { exchangeTerms } from './exchange.ts'
import { EURO_REF_RECORDED, FX_RECORDED, referenceRates, SET_CURRENCIES } from './fx-rates.ts'
import { FrankfurterPoller } from './market.ts'
import { pairRate, pairRefusal } from './pair-table.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { Currency } from '../shared/currency.ts'
import { makeRate, parseRatio } from '../shared/instrument.ts'

/** Monday 14 Dec 2026, 10:30 IST: the recorded set of 9 Dec is in force, and the ECB's day of Friday 11 Dec is under four days old. */
const T = Date.parse('2026-12-14T05:00:00Z')
const DAY = 86_400_000
const ecbDay = (date: string): number => Date.parse(`${date}T15:00:00Z`)
const caught = (fn: () => unknown): AppError => { try { fn() } catch (e) { return e as AppError } throw new Error('expected a refusal') }
const kitIn = (home: Currency): Kit => makeKit({ start: T, ...(home === 'INR' ? {} : { profile: { homeCurrency: home } }) })
/** One line of the market, as the poller writes it: the rupee figure of one currency for one ECB date. */
const line = (k: Kit, c: string, price: string, date: string, provider = 'frankfurter'): void =>
  k.market.update({ instrumentId: `ecb:${c}INR`, type: 'reference', price, sourceTs: ecbDay(date), precision: 'day', recvTs: T, provider })
const FRESH = { USD: '90', EUR: '99', GBP: '120', JPY: '0.6' } as const
const wholeDay = (k: Kit, date: string, provider = 'frankfurter'): void => { for (const c of SET_CURRENCIES) line(k, c, FRESH[c], date, provider) }
const isRecorded = (k: Kit, at = T): void => {
  const r = referenceRates(k.market, at)
  for (const c of SET_CURRENCIES) {
    expect(r.get(c)!.source, c).toBe(EURO_REF_RECORDED.source)
    expect(r.get(c)!.mid, c).toEqual(parseRatio(FX_RECORDED.rates[c]))
    expect(r.get(c)!.observedAt, c).toBe(EURO_REF_RECORDED.observedAt)
  }
}

describe('the set follows four currencies', () => {
  it('the dollar, the euro, the pound and the yen: every entry of the recorded set', () => {
    expect([...SET_CURRENCIES].sort()).toEqual(Object.keys(FX_RECORDED.rates).sort())
  })
})

describe('a dollar household buys pounds and yen while a fresh dollar and euro are present', () => {
  it('is quoted, from the recorded set whole: the fresh day lacks the pound and the yen, so none of it is used', () => {
    const k = kitIn('USD')
    line(k, 'USD', '90.1234', '2026-12-11'); line(k, 'EUR', '99.4321', '2026-12-11')
    isRecorded(k)
    const refs = referenceRates(k.market, T)
    expect(pairRefusal(refs, 'GBP', 'USD', { at: T })).toBeNull()
    expect(pairRefusal(refs, 'JPY', 'USD', { at: T })).toBeNull()
    expect(pairRate(refs, 'GBP', 'USD', { at: T }).midText).toBe('1.30471280')
    expect(pairRate(refs, 'JPY', 'USD', { at: T }).midText).toBe('0.00620367203')
    // through the exchange's own door for a dollar home: terms are stated, nothing is refused
    for (const buy of ['GBP', 'JPY'] as const) {
      const t = exchangeTerms(k.ctx, k.userId, { sell: 'USD', buy, fixed: 'sell', amount: '1000.00' }, T)
      expect(t.quote, buy).toBeTruthy()
      expect(t.document, buy).toContain('European Central Bank euro foreign exchange reference rates of 9 Dec 2026')
      expect(t.document, buy).not.toMatch(/Frankfurter/)
    }
  })
  it('the pegs and the crosses derive from that one set\'s dollar, so none of them is a second set either', () => {
    const k = kitIn('USD')
    line(k, 'USD', '90.1234', '2026-12-11'); line(k, 'EUR', '99.4321', '2026-12-11')
    const refs = referenceRates(k.market, T)
    for (const [a, b] of [['BHD', 'GBP'], ['HKD', 'JPY'], ['AED', 'EUR'], ['GBP', 'EUR'], ['JPY', 'GBP']] as const) expect(pairRefusal(refs, a, b, { at: T }), `${a}/${b}`).toBeNull()
    expect(refs.get('BHD')!.source).toContain(EURO_REF_RECORDED.source)
  })
})

describe('a fresh day missing anything falls back whole to the recorded set', () => {
  it('one currency missing', () => {
    for (const missing of SET_CURRENCIES) {
      const k = kitIn('INR')
      for (const c of SET_CURRENCIES) if (c !== missing) line(k, c, FRESH[c], '2026-12-11')
      isRecorded(k)
    }
  })
  it('one currency from another ECB date', () => {
    const k = kitIn('INR')
    wholeDay(k, '2026-12-11'); line(k, 'JPY', '0.61', '2026-12-10')
    isRecorded(k)
  })
  it('one currency from another provider, or from the synthetic walk', () => {
    for (const other of ['test', 'synthetic']) {
      const k = kitIn('INR')
      wholeDay(k, '2026-12-11'); line(k, 'GBP', '121', '2026-12-11', other) // another figure: the market keeps an identical line as it was
      isRecorded(k)
    }
  })
  it('one figure unreadable or not positive', () => {
    for (const bad of ['', 'abc', '0', '-3']) {
      const k = kitIn('INR')
      wholeDay(k, '2026-12-11'); line(k, 'EUR', bad, '2026-12-11')
      isRecorded(k)
    }
  })
  it('a day over four days old, or observed after the instant asked about (no look-ahead)', () => {
    const k = kitIn('INR')
    wholeDay(k, '2026-12-11')
    isRecorded(k, ecbDay('2026-12-11') + 4 * DAY + 1)
    isRecorded(k, ecbDay('2026-12-11') - 1)
  })
  it('no market at all', () => {
    const r = referenceRates(null, T)
    for (const c of SET_CURRENCIES) expect(r.get(c)!.source).toBe(EURO_REF_RECORDED.source)
  })
})

describe('a complete fresh day is used whole', () => {
  it('every one of the four comes from it, as one set: one source, one date, one label', () => {
    const k = kitIn('USD')
    wholeDay(k, '2026-12-11')
    const refs = referenceRates(k.market, T)
    for (const c of SET_CURRENCIES) {
      expect(refs.get(c)!.mid, c).toEqual(parseRatio(FRESH[c]))
      expect(refs.get(c)!.observedAt, c).toBe(ecbDay('2026-12-11'))
      expect(refs.get(c)!.validUntil, c).toBe(ecbDay('2026-12-11') + 4 * DAY)
      expect(refs.get(c)!.label, c).toBe('observation')
      expect(refs.get(c)!.source, c).toBe(refs.get('USD')!.source)
    }
    // the source words name the set in force: the ECB's file of that date, via Frankfurter; never the recorded file
    expect(refs.get('USD')!.source).toMatch(/^European Central Bank euro foreign exchange reference rates of 11 Dec 2026, via Frankfurter/)
    expect(refs.get('USD')!.source).not.toMatch(/9 Dec 2026/)
    // every home reads it on its sheet: like the recorded set's text, it names no currency but the euro (a pound household's sheet never speaks of rupees)
    expect(refs.get('USD')!.source).not.toMatch(/rupee|INR|₹|lakh|crore|Rs\.?\s/i)
    expect(EURO_REF_RECORDED.source).not.toMatch(/rupee|INR|₹|lakh|crore|Rs\.?\s/i)
    expect(pairRate(refs, 'GBP', 'USD', { at: T }).midText).toBe('1.33333333')
    expect(pairRate(refs, 'JPY', 'USD', { at: T }).midText).toBe('0.00666666667')
    expect(pairRate(refs, 'EUR', 'USD', { at: T }).midText).toBe('1.10000000')
    for (const buy of ['GBP', 'JPY', 'EUR'] as const) {
      const t = exchangeTerms(k.ctx, k.userId, { sell: 'USD', buy, fixed: 'sell', amount: '1000.00' }, T)
      expect(t.document, buy).toContain('reference rates of 11 Dec 2026, via Frankfurter')
    }
  })
  it('the pegs and the crosses derive from the fresh set\'s dollar', () => {
    const k = kitIn('INR')
    wholeDay(k, '2026-12-11')
    const refs = referenceRates(k.market, T)
    expect(refs.get('BHD')!.mid).toEqual(parseRatio('239.31')) // 90 x 2.659, the dinar's fixed peg
    expect(refs.get('BHD')!.source).toContain(refs.get('USD')!.source)
    for (const [a, b] of [['BHD', 'GBP'], ['HKD', 'JPY'], ['AED', 'EUR']] as const) expect(pairRefusal(refs, a, b, { at: T }), `${a}/${b}`).toBeNull()
  })
  it('a test\'s own complete set is used whole too, and labelled a fixture', () => {
    const k = kitIn('INR')
    wholeDay(k, '2026-12-11', 'test')
    const refs = referenceRates(k.market, T)
    for (const c of SET_CURRENCIES) { expect(refs.get(c)!.label, c).toBe('fixture'); expect(refs.get(c)!.mid, c).toEqual(parseRatio(FRESH[c])) }
    expect(refs.get('USD')!.source).toBe('a test\'s reference rates (test)')
  })
})

describe('the rule that refuses a cross of two sets is unchanged for any mix handed to it', () => {
  it('a dollar of one set and a pound of another are refused, by name', () => {
    const refs = new Map(referenceRates(null, T))
    refs.set('USD', makeRate({ base: 'iso4217:USD', quote: 'iso4217:INR', kind: 'reference', mid: parseRatio('90.1234'), source: 'another set', label: 'observation', observedAt: ecbDay('2026-12-11'), validUntil: ecbDay('2026-12-11') + 4 * DAY }))
    const e = caught(() => pairRate(refs, 'GBP', 'USD', { at: T }))
    expect([e.status, e.code]).toEqual([409, 'two_sets'])
    expect(e.message).toMatch(/never crosses two sets of reference rates/)
  })
})

describe('the poller follows every currency the set carries', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  /** Recorded answers in Frankfurter's shape (api.frankfurter.dev/v1, one base against INR): a range for the first read, then the latest day. */
  const answers = (latest: Record<string, { date: string; inr: number } | number>) => {
    const asked: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (u: unknown) => {
      const url = new URL(String(u instanceof Request ? u.url : u))
      asked.push(url.href)
      if (url.host !== 'api.frankfurter.dev') throw new Error(`a test reached for ${url.host}`)
      const base = url.searchParams.get('base')!
      const a = latest[base]
      if (typeof a === 'number' || a === undefined) return new Response('no', { status: a ?? 500 })
      const body = url.pathname.includes('..') ? { base, rates: { [a.date]: { INR: a.inr } } } : { base, date: a.date, rates: { INR: a.inr } }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    return asked
  }
  const poll = (k: Kit): Promise<number> => (new FrankfurterPoller(k.market) as unknown as { poll(): Promise<number> }).poll()

  it('asks for the four bases against the rupee, and a complete day of one date then prices everything', async () => {
    const k = kitIn('USD')
    const asked = answers({ USD: { date: '2026-12-11', inr: 92.61 }, EUR: { date: '2026-12-11', inr: 100.71 }, GBP: { date: '2026-12-11', inr: 120.9 }, JPY: { date: '2026-12-11', inr: 0.5751 } })
    await poll(k)
    expect(asked.map((u) => new URL(u).searchParams.get('base'))).toEqual(['USD', 'EUR', 'GBP', 'JPY'])
    for (const u of asked) expect(new URL(u).searchParams.get('symbols')).toBe('INR')
    const refs = referenceRates(k.market, T)
    expect(refs.get('GBP')!.mid).toEqual(parseRatio('120.9'))
    expect(refs.get('JPY')!.mid).toEqual(parseRatio('0.5751'))
    expect(refs.get('USD')!.source).toMatch(/reference rates of 11 Dec 2026, via Frankfurter/)
    expect(pairRefusal(refs, 'GBP', 'USD', { at: T })).toBeNull()
  })
  it('a day on which one base answers with an older date prices nothing: the recorded set, whole', async () => {
    const k = kitIn('USD')
    answers({ USD: { date: '2026-12-11', inr: 92.61 }, EUR: { date: '2026-12-11', inr: 100.71 }, GBP: { date: '2026-12-10', inr: 120.9 }, JPY: { date: '2026-12-11', inr: 0.5751 } })
    await poll(k)
    isRecorded(k)
  })
  it('a base that fails leaves the recorded set in force, whole', async () => {
    const k = kitIn('USD')
    answers({ USD: { date: '2026-12-11', inr: 92.61 }, EUR: { date: '2026-12-11', inr: 100.71 }, GBP: 503, JPY: { date: '2026-12-11', inr: 0.5751 } })
    await expect(poll(k)).rejects.toThrow(/reference rates HTTP 503/)
    isRecorded(k)
    expect(pairRefusal(referenceRates(k.market, T), 'GBP', 'USD', { at: T })).toBeNull()
  })
})
