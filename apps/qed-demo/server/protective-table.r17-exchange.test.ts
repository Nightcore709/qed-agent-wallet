/**
 * R17 EXCHANGE, step 2: THE PROTECTIVE TABLE (ADR-5 decision 9, amendment A5).
 *
 * Every expected figure is read from protective-table.r17-exchange.20261210.json, which protective-table.r17-exchange.py worked out
 * with exact fractions from the recorded references, outside the application. The first block holds the oracle's inputs equal to
 * the application's own (rates, labels, decimals, genesis ratios, each row's rupee figure at its site): a changed rate fails there
 * and says to run the oracle again and make a new table version. Then each row equals its rule exactly (in TypeScript, from the
 * table's own set) AND the oracle; the rule has power (no transposed row passes); nothing is looser than today's code at the same
 * site; the band test is at least one rounding step and catches a drifted reference; a limit fixed at the making of a document is
 * the smaller of the row and the set's conversion and never above the row.
 *
 *   npx vitest run server/protective-table.r17-exchange.test.ts --maxWorkers=1
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import oracle from './protective-table.r17-exchange.20261210.json' with { type: 'json' }
import { PASSWORD_FREE_PAISE_PER_DAY } from './approvals.ts'
import { DESK } from './fx.ts'
import { CBB_PEG, FBIL_RECORDED, noneRecorded, RECORDED_REFERENCES, referenceRates, SYNTHETIC_CROSSES, useRecordedReferences } from './fx-rates.ts'
import { thresholdIn } from './home-currency.ts'
import { DEFAULT_PROFILE } from './household.ts'
import { DEFAULT_HOLD_ABOVE } from './new-payee.ts'
import { STEP_UP_PAISE } from './owner.ts'
import { NEW_PASSKEY_LIMIT_PAISE } from './passkeys.ts'
import {
  CHAIN_ROWS, chainCapRaw, fixedLimit, PROTECTIVE_ROWS, PROTECTIVE_TABLE_VERSION, PROTECTIVE_TABLES, protectiveDrift, protectiveFigure, protectiveMinor,
  type LimitRowId, type ProtectiveRowId, protectiveTable, recordedProtectiveSet, ruleFigure, sameSet, tableText,
} from './protective-table.ts'
import { CHAIN_TOKENS } from '../shared/chain-assets.ts'
import { type Currency, minorUnit, PAPER_CURRENCIES } from '../shared/currency.ts'
import { makeRate, mulRatio, parseRatio, type Rate, ratio } from '../shared/instrument.ts'

type Foreign = Exclude<Currency, 'INR'>
const T1 = protectiveTable(1)
const ROW_IDS = Object.keys(T1.rows) as ProtectiveRowId[]
const oracleRow = (id: string) => { const r = oracle.rows.find((x) => x.id === id); if (!r) throw new Error(`the oracle has no row ${id}: add it to the script and run it again`); return r }
const oracleFigure = (id: string, c: Currency): bigint => BigInt((oracleRow(id).figures as Record<string, { figure: string }>)[c]!.figure)
/**
 * R17 G-RATES (14 Dec 2026): THIS FILE IS VERSION 1's, at ITS OWN set (FBIL's rates of 18 Nov 2026), which was the recorded set until the
 * ECB's of 9 Dec 2026 took its place. Version 2, the table in force, is held by protective-table-v2.r17-grates.test.ts. So the references
 * here are read at an instant when version 1's set was in force, and every call names version 1.
 * Rupees for one unit of c at that set, exactly, as the application holds it (the rupee itself is one).
 */
const recorded = referenceRates(null, FBIL_RECORDED.observedAt)

