/**
 * The household stress test, pure part (R15 stress lane; method note docs/STRESS-R15.md). A scenario is a small, named, fully stated set of
 * shocks; this module applies one to the things a household holds and reports the loss by line and by class, the worst case against the
 * floor, and what is free and what is kept for what is due. It reads no database and stores nothing: server/stress.ts gives it the
 * positions. These are "what if" sums from stated shocks. No probability, no forecast, no trade and no instruction comes out of it.
 *
 * The one place an instrument becomes a class and a shock is INSTRUMENT_CLASS below; a test fails when an instrument in server/registry.ts has no row.
 * Arithmetic: integer paise, losses truncated toward zero (shared/shock.ts), the same rule the worst case uses.
 */
import { lossOf, PPM, ppmOf } from '../shared/shock.ts'
import { PROVIDER_RIGHTS } from '../shared/price-rights.ts'
import { HAIRCUT_LIST, haircutBps } from './foreign-worst.ts'
import { INSTRUMENTS } from './registry.ts'
import { homeMoneyExact } from '../shared/home-money.ts'
import type { StressClassId, StressClassRow, StressLine, StressScenario, StressShockText } from '../shared/stressTypes.ts'

// ------------------------------------------------------------------------------------------------ classes
export interface ClassDef { name: string; reason: string; priceKey: 'shares-in' | 'shares-us' | 'gold' | 'crypto' | 'debt' | null; ratesSensitive: boolean; fxCurrency: 'USD' | 'foreign' | null }
export const CLASSES: Record<StressClassId, ClassDef> = {
  cash: { name: 'Bank, deposits and money on its way', reason: 'Rupee money at book value: no market shock moves it. A fixed deposit is counted at book value, as the net position counts it.', priceKey: null, ratesSensitive: false, fxCurrency: null },
  owed: { name: 'Money owed (card, loans)', reason: 'A fixed sum owed. A rate rise on a floating-rate loan would raise the instalment; that is NOT modelled here.', priceKey: null, ratesSensitive: false, fxCurrency: null },
  'shares-in': { name: 'Indian shares and share funds', reason: 'Indian shares, equity index ETFs, and funds that hold them (a flexi-cap fund is counted whole here, though part of it may be held abroad).', priceKey: 'shares-in', ratesSensitive: false, fxCurrency: null },
  'shares-us': { name: 'US shares and funds that follow them', reason: 'Priced in US dollars, so both the share price and the rupee-dollar rate move the rupee value. A rupee fund that follows the S&P 500 is counted here: its rupee NAV follows the dollar.', priceKey: 'shares-us', ratesSensitive: false, fxCurrency: 'USD' },
  gold: { name: 'Gold', reason: 'Gold funds and gold ETFs are valued at the rupee price of gold, so the gold shock is applied to that rupee price directly and the rupee scenarios add nothing on top.', priceKey: 'gold', ratesSensitive: false, fxCurrency: null },
  crypto: { name: 'Paper crypto (Bitcoin, Ether)', reason: 'Valued at the rupee bid. The crypto shock is applied to that rupee price directly; the rupee scenarios add nothing on top.', priceKey: 'crypto', ratesSensitive: false, fxCurrency: null },
  stablecoin: { name: 'Paper dollar token (Tether)', reason: 'Meant to track the US dollar: it follows the rupee-dollar rate and is NOT hit by a crypto fall. If the peg broke it would lose far more; that is not modelled.', priceKey: null, ratesSensitive: false, fxCurrency: 'USD' },
  bonds: { name: 'Government bonds and bills', reason: 'Price moves opposite to rates by about its duration (worked out from its stated yield, coupon and maturity).', priceKey: 'debt', ratesSensitive: true, fxCurrency: null },
  'short-debt': { name: 'Liquid, overnight and money-market funds', reason: 'Debt funds with very short duration; the duration is an assumption stated below, not read from the fund.', priceKey: 'debt', ratesSensitive: true, fxCurrency: null },
  'hedged-equity': { name: 'Arbitrage fund', reason: 'Holds shares and sells the same shares forward, so a market fall is meant to cancel. Treated as unmoved by a share shock; a failed hedge is not modelled.', priceKey: null, ratesSensitive: false, fxCurrency: null },
  'foreign-cash': { name: 'Foreign currency balances and money on its way abroad', reason: 'Worth the foreign amount times the rupee price of that currency; a weaker rupee RAISES the rupee value.', priceKey: null, ratesSensitive: false, fxCurrency: 'foreign' },
  reference: { name: 'Reference only (not held)', reason: 'A price or rate QED reads; nothing can be held in it.', priceKey: null, ratesSensitive: false, fxCurrency: null },
}

