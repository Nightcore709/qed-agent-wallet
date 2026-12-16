/** Stage A: the China and Hong Kong rules as pure functions, tested against the research rules file and hand-worked examples. */
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { zonedInstant } from '../zone.ts'
import { CONFIG, NOT_MODELLED, RULES, notVerified } from './rules.ts'
import { LISTINGS, ROUTES, listingById, routeAccess, settlementCurrency, type Listing } from './identity.ts'
import { ZONE, dayInfo, nextOpenDay, sessionAt, sellableFrom, settlementDates } from './calendar.ts'
import { admit, dailyLimits, dynamicBand, fmtPx, lotRule, parsePx, tickAt, type OrderTerms } from './market-rules.ts'
import { COMMISSION, costsFor } from './costs.ts'

type R = { route: string; rule: string; value: unknown; status: string }
// The workspace's own record is not in the published copy (tooling/scripts/release.sh publishes apps/qed-demo): this runs where it is.
const RULES_FILE = new URL('../../../../docs/research/qed-fin-infra-compliance/20261128-china-hk-rules.json', import.meta.url)
const HAS_RULES = existsSync(RULES_FILE)
const FILE = (HAS_RULES ? JSON.parse(readFileSync(RULES_FILE, 'utf8')) : { rules: [] }) as { rules: R[] }
const rule = (route: string, name: string): R => { const r = FILE.rules.find((x) => x.route === route && x.rule === name); if (!r) throw new Error(`no rule ${route} ${name}`); return r }
const L = (code: string): Listing => LISTINGS.find((l) => l.code === code)!
const at = (date: string, t: string): number => zonedInstant(date, t, ZONE)
const px = (s: string): bigint => parsePx(s)!
const buy = (qty: number, limit: string, type = 'limit'): OrderTerms => ({ side: 'buy', type, qty: BigInt(qty), limit: type === 'at-auction' ? null : px(limit) })
const sell = (qty: number, limit: string, type = 'limit'): OrderTerms => ({ side: 'sell', type, qty: BigInt(qty), limit: type === 'at-auction' ? null : px(limit) })
const MON = '2026-11-30'

describe.skipIf(!HAS_RULES)('the rules table against the research file', () => {
  it('uses the file\'s Verified values for fees, lots, quota and tick', () => {
    expect(rule('NB-SHANGHAI', 'fee.stamp_duty').status).toBe('Verified')
    expect(rule('NB-SHANGHAI', 'fee.csrc_management').value).toBe(0.002)
    expect(rule('NB-SHANGHAI', 'fee.china_clear_transfer').value).toBe(0.001)
    expect(rule('NB-SHANGHAI', 'fee.hkscc_transfer').value).toBe(0.002)
    expect(rule('NB-SHANGHAI', 'fee.handling').status).toBe('Conflict')
    expect(rule('CN-DOM-SSE-MAIN', 'stamp_duty').value).toBe(0.05)
    expect(rule('CN-DOM-SSE-MAIN', 'handling_fee').value).toBe(0.00341)
    expect(rule('HK-MAIN', 'fee.stamp_duty').value).toBe(0.1)
    expect(rule('HK-MAIN', 'fee.sfc_levy').value).toBe(0.0027)
    expect(rule('HK-MAIN', 'fee.afrc_levy').value).toBe(0.00015)
    expect(rule('HK-MAIN', 'fee.exchange_trading_fee').value).toBe(0.00565)
    expect(rule('HK-MAIN', 'order.max_lots').value).toBe(3000)
    expect(rule('NB-SHANGHAI', 'quota.daily').value).toBe(52_000_000_000)
    expect(rule('CN-DOM-SSE-MAIN', 'order.max_quantity').value).toBe(1_000_000)
    expect(rule('CN-DOM-SSE-STAR', 'order.max_quantity').value).toBe(100_000)
    expect(rule('CN-DOM-SZSE-CHINEXT', 'order.max_quantity').value).toBe(300_000)
    expect(rule('CN-DOM-SSE-STAR', 'buy.min_quantity').value).toBe(200)
    expect(rule('HK-MAIN', 'tick.phase1').value).toEqual({ '10-20': 0.01, '20-50': 0.02 })
    expect(rule('CN-DOM-SSE-MAIN', 'cancel.refused_windows').value).toEqual(['09:20-09:25', '14:57-15:00'])
    expect(rule('NB-SHANGHAI', 'order.entry_windows_hk').value).toEqual(['09:10-11:30', '12:55-15:00'])
    expect(rule('NB-SHANGHAI', 'order.types').value).toEqual(['limit with specified price only'])
  })
  it('every rule the file marks Hypothesis or Conflict that the desk configures is NOT VERIFIED on the screen', () => {
    expect(rule('HK-MAIN', 'session.extended_morning').status).toBe('Conflict')
    expect(rule('HK-MAIN', 'tick.phase2.went_live').status).toBe('Hypothesis')
    expect(rule('CN-DOM-SSE-MAIN', 'price_limit.risk_warning_st').status).toBe('Hypothesis')
    const nv = notVerified().map((r) => r.id)
    for (const id of ['hk.lunch', 'hk.tick.other', 'nb.limit.st', 'nb.fee.handling', 'nb.quota.buy', 'hk.cas', 'hk.preopen']) expect(nv).toContain(id)
    expect(RULES.every((r) => ['Verified', 'Hypothesis', 'Conflict'].includes(r.status))).toBe(true)
    expect(CONFIG.hkExtendedMorning).toBe('closed')
  })
  it('lists what it does not model', () => { expect(NOT_MODELLED.join(' ')).toMatch(/Dividends/); expect(NOT_MODELLED.length).toBeGreaterThanOrEqual(10) })
})