describe('the oracle\'s inputs are the application\'s own (else: run the oracle again, and make a new table version)', () => {
  it('the recorded rupee references, the dinar\'s peg, the figures per US dollar and which are synthetic', () => {
    expect(oracle.set.fbilRupeesPerUnit).toEqual(FBIL_RECORDED.rates)
    expect(oracle.set.usdPerBhd).toBe(CBB_PEG.usdPerBhd)
    const perUsd: Record<string, string> = { AED: SYNTHETIC_CROSSES.AED.perUsd, SGD: SYNTHETIC_CROSSES.SGD.perUsd }
    for (const c of ['CNY', 'CNH', 'HKD'] as const) { const r = RECORDED_REFERENCES[c]; if (r.state === 'cross' || r.state === 'synthetic') perUsd[c] = r.perUsd }
    expect(oracle.set.perUsd).toEqual(perUsd)
    const synthetic = [...recorded.entries()].filter(([, r]) => r.label === 'synthetic').map(([c]) => c).sort()
    expect([...oracle.set.synthetic].sort()).toEqual(synthetic)
    for (const c of PAPER_CURRENCIES) expect(oracle.set.exponent[c as keyof typeof oracle.set.exponent], c).toBe(minorUnit(c))
  })
  it('the table carries the very set the oracle used; it was the recorded set until the ECB\'s took its place, which needed version 2', () => {
    expect(T1.set.fbilRupeesPerUnit).toEqual(oracle.set.fbilRupeesPerUnit)
    expect(T1.set.usdPerBhd).toBe(oracle.set.usdPerBhd)
    expect(T1.set.perUsd).toEqual(oracle.set.perUsd)
    expect([...T1.set.synthetic].sort()).toEqual([...oracle.set.synthetic].sort())
    expect(T1.set.hkdBand).toEqual(oracle.set.hkdBand)
    expect(sameSet(T1.set, { ...recordedProtectiveSet(), fbilRupeesPerUnit: { ...FBIL_RECORDED.rates } })).toBe(true)
    expect(sameSet(T1.set, recordedProtectiveSet())).toBe(false) // the set in force is the ECB's now: version 2
  })
  it('the test tokens\' decimals and genesis ratios', () => {
    for (const c of PAPER_CURRENCIES) {
      expect(CHAIN_TOKENS[c].decimals, c).toBe(oracle.chain.tokenDecimals[c as keyof typeof oracle.chain.tokenDecimals])
      expect(CHAIN_TOKENS[c].perUsd, c).toBe(oracle.chain.genesisPerUsd[c as keyof typeof oracle.chain.genesisPerUsd])
    }
  })
  it('each row\'s rupee figure is the figure at its site today', () => {
    const site: Partial<Record<ProtectiveRowId, number | bigint>> = {
      'new-passkey-limit': NEW_PASSKEY_LIMIT_PAISE, 'step-up': STEP_UP_PAISE, 'password-free-day': PASSWORD_FREE_PAISE_PER_DAY, 'new-payee-hold-above': DEFAULT_HOLD_ABOVE,
      'default-floor': DEFAULT_PROFILE.line, 'desk-fee': DESK.feeMinor,
    }
    for (const [id, v] of Object.entries(site)) expect(T1.rows[id as ProtectiveRowId].inr, id).toBe(BigInt(v))
    for (const r of oracle.rows) expect(T1.rows[r.id as ProtectiveRowId].inr, r.id).toBe(BigInt(r.inrPaise))
    // the two minimums and the wallet service's figures are literals at their sites: read as text, so an edit there fails here
    const text = (p: string) => readFileSync(join(import.meta.dirname, p), 'utf8')
    expect(text('goals.ts')).toMatch(/protectiveFigure\('least-goal', home\)/)
    expect(text('programs.ts')).toMatch(/protectiveFigure\('least-bills-cap', householdHome\(ctx\.db, userId\)\)/)
    expect(text('../chain/rail/config.ts')).toContain('amountSetting("QED_RAIL_WORKSPACE_DAILY_CAP_PAISE", 1_000_000n)')
    expect(text('../chain/rail/config.ts')).toContain('perWindow: amountSetting("QED_RAIL_EARNED_CAP_PAISE", 100_000n), perPayer: amountSetting("QED_RAIL_EARNED_CAP_PER_PAYER_PAISE", 25_000n)')
    expect(text('../chain/rail/host.ts')).toContain('base: fromInr(10n * 10n ** BigInt(INR_DECIMALS), set.treasury)')
    expect(text('../chain/rail/policy.ts')).toContain('max: fromInr(200_000n, rail.currencies.treasury)')
    expect([T1.rows['least-goal'].inr, T1.rows['least-bills-cap'].inr, T1.rows['chain-daily-cap'].inr, T1.rows['chain-earned-per-window'].inr, T1.rows['chain-earned-per-payer'].inr, T1.rows['chain-authority-base'].inr, T1.rows['chain-tranche-max'].inr]).toEqual([10_000n, 100n, 1_000_000n, 100_000n, 25_000n, 1_000n, 200_000n])
  })
})