/** Every instrument in server/registry.ts, one row: its class, and why. A holding of an instrument not listed here is shown as "cannot be stressed". */
export const INSTRUMENT_CLASS: Readonly<Record<string, { classId: StressClassId; why: string }>> = (() => {
  const t: Record<string, { classId: StressClassId; why: string }> = {}
  const set = (ids: string[], classId: StressClassId, why: string) => { for (const id of ids) t[id] = { classId, why } }
  set(['amfi:120716', 'amfi:120684'], 'shares-in', 'An index fund that holds Indian shares.')
  set(['amfi:122639'], 'shares-in', 'A flexi-cap fund: mostly Indian shares; its foreign part is not separated.')
  set(['amfi:148381'], 'shares-us', 'An index fund that follows the S&P 500, valued in rupees.')
  set(['amfi:119788'], 'gold', 'A gold fund.')
  set(['amfi:118701', 'amfi:119110', 'amfi:118719'], 'short-debt', 'A liquid, overnight or money-market debt fund.')
  set(['amfi:119771'], 'hedged-equity', 'An arbitrage fund: shares held and sold forward.')
  set(['xchg:NIFTYBEES', 'xchg:RELIANCE', 'xchg:TCS', 'xchg:HDFCBANK'], 'shares-in', 'An Indian share or equity ETF. A single company can fall further than the index; that is not modelled.')
  set(['xchg:GOLDBEES'], 'gold', 'A gold ETF.')
  set(['gsec:TB91', 'gsec:GS2036'], 'bonds', 'A government bill or bond.')
  set(['xus:AAPL', 'xus:MSFT', 'xus:NVDA', 'xus:SPY', 'xus:QQQ', 'xus:VTI'], 'shares-us', 'A US share or ETF priced in US dollars.')
  set(['coindcx:BTCINR', 'coindcx:ETHINR'], 'crypto', 'Paper Bitcoin or Ether.')
  set(['coindcx:USDTINR'], 'stablecoin', 'A paper dollar token.')
  set(['binance:BTCUSDT', 'binance:ETHUSDT', 'binance:PAXGUSDT', 'coinbase:BTCUSD', 'ecb:USDINR', 'ecb:EURINR', 'nyfed:SOFR', 'nyfed:EFFR'], 'reference', 'A reference price or rate: it cannot be held.')
  return t
})()
export const instrumentsWithoutClass = (): string[] => INSTRUMENTS.map((i) => i.id).filter((id) => !INSTRUMENT_CLASS[id])

// ------------------------------------------------------------------------------------------------ durations
export interface DebtTerms { yield: number; coupon: number; maturity: string; issued: string }
const YEAR_MS = 365 * 86_400_000
/** Cash flows of a bond from `now`: coupon dates counted back from maturity every six months, then the principal. Years from now and amount per 100 of face. */
function flows(d: DebtTerms, now: number): { t: number; cf: number }[] {
  const out: { t: number; cf: number }[] = []
  const m = new Date(`${d.maturity}T00:00:00Z`)
  for (let k = 0; ; k++) {
    const at = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() - 6 * k, m.getUTCDate()))
    if (at.getTime() <= now) break
    out.push({ t: (at.getTime() - now) / YEAR_MS, cf: d.coupon / 2 + (k === 0 ? 100 : 0) })
  }
  return out.reverse()
}
const priceAt = (d: DebtTerms, now: number, y: number): number => d.coupon === 0
  ? (() => { const t = (Date.parse(`${d.maturity}T00:00:00Z`) - now) / YEAR_MS; return 100 / (1 + y * t) })()
  : flows(d, now).reduce((s, f) => s + f.cf / (1 + y / 2) ** (2 * f.t), 0)
