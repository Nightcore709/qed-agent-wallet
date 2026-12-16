/**
 * The risk table (RR-7.1): thresholds per home currency, from one versioned table pinned by its hash, never a rupee figure for another home.
 */
import { describe, expect, it } from 'vitest'
import { PAPER_CURRENCIES } from '../../shared/currency.ts'
import { fromRupeeFigure } from '../home-currency.ts'
import { RISK_COUNTS, RISK_RUPEE_FIGURES, RISK_TABLE, RISK_TABLE_SHA256, RISK_TABLE_VERSION, riskRow, riskTableHash } from './table.ts'

describe('the risk table', () => {
  it('has a row for each of the eleven home currencies', () => {
    expect(RISK_TABLE.map((r) => r.currency)).toEqual([...PAPER_CURRENCIES])
    for (const c of PAPER_CURRENCIES) expect(riskRow(c).currency).toBe(c)
  })
  it('is pinned by its hash: changing a figure fails here until the pin is moved in the same reviewed change', () => {
    expect(riskTableHash()).toBe(RISK_TABLE_SHA256)
    expect(RISK_TABLE_VERSION).toMatch(/^risk-table-\d+$/)
  })
  it('has no step-up figure: every owner payment already needs a passkey', () => {
    for (const r of RISK_TABLE) expect(Object.keys(r).sort()).toEqual(['comboOperator', 'contactLarge', 'currency', 'sumOperator', 'sumRefuse'])
  })
  it('each row is no looser than the rupee figure converted down at the recorded reference (a threshold is never looser in value)', () => {
    for (const row of RISK_TABLE) {
      for (const [k, paise] of Object.entries(RISK_RUPEE_FIGURES)) {
        const have = row[k as keyof typeof RISK_RUPEE_FIGURES]
        if (row.currency === 'INR') { expect(have).toBe(paise); continue }
        let tight: number
        try { tight = fromRupeeFigure(paise, row.currency, 'down') } catch { tight = 1 }
        expect(have, `${row.currency} ${k}`).toBeLessThanOrEqual(tight)
        expect(have, `${row.currency} ${k}`).toBeGreaterThan(0)
      }
    }
  })
  it('no row carries the rupee figure for another home', () => {
    for (const row of RISK_TABLE) if (row.currency !== 'INR') expect(row.sumOperator).not.toBe(RISK_RUPEE_FIGURES.sumOperator)
  })
  it('the tiers rise in every currency', () => {
    for (const r of RISK_TABLE) { expect(r.contactLarge).toBeLessThanOrEqual(r.comboOperator); expect(r.comboOperator).toBeLessThan(r.sumOperator); expect(r.sumOperator).toBeLessThan(r.sumRefuse) }
    expect(RISK_COUNTS.perDayRefuse).toBeGreaterThan(RISK_COUNTS.perDayOperator)
  })
  it('asking for a currency that is not in the table is refused, never answered with another row', () => {
    expect(() => riskRow('XXX' as never)).toThrow()
  })
})
