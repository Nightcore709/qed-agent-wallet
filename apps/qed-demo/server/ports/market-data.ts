/**
 * Market data port (ADR-3 section 2): quotes, bars and reference rates, each with a recorded entitlement (shared/price-rights.ts). It
 * extends today's provider boundary and its rights register; it only reads. A reference rate is information, never a price anyone can trade at.
 */
import { definePort, type DateText } from './common.ts'

/** Exact decimal text, as published (`"100.6385"`): a published rate is never a JavaScript number. */
export type DecimalText = string
export interface ReferenceRateSet {
  /** The register id of the provider (shared/price-rights.ts). */
  readonly provider: string
  /** The currency every rate is quoted per one unit of. */
  readonly base: string
  /** The date the publisher gives the set. */
  readonly date: DateText
  /** Units of each currency per one unit of `base`, as published. */
  readonly rates: Readonly<Record<string, DecimalText>>
  /** The publisher's own page, and the sentence the publisher requires with the figures. */
  readonly attribution: { readonly text: string; readonly url: string }
}
export interface Quote { readonly instrument: string; readonly price: DecimalText; readonly sourceTime: number | null; readonly provider: string }
export interface Bar { readonly instrument: string; readonly open: DecimalText; readonly high: DecimalText; readonly low: DecimalText; readonly close: DecimalText; readonly start: number; readonly end: number }
export interface MarketDataPort {
  quote(instrument: string): Promise<Quote>
  bars(instrument: string, from: DateText, to: DateText): Promise<readonly Bar[]>
  referenceRates(): Promise<ReferenceRateSet>
  entitlement(use: 'display' | 'storage' | 'derived' | 'export'): Promise<{ readonly status: 'permitted' | 'conditional' | 'forbidden' | 'unknown'; readonly condition: string | null }>
}
export const PORT = definePort({ id: 'market-data', reads: ['quote', 'bars', 'referenceRates', 'entitlement'], changes: [] })