/** Modified duration in years from the stated yield (a percentage a year), coupon and maturity. A bill is simple interest: t / (1 + y t). */
export function modifiedDuration(d: DebtTerms, now: number): number {
  const y = d.yield / 100
  if (d.coupon === 0) { const t = Math.max(0, (Date.parse(`${d.maturity}T00:00:00Z`) - now) / YEAR_MS); return t / (1 + y * t) }
  const fl = flows(d, now); if (!fl.length) return 0
  let pv = 0, tpv = 0
  for (const f of fl) { const p = f.cf / (1 + y / 2) ** (2 * f.t); pv += p; tpv += f.t * p }
  return tpv / pv / (1 + y / 2)
}
/** The exact repricing change for a yield rise of `dyPoints` percentage points, to compare with the duration estimate (second-order and shape effects the estimate leaves out). */
export const exactRateChange = (d: DebtTerms, now: number, dyPoints: number): number => priceAt(d, now, (d.yield + dyPoints) / 100) / priceAt(d, now, d.yield / 100) - 1
/** Duration, in years, ASSUMED for the debt funds (nothing in the repository states them): overnight about a day, liquid about a month, money-market about half a year. */
export const FUND_DURATION: Readonly<Record<string, number>> = { 'amfi:119110': 0.003, 'amfi:118701': 0.08, 'amfi:118719': 0.5 }

// ------------------------------------------------------------------------------------------------ scenarios
export type PriceKey = 'shares-in' | 'shares-us' | 'gold' | 'crypto' | 'debt'
export interface Shocks { price: Partial<Record<PriceKey, number>>; ratesUpPoints?: number; fx?: number; ownLimit?: boolean }
export interface Scale { text: string; kind: 'derived' | 'own-parameters'; providers: readonly string[]; where: string }
/** A shock as it is written here: the plain "for scale" sentences carry the providers their figures are derived from, as data, so a public installation can drop them (R15 price boundary). */
export interface ShockDef { what: string; how: string; basis: 'history' | 'assumption'; date: string; source: string; scales: readonly Scale[] }
export interface ScenarioDef { id: string; name: string; kind: StressScenario['kind']; shocks: Shocks; says: ShockDef[] }
const D = '28 Nov 2026'
const NOT_HISTORY = 'An assumption, not a history.'
const A = (what: string, how: string, ...scales: Scale[]): ShockDef => ({ what, how, basis: 'assumption', date: D, source: NOT_HISTORY, scales })
/** Where each derived figure's data comes from, as canonical provider ids (shared/price-rights.ts). An id with no row there (the French library, the Federal Reserve and BIS series) is never allowed on a public installation until its terms are read. */
const X9 = 'experiments/r7/X9-calibration/results/stress_episodes.csv'
export const SCALES = {
  inShares: { text: 'For scale: the Nifty 50 index fund\'s worst fall over two published NAVs in the Covid crash (20 Feb to 30 Apr 2020) was 12.9%. That is two days; this shock is a longer fall that QED\'s records do not measure.', kind: 'derived', providers: ['amfi', 'mfapi-history'], where: `${X9}, row amfi:120716; computed 22 Nov 2026.` },
  usShares: { text: 'For scale: an equal-weight mix of ten US industry portfolios and Treasuries lost 38.3% in total return from October 2007 to March 2009 and 18.8% from March 2000 to September 2002 (about 91% shares, in dollars, monthly).', kind: 'derived', providers: ['french-data-library', 'fed-h15'], where: 'experiments/r13-strategies/results/stress_windows.csv, strategy EW; run 24 Nov 2026.' },
  gold: { text: 'For scale: the gold fund\'s own limit over two NAVs is 16.29%, and its worst two-NAV fall in the Covid window was 8.7%.', kind: 'derived', providers: ['amfi', 'mfapi-history'], where: `server/limits.calibrated.json (amfi:119788) and ${X9}; computed 22 Nov 2026.` },
  crypto50: { text: 'For scale: Bitcoin\'s worst 24-hour fall in the Covid crash was 46.7% on CoinDCX and 50.6% on Binance (12 March 2020).', kind: 'derived', providers: ['coindcx', 'binance'], where: `${X9}, 12 Mar 2020.` },
  crypto80: { text: 'This is larger than any fall QED has measured; not a history.', kind: 'own-parameters', providers: [], where: 'A figure chosen for this release, not read from any series.' },
  rates: { text: 'No yield history is stored, so the size is not read from one.', kind: 'own-parameters', providers: [], where: 'The registry\'s stated yields (server/registry.ts) are round numbers chosen by QED, not market yields.' },
  rupeeOwn: { text: `For scale: QED's own allowance on money held in another currency is ${HAIRCUT_LIST}.`, kind: 'own-parameters', providers: [], where: 'server/foreign-worst.ts, FOREIGN_HAIRCUTS_BPS.' },
  rupeeEcb: { text: 'The dollar-rupee fall over two ECB fixings has not exceeded 4.3% in 99.99% of cases since 2000, so 10% is a year-sized move, not a bad two days.', kind: 'derived', providers: ['frankfurter'], where: 'server/limits.calibrated.json, ecb:USDINR; computed 22 Nov 2026.' },
  comove: { text: 'The recorded study found the rupee falls when US shares fall (correlation -0.40), so the rupee is made to weaken here. No correlation is estimated for this scenario: the combination is stated, not fitted.', kind: 'derived', providers: ['french-data-library', 'fed-h10', 'bis'], where: 'docs/research/qed-quant-finance/20261124-portfolio-intelligence.md, line 356.' },
  ownLimit: { text: 'Each figure is the one your worst case already uses for that holding.', kind: 'own-parameters', providers: [], where: 'server/limits.calibrated.json where calibrated (computed 22 Nov 2026), otherwise QED\'s illustrative figure; server/foreign-worst.ts for the allowance.' },
} as const satisfies Record<string, Scale>
const sh = {
  in20: A('Indian shares and share funds', 'fall 20%', SCALES.inShares), in35: A('Indian shares and share funds', 'fall 35%', SCALES.inShares),
  rates2: A('Interest rates', 'rise 2 percentage points; a bond or debt fund loses about its duration times 2%. For a rise this estimate errs on the cautious side: it overstates the loss, because it leaves out how the price curves against the yield', SCALES.rates),
  gold15: A('Gold', 'falls 15%', SCALES.gold),
  rupeeWeak: A('The rupee', 'weakens: each foreign currency costs 10% more rupees (a currency that costs 100 rupees would cost 110)', SCALES.rupeeOwn, SCALES.rupeeEcb),
  rupeeStrong: A('The rupee', 'strengthens: each foreign currency costs 10% fewer rupees (a currency that costs 100 rupees would cost 90)', SCALES.rupeeOwn, SCALES.rupeeEcb),
  crypto50: A('Paper crypto', 'falls 50%', SCALES.crypto50), crypto80: A('Paper crypto', 'falls 80%', SCALES.crypto80),
  us30: A('US shares and funds that follow them', 'fall 30% in dollars', SCALES.usShares),
}