describe('the table: one closed list of versions; every row for every currency', () => {
  it('version 1 is pinned by its hash (review m5): a figure changed in place fails here; a change is a new version', () => {
    expect(createHash('sha256').update(tableText(protectiveTable(1))).digest('hex')).toBe('64b5d05cdcdda18bb47c523f1a5efab0a6ef142762259316630d12ad69363841')
    expect(Object.isFrozen(T1.rows) && Object.isFrozen(T1.rows['step-up'].figures)).toBe(true)
  })
  it('versions 1 and 2 are the only versions, new documents are made under 2 (R17 G-RATES); another is refused by name', () => {
    expect(Object.keys(PROTECTIVE_TABLES)).toEqual(['1', '2'])
    expect(PROTECTIVE_TABLE_VERSION).toBe(2)
    for (const v of [0, 3, -1, 1.5, Number.NaN]) expect(() => protectiveTable(v), String(v)).toThrow(/protective table/)
  })
  it('the rows are the ones the oracle has, each with its side, and a figure for each of the eleven currencies', () => {
    expect(ROW_IDS.sort()).toEqual(oracle.rows.map((r) => r.id).sort())
    expect([...PROTECTIVE_ROWS].sort()).toEqual(ROW_IDS.sort())
    for (const id of ROW_IDS) {
      expect(T1.rows[id].side, id).toBe(oracleRow(id).side)
      expect(Object.keys(T1.rows[id].figures).sort(), id).toEqual([...PAPER_CURRENCIES].sort())
    }
  })
  it('the rupee\'s figure is the rupee figure itself, and every rupee figure has at most two significant figures', () => {
    for (const id of ROW_IDS) {
      expect(T1.rows[id].figures.INR, id).toBe(T1.rows[id].inr)
      expect(T1.rows[id].inr.toString().replace(/0+$/, '').length, id).toBeLessThanOrEqual(2)
    }
  })
})

describe('each row equals its rule exactly (A11), and the independent oracle', () => {
  for (const id of Object.keys(protectiveTable(1).rows) as ProtectiveRowId[]) {
    it(`${id}: the table's figure = the rule at the table's own set = the oracle's, in every currency`, () => {
      const row = T1.rows[id]
      for (const c of PAPER_CURRENCIES) {
        const rule = ruleFigure(T1.set, row.side, row.inr, c).figure
        expect(row.figures[c], `${id} ${c}: the table against its rule`).toBe(rule)
        expect(row.figures[c], `${id} ${c}: the table against the oracle`).toBe(oracleFigure(id, c))
        expect(protectiveMinor(id, c, 1)).toBe(row.figures[c])
        expect(protectiveFigure(id, c, 1)).toBe(Number(row.figures[c]))
      }
    })
  }
  it('the rule has power: no figure of another currency passes for a currency\'s own (90 transposed rows per row)', () => {
    let wrongPassed = 0, tried = 0
    for (const id of ROW_IDS) {
      const row = T1.rows[id]
      for (const c of PAPER_CURRENCIES) for (const other of PAPER_CURRENCIES) {
        if (c === other || c === 'INR' || other === 'INR' || row.figures[other] === row.figures[c]) continue
        tried++
        if (ruleFigure(T1.set, row.side, row.inr, c).figure === row.figures[other]) wrongPassed++
      }
    }
    expect(tried).toBeGreaterThan(500)
    expect(wrongPassed).toBe(0)
  })
  it('a dropped or doubled power of ten fails (the yen and the dinar especially)', () => {
    for (const id of ROW_IDS) for (const c of ['JPY', 'BHD', 'USD'] as const) {
      const f = T1.rows[id].figures[c]
      if (f === 0n) continue
      expect(ruleFigure(T1.set, T1.rows[id].side, T1.rows[id].inr, c).figure).not.toBe(f * 10n)
      expect(ruleFigure(T1.set, T1.rows[id].side, T1.rows[id].inr, c).figure).not.toBe(f * 100n)
    }
  })
})

