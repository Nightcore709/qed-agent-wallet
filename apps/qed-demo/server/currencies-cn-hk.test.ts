/**
 * CNY, CNH and HKD through the paper bank (R15, CURRENCY lane; the owner's 28 Nov directive, sections 4 and 7).
 *
 * CNY and HKD are ISO 4217 currencies; CNH is the market convention for renminbi deliverable offshore and is its own money.
 * Their reference rates are NOT recorded yet (a research lane is reading the official sources), so every conversion into or
 * out of them is refused with a plain reason: that "unavailable FX" state is tested here first-class. Where a test needs a
 * rate it supplies a labelled fixture through useRecordedReferences, and says so: the figures below are test inputs, never
 * recorded rates. Source, quote, settlement and reporting currencies are each checked, with JPY as the "¥" control.
 */
import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { confirmApproval, getApproval, signApproval } from './approvals.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { actor, addMember, createBusiness, overLimitText, setPolicy, type Role } from './workspaces.ts'
import { abroadTick, addAbroadPayee, payAbroad, paymentView, prepareAbroad, reconcileAbroad, ROUTES, routeFor } from './abroad.ts'
import { AppError, openDb } from './core.ts'
import { addFxGoal, fxGoalsView } from './fx-goals.ts'
import { balancesByCurrency, convertApproved, directionText, fills, lrsStatus, moneyView, noRateReason, prepareConversion, priceConversion, pricedTotal, noneRecorded, referenceRates, shippedReferences, HKMA_USD, useRecordedReferences, type RecordedReference } from './fx.ts'
import { countedValue, foreignHeldWorst } from './foreign-worst.ts'
import { homeBasis, homeOffered, homeRefusal, withHome } from './home-currency.ts'
import { balance, verifyLedger } from './ledger.ts'
import { previewAction } from './owner.ts'
import { seedRegistry } from './registry.ts'
import { exportPerson } from './records.ts'
import { passbook } from './views.ts'
import { makeKit } from './testkit.ts'
import { addMoney, codeOf, currencyInstrument, currencyOfInstrumentId, instrumentIdOf, marketAccessRefusal, minorUnit, money, moneyText, PAPER_CURRENCIES, resolveWrittenCurrency, type Currency } from '../shared/currency.ts'
import { homeMoney, homeMoneyCompact, homeMoneyExact, homeMoneyMinor } from '../shared/home-money.ts'
import { toSchemaV10 } from './schema-fixture.ts'
import { iso4217Entries, MoneyError, parseInstrumentId, ratio, standardRegistry } from '../shared/instrument.ts'
import { entryFormat, entryText, parseEntry, readEntry } from '../src/lib/money-entry.ts'
import { approveWithPasskey, passkeySignature } from './test-passkey.ts'
import { ON_PG_ENGINE, sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it copies the store with SQLite\'s VACUUM INTO and migrates the copy; openDb\'s migration steps run on a SQLite file only')

const NEW = ['CNY', 'CNH', 'HKD'] as const
type New = (typeof NEW)[number]
/** 20 Nov 2026, 10:30 IST: after the recorded rupee references (18 Nov). */
const T1 = Date.parse('2026-11-20T05:00:00Z')
const kit = () => makeKit({ start: T1 })

/** TEST FIXTURES, not recorded rates: three different figures so that a mix-up between currencies shows. */
const FIXTURE: Record<New, string> = { CNY: '12.5000', CNH: '12.6000', HKD: '11.9000' }
const fixture = (c: New): RecordedReference => ({ state: 'recorded', mid: FIXTURE[c], observedAt: '2026-11-19T07:30:00Z', label: 'historical', source: `a test fixture for ${c}: not a recorded rate`, provenance: { document: 'server/currencies-cn-hk.test.ts', read: 'read in the test' } })
let restore: (() => void) | null = null
const withFixtureRates = (which: readonly New[] = NEW): void => { restore = useRecordedReferences(Object.fromEntries(which.map((c) => [c, fixture(c)]))) }
afterEach(() => { restore?.(); restore = null })

/** The state in which a currency has no rate at all: nothing ships in it, so a test puts a currency there (and afterEach puts it back). */
const noRate = (which: readonly New[] = NEW): void => { restore = useRecordedReferences(Object.fromEntries(which.map((c) => [c, noneRecorded(c)]))) }
const approve = (k: ReturnType<typeof kit>, q: { approvalId: string; docHash: string }): void => { approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()) }
const code = (fn: () => unknown): string | undefined => { try { fn() } catch (e) { return e instanceof AppError ? e.code : e instanceof MoneyError ? e.code : 'other' } return undefined }
const message = (fn: () => unknown): string => { try { fn() } catch (e) { return (e as Error).message } return '' }

// ---------------------------------------------------------------------------------------------------- identity and precision

describe('identity: CNY and HKD are ISO 4217; CNH is its own money', () => {
  it('reads the minor unit of CNY and HKD from List One, and gives CNH CNY\'s by reference, stated as such', () => {
    const list = new Map(iso4217Entries().map((e) => [e.code, e]))
    expect(list.get('CNY')).toMatchObject({ numeric: '156', minorUnit: 2 })
    expect(list.get('HKD')).toMatchObject({ numeric: '344', minorUnit: 2 })
    expect(list.has('CNH')).toBe(false)
    expect(NEW.map((c) => minorUnit(c))).toEqual([2, 2, 2])
    const cnh = currencyInstrument('CNH')
    expect(cnh).toMatchObject({ id: 'convention:CNH', code: 'CNH', exponent: 2, numeric: '', name: 'Chinese renminbi, offshore (CNH)' })
    expect(cnh.id).not.toMatch(/iso4217/)
    expect(cnh.source).toMatch(/not ISO 4217/i)
    expect(cnh.source).toMatch(/CNY/)
    expect(currencyInstrument('CNY').id).toBe('iso4217:CNY')
    expect(currencyInstrument('HKD').id).toBe('iso4217:HKD')
    expect(parseInstrumentId('convention:CNH')).toMatchObject({ kind: 'fiat', code: 'CNH', convention: true })
    expect(() => parseInstrumentId('convention:XYZ')).toThrow(/not a currency convention/)
    expect(standardRegistry().instrument('convention:CNH').exponent).toBe(2)
  })

  it('never adds a CNY balance to a CNH one, and never reads one as the other', () => {
    expect(() => addMoney(money('CNY', 100n), money('CNH', 100n))).toThrow(/cannot be combined without a conversion/)
    expect(() => addMoney(money('CNH', 100n), money('HKD', 100n))).toThrow(MoneyError)
    expect(money('CNY', 5n).instrument).not.toBe(money('CNH', 5n).instrument)
    expect(codeOf(money('CNH', 1n))).toBe('CNH')
    expect(currencyOfInstrumentId('convention:CNH')).toBe('CNH')
    expect(currencyOfInstrumentId('iso4217:CNH')).toBeNull() // CNH is not an ISO code: that id names nothing
    expect(currencyOfInstrumentId('convention:CNY')).toBeNull()
    expect(instrumentIdOf('CNH')).toBe('convention:CNH')
  })

  it('writes every currency with its code and never the yen or yuan sign, at its own places', () => {
    expect(moneyText(money('CNY', 123456n))).toBe('CNY 1,234.56')
    expect(moneyText(money('CNH', 123456n))).toBe('CNH 1,234.56')
    expect(moneyText(money('HKD', 123456n))).toBe('HKD 1,234.56')
    expect(moneyText(money('JPY', 123456n))).toBe('JPY 123,456') // R17 G-FX (W-10): grouped in thousands, as the yen's readers group it
    expect(homeMoney(123_456, 'CNH', { paise: true })).toBe('CNH 1,234.56')
    expect(homeMoneyMinor(123_456n, 'HKD')).toBe('HKD 1,234.56')
    expect(homeMoneyExact(123_400n, 'CNY')).toBe('CNY 1,234')
    expect(homeMoneyExact(123_456n, 'CNY')).toBe('CNY 1,234.56')
    expect(homeMoneyCompact(4_800_000, 'CNH')).toBe('CNH 48k')
    expect(moneyText(money('CNY', -5n))).toBe('−CNY 0.05')
    for (const c of ['CNY', 'CNH', 'HKD', 'JPY'] as const) { for (const text of [moneyText(money(c, 123456n)), homeMoney(1_234_560, c), homeMoneyCompact(1_234_560, c)]) expect(text).not.toMatch(/[¥￥元$]/) }
  })

  it('has one name each, with the code once', () => {
    expect(NEW.map((c) => currencyInstrument(c).name)).toEqual(['Chinese renminbi, onshore (CNY)', 'Chinese renminbi, offshore (CNH)', 'Hong Kong dollar'])
  })
})