describe.skipIf(!HAS_RULES)('identities and eligibility', () => {
  it('keeps security, listing, exchange, board, currency and route as separate fields', () => {
    const a = L('16'), b = L('80016')
    expect(a.securityId).toBe(b.securityId)
    expect(a.id).not.toBe(b.id)
    expect(b.siblingOf).toBe(a.id)
    expect([a.currency, b.currency]).toEqual(['HKD', 'CNH'])
    expect(L('600519').securityId).not.toBe(L('600519').id)
    expect(settlementCurrency(L('600519'), 'northbound-shanghai')).toBe('CNH')
    expect(settlementCurrency(L('80016'), 'hk-direct')).toBe('CNH')
    expect(L('600519').isin).toBeNull()
  })
  it.each([['600519', 'northbound-shanghai', 'buy', true], ['601318', 'northbound-shanghai', 'sell', true], ['510300', 'northbound-shanghai', 'buy', true], ['000333', 'northbound-shenzhen', 'buy', true], ['159919', 'northbound-shenzhen', 'buy', true],
    ['688981', 'northbound-shanghai', 'buy', false], ['300750', 'northbound-shenzhen', 'buy', false], ['000010', 'northbound-shenzhen', 'buy', false], ['510800', 'northbound-shanghai', 'buy', false], ['200725', 'northbound-shenzhen', 'buy', false],
    ['000010', 'northbound-shenzhen', 'sell', true], ['510800', 'northbound-shanghai', 'sell', true], ['700', 'hk-direct', 'buy', true], ['700', 'northbound-shanghai', 'buy', false], ['600519', 'hk-direct', 'buy', false], ['600519', 'northbound-shenzhen', 'buy', false],
    ['600519', 'cn-domestic', 'buy', false], ['600519', 'cn-domestic', 'sell', false]] as const)('%s by %s, %s: allowed=%s', (code, route, side, ok) => { expect(routeAccess(L(code), route, side).ok).toBe(ok) })
  it('gives each refusal its own code and the list date', () => {
    const code = (c: string, r: Parameters<typeof routeAccess>[1], s: 'buy' | 'sell' = 'buy'): string => { const a = routeAccess(L(c), r, s); return a.ok ? 'ok' : a.refusal.code }
    expect(code('600519', 'cn-domestic')).toBe('route-not-allowed')
    expect(code('200725', 'northbound-shenzhen')).toBe('not-eligible')
    expect(code('000010', 'northbound-shenzhen')).toBe('sell-only')
    expect(code('688981', 'northbound-shanghai')).toBe('institutional-professional-only')
    expect(code('300750', 'northbound-shenzhen')).toBe('institutional-professional-only')
    expect(code('700', 'northbound-shanghai')).toBe('wrong-route')
    const ok = routeAccess(L('600519'), 'northbound-shanghai', 'buy')
    expect(ok.ok && ok.listDate).toBe('2026-11-27')
    const so = routeAccess(L('000010'), 'northbound-shenzhen', 'buy')
    expect(!so.ok && so.refusal.text).toContain('2026-11-27')
    expect(ROUTES['cn-domestic'].household).toBe(false)
  })
  it('lots from the first-hand check', () => { expect(['700', '5', '941', '16', '80016', '2800'].map((c) => L(c).lot)).toEqual([100, 400, 500, 500, 500, 500]) })
})