describe('toward the tighter side (A5), never looser than today\'s code at the same site', () => {
  const pct = (id: ProtectiveRowId, c: Currency): number => Number((oracleRow(id).figures as Record<string, { percentOfRupee: string }>)[c]!.percentOfRupee)
  it('a limit is never worth more than its rupee figure at the recorded mid; a minimum or a fee never less', () => {
    for (const id of ROW_IDS) for (const c of PAPER_CURRENCIES) {
      if (T1.rows[id].side === 'limit') expect(pct(id, c), `${id} ${c}`).toBeLessThanOrEqual(100)
      else expect(pct(id, c), `${id} ${c}`).toBeGreaterThanOrEqual(100)
    }
  })
  it('a limit is never above what today\'s conversion gives the same site (thresholdIn, at the recorded rate, rounded down)', () => {
    for (const id of ['new-passkey-limit', 'step-up', 'password-free-day', 'new-payee-hold-above'] as const) for (const c of PAPER_CURRENCIES) {
      expect(T1.rows[id].figures[c] <= BigInt(thresholdIn(c, Number(T1.rows[id].inr))), `${id} ${c}`).toBe(true)
    }
  })
  it('the quantitative review\'s figures, recomputed (A5\'s tables): INR 10,000 as a limit and INR 100 as a minimum', () => {
    const lim = T1.rows['new-passkey-limit'].figures, least = T1.rows['least-goal'].figures
    expect([lim.USD, lim.EUR, lim.GBP, lim.JPY, lim.BHD, lim.AED, lim.SGD, lim.CNY, lim.CNH]).toEqual([10_000n, 9_700n, 8_100n, 17_000n, 40_000n, 35_000n, 12_000n, 64_000n, 64_000n])
    expect([least.USD, least.EUR, least.GBP, least.JPY, least.BHD, least.HKD, least.AED, least.SGD, least.CNY, least.CNH]).toEqual([110n, 98n, 82n, 180n, 410n, 850n, 440n, 160n, 800n, 800n])
    // the merged INR 1 minimum is USD 0.02 (187% of the rupee figure): one rounding step
    expect(T1.rows['least-bills-cap'].figures.USD).toBe(2n)
  })
  it('the Hong Kong dollar takes its band\'s tighter edge (A3): 7.75 for a limit (HKD 830.00, not 840.00), 7.85 for a minimum', () => {
    expect(T1.rows['new-passkey-limit'].figures.HKD).toBe(83_000n)
    expect(ruleFigure({ ...T1.set, hkdBand: { limit: T1.set.perUsd.HKD!, minimum: T1.set.perUsd.HKD! } }, 'limit', 1_000_000n, 'HKD').figure).toBe(84_000n)
    expect(T1.rows['default-floor'].figures.HKD).toBe(4_300_000n) // the lead's finding: 42,000.00 to the nearest, 42,019.35 exactly
  })
  it('a synthetic currency moves a tenth toward the tighter side: off a limit, ON a minimum; NEVER on the fee, a price (the lead\'s m6)', () => {
    for (const c of T1.set.synthetic) {
      const plain = { ...T1.set, synthetic: [] }
      for (const id of ROW_IDS) {
        const row = T1.rows[id], without = ruleFigure(plain, row.side, row.inr, c).figure
        if (row.side === 'limit') expect(row.figures[c] <= without, `${id} ${c}`).toBe(true)
        else if (row.side === 'minimum') expect(row.figures[c] >= without, `${id} ${c}`).toBe(true)
        else expect(row.figures[c], `${id} ${c}: the fee rounds up and takes no tenth`).toBe(without)
      }
    }
    // a dirham household pays about 100% of the rupee fee, not 111%: AED 1.97 (it was 2.20 with the tenth, 2.00 at two figures)
    expect([T1.rows['desk-fee'].figures.AED, T1.rows['desk-fee'].figures.SGD, T1.rows['desk-fee'].figures.CNY, T1.rows['desk-fee'].figures.CNH]).toEqual([197n, 70n, 357n, 357n])
    expect(T1.rows['least-goal'].figures.AED).toBe(440n) // a tenth OFF, the draft's words, gave AED 3.60: below the rupee figure
  })
  it('F5 (O-28): the desk fee rounds UP to the currency\'s smallest unit, not to two significant figures: every currency\'s fee', () => {
    const fee = T1.rows['desk-fee'].figures
    // INR 50.00 in each currency's smallest units, exactly, rounded up: BHD 0.202 (not 0.210), HKD 4.21, AED 1.97, CNY and CNH 3.57
    expect(Object.fromEntries(PAPER_CURRENCIES.map((c) => [c, fee[c]]))).toEqual({ INR: 5_000n, USD: 54n, EUR: 49n, GBP: 41n, AED: 197n, SGD: 70n, JPY: 86n, BHD: 202n, CNY: 357n, CNH: 357n, HKD: 421n })
    for (const c of PAPER_CURRENCIES) {
      const r = ruleFigure(T1.set, 'fee', 5_000n, c)
      expect(r.figure, c).toBe(fee[c])
      if (c !== 'INR') expect(r.step, c).toBe(1n)
      expect(pct('desk-fee', c), c).toBeGreaterThanOrEqual(100)
    }
  })
  it('the default floor is a row rounded UP (the lead\'s finding 1): never below the rupee floor in value', () => {
    for (const c of PAPER_CURRENCIES) expect(pct('default-floor', c), c).toBeGreaterThanOrEqual(100)
    expect([T1.rows['default-floor'].figures.JPY, T1.rows['default-floor'].figures.BHD]).toEqual([860_000n, 2_100_000n])
  })
  it('the dirham\'s rows do not move when its peg (3.672 and 3.673 per dollar) is recorded in place of 3.6725 (step 3 changes a label only)', () => {
    for (const r of oracle.rows) { const a = (r.figures as Record<string, { figure: string; atThePeg?: Record<string, string> }>).AED!; expect(a.atThePeg, r.id).toEqual({ limit: a.figure, minimum: a.figure }) }
  })
})

