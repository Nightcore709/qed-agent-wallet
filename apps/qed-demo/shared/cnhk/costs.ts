/**
 * Taxes, levies, fees and the paper desk's own commission for the China and Hong Kong desk, in integer minor units (two places
 * for CNH and HKD). Each line states its rate, side, rounding, source and status. Rates are parts per billion of the gross value.
 * The commission is QED's own modelled figure, never a broker's price; it is stated as such.
 */
import { CONFIG, type RuleStatus } from './rules.ts'
import { isMainland, type Listing, type RouteId, type TradeCurrency } from './identity.ts'

export interface CostLine { id: string; label: string; amount: bigint; kind: 'tax' | 'levy' | 'fee' | 'commission'; rate: string; side: 'both' | 'seller'; rounding: string; status: RuleStatus | 'Modelled'; source: string }
export interface Costs { lines: CostLine[]; total: bigint; tax: bigint; fee: bigint }
const PPB = 1_000_000_000n
const halfUp = (gross: bigint, ppb: bigint): bigint => (gross * ppb * 2n + PPB) / (2n * PPB)
const ceilWhole = (gross: bigint, ppb: bigint, unit: bigint): bigint => { const raw = gross * ppb; const q = (raw + PPB * unit - 1n) / (PPB * unit); return q * unit }
const pct = (ppb: bigint): string => `${Number(ppb) / 1e7}%`

/** The paper desk's commission: 0.10% of the value, at least 5.00 CNH or 10.00 HKD, on each side. Modelled, not a rule. */
export const COMMISSION = { ppb: 1_000_000n, minMinor: { CNH: 500n, HKD: 1000n, CNY: 500n } as Record<TradeCurrency, bigint>, words: 'The paper desk\'s own commission: 0.10% of the order\'s total value, at least 5.00 CNH (10.00 HKD in Hong Kong) PER ORDER, on each buy and each sale. An order filled in parts pays the same in total as one filled at once: each part is charged the difference between the commission on everything filled so far and what earlier parts paid, never less than nothing. It is QED\'s modelled figure, not a broker\'s price, and its rule is QED\'s own choice (no exchange or clearing source states a commission).' }

export function costsFor(listing: Listing, route: RouteId, side: 'buy' | 'sell', gross: bigint, currency: TradeCurrency, opts: { minimum?: boolean } = {}): Costs {
  void route
  const lines: CostLine[] = []
  const add = (l: CostLine): void => { lines.push(l) }
  const etf = listing.kind === 'etf'
  if (gross <= 0n) return { lines, total: 0n, tax: 0n, fee: 0n }
  const R = 'nearest 0.01, half up (QED\'s choice)'
  if (isMainland(listing)) {
    if (side === 'sell' && !etf) add({ id: 'cn.stamp', label: 'Stamp duty (mainland)', amount: halfUp(gross, 500_000n), kind: 'tax', rate: '0.05% of the value, seller only', side: 'seller', rounding: R, status: 'Verified', source: 'HKEX Stock Connect fees (S6)' })
    const handling = etf ? BigInt(CONFIG.etfHandlingPpb) : 34_100n
    add({ id: 'cn.handling', label: 'Exchange handling fee', amount: halfUp(gross, handling), kind: 'fee', rate: `${pct(handling)} each side`, side: 'both', rounding: R, status: etf ? 'Conflict' : 'Verified', source: 'HKEX Stock Connect fees (S6); the ETF rate conflicts with the A-share rate' })
    if (!etf) {
      add({ id: 'cn.csrc', label: 'CSRC management fee', amount: halfUp(gross, 20_000n), kind: 'levy', rate: '0.002% each side', side: 'both', rounding: R, status: 'Verified', source: 'HKEX Stock Connect fees (S6)' })
      add({ id: 'cn.transfer', label: 'China Clear transfer fee', amount: halfUp(gross, 10_000n), kind: 'fee', rate: '0.001% each side', side: 'both', rounding: R, status: 'Verified', source: 'HKEX Stock Connect fees (S6)' })
    }
    add({ id: 'cn.hkscc', label: 'HKSCC stock transfer fee', amount: halfUp(gross, 20_000n), kind: 'fee', rate: '0.002% each side, payable by the clearing participant and passed on by the paper desk', side: 'both', rounding: R, status: 'Verified', source: 'HKEX clearing fees (S7)' })
  } else {
    if (!etf) add({ id: 'hk.stamp', label: 'Stamp duty (Hong Kong)', amount: ceilWhole(gross, 1_000_000n, 100n), kind: 'tax', rate: '0.1% of the value, buyer and seller each', side: 'both', rounding: 'up to the next whole unit', status: 'Verified', source: 'HKEX fees (S5)' })
    add({ id: 'hk.sfc', label: 'SFC transaction levy', amount: halfUp(gross, 27_000n), kind: 'levy', rate: '0.0027% each side', side: 'both', rounding: 'nearest cent', status: 'Verified', source: 'HKEX fees (S5)' })
    add({ id: 'hk.afrc', label: 'AFRC transaction levy', amount: halfUp(gross, 1_500n), kind: 'levy', rate: '0.00015% each side', side: 'both', rounding: 'nearest cent', status: 'Verified', source: 'HKEX fees (S5)' })
    add({ id: 'hk.exch', label: 'Exchange trading fee', amount: halfUp(gross, 56_500n), kind: 'fee', rate: '0.00565% each side', side: 'both', rounding: 'nearest cent', status: 'Verified', source: 'HKEX fees (S5)' })
  }
  const c = halfUp(gross, COMMISSION.ppb)
  const min = opts.minimum === false ? 0n : COMMISSION.minMinor[currency]
  add({ id: 'desk.commission', label: 'Commission (paper desk, modelled)', amount: c < min ? min : c, kind: 'commission', rate: `0.10%, at least ${(Number(min) / 100).toFixed(2)}`, side: 'both', rounding: 'nearest 0.01, half up', status: 'Modelled', source: 'QED\'s own figure' })
  let tax = 0n, fee = 0n
  for (const l of lines) { if (l.kind === 'tax') tax += l.amount; else fee += l.amount }
  return { lines, total: tax + fee, tax, fee }
}
