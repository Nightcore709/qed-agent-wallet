/**
 * History kept apart from the ledger (R15, lane SPENDING; schema v11 part (c)): the example history reconciles with the
 * opening position, shows each case the owner listed through the same classification as ledger entries, can never change a
 * balance, an available amount, a limit, an approval or a receipt, goes in one step, and is one workspace's alone.
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { openDb, SCHEMA_VERSION } from './core.ts'
import { toSchemaV10, V11_TABLES } from './schema-fixture.ts'
import { DEFAULT_OPENING, DEFAULT_PROFILE, getProfile, openHousehold, type OpeningBalances } from './household.ts'
import { liquidity } from './liquidity.ts'
import { available, balance, verifyLedger } from './ledger.ts'
import { recordedSpending } from './household.ts'
import { addHistoryRow, checkHistoryRow, exampleRows, generateExampleHistory, historyPostings, historyRows, isExampleFigures, reconcileHistory, removeHistory, type HistoryRow } from './spending-history.ts'
import { CHART_EXPENSE, readSpending, spendingForecast, spendingView } from './spending.ts'
import { makeKit } from './testkit.ts'
import { overview } from './valuation.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it migrates a v10 SQLite store file; openDb\'s migration steps run on a SQLite file only')

const IST = 19_800_000
const at = (s: string): number => Date.parse(`${s.replace(' ', 'T')}:00Z`) - IST
const OPENED = at('2026-11-28 09:00')
const open = () => { const k = makeKit({ start: OPENED }); const g = generateExampleHistory(k.db, k.userId, DEFAULT_OPENING, OPENED); return { k, g } }

describe('the example history', () => {
  it('reconciles with the opening position: bank, card, deposit and both loans close exactly on it, and never dip below zero', () => {
    const { g, k } = open()
    expect(g.stored).toBeGreaterThan(30)
    expect(g.reconciliation.ok).toBe(true)
    const rows = historyRows(k.db, k.userId)
    // an independent forward walk from the implied start, written out here
    let bank = g.reconciliation.starts.bank!, card = g.reconciliation.starts.card!
    let personal = g.reconciliation.starts['loan:personal']!, home = g.reconciliation.starts['loan:home']!
    for (const r of rows) {
      if (r.kind === 'income') bank += r.amount
      if (r.kind === 'payment' || r.kind === 'foreign-purchase' || r.kind === 'fee') bank -= r.amount
      if (r.kind === 'refund') bank += r.amount
      if (r.kind === 'card-purchase') card += r.amount
      if (r.kind === 'card-repayment') { card -= r.amount; bank -= r.amount }
      if (r.kind === 'own-transfer') bank += r.amount
      if (r.kind === 'loan-instalment') { bank -= r.amount; if (r.account === 'loan:personal') personal -= r.principal!; else home -= r.principal! }
      expect(bank >= 0n && card >= 0n && personal >= 0n && home >= 0n).toBe(true)
    }
    expect([bank, card, personal, home]).toEqual([BigInt(DEFAULT_OPENING.bank), BigInt(DEFAULT_OPENING.card), BigInt(DEFAULT_OPENING.personalLoan), BigInt(DEFAULT_OPENING.homeLoan)])
    // purchases less repayments on the card, and instalments at the profile's figures
    const p = rows.filter((r) => r.kind === 'card-purchase').reduce((s, r) => s + r.amount, 0n) - rows.filter((r) => r.kind === 'card-repayment').reduce((s, r) => s + r.amount, 0n)
    expect(BigInt(DEFAULT_OPENING.card) - g.reconciliation.starts.card!).toBe(p)
    const emis = rows.filter((r) => r.kind === 'loan-instalment')
    expect(emis.every((r) => r.amount === BigInt(r.account === 'loan:personal' ? DEFAULT_PROFILE.personalLoanEmi : DEFAULT_PROFILE.homeLoanEmi) && r.principal! + r.interest! === r.amount)).toBe(true)
  })

  it('has every case the owner listed, and the comparison handles each through the same rules as the ledger', () => {
    const { k } = open()
    const rows = historyRows(k.db, k.userId)
    for (const kind of ['card-purchase', 'card-repayment', 'refund', 'own-transfer', 'loan-instalment', 'fee', 'foreign-purchase']) expect(rows.some((r) => r.kind === kind), kind).toBe(true)
    expect(rows.every((r) => r.source === 'example')).toBe(true)
    const v = spendingView(k.db, k.userId, OPENED)
    expect(v.earlier).not.toBeNull() // two bars on the day the household opens
    const all = [...v.lines.current, ...v.lines.earlier]
    expect(all.every((l) => l.source === 'example')).toBe(true)
    const kinds = new Set(all.map((l) => l.kind))
    expect(kinds.has('card-repayment') || kinds.has('own-transfer') || kinds.has('income')).toBe(false) // not spending
    expect(kinds.has('card-purchase') && kinds.has('refund') && kinds.has('fee') && kinds.has('loan-instalment') && kinds.has('foreign-purchase')).toBe(true)
    expect(all.filter((l) => l.kind === 'loan-instalment').every((l) => l.category === 'Interest paid')).toBe(true) // the interest part only
    const fx = all.find((l) => l.kind === 'foreign-purchase')!
    expect(fx.original).toMatchObject({ currency: 'USD', minor: '4000' })
    expect(fx.original!.rate).toMatch(/^\d+(\.\d+)?$/)
    expect(fx.original!.rateDate).toMatch(/^2\d{3}-\d\d-\d\d$/)
    expect(all.filter((l) => l.refund).length).toBeGreaterThan(0)
    expect(v.coverage.line).toMatch(/example history \(practice figures, not real transactions\) from 1 September 2026 to 25 November 2026/)
    expect(v.text).toMatch(/example history/)
    // R15-FA-11: where the example history is described, its interest convention, in one sentence; the short line below is unchanged
    expect(v.coverage.line).toContain('The example history works its loan interest on the balance after each instalment, a little less than the paper bank charges (about ₹115 a month for the example figures).')
    expect(v.coverage.short).toBe("Counts QED payments and paper-bank entries from 28 Nov; example (practice) history 1 Sep–25 Nov.")
    expect(v.coverage.line).toMatch(/since 28 November 2026/)
    const sum = (xs: { amount: string }[]) => xs.reduce((s, l) => s + BigInt(l.amount), 0n)
    expect(sum(v.lines.current)).toBe(BigInt(v.current.amount!))
    expect(sum(v.lines.earlier)).toBe(BigInt(v.earlier!.amount!))
    // two full months: the forecast uses commitments alone and says so
    expect(spendingForecast(k.db, k.userId, OPENED).basis).toBe('commitments-only')
  })

  it('classification is the ledger\'s: the history\'s postings of each kind balance, and land on the same accounts', () => {
    const { k } = open()
    for (const r of historyRows(k.db, k.userId)) expect(historyPostings(r).postings.reduce((s, p) => s + p.amount, 0n), r.kind).toBe(0n)
    // the chart used for history names equals the household's own
    const named = Object.fromEntries(k.db.all<{ code: string; name: string }>(`SELECT code, name FROM accounts WHERE user_id = ? AND kind = 'expense'`, k.userId).map((a) => [a.code, a.name]))
    expect(named).toEqual(CHART_EXPENSE)
  })

  it('a history row can never alter a balance, an available amount, a limit, the planner, an approval, a receipt or what certificates are compared with', () => {
    const k = makeKit({ start: OPENED })
    const snap = () => ({
      balances: k.db.all('SELECT a.code, b.amount_text FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? ORDER BY a.code', k.userId),
      avail: ['bank', 'card', 'fd', 'loan:personal', 'loan:home', 'exp:spend'].map((c) => [balance(k.db, k.userId, c), available(k.db, k.userId, c)]),
      counts: ['entries', 'postings', 'holds', 'receipts', 'approvals', 'actions', 'audit', 'notices'].map((t) => k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)!.n),
      liquidity: JSON.stringify(liquidity(k.db, k.userId, OPENED)),
      overview: JSON.stringify(overview(k.db, k.market, k.userId, OPENED)),
      profile: JSON.stringify(getProfile(k.db, k.userId)),
      recorded: recordedSpending(k.db, k.userId, OPENED),
      broken: verifyLedger(k.db, k.userId),
    })
    const before = snap()
    const g = generateExampleHistory(k.db, k.userId, DEFAULT_OPENING, OPENED)
    expect(g.stored).toBeGreaterThan(0)
    expect(snap()).toEqual(before)
    expect(before.recorded).toBe(0)
    expect(before.broken).toEqual([])
  })

  it('removing it in one step returns the block to the insufficient-history state, touching nothing else', () => {
    const { k } = open()
    expect(spendingView(k.db, k.userId, OPENED).earlier).not.toBeNull()
    expect(removeHistory(k.db, k.userId, 'example')).toBeGreaterThan(30)
    const v = spendingView(k.db, k.userId, OPENED)
    expect(v.earlier).toBeNull()
    expect(v.missing).toMatch(/not on record/)
    expect(v.coverage.history).toEqual([])
    expect(v.coverage.line).not.toMatch(/example/)
    expect(historyRows(k.db, k.userId)).toEqual([])
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })

  it('is one workspace\'s alone: another workspace reads none of it, and removing one\'s leaves the other\'s', () => {
    const { k } = open()
    k.db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES ('ws_other', 'other', 'O', 'x', ?, 'business')`, OPENED)
    openHousehold(k.db, 'ws_other', DEFAULT_OPENING, {}, OPENED)
    expect(historyRows(k.db, 'ws_other')).toEqual([])
    expect(spendingView(k.db, 'ws_other', OPENED).earlier).toBeNull()
    expect(readSpending(k.db, 'ws_other').total).toBe(0n)
    generateExampleHistory(k.db, 'ws_other', DEFAULT_OPENING, OPENED)
    const mine = historyRows(k.db, k.userId).length
    removeHistory(k.db, 'ws_other', 'example')
    expect(historyRows(k.db, k.userId)).toHaveLength(mine)
    expect(readSpending(k.db, k.userId).lines.length).toBeGreaterThan(0)
  })

  it('is made for the example figures only; a household opened with its own gets none', () => {
    const k = makeKit({ start: OPENED, opening: { ...DEFAULT_OPENING, bank: 12_345_600 } })
    expect(() => generateExampleHistory(k.db, k.userId, { ...DEFAULT_OPENING, bank: 12_345_600 }, OPENED)).toThrow(/example figures only/)
    expect(historyRows(k.db, k.userId)).toEqual([])
    expect(isExampleFigures(DEFAULT_OPENING, {}, 'INR')).toBe(true)
    expect(isExampleFigures(DEFAULT_OPENING, { income: 1 }, 'INR')).toBe(false)
    expect(isExampleFigures({ ...DEFAULT_OPENING, fd: 1 }, {}, 'INR')).toBe(false)
  })

  it('refuses the rupee example for a household opened in another currency', () => {
    const k = makeKit({ start: OPENED, user: false })
    k.db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_g', 'g', 'G', 'x', ?)`, OPENED)
    openHousehold(k.db, 'usr_g', DEFAULT_OPENING, { homeCurrency: 'USD' }, OPENED)
    expect(() => generateExampleHistory(k.db, 'usr_g', DEFAULT_OPENING, OPENED)).toThrow(/example figures only/) // rupee figures are not the dollar example's
  })
})

describe('what a history row must be', () => {
  const base: Omit<HistoryRow, 'id'> = { userId: 'u', at: 1, kind: 'payment', amount: 100n, currency: 'INR', label: 'x', payee: null, account: 'bank', toAccount: null, principal: null, interest: null, originalCurrency: null, original: null, rate: null, rateDate: null, source: 'import', reference: 'r1' }
  it('refuses rows that are not whole, so an import is held to the same rules', () => {
    expect(() => checkHistoryRow(base)).not.toThrow()
    expect(() => checkHistoryRow({ ...base, amount: 0n })).toThrow(/positive/)
    expect(() => checkHistoryRow({ ...base, kind: 'own-transfer' })).toThrow(/both/)
    expect(() => checkHistoryRow({ ...base, kind: 'loan-instalment', account: 'loan:home', principal: 60n, interest: null })).toThrow(/together/)
    expect(() => checkHistoryRow({ ...base, kind: 'loan-instalment', account: 'loan:home', principal: 60n, interest: 50n })).toThrow(/add up/)
    expect(() => checkHistoryRow({ ...base, kind: 'foreign-purchase' })).toThrow(/original currency/)
    expect(() => checkHistoryRow({ ...base, account: 'exp:spend' })).toThrow(/accounts/)
  })
  it('an instalment without its parts is listed apart and never counted; with them only the interest counts; a stored row is idempotent', () => {
    const k = makeKit({ start: OPENED })
    const when = at('2026-11-10 09:00')
    expect(addHistoryRow(k.db, { ...base, userId: k.userId, at: when, kind: 'loan-instalment', account: 'loan:home', amount: 200_000n, label: 'Home loan, unsplit', reference: 'a' }, OPENED)).toBe(true)
    expect(addHistoryRow(k.db, { ...base, userId: k.userId, at: when, kind: 'loan-instalment', account: 'loan:home', amount: 200_000n, label: 'Home loan, unsplit', reference: 'a' }, OPENED)).toBe(false)
    addHistoryRow(k.db, { ...base, userId: k.userId, at: when + 1000, kind: 'loan-instalment', account: 'loan:home', amount: 200_000n, principal: 150_000n, interest: 50_000n, label: 'Home loan, split', reference: 'b' }, OPENED)
    const b = readSpending(k.db, k.userId)
    expect(b.total).toBe(50_000n)
    expect(b.side).toHaveLength(1)
    expect(b.side[0]).toMatchObject({ amount: 200_000n, source: 'import' })
    expect(spendingView(k.db, k.userId, OPENED).notCounted).toBe(1)
  })
  it('a row in another currency than home is not counted and is listed apart', () => {
    const k = makeKit({ start: OPENED })
    addHistoryRow(k.db, { ...base, userId: k.userId, at: at('2026-11-10 09:00'), currency: 'USD', amount: 500n, reference: 'usd' }, OPENED)
    expect(readSpending(k.db, k.userId).total).toBe(0n)
    expect(readSpending(k.db, k.userId).side[0]!.why).toMatch(/no INR value on record/)
  })
})

describe('property: any generated history either reconciles with the opening position or is not stored', () => {
  it('holds', () => {
    const fig = fc.integer({ min: 0, max: 400_000_000 })
    fc.assert(fc.property(fig, fig, fig, fc.integer({ min: 0, max: 5_000_000 }), fc.integer({ min: 0, max: 8_000_000 }), fc.integer({ min: 1_000_000, max: 30_000_000 }), fc.integer({ min: 1_000_000, max: 20_000_000 }), fc.integer({ min: 1, max: 28 }), (bank, card, loan, emiA, emiB, income, spending, day) => {
      const opening: OpeningBalances = { bank, fd: 0, card, personalLoan: loan, homeLoan: loan }
      const profile = { ...DEFAULT_PROFILE, income, spending, personalLoanEmi: emiA, homeLoanEmi: emiB, incomeDay: day, emiDay: day }
      const k = makeKit({ start: OPENED })
      const rows = exampleRows(k.db, k.userId, opening, profile, OPENED + day * 86_400_000)
      const rec = reconcileHistory(rows.map((r) => ({ ...r, id: '' })), opening)
      if (rec.ok) {
        // closes exactly: the implied start plus every posting's natural effect is the opening position
        expect(rec.starts.bank! + rows.reduce((s, r) => s + historyPostings({ ...r, id: '' }).postings.filter((p) => p.code === 'bank').reduce((a, p) => a + p.amount, 0n), 0n)).toBe(BigInt(bank))
        expect(Object.values(rec.lows).every((v) => v >= 0n)).toBe(true)
      } else expect(rec.reasons.length).toBeGreaterThan(0)
      // every instalment is the profile's figure, split into parts that add up
      for (const r of rows.filter((x) => x.kind === 'loan-instalment')) expect(r.principal! + r.interest!).toBe(r.amount)
    }), { numRuns: 60 })
  })
})

describe('schema v11 (c): the table', () => {
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('a v10 database has none of it; migrating adds it empty and changes nothing else', () => {
    expect(SCHEMA_VERSION).toBe('11')
    const dir = mkdtempSync(join(tmpdir(), 'qed-v11-'))
    const path = join(dir, 'qed.db')
    const db = openDb(path)
    db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('u1', 'u', 'U', 'x', 1)`)
    db.close()
    toSchemaV10(path)
    const raw = new DatabaseSync(path, { readOnly: true })
    const names = (raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((r) => r.name)
    for (const t of V11_TABLES) expect(names).not.toContain(t)
    expect((raw.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get() as { value: string }).value).toBe('10')
    raw.close()
    const migrated = openDb(path)
    try {
      expect(migrated.get(`SELECT value FROM meta WHERE key = 'schema_version'`)).toEqual({ value: '11' })
      for (const t of V11_TABLES) expect(migrated.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)).toEqual({ n: 0 })
      expect(migrated.get<{ n: number }>('SELECT COUNT(*) n FROM users')).toEqual({ n: 1 })
    } finally { migrated.close() }
  }) })
})