describe.skipIf(!HAS_RULES)('calendar and sessions', () => {
  it('a Northbound day needs both markets; 25 Dec closes both; 2027 is refused; the mainland holidays are the file\'s', () => {
    expect(dayInfo('2026-12-25', 'hk').open).toBe(false)
    expect(dayInfo('2026-12-25', 'mainland').open).toBe(true)
    expect(sessionAt('northbound-shanghai', at('2026-12-25', '10:00')).code).toBe('market-closed')
    expect(sessionAt('northbound-shanghai', at('2027-01-04', '10:00')).code).toBe('calendar-ends')
    expect(sessionAt('hk-direct', at('2027-01-04', '10:00')).code).toBe('calendar-ends')
    expect(dayInfo('2026-10-01', 'mainland').open).toBe(false)
    expect(dayInfo('2026-10-08', 'mainland').open).toBe(true)
    expect(dayInfo('2026-12-28', 'hk').why).toBe('not-modelled')
    expect(sessionAt('northbound-shanghai', at('2026-12-24', '10:00')).code).toBe('not-modelled')
    expect(sessionAt('hk-direct', at('2026-12-24', '10:00')).phase?.id).toBe('morning')
    expect(sessionAt('hk-direct', at('2026-12-24', '14:00')).phase).toBeNull()
  })
  it('settlement: securities on T and cash on T+1 for Northbound, T+2 in Hong Kong, skipping closed days', () => {
    expect(settlementDates('2026-12-04', 'northbound-shanghai')).toMatchObject({ securitiesDate: '2026-12-04', cashDate: '2026-12-07' })
    expect(settlementDates('2026-12-03', 'hk-direct').cashDate).toBe('2026-12-07')
    expect(settlementDates('2026-12-23', 'hk-direct').cashDate).toBeNull() // 24 Dec, then 25 closed, 28 not modelled, so no date is given
    expect(settlementDates('2026-12-31', 'northbound-shanghai').cashDate).toBeNull()
    expect(nextOpenDay('2026-12-24', 'northbound-shanghai')).toBeNull() // 25 Dec closed both ways, then 28 Dec is a Hong Kong day the file does not cover: no date is guessed
  })
  it('T+1 resale for A-shares, same day in Hong Kong', () => {
    expect(sellableFrom('2026-12-04', 'northbound-shanghai')).toBe('2026-12-07')
    expect(sellableFrom('2026-12-04', 'hk-direct')).toBe('2026-12-04')
  })
  it.each([
    ['09:12', 'entry-am', true], ['09:17', 'opening-call', true], ['09:22', 'opening-call-nocancel', false], ['09:27', 'entry-open', true], ['10:00', 'morning', true],
    ['11:45', 'lunch', false], ['12:56', 'entry-pm', true], ['14:00', 'afternoon', true], ['14:58', 'closing-call', false], ['15:00', null, false], ['09:05', null, false],
  ] as const)('Northbound at %s is %s (cancel allowed: %s)', (t, id, cancel) => {
    const s = sessionAt('northbound-shanghai', at(MON, t))
    expect(s.phase?.id ?? null).toBe(id)
    if (id) expect(s.phase!.cancel).toBe(cancel)
  })
  it.each([['09:05', 'pre-open-input'], ['09:20', 'pre-open-locked'], ['10:00', 'morning'], ['12:30', 'lunch'], ['14:00', 'afternoon'], ['16:05', 'cas'], ['16:11', null]] as const)('Hong Kong at %s is %s', (t, id) => { expect(sessionAt('hk-direct', at(MON, t)).phase?.id ?? null).toBe(id) })
})