export const SCENARIOS: ScenarioDef[] = [
  { id: 'india-20', name: 'Indian shares fall 20%', kind: 'named', shocks: { price: { 'shares-in': -0.2 } }, says: [sh.in20] },
  { id: 'india-35', name: 'Indian shares fall 35%', kind: 'named', shocks: { price: { 'shares-in': -0.35 } }, says: [sh.in35] },
  { id: 'rates-2', name: 'Interest rates rise 2 points', kind: 'named', shocks: { price: {}, ratesUpPoints: 2 }, says: [sh.rates2] },
  { id: 'gold-15', name: 'Gold falls 15%', kind: 'named', shocks: { price: { gold: -0.15 } }, says: [sh.gold15] },
  { id: 'rupee-weak', name: 'The rupee weakens 10%', kind: 'named', shocks: { price: {}, fx: 0.1 }, says: [sh.rupeeWeak] },
  { id: 'rupee-strong', name: 'The rupee strengthens 10%', kind: 'named', shocks: { price: {}, fx: -0.1 }, says: [sh.rupeeStrong] },
  { id: 'crypto-50', name: 'Crypto falls 50%', kind: 'named', shocks: { price: { crypto: -0.5 } }, says: [sh.crypto50] },
  { id: 'crypto-80', name: 'Crypto falls 80%', kind: 'named', shocks: { price: { crypto: -0.8 } }, says: [sh.crypto80] },
  { id: 'us-30', name: 'US shares fall 30%, rupee unchanged', kind: 'named', shocks: { price: { 'shares-us': -0.3 } }, says: [sh.us30] },
  { id: 'us-30-rupee', name: 'US shares fall 30% and the rupee weakens 10%', kind: 'named', shocks: { price: { 'shares-us': -0.3 }, fx: 0.1 }, says: [sh.us30, sh.rupeeWeak] },
  { id: 'all-at-once', name: 'Everything at once', kind: 'combined', shocks: { price: { 'shares-in': -0.35, 'shares-us': -0.3, gold: -0.15, crypto: -0.5 }, ratesUpPoints: 2, fx: 0.1 }, says: [sh.in35, sh.us30, sh.gold15, sh.crypto50, sh.rates2, sh.rupeeWeak, A('Co-movement', 'all of the above on the same day', SCALES.comove)] },
  { id: 'all-at-once-flat-rupee', name: 'Everything at once, rupee unchanged', kind: 'combined', shocks: { price: { 'shares-in': -0.35, 'shares-us': -0.3, gold: -0.15, crypto: -0.5 }, ratesUpPoints: 2 }, says: [sh.in35, sh.us30, sh.gold15, sh.crypto50, sh.rates2, A('The rupee', 'does not move, so nothing cushions the US holdings; this shows the same fall without the rupee cushion')] },
  { id: 'own-limit', name: 'Each holding falls by its own limit', kind: 'limit', shocks: { price: {}, ownLimit: true }, says: [{ what: 'Every holding', how: 'falls by exactly what the worst case applies to it: its limit for a rupee holding, all of it for a US share (your floor counts US shares as zero), and the 10% allowance for foreign money', basis: 'history', date: '22 Nov 2026', source: 'From a record: the limits your worst case already uses.', scales: [SCALES.ownLimit] }] },
]

