/**
 * The risk table (R17 RISK lane, RR-7.1). One versioned table of the figures the monitoring rules read, one row per home currency, pinned by its SHA-256 like the protective table
 * (ADR-5 decision 9, amendment A5): a change to any figure fails server/risk/table.test.ts until the pin below moves in the same reviewed change.
 *
 * Round 2: the step-up figures are gone. Every payment an owner makes already needs a passkey (server/approval-proof.ts), so a "step-up" tier asked for nothing new. What is left
 * are the figures at which a payment waits for an operator or is refused.
 *
 * How a row is made. The rupee figures (RISK_RUPEE_FIGURES, in paise) are the reference. Each other currency's row is those figures converted ONCE at the recorded reference rate
 * (server/home-currency.ts fromRupeeFigure, 'down') and written here as literals, in the currency's own smallest units. 'down' is the tighter side for a threshold. A row is never the
 * rupee figure carried over to another home (the test says so).
 *
 * What the figures are, and where they come from. No official source states a monitoring threshold for QED: these are QED's own choices, anchored to figures QED already uses (the rupee
 * 10,000 step-up size, server/owner.ts; the rupee 10,00,000 password-free day, server/approvals.ts). NOT VERIFIED against any partner's rules; a partner's own thresholds, once there is one,
 * are tighter or equal by contract.
 */
import { createHash } from 'node:crypto'
import type { Currency } from '../../shared/currency.ts'

export const RISK_TABLE_VERSION = 'risk-table-2'

/** The reference: rupee paise. */
export const RISK_RUPEE_FIGURES = {
  /** a contact or sign-in change in the last 12 hours and a payment from this size: an operator (Rs 10,000) */
  contactLarge: 1_000_000,
  /** two or more takeover signals together and a payment from this size: an operator (Rs 25,000) */
  comboOperator: 2_500_000,
  /** what leaves in 24 hours, from this sum: an operator (Rs 5,00,000) */
  sumOperator: 50_000_000,
  /** ... refused (Rs 25,00,000) */
  sumRefuse: 250_000_000,
} as const

export interface RiskRow {
  readonly currency: Currency
  readonly contactLarge: number
  readonly comboOperator: number
  readonly sumOperator: number
  readonly sumRefuse: number
}

/** Counts do not depend on a currency. Payments counted: to third parties, not ended without money leaving. */
export const RISK_COUNTS = { perDayOperator: 10, perDayRefuse: 25 } as const
const HOUR = 3_600_000
/** The windows the rules look back over. contactChangeMs: the 12-hour cooling the RBI's cyber-resilience Directions of 5 Nov 2026 describe (research row IN-097, S13). */
export const RISK_WINDOWS = { hourMs: HOUR, dayMs: 24 * HOUR, newPayeeMs: 24 * HOUR, newDeviceMs: 72 * HOUR, contactChangeMs: 12 * HOUR, locationMs: 30 * 24 * HOUR } as const

export const RISK_TABLE: readonly RiskRow[] = [
  { currency: 'INR', contactLarge: 1000000, comboOperator: 2500000, sumOperator: 50000000, sumRefuse: 250000000 },
  { currency: 'USD', contactLarge: 10000, comboOperator: 26000, sumOperator: 530000, sumRefuse: 2600000 },
  { currency: 'EUR', contactLarge: 9700, comboOperator: 24000, sumOperator: 480000, sumRefuse: 2400000 },
  { currency: 'GBP', contactLarge: 8100, comboOperator: 20000, sumOperator: 400000, sumRefuse: 2000000 },
  { currency: 'AED', contactLarge: 39000, comboOperator: 98000, sumOperator: 1900000, sumRefuse: 9800000 },
  { currency: 'SGD', contactLarge: 13000, comboOperator: 34000, sumOperator: 690000, sumRefuse: 3400000 },
  { currency: 'JPY', contactLarge: 17000, comboOperator: 42000, sumOperator: 850000, sumRefuse: 4200000 },
  { currency: 'BHD', contactLarge: 40000, comboOperator: 100000, sumOperator: 2000000, sumRefuse: 10000000 },
  { currency: 'CNY', contactLarge: 71000, comboOperator: 170000, sumOperator: 3500000, sumRefuse: 17000000 },
  { currency: 'CNH', contactLarge: 71000, comboOperator: 170000, sumOperator: 3500000, sumRefuse: 17000000 },
  { currency: 'HKD', contactLarge: 84000, comboOperator: 210000, sumOperator: 4200000, sumRefuse: 21000000 },
]

const BY = new Map(RISK_TABLE.map((r) => [r.currency, r]))
/** The row for a home currency. A currency with no row is refused: it is never answered with another currency's figures. */
export function riskRow(c: Currency): RiskRow {
  const r = BY.get(c)
  if (!r) throw new Error(`The risk table has no row for ${String(c)}.`)
  return r
}

/** SHA-256 of the canonical text of the whole table: its version, rupee reference, rows, counts and windows. */
export function riskTableHash(): string {
  return createHash('sha256').update(JSON.stringify({ v: RISK_TABLE_VERSION, rupee: RISK_RUPEE_FIGURES, rows: RISK_TABLE, counts: RISK_COUNTS, windows: RISK_WINDOWS })).digest('hex')
}
/** The pin. Move it only in the change that moves a figure, with the reason in the commit. */
export const RISK_TABLE_SHA256 = '3cb942ce5e544e1947e93d99e658fe695b1f0945df05fee4a7eec311c07c8220'
