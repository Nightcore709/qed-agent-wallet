/**
 * R17 G-RATES: THE PROTECTIVE TABLE, VERSION 2, at the ECB's set of 9 Dec 2026 (ADR-5 A5, A12). The change of set made version 1 drift
 * (its minimums and its fee were worth less than their rupee figures at the new set), so a new version was needed; and no row may be
 * looser than it was (A12: "no row of the protective table rises on a change of set"). Each figure is held three ways: to the rule in
 * the application (ruleFigure at the table's own set), to the independent oracle (protective-table-v2.r17-grates.py, exact fractions,
 * nothing of the application read), and to version 1 (never looser).
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { EURO_REF_RECORDED, FX_RECORDED, referenceRates } from './fx-rates.ts'
import { fixedLimit, type LimitRowId, PROTECTIVE_ROWS, PROTECTIVE_TABLE_VERSION, protectiveDrift, protectiveMinor, protectiveTable, recordedDrift, recordedProtectiveSet, ruleFigure, sameSet, tableText } from './protective-table.ts'
import { minorUnit, PAPER_CURRENCIES } from '../shared/currency.ts'
import { cmpRatio, parseRatio } from '../shared/instrument.ts'

interface Oracle { set: { ecbPerEur: Record<string, string>; rupeesPerUnit: Record<'USD' | 'GBP' | 'EUR' | 'JPY', string>; usdPerBhd: string; perUsd: Record<string, string>; synthetic: string[]; hkdBand: { limit: string; minimum: string }; exponent: Record<string, number> }; rows: { id: string; side: string; inrPaise: string; figures: Record<string, { figure: string; ruleAtNewSet: string; version1: string }> }[]; moved: string[]; held: string[]; feeBelowVersion1: string[] }
const oracle = JSON.parse(readFileSync(fileURLToPath(new URL('./protective-table-v2.r17-grates.20261214.json', import.meta.url)), 'utf8')) as Oracle
const T1 = protectiveTable(1), T2 = protectiveTable(2)
const NOW = Date.parse('2026-12-14T08:30:00Z')

describe('version 2 is the table in force, at the ECB\'s set, and the oracle used that very set', () => {
  it('new documents are made under version 2; version 1 stays readable; both are pinned by their hash', () => {
    expect(PROTECTIVE_TABLE_VERSION).toBe(2)
    expect(T2.madeOn).toBe('2026-12-14')
    expect(createHash('sha256').update(tableText(T1)).digest('hex')).toBe('64b5d05cdcdda18bb47c523f1a5efab0a6ef142762259316630d12ad69363841')
    expect(createHash('sha256').update(tableText(T2)).digest('hex')).toBe('17de669ca0b65ff9e1f38a521ee3e3b406951d8d4b0bcb0582d5af5b4c3ede19')
  })
  it('the table carries the recorded set in force, entry for entry, and the oracle typed the same figures', () => {
    expect(sameSet(T2.set, recordedProtectiveSet())).toBe(true)
    expect(sameSet(T1.set, recordedProtectiveSet())).toBe(false)
    expect(oracle.set.ecbPerEur).toEqual(EURO_REF_RECORDED.perEur)
    for (const c of ['USD', 'GBP', 'EUR', 'JPY'] as const) expect(cmpRatio(parseRatio(oracle.set.rupeesPerUnit[c]), parseRatio(FX_RECORDED.rates[c])), c).toBe(0)
    expect(oracle.set.usdPerBhd).toBe(T2.set.usdPerBhd)
    expect(oracle.set.perUsd).toEqual(T2.set.perUsd)
    expect([...oracle.set.synthetic].sort()).toEqual([...T2.set.synthetic].sort())
    expect(oracle.set.hkdBand).toEqual(T2.set.hkdBand)
    for (const c of PAPER_CURRENCIES) expect(oracle.set.exponent[c], c).toBe(minorUnit(c))
  })
})

describe('every figure: the tighter of version 1 and the rule at the new set; equal to the oracle', () => {
  for (const id of PROTECTIVE_ROWS) {
    it(`${id}: in every currency`, () => {
      const o = oracle.rows.find((r) => r.id === id)!
      const r = T2.rows[id]
      expect(r.side).toBe(o.side); expect(r.inr).toBe(BigInt(o.inrPaise)); expect(r.inr).toBe(T1.rows[id].inr)
      for (const c of PAPER_CURRENCIES) {
        const was = T1.rows[id].figures[c], rule = c === 'INR' ? r.inr : ruleFigure(T2.set, r.side, r.inr, c).figure
        const want = r.side === 'limit' ? (rule < was ? rule : was) : r.side === 'minimum' ? (rule > was ? rule : was) : rule
        expect(r.figures[c], `${id} ${c} against the rule`).toBe(want)
        expect(BigInt(o.figures[c]!.ruleAtNewSet), `${id} ${c}: the oracle's rule`).toBe(rule)
        expect(BigInt(o.figures[c]!.version1), `${id} ${c}: the oracle's version 1`).toBe(was)
        expect(r.figures[c], `${id} ${c} against the oracle`).toBe(BigInt(o.figures[c]!.figure))
        // never looser: no limit rises; no minimum and no fee falls
        if (r.side === 'limit') expect(r.figures[c] <= was, `${id} ${c} rose`).toBe(true)
        else expect(r.figures[c] >= was, `${id} ${c} fell`).toBe(true)
      }
    })
  }
  it('what moved, by name: 22 figures, each tighter; 17 limits the rule would have raised are held', () => {
    expect(oracle.moved).toHaveLength(22); expect(oracle.held).toHaveLength(17); expect(oracle.feeBelowVersion1).toEqual([])
    expect(protectiveMinor('default-floor', 'USD')).toBe(550_000n)   // 5,00,000 rupees / 92.4986 = 5,405.49 dollars: two figures up, 5,500.00 (5,400.00 before, now below the rupee floor in value)
    expect(protectiveMinor('default-floor', 'EUR')).toBe(500_000n)   // / 100.6385 = 4,968.28: 5,000.00
    expect(protectiveMinor('desk-fee', 'USD')).toBe(55n)             // 50 rupees / 92.4986 = 0.5405: up to the cent, 0.55
    expect(protectiveMinor('desk-fee', 'EUR')).toBe(50n)             // / 100.6385 = 0.4968: 0.50
    expect(protectiveMinor('desk-fee', 'JPY')).toBe(88n)             // / 0.573831 = 87.13: 88 yen
    expect(protectiveMinor('new-passkey-limit', 'EUR')).toBe(9_700n) // the rule gives 99.00 at the new set: held at 97.00
    expect(fixedLimit('new-passkey-limit' as LimitRowId, 'EUR')).toEqual({ minor: 9_700n, stated: true })
    expect(fixedLimit('new-passkey-limit' as LimitRowId, 'GBP')).toEqual({ minor: 8_100n, stated: true })
  })
})

describe('the band test (decision 9)', () => {
  it('version 1 had drifted at the new set: its minimums and its fee were worth less than their rupee figures', () => {
    const d = protectiveDrift(referenceRates(null, NOW), 1)
    expect(d.filter((x) => x.why === 'below').map((x) => `${x.row} ${x.currency}`)).toEqual(expect.arrayContaining(['default-floor USD', 'default-floor EUR', 'default-floor GBP', 'default-floor JPY', 'desk-fee USD', 'desk-fee EUR', 'least-goal EUR']))
  })
  it('version 2 drifts nowhere at the set in force; a limit held at version 1\'s figure is not called too tight', () => {
    expect(recordedDrift(NOW)).toEqual([])
    expect(protectiveDrift(referenceRates(null, NOW), 2)).toEqual([])
  })
  it('and it still catches a real drift: a dollar at 120 rupees', async () => {
    const { makeRate } = await import('../shared/instrument.ts')
    const refs = new Map(referenceRates(null, NOW))
    refs.set('USD', makeRate({ base: 'iso4217:USD', quote: 'iso4217:INR', kind: 'reference', mid: '120', source: 'a test', label: 'fixture', observedAt: NOW, validUntil: NOW + 86_400_000 }))
    const d = protectiveDrift(refs, 2)
    expect(d.some((x) => x.currency === 'USD' && x.row === 'new-passkey-limit' && x.why === 'band')).toBe(true)
  })
})