export const CUSTOM_KEYS = ['shares-in', 'shares-us', 'gold', 'crypto', 'debt', 'fx'] as const
export type CustomKey = (typeof CUSTOM_KEYS)[number]
export const CUSTOM_NAMES: Record<CustomKey, string> = { 'shares-in': 'Indian shares and share funds', 'shares-us': 'US shares and funds that follow them', gold: 'Gold', crypto: 'Paper crypto', debt: 'Bonds and debt funds (price)', fx: 'Each foreign currency\'s rupee price' }
/** The owner's own scenario from percentages (a fall is negative): each between -100 and +100, at most two decimals. Returns the problem in words when one is not usable. */
export function customScenario(pct: Partial<Record<CustomKey, number>>): ScenarioDef | string {
  const price: Shocks['price'] = {}; let fx: number | undefined; const says: ShockDef[] = []
  for (const [k, v] of Object.entries(pct) as [CustomKey, number][]) {
    if (!(CUSTOM_KEYS as readonly string[]).includes(k)) return `"${k}" is not one of the things that can be changed.`
    if (typeof v !== 'number' || !Number.isFinite(v) || v < -100 || v > 100 || Math.round(v * 100) !== v * 100 && Math.abs(Math.round(v * 100) - v * 100) > 1e-9) return `${CUSTOM_NAMES[k]}: use a number from -100 to 100 with at most two decimals.`
    if (k === 'fx') fx = v / 100; else price[k] = v / 100
    says.push({ what: CUSTOM_NAMES[k], how: `${v > 0 ? 'rises' : v < 0 ? 'falls' : 'does not move'}${v ? ` ${Math.abs(v)}%` : ''}`, basis: 'assumption', date: D, source: 'Your own figure: an assumption, not a history.', scales: [] })
  }
  if (!says.length) return 'Give at least one percentage.'
  return { id: 'custom', name: 'Your own scenario', kind: 'custom', shocks: { price, ...(fx !== undefined ? { fx } : {}) }, says }
}