describe.skipIf(!HAS_RULES)('ticks, limits, lots and order admission', () => {
  const sess = (route: Parameters<typeof sessionAt>[0], t: string, date = MON) => sessionAt(route, at(date, t))
  const base = (code: string, route: Parameters<typeof sessionAt>[0], t: string, terms: OrderTerms, extra: { holding?: bigint; prev?: string; last?: string } = {}) => {
    const l = L(code)
    return admit({ listing: l, route, terms, session: sess(route, t), holding: extra.holding ?? 0n, prevClose: px(extra.prev ?? l.synthetic.prevClose), last: px(extra.last ?? l.synthetic.prevClose) })
  }
  const refusal = (a: ReturnType<typeof admit>): string => (a.ok ? 'ok' : a.refusal.code)
  it('ticks: 0.01 shares, 0.001 ETFs, the Hong Kong table by band', () => {
    expect(tickAt(L('600519'), px('1500')).tick).toBe(px('0.01'))
    expect(tickAt(L('510300'), px('4')).tick).toBe(px('0.001'))
    expect(tickAt(L('2800'), px('25')).tick).toBe(px('0.02'))
    expect(tickAt(L('700'), px('480')).tick).toBe(px('0.2'))
    expect(tickAt(L('5'), px('85')).tick).toBe(px('0.05'))
    expect(tickAt(L('5'), px('15')).tick).toBe(px('0.01'))
    expect(tickAt(L('5'), px('15')).status).toBe('Verified')
    expect(tickAt(L('5'), px('85')).status).toBe('Hypothesis')
    expect(refusal(base('600519', 'northbound-shanghai', '10:00', buy(100, '1500.005')))).toBe('off-tick')
    expect(refusal(base('510300', 'northbound-shanghai', '10:00', buy(100, '4.0005')))).toBe('off-tick')
    expect(refusal(base('700', 'hk-direct', '10:00', buy(100, '480.10', 'limit'), { last: '480' }))).toBe('off-tick')
    expect(refusal(base('700', 'hk-direct', '10:00', buy(100, '480.20'), { last: '480' }))).toBe('ok')
  })
  it('price limits against the previous close: one tick outside is refused, the limit itself is not', () => {
    expect(dailyLimits(L('600519'), px('1500'))).toMatchObject({ low: px('1350'), high: px('1650') })
    expect(dailyLimits(L('688981'), px('90'))).toMatchObject({ low: px('72'), high: px('108'), pct: 20n })
    expect(dailyLimits(L('510300'), px('4'))).toMatchObject({ low: px('3.6'), high: px('4.4') })
    expect(dailyLimits(L('000010'), px('5'))).toMatchObject({ pct: 10n, status: 'Hypothesis' })
    // in the opening call there is no continuous band, so the daily limit is what decides
    expect(refusal(base('600519', 'northbound-shanghai', '09:17', buy(100, '1650.01')))).toBe('price-limit')
    expect(refusal(base('600519', 'northbound-shanghai', '09:17', buy(100, '1650.00')))).toBe('ok')
    expect(refusal(base('600519', 'northbound-shanghai', '09:17', sell(100, '1349.99'), { holding: 100n }))).toBe('price-limit')
    expect(refusal(base('510300', 'northbound-shanghai', '09:17', buy(100, '4.401')))).toBe('price-limit')
    expect(refusal(base('510300', 'northbound-shanghai', '09:17', buy(100, '4.400')))).toBe('ok')
    const star = admit({ listing: L('688981'), route: 'northbound-shanghai', terms: buy(200, '108.01'), session: sess('northbound-shanghai', '09:17'), holding: 0n, prevClose: px('90'), last: px('90'), investor: 'institutional-professional' })
    expect(refusal(star)).toBe('price-limit')
    expect(refusal(admit({ listing: L('688981'), route: 'northbound-shanghai', terms: buy(199, '108.00'), session: sess('northbound-shanghai', '09:17'), holding: 0n, prevClose: px('90'), last: px('90'), investor: 'institutional-professional' }))).toBe('below-minimum')
  })
  it('the continuous band: 102% of the benchmark or 10 ticks', () => {
    expect(dynamicBand(L('600519'), 'northbound-shanghai', px('1500'))).toEqual({ buyMax: px('1530'), sellMin: px('1470') })
    expect(dynamicBand(L('601318'), 'northbound-shanghai', px('50'))).toEqual({ buyMax: px('51'), sellMin: px('49') })
    expect(dynamicBand(L('000333'), 'northbound-shenzhen', px('60'))).toEqual({ buyMax: px('61.2'), sellMin: px('58.8') })
    expect(dynamicBand(L('510300'), 'northbound-shanghai', px('4'))).toBeNull()
    expect(refusal(base('600519', 'northbound-shanghai', '10:00', buy(100, '1530.01')))).toBe('price-band')
    expect(refusal(base('600519', 'northbound-shanghai', '10:00', buy(100, '1530.00')))).toBe('ok')
  })
  it('lots: buys in 100s, odd lots sell only, ETF odd lot only as the whole holding, Hong Kong whole lots', () => {
    expect(refusal(base('600519', 'northbound-shanghai', '10:00', buy(150, '1500')))).toBe('odd-lot-buy')
    expect(refusal(base('600519', 'northbound-shanghai', '10:00', buy(100, '1500')))).toBe('ok')
    expect(refusal(base('600519', 'northbound-shanghai', '10:00', sell(50, '1500'), { holding: 250n }))).toBe('ok')
    expect(refusal(base('600519', 'northbound-shanghai', '10:00', sell(150, '1500'), { holding: 250n }))).toBe('ok')
    expect(refusal(base('600519', 'northbound-shanghai', '10:00', sell(120, '1500'), { holding: 250n }))).toBe('odd-lot')
    expect(refusal(base('510300', 'northbound-shanghai', '10:00', sell(50, '4'), { holding: 250n }))).toBe('odd-lot')
    expect(refusal(base('510300', 'northbound-shanghai', '10:00', sell(250, '4'), { holding: 250n }))).toBe('ok')
    expect(refusal(base('510300', 'northbound-shanghai', '10:00', sell(30, '4'), { holding: 30n }))).toBe('ok')
    expect(lotRule(L('600519')).max).toBe(1_000_000n)
    expect(refusal(base('510300', 'northbound-shanghai', '10:00', buy(1_000_100, '4')))).toBe('over-max-quantity')
    expect(refusal(base('700', 'hk-direct', '10:00', buy(150, '480')))).toBe('not-modelled')
    expect(refusal(base('5', 'hk-direct', '10:00', buy(400, '85')))).toBe('ok')
    expect(refusal(base('5', 'hk-direct', '10:00', buy(100, '85')))).toBe('below-minimum')
    expect(refusal(base('5', 'hk-direct', '10:00', buy(400 * 3001, '85')))).toBe('over-max-quantity')
  })
  it('order types by route and phase', () => {
    expect(refusal(base('600519', 'northbound-shanghai', '10:00', { side: 'buy', type: 'market', qty: 100n, limit: null }))).toBe('not-modelled')
    expect(refusal(base('600519', 'northbound-shanghai', '10:00', buy(100, '1500', 'at-auction-limit')))).toBe('order-type')
    expect(refusal(base('700', 'hk-direct', '10:00', buy(100, '480', 'enhanced-limit')))).toBe('not-modelled')
    expect(refusal(base('700', 'hk-direct', '10:00', buy(100, '480', 'at-auction-limit')))).toBe('order-type')
    expect(refusal(base('700', 'hk-direct', '09:05', buy(100, '480', 'limit')))).toBe('order-type')
    expect(refusal(base('700', 'hk-direct', '09:05', buy(100, '480', 'at-auction-limit')))).toBe('ok')
    expect(refusal(base('700', 'hk-direct', '09:05', buy(100, '480', 'at-auction')))).toBe('ok')
    expect(refusal(base('700', 'hk-direct', '09:05', buy(100, '505.00', 'at-auction-limit')))).toBe('price-limit')
  })
  it('orders in the lunch break and in each auction phase', () => {
    expect(refusal(base('600519', 'northbound-shanghai', '12:00', buy(100, '1500')))).toBe('market-closed')
    expect(refusal(base('600519', 'northbound-shanghai', '09:12', buy(100, '1500')))).toBe('ok')
    expect(refusal(base('600519', 'northbound-shanghai', '09:17', buy(100, '1500')))).toBe('ok')
    expect(refusal(base('600519', 'northbound-shanghai', '09:22', buy(100, '1500')))).toBe('ok')
    expect(refusal(base('600519', 'northbound-shanghai', '14:58', buy(100, '1500')))).toBe('ok')
    expect(refusal(base('600519', 'northbound-shanghai', '15:01', buy(100, '1500')))).toBe('market-closed')
    expect(refusal(base('700', 'hk-direct', '12:30', buy(100, '480')))).toBe('market-closed')
    expect(refusal(base('700', 'hk-direct', '09:20', buy(100, '480', 'at-auction')))).toBe('phase-no-entry')
    expect(refusal(base('700', 'hk-direct', '16:03', buy(100, '480')))).toBe('phase-no-entry')
    expect(refusal(base('600519', 'northbound-shanghai', '10:00', buy(100, '1500'), {}))).toBe('ok')
  })
  it('refuses the three kinds of ineligible order and the household route', () => {
    expect(refusal(base('200725', 'northbound-shenzhen', '10:00', buy(100, '1')))).toBe('not-eligible')
    expect(refusal(base('000010', 'northbound-shenzhen', '10:00', buy(100, '5')))).toBe('sell-only')
    expect(refusal(base('688981', 'northbound-shanghai', '10:00', buy(200, '90')))).toBe('institutional-professional-only')
    expect(refusal(base('300750', 'northbound-shenzhen', '10:00', buy(100, '200')))).toBe('institutional-professional-only')
    expect(refusal(base('600519', 'cn-domestic', '10:00', buy(100, '1500')))).toBe('route-not-allowed')
    expect(refusal(base('600519', 'northbound-shanghai', '10:00', buy(100, '1500')))).toBe('ok')
  })
})