describe('a limit fixed when its document is made (A5): the smaller of the row and the set\'s conversion; never above the row', () => {
  it('at the recorded set it is the row itself, in every currency', () => {
    for (const id of ROW_IDS) if (T1.rows[id].side === 'limit') for (const c of PAPER_CURRENCIES) expect(fixedLimit(id as LimitRowId, c), `${id} ${c}`).toEqual({ minor: T1.rows[id].figures[c], stated: true })
  })
  it('a set that gives less fixes less; a set that gives more is held to the row (it never rises within a version)', () => {
    const lower = { ...T1.set, fbilRupeesPerUnit: { ...T1.set.fbilRupeesPerUnit, EUR: '110' } }, higher = { ...T1.set, fbilRupeesPerUnit: { ...T1.set.fbilRupeesPerUnit, EUR: '95' } }
    expect(fixedLimit('new-passkey-limit', 'EUR', lower).minor).toBe(9_000n)   // 10,000 / 110 = 90.90: 90.00
    expect(fixedLimit('new-passkey-limit', 'EUR', higher).minor).toBe(9_700n)  // 10,000 / 95 = 105.26: held to the row, 97.00
  })
  it('a currency whose reference is not recorded fixes no limit: zero, said as not stated (closes safe, as today)', () => {
    const restore = useRecordedReferences({ CNY: noneRecorded('CNY') })
    try {
      expect(fixedLimit('new-passkey-limit', 'CNY')).toEqual({ minor: 0n, stated: false })
      expect(fixedLimit('new-passkey-limit', 'INR')).toEqual({ minor: 1_000_000n, stated: true })
    } finally { restore() }
  })
  it('a currency recorded directly in rupees (fx-rates.ts state "recorded") fixes its limit from that rate, never above the row', () => {
    const rec = (mid: string) => ({ state: 'recorded' as const, mid, observedAt: '2026-11-19T07:30:00Z', label: 'historical' as const, source: 'a test fixture', provenance: { document: 'protective-table.r17-exchange.test.ts', read: 'read in the test' } })
    let restore = useRecordedReferences({ CNY: rec('12.5') }) // 10,000 / 12.5 = 800.00: held to the row, 640.00
    try { expect(fixedLimit('new-passkey-limit', 'CNY')).toEqual({ minor: 64_000n, stated: true }) } finally { restore() }
    restore = useRecordedReferences({ CNY: rec('20') }) // 10,000 / 20 = 500.00: lower than the row, so 500.00
    try { expect(fixedLimit('new-passkey-limit', 'CNY')).toEqual({ minor: 50_000n, stated: true }); expect(sameSet(T1.set, recordedProtectiveSet())).toBe(false) } finally { restore() }
  })
  it('a minimum is the table\'s only (A5): no set enters it', () => {
    const restore = useRecordedReferences({ CNH: noneRecorded('CNH') })
    try { expect(protectiveMinor('least-goal', 'CNH', 1)).toBe(800n); expect(protectiveMinor('least-goal', 'CNH')).toBe(810n) } finally { restore() }
  })
})