// ------------------------------------------------------------------------------------------------ positions and application
export interface Position {
  id: string; label: string; classId: StressClassId
  /** Paise as the net position counts it; null when it cannot be stressed (with `cannot`). */
  value: number | null; cannot?: string
  durationYears?: number
  /** The worst case's own limit fall for it (0..1), when the worst case applies one. */
  limitFall?: number
  /** How the worst case counts it: 'limit' (value then its limit), 'none' (counted zero: a US share), or absent (not in the holdings part). */
  worstMode?: 'limit' | 'none'
  note?: string
}
const PROVIDER_NAMES: Record<string, string> = { 'french-data-library': 'the Kenneth French data library', 'fed-h15': 'Federal Reserve H.15 yields', 'fed-h10': 'Federal Reserve H.10 rupee-dollar rates', bis: 'BIS statistics' }
/** The shocks as a person reads them. A "for scale" sentence derived from providers is shown only when `allowed` says every one of its providers may be used here; otherwise only "An assumption, not a history." remains. */
export function renderShocks(says: readonly ShockDef[], allowed: (providers: readonly string[]) => boolean): StressShockText[] {
  return says.map((x) => {
    const shown = x.scales.filter((c) => c.providers.length === 0 || allowed(c.providers))
    const from = [...new Set(shown.map((c) => (c.kind === 'own-parameters' ? 'QED\'s own parameters' : `figures derived from ${c.providers.map((id) => PROVIDER_RIGHTS[id]?.name ?? PROVIDER_NAMES[id] ?? id).join(' and ')}`)))]
    return { what: x.what, how: x.how, basis: x.basis, date: x.date, source: [x.source, ...shown.map((c) => c.text)].join(' '), from: from.length ? from.join('; ') : null, where: shown.length ? shown.map((c) => c.where).join(' ') : null }
  })
}
export interface Basis {
  /** Whether the "for scale" sentences built from these providers may be shown here (server/deployment.ts providerAllowedHere); absent means all may. */
  scaleAllowed?: (providers: readonly string[]) => boolean
  floor: number; gHat: number; holdingsWorst: number; foreignWorst: number
  valid: boolean; invalidReasons: string[]
  /** The foreign part of the worst case with each foreign rate moved by this change (ppm), by the product's own arithmetic (foreign-worst.ts countedValue). */
  foreignWorstAt: (fxPpm: bigint) => bigint
  liquidity: { free: number; need: number; short: number }
  due30: number; bank: number
}

/** Foreign money's own fall: its currency's measured haircut (the position's id is `foreign:<currency>`, stress.ts); none measured, all of it (it counts nothing). */
const ownHaircut = (p: Position): bigint[] => { const bps = haircutBps(p.id.replace(/^foreign:/, '')); return [bps === null ? -PPM : -BigInt(bps) * 100n] }
/** Each line's composed change in ppm: price shock, rate shock through its duration, rupee move; or its own limit. */
export function changesFor(p: Position, s: Shocks): bigint[] {
  const def = CLASSES[p.classId]
  // "Each holding falls by what the worst case applies": the same sources valuation.ts worstCase and foreign-worst.ts read, no second table.
  // A rupee holding: its limit (HoldingView.limit). A US share: the worst case counts it as zero, so all of it. Foreign money: the stated allowance.
  if (s.ownLimit) return p.worstMode === 'none' ? [-PPM] : p.worstMode === 'limit' ? (p.limitFall ? [-ppmOf(p.limitFall)] : []) : p.classId === 'foreign-cash' ? ownHaircut(p) : []
  const out: bigint[] = []
  if (def.priceKey) { const v = s.price[def.priceKey]; if (v) out.push(ppmOf(v)) }
  if (def.ratesSensitive && s.ratesUpPoints && p.durationYears) { const c = ppmOf(-p.durationYears * s.ratesUpPoints / 100); if (c) out.push(c) }
  if (def.fxCurrency && s.fx) out.push(ppmOf(s.fx))
  return out
}

const maxLimitPpm = (f: number): bigint => BigInt(Math.round(f * 1_000_000))
/** What the worst case would count a non-US holding at after `value` and then its limit, exactly as valuation.ts worstCase does. */
const worstOf = (value: bigint, limitFall: number): bigint => value - (value * maxLimitPpm(limitFall)) / PPM