// ---------------------------------------------------------------------------------------------------- what a typed sign means

describe('a typed sign or word: one currency, or ambiguous with its candidates, never a guess', () => {
  const ALL = ['INR', 'USD', 'JPY', 'CNY', 'CNH', 'HKD']
  const rows: [string, string[] | undefined, { status: string; currency?: string; candidates?: string[] }][] = [
    ['¥', ALL, { status: 'ambiguous', candidates: ['JPY', 'CNY', 'CNH'] }],
    ['￥', ALL, { status: 'ambiguous', candidates: ['JPY', 'CNY', 'CNH'] }],
    ['¥', undefined, { status: 'ambiguous', candidates: ['JPY', 'CNY', 'CNH'] }],
    ['¥', ['JPY'], { status: 'one', currency: 'JPY' }],
    ['¥', ['CNY', 'JPY'], { status: 'ambiguous', candidates: ['JPY', 'CNY'] }],
    ['¥', ['CNH'], { status: 'one', currency: 'CNH' }],
    ['¥', ['USD'], { status: 'ambiguous', candidates: ['JPY', 'CNY', 'CNH'] }],
    ['RMB', ALL, { status: 'ambiguous', candidates: ['CNY', 'CNH'] }],
    ['rmb', ['CNY'], { status: 'one', currency: 'CNY' }],
    ['元', ['CNH', 'CNY'], { status: 'ambiguous', candidates: ['CNY', 'CNH'] }],
    ['yuan', ['HKD'], { status: 'ambiguous', candidates: ['CNY', 'CNH'] }],
    ['renminbi', ['CNH'], { status: 'one', currency: 'CNH' }],
    ['CN¥', ALL, { status: 'one', currency: 'CNY' }],
    ['JP¥', ALL, { status: 'one', currency: 'JPY' }],
    ['円', ALL, { status: 'one', currency: 'JPY' }],
    ['yen', ALL, { status: 'one', currency: 'JPY' }],
    ['CNH', ALL, { status: 'one', currency: 'CNH' }],
    ['$', ALL, { status: 'ambiguous', candidates: ['USD', 'HKD'] }],
    ['$', ['USD'], { status: 'one', currency: 'USD' }],
    ['$', ['HKD', 'EUR'], { status: 'one', currency: 'HKD' }],
    ['$', undefined, { status: 'ambiguous', candidates: ['USD', 'HKD', 'SGD'] }],
    ['HK$', undefined, { status: 'one', currency: 'HKD' }],
    ['US$', ['HKD'], { status: 'one', currency: 'USD' }],
    ['₹', undefined, { status: 'one', currency: 'INR' }],
    ['£', undefined, { status: 'one', currency: 'GBP' }],
    ['¤', ALL, { status: 'unknown' }],
  ]
  it.each(rows)('%s with held %j', (written, held, want) => {
    const r = resolveWrittenCurrency(written, { held })
    expect(r.status).toBe(want.status)
    if (r.status === 'one') expect(r.currency).toBe(want.currency)
    if (r.status === 'ambiguous') { expect([...r.candidates]).toEqual(want.candidates); expect(r.question).toMatch(/Which currency do you mean\?$/) }
  })
  it('counts the home currency as one the household uses', () => {
    expect(resolveWrittenCurrency('¥', { held: ['USD'], home: 'CNY' })).toMatchObject({ status: 'one', currency: 'CNY' })
  })

  it('a money field names its currency: a sign that can mean it is taken as it, one that cannot is refused, and nothing is converted', () => {
    // the lead's correction of 28 Nov: the first version refused "$20" in a US-dollar field and "¥500" in a yen field as ambiguous
    expect(parseEntry('¥500', 'JPY')).toBe(500)
    expect(parseEntry('￥500', 'JPY')).toBe(500)
    expect(parseEntry('¥500', 'CNY')).toBe(50_000)
    expect(parseEntry('¥500.25', 'CNH')).toBe(50_025)
    expect(parseEntry('RMB 500', 'CNH')).toBe(50_000)
    expect(parseEntry('元500', 'CNY')).toBe(50_000)
    expect(parseEntry('$500', 'HKD')).toBe(50_000)
    expect(parseEntry('$500', 'USD')).toBe(50_000)
    // a sign that cannot mean the field's currency
    expect(readEntry('¥500', 'USD')).toMatchObject({ ok: false, reason: 'other-currency' })
    expect(readEntry('¥500', 'HKD')).toMatchObject({ ok: false, reason: 'other-currency' })
    expect(readEntry('$500', 'CNY')).toMatchObject({ ok: false, reason: 'other-currency' })
    expect(readEntry('RMB 500', 'JPY')).toMatchObject({ ok: false, reason: 'other-currency' })
    expect(readEntry('HK$500', 'USD')).toMatchObject({ ok: false, reason: 'other-currency' })
    expect(readEntry('Fr 500', 'USD')).toMatchObject({ ok: false, reason: 'not-an-amount' })
    // the yen has no decimal places whichever sign is typed
    expect(readEntry('¥500.5', 'JPY')).toMatchObject({ ok: false, reason: 'too-many-decimals' })
    expect(parseEntry('HK$500', 'HKD')).toBe(50_000)
    expect(parseEntry('CNY 500.25', 'CNY')).toBe(50_025)
    expect(parseEntry('cnh 1,234.5', 'CNH')).toBe(123_450)
    expect(parseEntry('CN¥500', 'CNY')).toBe(50_000)
    expect(parseEntry('JP¥500', 'JPY')).toBe(500)
    expect(parseEntry('CNY 500', 'CNH')).toBeNull() // another currency's code is refused, never converted
    expect(parseEntry('CNH 500', 'CNY')).toBeNull()
    expect(readEntry('CNH 500', 'CNY')).toMatchObject({ ok: false, reason: 'other-currency' })
    expect(parseEntry('12.345', 'CNY')).toBeNull()
    expect(entryFormat('CNH')).toMatchObject({ currency: 'CNH', sign: 'CNH', places: 2, unit: 100 })
  })

  it('the desk\'s amount fields read a typed sign the same way (server side)', () => {
    withFixtureRates()
    const k = kit()
    // a sign that can mean the field's currency is that currency: the same amount as its code gives
    expect(prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'CNY', amount: '¥500', fixed: 'buy' }).quote.buy.minor).toBe('50000')
    expect(prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'CNH', amount: '￥500', fixed: 'buy' }).quote.buy.minor).toBe('50000')
    expect(prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'HKD', amount: '$20', fixed: 'buy' }).quote.buy.minor).toBe('2000')
    expect(prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'CNY', amount: '¥500', fixed: 'buy' }).quote.buy.instrument).toBe('iso4217:CNY')
    expect(prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'CNH', amount: '¥500', fixed: 'buy' }).quote.buy.instrument).toBe('convention:CNH')
    // one that cannot is refused with the field's currency named; nothing is converted or guessed
    expect(code(() => prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'HKD', amount: '¥500', fixed: 'buy' }))).toBe('invalid')
    expect(message(() => prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'HKD', amount: '¥500', fixed: 'buy' }))).toMatch(/"¥" cannot mean HKD, and this field takes HKD/)
    expect(message(() => prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'CNY', amount: '$20', fixed: 'buy' }))).toMatch(/"\$" cannot mean CNY, and this field takes CNY/)
    expect(message(() => prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'HKD', amount: 'CNY 20', fixed: 'buy' }))).toMatch(/amount of CNY, and this field takes HKD/)
    expect(prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'HKD', amount: 'HK$20', fixed: 'buy' }).quote.buy.minor).toBe('2000')
  })
})

