/**
 * The monitoring rules (RR-7.1), a pure function of facts and the table. Every rule is run in every home currency, at its own currency's threshold. No step-up tier (review M3).
 */
import { describe, expect, it } from 'vitest'
import { PAPER_CURRENCIES, type Currency } from '../../shared/currency.ts'
import { RISK_COUNTS } from './table.ts'
import { evaluate, OUTCOME_ORDER, riskRow, type Facts, type Outcome } from './rules.ts'

const base = (currency: Currency, over: Partial<Facts> = {}): Facts => ({ currency, amount: 1n, origin: 'owner', payeeNew: false, paymentsLastHour: 0, paymentsLastDay: 0, sumLastDay: 0n, newDevice: false, contactChanged: false, locationChanged: false, ...over })
const at = (c: Currency, k: 'contactLarge' | 'comboOperator' | 'sumOperator' | 'sumRefuse'): bigint => BigInt(riskRow(c)[k])
const out = (f: Facts): Outcome => evaluate(f).outcome

describe.each(PAPER_CURRENCIES)('rules in %s', (c) => {
  it('an ordinary payment is allowed with no rule fired, and so is a large one with no signal: a passkey is already needed', () => {
    expect(evaluate(base(c))).toEqual({ outcome: 'allow', fired: [] })
    expect(out(base(c, { amount: at(c, 'comboOperator') * 3n }))).toBe('allow')
  })
  it('a new payee, a new device or a new place alone never asks for anything', () => {
    for (const sig of ['payeeNew', 'newDevice', 'locationChanged'] as const) expect(out(base(c, { [sig]: true, amount: at(c, 'comboOperator') * 2n }))).toBe('allow')
  })
  it('a contact change: an operator from the contact size, not below it', () => {
    expect(out(base(c, { contactChanged: true, amount: at(c, 'contactLarge') - 1n }))).toBe('allow')
    expect(out(base(c, { contactChanged: true, amount: at(c, 'contactLarge') }))).toBe('operator')
  })
  it('two signals together and a payment from the combination size: an operator', () => {
    const f = base(c, { newDevice: true, payeeNew: true, amount: at(c, 'comboOperator') })
    expect(evaluate(f).fired.map((r) => r.id)).toEqual(['signals-together'])
    expect(out(f)).toBe('operator')
    expect(out(base(c, { newDevice: true, payeeNew: true, amount: at(c, 'comboOperator') - 1n }))).toBe('allow')
  })
  it('the day sum: an operator, then refused, each at its own figure', () => {
    const f = (sum: bigint) => base(c, { sumLastDay: sum - 1n, amount: 1n })
    expect(out(f(at(c, 'sumOperator')))).toBe('operator')
    expect(out(f(at(c, 'sumRefuse')))).toBe('refuse')
    expect(out(f(at(c, 'sumOperator') - 1n))).toBe('allow')
  })
})

describe('counts, origins and monotony', () => {
  it('more than ten in a day: an operator; more than twenty-five: refused; fewer, allowed', () => {
    expect(out(base('USD', { paymentsLastDay: RISK_COUNTS.perDayOperator - 1 }))).toBe('allow')
    expect(out(base('USD', { paymentsLastDay: RISK_COUNTS.perDayOperator }))).toBe('operator')
    expect(out(base('USD', { paymentsLastDay: RISK_COUNTS.perDayRefuse }))).toBe('refuse')
  })
  it('a purchase\'s payment meets the velocity rules but not the takeover-signal rules', () => {
    const origin = 'commerce' as const
    expect(out(base('INR', { origin, amount: at('INR', 'comboOperator') * 3n, newDevice: true, payeeNew: true, contactChanged: true }))).toBe('allow')
    expect(out(base('INR', { origin, sumLastDay: at('INR', 'sumOperator') }))).toBe('operator')
    expect(out(base('INR', { origin, sumLastDay: at('INR', 'sumRefuse') }))).toBe('refuse')
  })
  it('O-32: a payment by a signed standing instruction (a bill) is never refused or held by the count or amount tier, in any currency: the household\'s passkey approved it in advance', () => {
    for (const c of PAPER_CURRENCIES) {
      expect(out(base(c, { origin: 'program', paymentsLastDay: RISK_COUNTS.perDayRefuse + 5, sumLastDay: at(c, 'sumRefuse'), amount: at(c, 'comboOperator') * 3n, newDevice: true, payeeNew: true, contactChanged: true }))).toBe('allow')
      // the same facts for a one-off payment by the owner are held or refused
      expect(out(base(c, { origin: 'owner', paymentsLastDay: RISK_COUNTS.perDayRefuse + 5 }))).toBe('refuse')
    }
  })
  it('never looser: adding a signal or an amount never lowers the outcome', () => {
    for (const c of PAPER_CURRENCIES) for (const amount of [1n, at(c, 'contactLarge'), at(c, 'comboOperator'), at(c, 'sumOperator')]) for (const sig of ['payeeNew', 'newDevice', 'contactChanged', 'locationChanged'] as const) {
      expect(OUTCOME_ORDER.indexOf(out(base(c, { amount, [sig]: true })))).toBeGreaterThanOrEqual(OUTCOME_ORDER.indexOf(out(base(c, { amount }))))
    }
  })
  it('a payment of nothing is not looked at', () => { expect(out(base('INR', { amount: 0n, newDevice: true }))).toBe('allow') })
})
