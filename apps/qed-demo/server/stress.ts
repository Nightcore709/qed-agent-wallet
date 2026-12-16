/**
 * The household stress test (R15, in the Portfolio lab at /holdings/lab/stress): what a named scenario would do to everything the household
 * holds at once, to the worst case against the floor, and to what is free and what is kept for what is due.
 *
 * Read-only. It values everything by the rules the product already uses (valuation.ts overview: holdings() and the net position,
 * foreignInNet, the one rate rule fx-rates.ts rateProblem through countedValue) and hands the positions to the pure model
 * (stress-model.ts). Nothing is written. A holding with no usable price or rate is listed as "cannot be stressed" with the reason.
 * "What if" sums from stated shocks: never a probability, never a forecast, no trade and no instruction comes out of it.
 */
import { AppError, bad } from './core.ts'
import { boundaryContextFrom, providerAllowedHere } from './deployment.ts'
import { countedValue, HAIRCUT_LIST } from './foreign-worst.ts'
import { referenceRates } from './fx-rates.ts'
import { householdHome } from './home-currency.ts'
import { requireOpen } from './parts-table.ts'
import { account, balance } from './ledger.ts'
import { instrument, INSTRUMENTS } from './registry.ts'
import type { Ctx } from './types.ts'
import { overview } from './valuation.ts'
import { FOREIGN_CURRENCIES, type Currency } from '../shared/currency.ts'
import { homeMoneyExact } from '../shared/home-money.ts'
import { mulRatio, ratio } from '../shared/instrument.ts'
import { PPM } from '../shared/shock.ts'
import type { StressTableRow, StressView } from '../shared/stressTypes.ts'
import { applyScenario, type Basis, CLASSES, CUSTOM_KEYS, type CustomKey, customScenario, exactRateChange, FUND_DURATION, INSTRUMENT_CLASS, modifiedDuration, type Position, SCENARIOS } from './stress-model.ts'

/** "shares-in:-25,gold:-10" as percentages, or the problem in words. */
export function parseCustom(text: string | null): Partial<Record<CustomKey, number>> | string | null {
  if (text === null || text.trim() === '') return null
  const out: Partial<Record<CustomKey, number>> = {}
  for (const part of text.split(',')) {
    const m = /^([a-z-]+):(-?\d{1,3}(?:\.\d{1,2})?)$/.exec(part.trim())
    if (!m) return `"${part.trim().slice(0, 40)}" is not written as name:percent.`
    if (!(CUSTOM_KEYS as readonly string[]).includes(m[1]!)) return `"${m[1]}" is not one of: ${CUSTOM_KEYS.join(', ')}.`
    if (m[1] as CustomKey in out) return `${m[1]} is given twice: give each only once.`
    out[m[1] as CustomKey] = Number(m[2])
  }
  return out
}