// ---------------------------------------------------------------------------------------------------- unavailable FX is a first-class state

describe('no reference rate recorded: every conversion into or out of CNY, CNH and HKD is refused with a plain reason', () => {
  beforeEach(() => noRate()) // no currency ships in this state; each test puts the three there, and afterEach restores what ships
  it('the explicit "none recorded" state offers no rate for any of the three, however it is reached', () => {
    const refs = referenceRates(kit().market, T1)
    for (const c of NEW) expect(refs.has(c), c).toBe(false) // never invented, never derived from CNY, CNH, USD or the rest
    for (const c of NEW) expect(noRateReason(c)).toMatch(new RegExp(`No reference rate for ${c} has been recorded`))
    expect(noRateReason('USD')).toBeNull()
    expect(noRateReason('JPY')).toBeNull()
  })

  it('refuses rupees into each, and each back into rupees, with the reason and without moving anything', () => {
    const k = kit()
    const inr = balance(k.db, k.userId, 'bank')
    for (const c of NEW) {
      for (const req of [{ sell: 'INR', buy: c, amount: '100.00', fixed: 'buy' }, { sell: c, buy: 'INR', amount: '100.00', fixed: 'sell' }]) {
        const e = (() => { try { prepareConversion(k.ctx, k.userId, req) } catch (x) { return x as AppError } return null })()
        expect(e?.code, `${req.sell}>${req.buy}`).toBe('no_reference') // the missing rate is said first, before the balance is looked at
        expect(e?.message).toMatch(new RegExp(`no quote in ${c}`)); expect(e?.message).toMatch(/does not make one up, derive it from another currency's, or route a conversion through a third currency/); expect(e?.message).toMatch(/balance itself is held and shown as it is/)
      }
    }
    expect(balance(k.db, k.userId, 'bank')).toBe(inr)
    expect(k.db.all('SELECT * FROM fx_fills')).toEqual([])
    expect(k.db.all('SELECT * FROM approvals')).toEqual([])
  })

  it('refuses selling a held CNY balance back to rupees for want of a rate, even though the balance is real', () => {
    const k = kit()
    withFixtureRates(['CNY'])
    const buy = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'CNY', amount: '300.00', fixed: 'buy' })
    approve(k, buy); convertApproved(k.ctx, k.userId, buy.approvalId)
    restore?.(); noRate(['CNY']) // the fixture is withdrawn and the rate is removed: the held balance stays, its rate is gone
    expect(balance(k.db, k.userId, 'bank:CNY')).toBe(30_000n)
    expect(code(() => prepareConversion(k.ctx, k.userId, { sell: 'CNY', buy: 'INR', amount: '100.00', fixed: 'sell' }))).toBe('no_reference')
    expect(balance(k.db, k.userId, 'bank:CNY')).toBe(30_000n)
  })

  it('never crosses a third currency: CNY to CNH, HKD to CNY and USD to HKD are refused even with every rate supplied', () => {
    withFixtureRates()
    const k = kit()
    for (const [sell, buy] of [['CNY', 'CNH'], ['CNH', 'CNY'], ['HKD', 'CNY'], ['USD', 'HKD'], ['CNY', 'JPY']]) {
      expect(code(() => prepareConversion(k.ctx, k.userId, { sell, buy, amount: '1.00', fixed: 'sell' })), `${sell}>${buy}`).toBe('pair_not_offered')
    }
    expect(message(() => prepareConversion(k.ctx, k.userId, { sell: 'CNY', buy: 'CNH', amount: '1.00', fixed: 'sell' }))).toMatch(/never routes through a third currency/)
    expect(code(() => prepareConversion(k.ctx, k.userId, { sell: 'CNY', buy: 'CNY', amount: '1.00', fixed: 'sell' }))).toBe('invalid')
  })

  it('lists them in the money view as "none recorded" with the reason, not left out and not given a rate', () => {
    const k = kit()
    const v = moneyView(k.ctx, k.userId) as { references: { currency: string; state: string; mid: string | null; why: string | null; direction: string }[]; currencies: { code: string; name: string; rateUnavailable: string | null; rateUnavailableShort: string | null; precisionSource: string }[] }
    for (const c of NEW) {
      expect(v.references.find((r) => r.currency === c)).toMatchObject({ state: 'none-recorded', mid: null, direction: `1 ${c} = ? INR` })
      expect(v.currencies.find((x) => x.code === c)!.rateUnavailable).toMatch(/No reference rate/)
      expect(v.currencies.find((x) => x.code === c)!.rateUnavailableShort).toBe(`No reference rate recorded for ${c}: held and shown as it is, not converted or counted in a total.`)
    }
    expect(v.references.find((r) => r.currency === 'USD')).toMatchObject({ state: 'recorded', direction: '1 USD = 93.3558 INR' })
    expect(v.currencies.find((x) => x.code === 'CNH')).toMatchObject({ name: 'Chinese renminbi, offshore', precisionSource: expect.stringMatching(/not an ISO 4217 code/) })
    expect(v.currencies.find((x) => x.code === 'CNY')!.precisionSource).toBe('ISO 4217')
  })

  it('a held balance with no rate is shown at its own value and is left out of the rupee total, with the reason, never added blind', () => {
    const k = kit()
    withFixtureRates(['CNH'])
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'CNH', amount: '50.00', fixed: 'buy' })
    approve(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
    restore?.(); noRate(['CNH'])
    const total = pricedTotal(balancesByCurrency(k.db, k.userId), referenceRates(k.market, T1), T1)
    expect(total.total).toBeNull()
    expect(total.why).toMatch(/no reference rate recorded for CNH/)
    expect(total.lines.find((l) => l.currency === 'CNH')).toMatchObject({ balanceText: 'CNH 50.00', valueText: null })
    // and it counts for nothing in the worst case, saying why
    const worst = foreignHeldWorst(k.db, k.market, k.userId, T1)
    expect(worst.lines).toEqual([expect.objectContaining({ currency: 'CNH', counted: '0', why: 'no reference rate for CNH' })])
    expect(worst.total).toBe(0n)
  })

  it('a home currency needs a rate, so with none removed none of the three is offered, with the reason; JPY and BHD stay refused for their places', () => {
    expect(homeOffered()).toEqual(['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'])
    for (const c of NEW) { expect(homeRefusal(c)).toMatch(/cannot be a home currency yet: No reference rate/); expect(code(() => homeBasis(c))).toBe('no_rate') }
    expect(homeRefusal('JPY')).toMatch(/not one hundredth/)
    restore?.(); noRate(['CNY', 'CNH'])
    expect(homeOffered()).toContain('HKD')
    expect(homeOffered()).not.toContain('CNY')
    expect(homeRefusal('HKD')).toBeNull()
  })

  it('a goal in each is set, counted from the balance, and says in words why it gives no figure in rupees', () => {
    const k = kit()
    for (const c of NEW) addFxGoal(k.db, k.userId, { name: `Trip ${c}`, currency: c, target: '5000.00', by: '2027-03-01' }, T1)
    const v = fxGoalsView(k.ctx, k.userId).goals
    for (const c of NEW) {
      const g = v.find((x) => x.currency === c)!
      expect(g).toMatchObject({ targetText: `${c} 5,000.00`, heldText: `${c} 0.00`, leftInRupees: null, perMonthInRupees: null })
      expect(g.rupeesUnavailable).toMatch(/No reference rate/)
      expect(String(g.words)).toMatch(/No estimate in rupees is given for this goal/)
    }
    expect(code(() => addFxGoal(k.db, k.userId, { name: 'Again', currency: 'CNH', target: '1.00', by: '2027-03-01' }, T1))).toBe('exists')
    expect(code(() => addFxGoal(k.db, k.userId, { name: 'Bad places', currency: 'CNY', target: '1.234', by: '2027-03-01' }, T1))).toBe('invalid')
  })
})