describe.skipIf(!HAS_RULES)('costs, in integer minor units, hand-worked', () => {
  const lines = (c: ReturnType<typeof costsFor>): Record<string, bigint> => Object.fromEntries(c.lines.map((l) => [l.id, l.amount]))
  it('a 100-share Northbound buy of 600519 at 1500.00 and its sale next day at 1510.00', () => {
    // gross 150,000.00 = 15,000,000 fen. handling 0.00341% = 511.5 -> 512; CSRC 0.002% = 300; transfer 0.001% = 150; HKSCC 0.002% = 300; commission 0.1% = 15,000.
    const b = costsFor(L('600519'), 'northbound-shanghai', 'buy', 15_000_000n, 'CNH')
    expect(lines(b)).toEqual({ 'cn.handling': 512n, 'cn.csrc': 300n, 'cn.transfer': 150n, 'cn.hkscc': 300n, 'desk.commission': 15_000n })
    expect(b.total).toBe(16_262n)
    // gross 151,000.00 = 15,100,000. stamp 0.05% = 7,550; handling 514.91 -> 515; CSRC 302; transfer 151; HKSCC 302; commission 15,100.
    const s = costsFor(L('600519'), 'northbound-shanghai', 'sell', 15_100_000n, 'CNH')
    expect(lines(s)).toEqual({ 'cn.stamp': 7_550n, 'cn.handling': 515n, 'cn.csrc': 302n, 'cn.transfer': 151n, 'cn.hkscc': 302n, 'desk.commission': 15_100n })
    expect(s.total).toBe(23_920n)
    expect(s.tax).toBe(7_550n)
  })
  it('a Northbound ETF pays no stamp duty, CSRC or transfer fee; its handling fee is the Conflict value', () => {
    const s = costsFor(L('510300'), 'northbound-shanghai', 'sell', 40_000n, 'CNH') // 400.00
    expect(lines(s)).toEqual({ 'cn.handling': 2n, 'cn.hkscc': 1n, 'desk.commission': 500n }) // 0.004% of 40,000 = 1.6 -> 2; 0.002% = 0.8 -> 1; commission minimum 5.00
    expect(s.lines.find((l) => l.id === 'cn.handling')!.status).toBe('Conflict')
  })
  it('Hong Kong: one lot of 700 bought at 479.80 and sold at 481.00, stamp duty rounded up', () => {
    // gross 47,980.00 = 4,798,000. stamp 0.1% = 4,798 -> up to 4,800; SFC 129.5 -> 130; AFRC 7.2 -> 7; exchange 271.1 -> 271; commission 4,798.
    const b = costsFor(L('700'), 'hk-direct', 'buy', 4_798_000n, 'HKD')
    expect(lines(b)).toEqual({ 'hk.stamp': 4_800n, 'hk.sfc': 130n, 'hk.afrc': 7n, 'hk.exch': 271n, 'desk.commission': 4_798n })
    expect(b.total).toBe(10_006n)
    // gross 48,100.00. stamp 4,810 -> 4,900; SFC 129.9 -> 130; AFRC 7.2 -> 7; exchange 271.8 -> 272; commission 4,810. The seller pays stamp duty as well.
    const s = costsFor(L('700'), 'hk-direct', 'sell', 4_810_000n, 'HKD')
    expect(lines(s)).toEqual({ 'hk.stamp': 4_900n, 'hk.sfc': 130n, 'hk.afrc': 7n, 'hk.exch': 272n, 'desk.commission': 4_810n })
    expect(s.total).toBe(10_119n)
  })
  it('Hong Kong ETF 2800: one lot of 500 at 25.02, stamp duty exempt', () => {
    // gross 12,510.00 = 1,251,000. SFC 33.8 -> 34; AFRC 1.9 -> 2; exchange 70.7 -> 71; commission 1,251 (above the 10.00 minimum).
    const b = costsFor(L('2800'), 'hk-direct', 'buy', 1_251_000n, 'HKD')
    expect(lines(b)).toEqual({ 'hk.sfc': 34n, 'hk.afrc': 2n, 'hk.exch': 71n, 'desk.commission': 1_251n })
    expect(b.tax).toBe(0n)
    expect(b.total).toBe(1_358n)
  })
  it('the commission minimum, in each currency, and the RMB counter pays in CNH', () => {
    const c = costsFor(L('80016'), 'hk-direct', 'buy', 100_000n, 'CNH') // 1,000.00
    expect(c.lines.find((l) => l.id === 'desk.commission')!.amount).toBe(COMMISSION.minMinor.CNH)
    expect(c.lines.find((l) => l.id === 'hk.stamp')!.amount).toBe(100n) // 1.00: rounded up to the next whole unit
  })
  it('formats prices without losing places', () => { expect(fmtPx(px('4'), 3)).toBe('4.000'); expect(fmtPx(px('1650.01'), 2)).toBe('1650.01'); expect(listingById('lst:XHKG:700')?.code).toBe('700') })
})