describe('the band test: at least one rounding step, and it catches a reference that drifts (A5, decision 9)', () => {
  const T = FBIL_RECORDED.observedAt + 86_400_000
  /** The recorded references with the US dollar's moved to `mid` rupees (every currency crossed through the dollar moves with it). */
  const withUsd = (mid: string): Map<Foreign, Rate> => {
    const refs = new Map(referenceRates(null, T))
    const usd = refs.get('USD')!
    refs.set('USD', makeRate({ base: usd.base, quote: usd.quote, kind: 'reference', mid: parseRatio(mid), source: 'a test\'s moved dollar', label: 'fixture', observedAt: usd.observedAt, validUntil: usd.validUntil }))
    for (const [c, r] of refs) {
      if (c === 'USD' || c === 'EUR' || c === 'GBP' || c === 'JPY') continue
      // a currency crossed through the dollar: its rupee figure scales with the dollar's
      refs.set(c, makeRate({ base: r.base, quote: r.quote, kind: 'reference', mid: mulRatio(r.mid, mulRatio(parseRatio(mid), ratio(10_000n, 933_558n))), source: 'a test\'s moved cross', label: r.label, observedAt: r.observedAt, validUntil: r.validUntil }))
    }
    return refs
  }
  it('at the recorded set nothing drifts, the USD 0.02 minimum (187% of INR 1) included', () => {
    expect(protectiveDrift(referenceRates(null, T), 1)).toEqual([])
  })
  it('a dollar at 120 rupees drifts the dollar\'s rows (and those crossed through it) outside the band; a 0.1% move does not', () => {
    const moved = protectiveDrift(withUsd('120'), 1)
    expect(moved.some((d) => d.currency === 'USD' && d.row === 'new-passkey-limit')).toBe(true)
    expect(moved.some((d) => d.currency === 'BHD')).toBe(true)
    expect(moved.every((d) => d.currency !== 'EUR' && d.currency !== 'GBP' && d.currency !== 'JPY' && d.currency !== 'INR')).toBe(true)
    for (const d of moved) expect(d.why === 'below' ? d.exact !== undefined : d.figure > d.rule + d.step || d.figure + d.step < d.rule, `${d.row} ${d.currency}`).toBe(true)
    expect(protectiveDrift(withUsd('93.4491'), 1)).toEqual([])
  })
  it('a drift is caught in either direction (a dollar at 70 rupees: the limits would now be too tight)', () => {
    const cheap = protectiveDrift(withUsd('70'), 1)
    expect(cheap.some((d) => d.currency === 'USD' && d.row === 'new-passkey-limit' && d.rule > d.figure)).toBe(true)
  })
  it('each drift names the row, the currency, the table\'s figure, the rule now and the step it is allowed', () => {
    const d = protectiveDrift(withUsd('120'), 1).find((x) => x.currency === 'USD' && x.row === 'new-passkey-limit')!
    expect(d).toMatchObject({ row: 'new-passkey-limit', currency: 'USD', figure: 10_000n, rule: 8_300n, step: 100n, why: 'band' })
  })
  it('ASYMMETRIC (the lead\'s decision): a minimum or a fee is flagged as soon as it falls BELOW its exact value; a limit keeps one step', () => {
    // the dollar at 85 rupees: the least goal of USD 1.10 is now worth less than 100 rupees (exactly 1.1765 dollars)
    const at85 = protectiveDrift(withUsd('85'), 1)
    expect(at85.find((x) => x.row === 'least-goal' && x.currency === 'USD')).toMatchObject({ figure: 110n, why: 'below', exact: '2000/17' }) // 117.65 cents, exactly
    // the dollar at 91.5: the fee of USD 0.54 is below 50 rupees' worth (0.5464), though within one step of the rule's 0.55
    const at91 = protectiveDrift(withUsd('91.5'), 1)
    expect(at91.find((x) => x.row === 'desk-fee' && x.currency === 'USD')).toMatchObject({ figure: 54n, rule: 55n, step: 1n, why: 'below', exact: '10000/183' }) // 54.64 cents, exactly
    // ... while the least goal is still worth more than 100 rupees there (1.0929), and a limit one step off its rule is tolerated
    expect(at91.some((x) => x.row === 'least-goal' && x.currency === 'USD')).toBe(false)
    expect(at91.some((x) => x.row === 'new-passkey-limit' && x.currency === 'USD')).toBe(false)
  })
})

describe('the on-chain caps (A5): each a row; a token carries the smaller of its row and today\'s carry from genesis', () => {
  it('every chain row, every token, equals the oracle; and never more than today\'s carry', () => {
    for (const id of CHAIN_ROWS) for (const c of PAPER_CURRENCIES) {
      const want = (oracleRow(id).figures as Record<string, { token: { carried: string; genesisRaw: string } }>)[c]!.token
      expect(chainCapRaw(id, c), `${id} ${c}`).toBe(BigInt(want.carried))
      expect(chainCapRaw(id, c) <= BigInt(want.genesisRaw), `${id} ${c}`).toBe(true)
    }
  })
  it('the rupee token carries the rupee figure (the default workspace keeps exactly what it had)', () => {
    for (const id of CHAIN_ROWS) expect(chainCapRaw(id, 'INR')).toBe(T1.rows[id].inr)
  })
  it('a dollar wallet\'s daily cap is 100.00 test dollars in base units (six decimals), not 119.04', () => expect(chainCapRaw('chain-daily-cap', 'USD')).toBe(100_000_000n))
})