// ---------------------------------------------------------------------------------------------------- the walk with a test rate

describe('source, quote, settlement and reporting currencies, each walked: limit, approval, conversion, balance, statement, receipt, export, reload', () => {
  const walk = (c: New | 'JPY') => {
    if (c !== 'JPY') withFixtureRates()
    const k = kit()
    const refs = referenceRates(k.market, T1)
    const r = refs.get(c)!, usd = refs.get('USD')!
    const id = instrumentIdOf(c)
    const ccyAmount = c === 'JPY' ? '50000' : '1000.00'
    const unit = 10n ** BigInt(minorUnit(c))
    const want = BigInt(ccyAmount.replace('.', ''))

    // LIMIT: the Liberalised Remittance Scheme's ceiling is stated in one currency (USD); this conversion counts at its USD equivalent, rounded up
    const lrsBefore = lrsStatus(k.db, k.userId, T1)
    const usdCents = (want * r.mid.n * usd.mid.d * 100n + r.mid.d * usd.mid.n * unit - 1n) / (r.mid.d * usd.mid.n * unit)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: c, amount: ccyAmount, fixed: 'buy' })
    expect(q.lrs).toMatchObject({ ceilingText: moneyText(money('USD', lrsBefore.ceilingCents)), afterText: moneyText(money('USD', usdCents)) })

    // APPROVAL: the document names the currency of every figure, by its instrument id
    const d = JSON.parse(q.document) as Record<string, any>
    expect(d.quote.sell.instrument).toBe('iso4217:INR')
    expect(d.quote.buy).toMatchObject({ instrument: id, minor: want.toString(), exponent: minorUnit(c) })
    expect(d.quote.fee.instrument).toBe('iso4217:INR')
    expect(d.quote.rate).toMatchObject({ base: id, quote: 'iso4217:INR' })
    expect(d.quote.reference).toMatchObject({ base: id, quote: 'iso4217:INR', midText: c === 'JPY' ? '0.586' : String(Number(FIXTURE[c as New])) })
    expect(d.sizeInstrument).toBe('iso4217:INR')
    expect(d.account).toEqual({ from: 'bank', to: `bank:${c}` })
    expect(q.summary).toMatch(new RegExp(`into ${c} `))
    const direction = q.lines.find((l) => l.label === 'Rate')!.value
    expect(direction).toBe(`₹${d.quote.rate.value} per ${c}`)

    // CONVERSION and BALANCE
    approve(k, q)
    const f = convertApproved(k.ctx, k.userId, q.approvalId)
    expect(balance(k.db, k.userId, `bank:${c}`)).toBe(want)
    expect(verifyLedger(k.db, k.userId)).toEqual([])
    for (const s of k.db.all<{ s: string }>('SELECT amount_sum(amount_text) s FROM postings GROUP BY asset_id')) expect(s.s).toBe('0')
    const bal = balancesByCurrency(k.db, k.userId).find((b) => b.currency === c)!
    expect(bal.balance).toEqual(money(c, want))

    // RECEIPT (the fill) and STATEMENT (the passbook line)
    expect(f.buyText).toBe(moneyText(money(c, want)))
    expect(f.sellText).toMatch(/^₹/)
    expect(f.reference.base).toBe(id)
    const line = (passbook(k.db, k.userId, T1) as { lines: { memo: string }[] }).lines.find((l) => /Changed/.test(l.memo))!
    // R17 G-FX (W-19): the line's amount is the one rupee figure; its words name what was bought and the fee, before the rate
    expect(line.memo).toBe(`Changed rupees into ${f.buyText} with a ${f.feeText} fee at ₹${d.quote.rate.value} per ${c} (paper desk)`)

    // EXPORT: the record names each side's currency
    const exp = exportPerson(k.db, k.userId, T1).tables.fx_fills![0]!
    expect(exp).toMatchObject({ sell_ccy: 'INR', buy_ccy: c, buy_text: want.toString(), rate: d.quote.rate.value })
    expect(String(exportPerson(k.db, k.userId, T1).notes[0])).toMatch(/smallest unit of the currency the record names/)

    // REPORTING: the money view and the balance chart text, in the currency's own code
    const view = moneyView(k.ctx, k.userId) as { balances: { currency: string; text: string; minor: string }[]; fills: { buyText: string }[] }
    expect(view.balances.find((b) => b.currency === c)).toMatchObject({ text: moneyText(money(c, want)), minor: want.toString() })
    expect(homeMoneyCompact(Number(want), c)).toMatch(new RegExp(`^${c} `))

    // RELOAD: the same file opened again reads the same (a SQLite file copied with VACUUM INTO and migrated from version 10: not under the
    // engine switch, whose test name says so; R17 PG5)
    if (!ON_PG_ENGINE) {
      const path = `${process.env.TMPDIR ?? '/tmp'}/qed-cn-hk-${c}-${Date.now()}.db`
      k.db.exec(`VACUUM INTO '${path}'`)
      toSchemaV10(path) // the file as production has it: version 10, without the spending history table
      const db2 = openDb(path)
      try {
        const again = { ...k.ctx, db: db2 }
        expect((moneyView(again, k.userId) as { balances: unknown }).balances).toEqual(view.balances)
        expect(fills(db2, k.userId)).toEqual(fills(k.db, k.userId))
        expect(balance(db2, k.userId, `bank:${c}`)).toBe(want)
      } finally { db2.close() }
    }

    // and back: selling it all gives no more than was paid (the desk's spread and fee are against the owner)
    const inrBefore = balance(k.db, k.userId, 'bank') + BigInt(d.quote.sell.minor) + 5000n // before the purchase
    const sell = prepareConversion(k.ctx, k.userId, { sell: c, buy: 'INR', amount: ccyAmount, fixed: 'sell' })
    approve(k, sell); convertApproved(k.ctx, k.userId, sell.approvalId)
    expect(balance(k.db, k.userId, `bank:${c}`)).toBe(0n)
    expect(balance(k.db, k.userId, 'bank')).toBeLessThan(inrBefore)
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  }
  it.each(['CNY', 'CNH', 'HKD', 'JPY'] as const)(`%s${ON_PG_ENGINE ? ' [on PostgreSQL without the RELOAD step, SQLite only: it copies the SQLite file with VACUUM INTO and migrates the copy]' : ''}`, (c) => { walk(c) })

  it('a household holding CNY, CNH, HKD and JPY side by side keeps four balances apart and totals them in rupees at each one\'s own rate, rounded once', () => {
    withFixtureRates()
    const k = kit()
    const amounts: Record<string, string> = { CNY: '1000.00', CNH: '2000.00', HKD: '3000.00', JPY: '40000' }
    for (const [c, a] of Object.entries(amounts)) { const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: c, amount: a, fixed: 'buy' }); approve(k, q); convertApproved(k.ctx, k.userId, q.approvalId) }
    const bals = balancesByCurrency(k.db, k.userId)
    expect(bals.map((b) => [b.currency, moneyText(b.balance)])).toEqual([['INR', expect.stringMatching(/^₹/)], ['JPY', 'JPY 40,000'], ['CNY', 'CNY 1,000.00'], ['CNH', 'CNH 2,000.00'], ['HKD', 'HKD 3,000.00']])
    expect(new Set(bals.map((b) => b.balance.instrument)).size).toBe(5)
    const t = pricedTotal(bals, referenceRates(k.market, T1), T1)
    // independent: rupee paise = minor x mid x 100 / 10^places, summed exactly, rounded half away from zero once
    const exact = (minor: bigint, mid: [bigint, bigint], places: number): [bigint, bigint] => [minor * mid[0] * 100n, mid[1] * 10n ** BigInt(places)]
    const parts: [bigint, bigint][] = [exact(40_000n, [586n, 1000n], 0), exact(100_000n, [125n, 10n], 2), exact(200_000n, [126n, 10n], 2), exact(300_000n, [119n, 10n], 2)]
    const inrMinor = bals.find((b) => b.currency === 'INR')!.balance.minor
    let n = inrMinor, d = 1n
    for (const [pn, pd] of parts) { n = n * pd + pn * d; d *= pd }
    expect(t.total!.minor).toBe((2n * n + d) / (2n * d))
    expect(t.lines.find((l) => l.currency === 'CNH')).toMatchObject({ rate: '12.6', balanceText: 'CNH 2,000.00' })
  })

  it('the three rates are read in their own direction: 1 X = n INR, a rate and its inverse never swapped', () => {
    withFixtureRates()
    const refs = referenceRates(kit().market, T1)
    expect(directionText(refs.get('CNY')!)).toBe('1 CNY = 12.5 INR')
    expect(directionText(refs.get('CNH')!)).toBe('1 CNH = 12.6 INR')
    expect(directionText(refs.get('HKD')!)).toBe('1 HKD = 11.9 INR')
    expect(refs.get('CNH')!.base).toBe('convention:CNH')
    expect(refs.get('CNY')!.mid).not.toEqual(refs.get('CNH')!.mid) // CNH is never derived from CNY
  })
})