export function stressView(ctx: Ctx, userId: string, now: number, custom: Partial<Record<CustomKey, number>> | null = null, env: Record<string, string | undefined> = process.env): StressView {
  const { db, market } = ctx
  const home = householdHome(db, userId)
  requireOpen('lab.stress-test', home) // the row of the stress test (R17 ACCESS M3): its words are INR_ONLY_REASON's, as they were
  const ov = overview(db, market, userId, now)
  const positions: Position[] = []
  const cannot: { label: string; why: string }[] = []

  const cash = (id: string, label: string, value: number, note?: string): void => { if (value !== 0) positions.push({ id, label, classId: 'cash', value, ...(note ? { note } : {}) }) }
  cash('bank', 'Bank account', ov.bank, ov.bankHeld ? `${homeMoneyExact(ov.bankHeld, 'INR')} of it is held for orders in flight` : undefined)
  cash('deposits', 'Fixed deposit', ov.deposits, 'At book value')
  cash('set-aside', 'Set aside for goals', ov.setAside, 'A goal holds bank money in the household\'s own paper bank, so a market shock does not move it')
  cash('in-transit', 'Fund money in transit', ov.inTransit, 'Cash on its way to or from a fund; counted as cash, as the net position counts it')
  cash('payments', 'Payments in progress', ov.paymentsInProgress)
  cash('tax-credit', 'Tax already deducted at source', ov.taxCredit)
  cash('tax-collected', 'Tax collected at source', ov.taxCollected)
  for (const h of ov.holdings) {
    const inst = instrument(db, h.instrumentId)
    const row = INSTRUMENT_CLASS[h.instrumentId]
    const label = h.name
    if (!row || !inst) { const why = 'QED has no stress class for this instrument'; positions.push({ id: h.instrumentId, label, classId: 'reference', value: null, cannot: why }); cannot.push({ label, why }); continue }
    if (h.value === null) { const why = h.why ?? 'no price has been received yet'; positions.push({ id: h.instrumentId, label, classId: row.classId, value: null, cannot: why }); cannot.push({ label, why }); continue }
    const duration = row.classId === 'bonds' && inst.meta.debt ? modifiedDuration(inst.meta.debt, now) : row.classId === 'short-debt' ? FUND_DURATION[h.instrumentId] : undefined
    positions.push({ id: h.instrumentId, label, classId: row.classId, value: h.value, ...(duration !== undefined ? { durationYears: duration } : {}), limitFall: h.limit, worstMode: h.quoteCurrency === 'USD' ? 'none' : 'limit', note: h.fresh.stale ? 'Its price is stale: the figure is the last one QED has.' : row.why })
  }
  const sumForeign = ov.foreign.lines.reduce((s, l) => s + (l.counted ?? 0), 0)
  for (const l of ov.foreign.lines) {
    const label = `${l.currency} held (${l.heldText})`
    if (l.counted === null) { const why = l.why ?? 'no usable reference rate'; positions.push({ id: `foreign:${l.currency}`, label, classId: 'foreign-cash', value: null, cannot: why }); cannot.push({ label, why }); continue }
    positions.push({ id: `foreign:${l.currency}`, label, classId: 'foreign-cash', value: l.counted })
  }
  // the net position rounds the foreign total once, so it can differ from the lines by a paisa or two; shown, and unmoved
  cash('foreign-rounding', 'Rounding in the foreign total', ov.foreign.counted - sumForeign, 'The net position adds the foreign balances exactly and rounds once; this is the difference from rounding each line')
  if (ov.worst.card) positions.push({ id: 'card', label: 'Credit card owed', classId: 'owed', value: -ov.worst.card })
  if (ov.loans) positions.push({ id: 'loans', label: 'Loans owed', classId: 'owed', value: -ov.loans, note: 'Instalments are fixed here; a rate rise on a floating-rate loan is not modelled' })

  // the foreign part of the worst case, by the product's own function with each rate moved
  const refs = referenceRates(market, now)
  const foreignWorstAt = (fx: bigint): bigint => {
    let total = 0n
    for (const c of FOREIGN_CURRENCIES as readonly Exclude<Currency, 'INR'>[]) {
      if (!account(db, userId, `bank:${c}`)) continue
      const held = balance(db, userId, `bank:${c}`) + (c === 'USD' && account(db, userId, 'recv:USD') ? balance(db, userId, 'recv:USD') : 0n)
      if (held <= 0n) continue
      const r = refs.get(c)
      // the rate moved by the scenario: its mid times (1 + fx parts per million), as a ratio made by the conversion module (R17: no numerator or denominator is touched here)
      const moved = r && fx !== 0n ? { ...r, mid: mulRatio(r.mid, ratio(PPM + fx, PPM)) } : r
      total += countedValue(new Map(moved ? [[c, moved]] : []) as typeof refs, c, held, now, home).counted
    }
    return total
  }
  const w = ov.worst
  const bc = boundaryContextFrom(env)
  const basis: Basis = {
    scaleAllowed: (ids) => ids.every((id) => providerAllowedHere(bc, id)),
    floor: w.line, gHat: w.gHat, holdingsWorst: w.holdingsWorst, foreignWorst: w.foreign, valid: w.valid, invalidReasons: w.invalidReasons, foreignWorstAt,
    liquidity: { free: ov.liquidity.free, need: ov.liquidity.need, short: ov.liquidity.short }, due30: w.reserves, bank: ov.bank,
  }
  const defs = [...SCENARIOS]
  if (custom) { const c = customScenario(custom); if (typeof c === 'string') throw bad(c); defs.push(c) }
  const scenarios = defs.map((d) => applyScenario(positions, d, basis))
  // for a rise in rates, how far the duration estimate is from exact repricing, for the bonds and bills actually held
  const pts = (x: number): string => `${(x * 100).toFixed(Math.abs(x) < 0.01 ? 3 : 2)}%`
  defs.forEach((d, i) => {
    const up = d.shocks.ratesUpPoints
    if (!up || up <= 0) return
    for (const p of positions) {
      const debt = p.classId === 'bonds' && p.value !== null ? instrument(db, p.id)?.meta.debt : undefined
      if (!debt) continue
      const est = modifiedDuration(debt, now) * up / 100, exact = -exactRateChange(debt, now, up)
      scenarios[i]!.limits.push(`${p.label}: the duration estimate is ${pts(est)} and repricing it exactly is ${pts(exact)}, so the estimate is on the cautious side by ${pts(est - exact)} (stated yield, parallel move).`)
    }
  })
  const table: StressTableRow[] = INSTRUMENTS.flatMap((i) => { const r = INSTRUMENT_CLASS[i.id]; return r && r.classId !== 'reference' ? [{ id: i.id, name: i.name, classId: r.classId, className: CLASSES[r.classId].name, why: r.why }] : [] })
  return {
    asOf: now, label: 'Modelled: what-if sums from stated shocks, not a forecast',
    provenance: 'Your books at the latest prices and rates QED holds (as your net position counts them), then the stated shocks. Each shock says whether it is read from a record or is an assumption.',
    home, floor: w.line, before: ov.netWorth, scenarios, cannot,
    classes: (Object.keys(CLASSES) as (keyof typeof CLASSES)[]).filter((k) => k !== 'reference').map((k) => ({ classId: k, name: CLASSES[k].name, reason: CLASSES[k].reason })),
    left: [
      'The blockchain wallet\'s test tokens are left out, as your net position leaves them out.',
      'A holding with no usable price or rate is listed as "cannot be stressed" with the reason, and is not counted as a zero loss; your net position leaves it out too.',
      `Money held in other currencies is counted in your worst case at its rate less QED's allowance (${HAIRCUT_LIST}); a scenario moves the rate first and then takes that allowance.`,
    ],
    rules: [
      'Whole paise throughout. A loss is the value times the fall, cut down to the paisa (the rule your worst case already uses), so the lines always add up to the total.',
      'Shocks on one holding multiply together (a US share\'s price and the rupee-dollar rate); they are not added.',
      'US shares count as zero toward your floor (the floor cannot sell them), as your worst case counts them; they still lose value in "what you have".',
      'These are what-if sums. They are not a probability, not a forecast, and nothing here buys, sells or changes an instruction.',
    ],
    table,
  }
}