export function applyScenario(positions: readonly Position[], def: ScenarioDef, b: Basis): StressScenario {
  const lines: StressLine[] = []
  let before = 0, loss = 0, holdingsWorstAfter = 0n, holdingsWorstBefore = 0n
  const allowsMore: string[] = []
  for (const p of positions) {
    const cls = CLASSES[p.classId]
    if (p.value === null) { lines.push({ id: p.id, label: p.label, classId: p.classId, className: cls.name, value: null, loss: null, after: null, changePpm: null, cannot: p.cannot ?? 'no usable price or rate', limitLoss: null, floorAllowsMore: false, note: p.note ?? null }); continue }
    const ch = changesFor(p, def.shocks)
    const l = Number(lossOf(BigInt(p.value), ch))
    const limitLoss = p.limitFall !== undefined && p.worstMode === 'limit' ? Number(lossOf(BigInt(p.value), [-ppmOf(p.limitFall)])) : null
    const more = limitLoss !== null && ch.length > 0 && l < limitLoss && !def.shocks.ownLimit
    if (more) allowsMore.push(p.label)
    const after = p.value - l
    if (p.worstMode === 'limit' && p.limitFall !== undefined) { holdingsWorstBefore += worstOf(BigInt(p.value), p.limitFall); holdingsWorstAfter += worstOf(BigInt(after), p.limitFall) }
    before += p.value; loss += l
    lines.push({ id: p.id, label: p.label, classId: p.classId, className: cls.name, value: p.value, loss: l, after, changePpm: ch.length ? Number(ch.reduce((f, c) => (f * (PPM + c)) / PPM, PPM) - PPM) : 0, cannot: null, limitLoss, floorAllowsMore: more, note: p.note ?? null })
  }
  const byClassMap = new Map<StressClassId, StressClassRow>()
  for (const l of lines) {
    if (l.value === null) continue
    const r = byClassMap.get(l.classId) ?? { classId: l.classId, name: l.className, value: 0, loss: 0, after: 0, lines: 0 }
    r.value += l.value; r.loss += l.loss!; r.after += l.after!; r.lines++
    byClassMap.set(l.classId, r)
  }
  // in the own-limit scenario the worst case's own figure is already the one applied; only a stated rupee move shifts the foreign rate
  const fxPpm = def.shocks.ownLimit || !def.shocks.fx ? 0n : ppmOf(def.shocks.fx)
  const foreignAfter = b.foreignWorstAt(fxPpm)
  // gHat = (everything else) + holdingsWorst + foreign: only those two parts move; each is recomputed from the shocked values
  const worstAfter = b.gHat + Number(holdingsWorstAfter - holdingsWorstBefore) + (Number(foreignAfter) - b.foreignWorst)
  const cushionBefore = b.gHat - b.floor, cushionAfter = worstAfter - b.floor
  const out: StressScenario = {
    id: def.id, name: def.name, plain: '', kind: def.kind, shocks: renderShocks(def.says, b.scaleAllowed ?? (() => true)),
    before, after: before - loss, loss, lines, byClass: [...byClassMap.values()],
    worst: { before: b.gHat, after: worstAfter, floor: b.floor, cushionBefore, cushionAfter, verdict: cushionAfter >= 0 ? 'above' : 'below', valid: b.valid, invalidReasons: b.invalidReasons, allowsMore },
    due: { free: b.liquidity.free, need: b.liquidity.need, short: b.liquidity.short, due30: b.due30, bank: b.bank, unchanged: true, why: 'Free to use and what is kept for what is due are worked out from your bank money and what is due; none of these scenarios touches either, and QED sells nothing to pay a bill. A holding would only matter here if you chose to sell it for the money.' },
    limits: [],
  }
  out.plain = sentence(out)
  return out
}

const rs = (p: number): string => homeMoneyExact(p, 'INR')
export function sentence(s: StressScenario): string {
  const w = s.worst
  const head = s.lines.every((l) => l.changePpm === 0 || l.changePpm === null)
    ? `If this happened, nothing you hold would change: you hold nothing it touches.`
    : `If this happened, your net position (what you hold less what you owe) would go from ${rs(s.before)} to ${rs(s.after)} (${s.loss >= 0 ? `${rs(s.loss)} less` : `${rs(-s.loss)} more`}).`
  const floor = `Your worst case would be ${rs(w.after)}, ${w.cushionAfter >= 0 ? `${rs(w.cushionAfter)} above` : `${rs(-w.cushionAfter)} below`} your floor of ${rs(w.floor)}.`
  const pay = s.due.short > 0 ? ` Your bank is already ${rs(s.due.short)} short of what is due; no scenario here changes that.` : ` The money kept for what is due (${rs(s.due.need)}) and the ${rs(s.due.free)} free to use do not change, so you could pay what is due from your bank as you could today.`
  return `${head} ${floor}${pay}`
}