// ---------------------------------------------------------------------------------------------------- properties

describe('precision, rounding, direction and circular conversions (properties)', () => {
  const ccy = fc.constantFrom<New | 'JPY'>('CNY', 'CNH', 'HKD', 'JPY')
  const midOf = (c: New | 'JPY'): { n: bigint; d: bigint } => (c === 'JPY' ? { n: 586n, d: 1000n } : { n: BigInt(FIXTURE[c].replace('.', '')), d: 10_000n })

  it('an amount of any of them survives write-and-read at its own places, and no minor unit is gained or lost', () => {
    fc.assert(fc.property(ccy, fc.bigInt({ min: 0n, max: 10n ** 15n }), (c, minor) => {
      const a = money(c, minor)
      const text = moneyText(a)
      const typed = text.replace(/^CNY |^CNH |^HKD |^JPY /, '').replace(/,/g, '')
      expect(a.minor).toBe(money(c, minor).minor)
      expect(BigInt(typed.replace('.', ''))).toBe(minor)
      expect(parseEntry(entryText(Number(minor), c), c)).toBe(Number(minor))
    }), { numRuns: 300 })
  })

  it('the desk rounds against the owner, once: paying in rupees rounds up, receiving rounds down, whichever side is fixed', () => {
    fc.assert(fc.property(ccy, fc.bigInt({ min: 1n, max: 10n ** 9n }), fc.boolean(), (c, amount, buys) => {
      const mid = midOf(c)
      const p = priceConversion({ sell: buys ? 'INR' : c, buy: buys ? c : 'INR', amount, fixed: buys ? 'buy' : 'sell', reference: { mid }, spreadBps: 75 })
      const fx = buys ? p.buy : p.sell, inr = buys ? p.sell : p.buy
      // the exact rupee value of the foreign amount at the stated six-place rate (rupee minor = fx × micro × 10^2 / (10^6 × 10^e))
      const exact = fx * p.micro * 100n, den = 1_000_000n * 10n ** BigInt(minorUnit(c))
      if (buys) expect(inr * den).toBeGreaterThanOrEqual(exact) // the owner pays at least the exact value
      else expect(inr * den).toBeLessThanOrEqual(exact) // the owner receives at most the exact value
      // the stated rate is against the owner by less than one millionth of a rupee
      const ref = (mid.n * 1_000_000n) / mid.d
      if (buys) expect(p.micro >= ref).toBe(true); else expect(p.micro <= ref + 1n).toBe(true)
      expect(p.rate).toBe(`${p.micro / 1_000_000n}.${(p.micro % 1_000_000n).toString().padStart(6, '0')}`)
    }), { numRuns: 400 })
  })

  it('a round trip, rupees into a currency and back, never returns more than was paid (no value or authority is made)', () => {
    fc.assert(fc.property(ccy, fc.bigInt({ min: 1n, max: 10n ** 9n }), (c, amount) => {
      const mid = midOf(c)
      const inP = priceConversion({ sell: 'INR', buy: c, amount, fixed: 'buy', reference: { mid }, spreadBps: 75 })
      const outP = priceConversion({ sell: c, buy: 'INR', amount: inP.buy, fixed: 'sell', reference: { mid }, spreadBps: 75 })
      expect(outP.buy).toBeLessThanOrEqual(inP.sell)
      expect(inP.buy).toBe(outP.sell) // the foreign minor units are conserved exactly, none gained or lost
    }), { numRuns: 500 })
  })

  it('a rate and its inverse are never confused: the quote states rupees per one unit of the currency, whichever way the owner trades', () => {
    fc.assert(fc.property(ccy, fc.bigInt({ min: 100n, max: 10n ** 7n }), (c, amount) => {
      const mid = midOf(c)
      const buy = priceConversion({ sell: 'INR', buy: c, amount, fixed: 'buy', reference: { mid }, spreadBps: 50 })
      const sell = priceConversion({ sell: c, buy: 'INR', amount, fixed: 'sell', reference: { mid }, spreadBps: 50 })
      expect(buy.micro).toBeGreaterThan(sell.micro) // the owner buys the currency dearer than they sell it
      expect(Number(buy.micro) / 1e6).toBeGreaterThan(Number(mid.n) / Number(mid.d)) // "rupees per unit", above the reference mid
      expect(Number(sell.micro) / 1e6).toBeLessThan(Number(mid.n) / Number(mid.d))
    }), { numRuns: 300 })
  })

  it('a self-funded loop through the desk (rupees to CNY and back, repeated) only ever loses to the spread and the fee', () => {
    withFixtureRates()
    const k = kit()
    let inr = balance(k.db, k.userId, 'bank')
    for (let i = 0; i < 3; i++) {
      const b = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'CNY', amount: '400.00', fixed: 'buy' }); approve(k, b); convertApproved(k.ctx, k.userId, b.approvalId)
      const s = prepareConversion(k.ctx, k.userId, { sell: 'CNY', buy: 'INR', amount: '400.00', fixed: 'sell' }); approve(k, s); convertApproved(k.ctx, k.userId, s.approvalId)
      const now = balance(k.db, k.userId, 'bank')
      expect(now).toBeLessThan(inr)
      inr = now
    }
    expect(balance(k.db, k.userId, 'bank:CNY')).toBe(0n)
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------------------- other workflows

describe('payees abroad, and holding a balance confers no market access', () => {
  it('routes renminbi to mainland China (CNY), offshore renminbi to Hong Kong (CNH) and Hong Kong dollars to Hong Kong, and no route pays one in another\'s place', () => {
    expect(ROUTES.filter((r) => ['CNY', 'CNH', 'HKD'].includes(r.currency)).map((r) => [r.currency, r.countries])).toEqual([['CNY', ['CN']], ['CNH', ['HK']], ['HKD', ['HK']]])
    const k = kit()
    const p = (currency: string, country: string) => addAbroadPayee(k.db, k.userId, { name: 'Wei Chen', country, currency, bank: 'HSBCHKHH', account: '123456789' }, T1)
    expect(p('CNH', 'HK')).toMatchObject({ currency: 'CNH', country: 'HK' })
    expect(p('HKD', 'HK')).toMatchObject({ currency: 'HKD' })
    // a payee is a person and a currency; the route is looked for when a payment is made, and there is none that swaps one for another
    expect(routeFor('CNH', 'HK').id).toBe('paper-cnh-hk')
    expect(routeFor('CNY', 'CN').id).toBe('paper-cny-cn')
    expect(routeFor('HKD', 'HK').id).toBe('paper-hkd-hk')
    expect(code(() => routeFor('CNY', 'HK'))).toBe('route_not_offered')
    expect(code(() => routeFor('CNH', 'CN'))).toBe('route_not_offered')
    expect(code(() => routeFor('HKD', 'CN'))).toBe('route_not_offered')
    expect(message(() => routeFor('CNY', 'HK'))).toMatch(/No paper route sends CNY to Hong Kong\. QED does not change the route or the currency for you/)
    expect(message(() => p('KWD', 'HK'))).toMatch(/CNY, CNH, HKD/)
  })

  it('refuses an order in CNY, CNH or HKD with the reason while only the balance exists, and creates no order or approval', async () => {
    withFixtureRates()
    const k = kit()
    for (const c of NEW) {
      const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: c, amount: '200.00', fixed: 'buy' }); approve(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
      expect(balance(k.db, k.userId, `bank:${c}`)).toBe(20_000n)
    }
    const actions = k.db.all('SELECT * FROM actions').length, approvals = k.db.all('SELECT * FROM approvals').length
    for (const c of NEW) {
      for (const lower of [false, true]) {
        const err = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'xchg:NIFTYBEES', side: 'buy', qty: '1', currency: lower ? c.toLowerCase() : c }).then(() => null, (e: unknown) => e as AppError)
        expect(err?.code, c).toBe('no_market_access')
        expect(err?.message).toMatch(/holding a balance in it gives no access/)
      }
      expect(marketAccessRefusal(c)).toMatch(new RegExp(c))
    }
    expect(marketAccessRefusal('USD')).toBeNull()
    expect(k.db.all('SELECT * FROM actions').length).toBe(actions)
    expect(k.db.all('SELECT * FROM approvals').length).toBe(approvals)
    // the balances are untouched by the refused orders
    for (const c of NEW) expect(balance(k.db, k.userId, `bank:${c}`)).toBe(20_000n)
  })

  it('a household whose home currency is another keeps the rupee-only refusals, worded with the currency\'s name and code once', async () => {
    withFixtureRates(['HKD'])
    const k = makeKit({ start: T1, profile: { homeCurrency: 'HKD' } })
    const err = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'xchg:NIFTYBEES', side: 'buy', qty: '1' }).then(() => null, (e: unknown) => e as AppError)
    expect(err?.code).toBe('rupees_only')
    expect(err?.message).toBe('Buying and selling funds, shares and coins works in rupees only, and your home currency is Hong Kong dollar (HKD). QED keeps your money in your own currency rather than convert it without asking.')
  })
})

describe('a version-10 database takes the three currencies; its only schema step (10 to 11) is the spending history table', () => {
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('a file written by the build before this one (version 10, without the three assets) opens at version 11, is seeded at start as the server seeds it, and then books them', () => {
    const k = makeKit({ start: T1 })
    k.db.run(`DELETE FROM assets WHERE id IN ('CNY', 'CNH', 'HKD')`) // the production file as it was before this build
    const path = `${process.env.TMPDIR ?? '/tmp'}/qed-v10-${process.pid}-${Date.now()}.db`
    k.db.exec(`VACUUM INTO '${path}'`)
    const version = (db: ReturnType<typeof openDb>) => db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'schema_version')?.value
    const before = openDb(path)
    expect(version(before)).toBe('11') // the one step, 10 to 11, adds the empty spending history table and seeds no asset
    expect(before.get('SELECT 1 FROM assets WHERE id = ?', 'CNH')).toBeUndefined()
    before.close()
    const db = openDb(path)
    try {
      expect(version(db)).toBe('11') // opening it again changes nothing
      seedRegistry(db) // what server/api.ts does at start
      expect(db.all<{ id: string; scale: number }>(`SELECT id, scale FROM assets WHERE id IN ('CNY', 'CNH', 'HKD') ORDER BY id`)).toEqual([{ id: 'CNH', scale: 2 }, { id: 'CNY', scale: 2 }, { id: 'HKD', scale: 2 }])
      // an existing household's rupee records are as they were, and its first balance in each is booked on its own accounts
      const inr = balance(db, k.userId, 'bank')
      expect(inr).toBe(balance(k.db, k.userId, 'bank'))
      withFixtureRates()
      const ctx = { ...k.ctx, db }
      const q = prepareConversion(ctx, k.userId, { sell: 'INR', buy: 'CNH', amount: '10.00', fixed: 'buy' })
      approveWithPasskey(db, k.userId, q.approvalId, T1)
      convertApproved(ctx, k.userId, q.approvalId)
      expect(balance(db, k.userId, 'bank:CNH')).toBe(1000n)
      // the account carries CNH's own instrument id beside its asset id, never an ISO one
      expect(db.get('SELECT asset_id, instrument_id FROM accounts WHERE user_id = ? AND code = ?', k.userId, 'bank:CNH')).toEqual({ asset_id: 'CNH', instrument_id: 'convention:CNH' })
      expect(verifyLedger(db, k.userId)).toEqual([])
    } finally { db.close() }
  }) })
})

describe('payments abroad in each of the three', () => {
  const PAYEES: [New, string, string][] = [['CNY', 'CN', 'ICBKCNBJ'], ['CNH', 'HK', 'HSBCHKHH'], ['HKD', 'HK', 'HSBCHKHH']]
  const t0 = Date.parse('2026-11-25T05:00:00Z')
  it.each(PAYEES)('%s: refused with the reason while no rate is recorded, and with a rate paid from rupees at a quote, in transit, then credited on paper, reconciled', (c, country, bank) => {
    const k = makeKit({ start: t0 })
    const p = addAbroadPayee(k.db, k.userId, { name: 'Wei Chen', country, currency: c, bank, account: '1234567' }, t0)
    const ask = () => prepareAbroad(k.ctx, k.userId, { payeeId: p.id, amount: '1000.00', purpose: 'family', from: 'INR' })
    noRate([c])
    expect(code(ask)).toBe('no_reference')
    expect(message(ask)).toMatch(new RegExp(`no quote in ${c}`))
    restore?.(); withFixtureRates()
    const pv = ask()
    const d = JSON.parse(pv.document)
    expect(d).toMatchObject({ kind: 'xb-payment', route: { id: ROUTES.find((r) => r.currency === c)!.id }, receives: { instrument: instrumentIdOf(c), exponent: 2, minor: '100000' } })
    expect([d.quote.buy.instrument, d.quote.sell.instrument]).toEqual([instrumentIdOf(c), 'iso4217:INR'])
    approveWithPasskey(k.db, k.userId, pv.approvalId, k.clock.now())
    const paid = payAbroad(k.ctx, k.userId, pv.approvalId)
    expect(paid).toMatchObject({ state: 'in_transit', amountText: `${c} 1,000.00`, duplicate: false })
    expect(balance(k.db, k.userId, `xb:${c}`)).toBe(100_000n)
    expect(reconcileAbroad(k.db, k.userId, paid.id)).toMatchObject({ state: 'reconciled', breaks: [] })
    expect(reconcileAbroad(k.db, k.userId, paid.id).checks).toContain(`On its way in ${c}: ${c} 1,000.00, as recorded`)
    k.clock.set(Date.parse('2026-11-30T05:00:00Z')); abroadTick(k.ctx); abroadTick(k.ctx)
    expect(paymentView(k.db, k.userId, paid.id)!.state).toBe('credited')
    expect(balance(k.db, k.userId, `xb:${c}`)).toBe(0n)
    expect(verifyLedger(k.db, k.userId)).toEqual([])
    // the fixture rate withdrawn, the same request is refused again for want of a rate
    restore?.(); noRate([c])
    expect(code(ask)).toBe('no_reference')
  })
})

describe('the desk\'s spreads follow one documented rule', () => {
  it('50 basis points where the rupee reference is recorded directly, 75 where it is crossed through the US dollar or synthetic: CNY and CNH (synthetic) and HKD (crossed) take 75', async () => {
    const { DESK } = await import('./fx.ts')
    const refs = referenceRates(kit().market, T1)
    for (const [c, r] of refs) {
      const crossed = /synthetic|crossed with the US dollar/.test(r.source)
      expect(DESK.spreadBps[c], `${c} (${crossed ? 'crossed' : 'direct'})`).toBe(crossed ? 75 : 50)
    }
    expect(NEW.map((c) => DESK.spreadBps[c])).toEqual([75, 75, 75])
    expect(DESK.words).toMatch(/own modelled spread and fee/)
    const k = kit()
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'CNH', amount: '100.00', fixed: 'buy' })
    expect(q.lines.find((l) => l.label === 'Spread')).toMatchObject({ value: '0.75%', note: expect.stringMatching(/modelled spread/) })
  })
})

describe('what ships: HKD from the HKMA crossed with the dollar; CNY and CNH synthetic, each on its own', () => {
  const usdMid = (k: ReturnType<typeof kit>) => referenceRates(k.market, T1).get('USD')!
  it('HKD is the US dollar\'s reference divided by the HKMA\'s 7.8455, exactly, dated 31 Oct 2026, attributed, and labelled QED\'s own calculation', () => {
    const k = kit()
    const usd = usdMid(k), hkd = referenceRates(k.market, T1).get('HKD')!
    expect(HKMA_USD).toEqual({ hkdPerUsd: '7.8455', endOfDay: '2026-10-31', read: '28 Nov 2026' })
    expect(hkd.mid).toEqual(ratio(usd.mid.n * 10_000n, usd.mid.d * 78_455n))
    expect([hkd.label, hkd.kind, hkd.observedAt]).toEqual(['historical', 'reference', Date.parse('2026-10-31T00:00:00Z')]) // the older of the two dates
    expect(hkd.base).toBe('iso4217:HKD')
    for (const part of ['Hong Kong Monetary Authority', '7.8455 Hong Kong dollars to the US dollar, end of day 31 Oct 2026', 'reproduced as published', 'api.hkma.gov.hk', "QED's own calculation", 'a cross of two reference rates', 'not a published rupee rate']) expect(hkd.source, part).toContain(part)
    expect(directionText(hkd)).toMatch(/^1 HKD = 11\.8\d+ INR$/)
  })
  it('HKD follows whichever US-dollar reference is in force, and is observed at the older of the two dates', () => {
    const k = kit()
    // R17 G-RATES2: a fresh US-dollar reference is in force only as part of one complete set of one instant
    for (const [c, v] of Object.entries({ USD: '84.5000', EUR: '91.5000', GBP: '110.2500', JPY: '0.5500' })) k.quote(`ecb:${c}INR`, 'reference', v)
    const r = referenceRates(k.market, k.clock.now())
    expect(r.get('USD')!.label).toBe('fixture')
    expect(r.get('HKD')!.mid).toEqual(ratio(845n * 10_000n, 10n * 78_455n))
    expect(r.get('HKD')!.observedAt).toBe(Date.parse('2026-10-31T00:00:00Z'))
  })
  it('CNY and CNH are synthetic and labelled as QED\'s illustrative figures, each from its own figure, neither derived from the other', () => {
    const k = kit()
    const usd = usdMid(k), r = referenceRates(k.market, T1)
    expect(r.get('CNY')!.mid).toEqual(ratio(usd.mid.n * 100n, usd.mid.d * 665n))
    expect(r.get('CNH')!.mid).toEqual(ratio(usd.mid.n * 100n, usd.mid.d * 666n))
    for (const c of ['CNY', 'CNH'] as const) {
      expect(r.get(c)!.label).toBe('synthetic')
      expect(r.get(c)!.source).toMatch(/^synthetic: /)
      expect(r.get(c)!.source).toContain('an illustrative figure chosen by QED on 28 Nov 2026, not a published rate')
      expect(r.get(c)!.source).not.toMatch(/NOT VERIFIED|server\//)
    }
    expect(r.get('CNH')!.base).toBe('convention:CNH')
    expect(r.get('CNY')!.mid).not.toEqual(r.get('CNH')!.mid)
    // replacing one's figure does not move the other's
    restore = useRecordedReferences({ CNY: { state: 'synthetic', perUsd: '7', words: 'a test' } })
    expect(referenceRates(k.market, T1).get('CNH')!.mid).toEqual(r.get('CNH')!.mid)
    expect(shippedReferences().CNY).toMatchObject({ state: 'synthetic', perUsd: '6.65' })
  })
  it('the existing rules for a synthetic rate apply to CNY and CNH as to the dirham and the Singapore dollar: offered as home currencies, counted in the rupee total, counted for nothing in the worst case; HKD counts at its haircut like the dinar', () => {
    expect(homeOffered()).toEqual(['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'CNY', 'CNH', 'HKD'])
    expect(homeBasis('CNH')).toMatchObject({ label: 'synthetic' })
    expect(homeBasis('HKD')).toMatchObject({ label: 'historical' })
    const k = kit()
    const refs = referenceRates(k.market, T1)
    for (const c of ['AED', 'SGD', 'CNY', 'CNH'] as const) expect(countedValue(refs, c, 100_000n, T1, 'INR'), c).toMatchObject({ counted: 0n, why: 'its rate is synthetic, not a published one' })
    expect(countedValue(refs, 'BHD', 100_000n, T1, 'INR').counted).toBeGreaterThan(0n)
    expect(countedValue(refs, 'HKD', 100_000n, T1, 'INR')).toMatchObject({ why: null })
    expect(countedValue(refs, 'HKD', 100_000n, T1, 'INR').counted).toBeGreaterThan(0n)
    const bals = [{ currency: 'AED', balance: money('AED', 100_000n) }, { currency: 'CNY', balance: money('CNY', 100_000n) }, { currency: 'INR', balance: money('INR', 1n) }] as never
    const t = pricedTotal(bals, refs, T1)
    expect(t.total).not.toBeNull() // a synthetic line is priced into the total and labelled, for the dirham and for CNY alike
    expect(t.lines.filter((l) => l.label === 'synthetic').map((l) => l.currency)).toEqual(['AED', 'CNY'])
  })
})

describe('every currency the paper bank holds is accounted for', () => {
  it('has a name, a unit word, a precision and either a recorded rate or the reason it has none', () => {
    for (const c of PAPER_CURRENCIES) {
      const cc = c as Currency
      expect(currencyInstrument(cc).name.length).toBeGreaterThan(3)
      expect(minorUnit(cc)).toBeGreaterThanOrEqual(0)
      if (c === 'INR') continue
      const has = referenceRates(null, T1).has(c as Exclude<Currency, 'INR'>)
      expect(has || noRateReason(cc) !== null, c).toBe(true)
    }
  })
})

// ---------------------------------------------------------------------------------------------------- shared and business workspaces

describe('a business workspace converts into each of the three under its own amount bands and member limits', () => {
  const T = T1
  // R15 AUTHFIX: each member signs with a real passkey assertion (server/test-passkey.ts passkeySignature); a fake one is refused
  it.each(NEW)('%s: a small conversion needs one signature, a large one two; a member over their limit cannot sign it; the approval names every currency', (c) => {
    withFixtureRates()
    const k = kit()
    const person = (handle: string): string => { const id = `usr_${handle}`; k.db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES (?, ?, ?, '!', ?, 'person')`, id, handle, handle, T); k.db.run(`INSERT INTO memberships (workspace_id, person_id, role, created_at) VALUES (?, ?, 'owner', ?)`, id, id, T); return id }
    const asha = person('asha'), ravi = person('ravi'), meera = person('meera')
    const ws = createBusiness(k.db, asha, 'Asha Traders', T)
    openHousehold(k.db, ws, DEFAULT_OPENING, {}, T)
    addMember(k.db, ws, { personId: asha, role: 'owner' }, 'ravi', 'approver', T)
    addMember(k.db, ws, { personId: asha, role: 'owner' }, 'meera', 'approver', T)
    setPolicy(k.db, ws, { personId: asha, role: 'owner' }, { signers: 1, bands: [{ fromPaise: 5_000_000, signers: 2 }], limits: { [ravi]: 2_000_000 } }, T)
    const ctx = { ...k.ctx }
    const prepare = (by: string, role: Role, amount: string) => actor.run({ personId: by, workspaceId: ws, role }, () => prepareConversion(ctx, ws, { sell: 'INR', buy: c, amount, fixed: 'buy' }))
    // small: about ₹1,250 plus the ₹50 fee, under the ₹50,000 band
    const small = prepare(asha, 'owner', '100.00')
    expect(getApproval(k.db, ws, small.approvalId)!.required_signers).toBe(1)
    // large: 10,000.00 of the currency is over ₹1,00,000 at the fixture rate, over the band
    const large = prepare(asha, 'owner', '10000.00')
    const a = getApproval(k.db, ws, large.approvalId)!
    expect(a.required_signers).toBe(2)
    const d = JSON.parse(a.document)
    expect([d.quote.buy.instrument, d.quote.sell.instrument, d.quote.fee.instrument, d.sizeInstrument]).toEqual([instrumentIdOf(c), 'iso4217:INR', 'iso4217:INR', 'iso4217:INR'])
    // a member whose limit is ₹20,000 cannot sign the large one, and the refusal says it in rupees (a limit is in one stated currency)
    expect(() => signApproval(k.db, ws, a.id, passkeySignature(k.db, ws, a.id, ravi, 'approver', T + 1000), a.doc_hash, T + 1000)).toThrow(/above your limit of ₹20,000/)
    // two members whose limits cover it sign, then it converts once
    expect(signApproval(k.db, ws, a.id, passkeySignature(k.db, ws, a.id, asha, 'owner', T + 1000), a.doc_hash, T + 1000)).toMatchObject({ complete: false, signed: 1, required: 2 })
    expect(signApproval(k.db, ws, a.id, passkeySignature(k.db, ws, a.id, meera, 'approver', T + 2000), a.doc_hash, T + 2000)).toMatchObject({ complete: true })
    const fill = convertApproved(ctx, ws, large.approvalId)
    expect(fill.buyText).toBe(`${c} 10,000.00`)
    expect(balance(k.db, ws, `bank:${c}`)).toBe(1_000_000n)
    expect(balance(k.db, k.userId, `bank:${c}`)).toBe(0n) // the household beside it is untouched: balances are per workspace
    expect(verifyLedger(k.db, ws)).toEqual([])
  })

  it('a shared household\'s foreign balances are its own: a conversion in one workspace never shows in another', () => {
    withFixtureRates(['CNH'])
    const k = kit()
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'CNH', amount: '50.00', fixed: 'buy' }); approve(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
    expect(balancesByCurrency(k.db, k.userId).map((b) => b.currency)).toEqual(['INR', 'CNH'])
  })

  it('a household whose HOME currency is one of the three (once a rate is recorded) keeps its limits and bands in that currency, written with the code', () => {
    withFixtureRates()
    for (const c of NEW) {
      const k = makeKit({ start: T1, profile: { homeCurrency: c } })
      expect(withHome(k.db, k.userId, () => homeMoneyExact(2_000_000n, c))).toBe(`${c} 20,000`)
      expect(withHome(k.db, k.userId, () => overLimitText(2_000_000))).toBe(`That is above your limit of ${c} 20,000. A member whose limit covers it prepares or signs it.`)
      expect(homeBasis(c)!.rupeesPerUnit).toBe(String(Number(FIXTURE[c])))
    }
  })
})
