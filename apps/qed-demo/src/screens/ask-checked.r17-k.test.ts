/**
 * R17 K-UI: "What QED checked" in plain words (ask-checked.ts). The figures are those the example household's answer to "Is now the
 * right time to invest in the market?" carried on H17 (a1686f2d), where the screen drew "Record qedCalculations.monthlyAfterGoals.
 * goalContributions", "(QED's own calculation, INR (Indian rupee), whole units)" and "source: the ledger balance of that debt".
 */
import { describe, expect, it } from 'vitest'
import { COMPARED, figureLine, missingSources, percentLine, plainLine, removedLine } from './ask-checked.ts'

const bound = (path: string, label: string, recordText: string, sign: string, source: string) => ({ path, label, recordText, sign, unit: 'INR (Indian rupee), whole units', asOf: '2026-12-15T18:53:00.000Z', source })
const INTERNAL = /Record\b|whole units|Indian rupee\)|ledger|qedCalculations|position\.|cashFlow\.|instruments\[|rates\.|source:/

describe('a checked figure is one plain line', () => {
  it('found: the figure, then what it is, as the owner asked ("₹1,20,000: found, what your card owes")', () => {
    const lines = [
      figureLine({ text: '₹1,20,000', status: 'found', why: null, bound: bound('position.creditCardOwed', 'Credit card owed', '₹1,20,000', 'owed', 'the ledger balance of that debt') }),
      figureLine({ text: '₹10,000', status: 'found', why: null, bound: bound('qedCalculations.monthlyAfterGoals.goalContributions', 'QED\'s own calculation', '₹10,000', 'calculation', 'QED\'s own calculation from the recorded balances') }),
      figureLine({ text: '₹4,300', status: 'found', why: null, bound: bound('qedCalculations.modelledCardInterestForOneMonth', 'Card interest for one month (QED\'s calculation)', '₹4,300', 'calculation', 'QED\'s own calculation from the recorded balances') }),
      figureLine({ text: '₹5,04,920.71', status: 'found', why: null, bound: bound('position.bankReserve.freeBeyondThat', 'Free in the bank beyond that', '₹5,04,920.71', 'held', 'a ledger balance') }),
      figureLine({ text: '₹6,88,500', status: 'found', why: null, bound: bound('position.bank', 'Bank balance', '₹6,88,500', 'held', 'a ledger balance') }),
      figureLine({ text: '₹17,550', status: 'found', why: null, bound: bound('cashFlow.monthlySpareAfterOutflowsAndInstalments', 'Spare each month after outflows and instalments', '₹17,550', 'flow', 'the household profile and recorded outflows') }),
    ]
    expect(lines).toEqual([
      '₹1,20,000: found, what your card owes',
      '₹10,000: found, QED\'s own calculation from your balances',
      '₹4,300: found, a month\'s interest on your card, QED\'s own calculation',
      '₹5,04,920.71: found, what is free in the bank after what is due',
      '₹6,88,500: found, your bank balance',
      '₹17,550: found, what is spare each month after your spending, bills and instalments',
    ])
    for (const l of lines) expect(l).not.toMatch(INTERNAL)
  })
  it('a record with no name of its own is said by its kind; a figure written differently shows the record\'s own', () => {
    expect(figureLine({ text: '₹1.2 lakh', status: 'found', why: null, bound: bound('position.somethingNew', 'position something new', '₹1,20,000', 'owed', 'the recorded snapshot') })).toBe('₹1.2 lakh: found, an amount you owe, in your records (₹1,20,000)')
  })
  it('not found: why, in plain words and without repeating the figure', () => {
    expect(figureLine({ text: '₹1,300', status: 'not_found', why: '₹1,300 is not in your records or in QED\'s own calculations', bound: null })).toBe('₹1,300: not found, not in your records or in QED\'s own calculations')
    expect(figureLine({ text: '₹1,300', status: 'not_found', why: '₹1,300 is not in your records as INR: the record "Credit card owed" is USD 1,300, a different currency', bound: null }))
      .toBe('₹1,300: not found, not in your records in INR; what your card owes is USD 1,300, a different currency')
    expect(figureLine({ text: '₹1,20,000', status: 'sign', why: '₹1,20,000 is recorded as owed (Credit card owed), but the sentence says the opposite', bound: null }))
      .toBe('₹1,20,000: not found, your records show it as money owed (what your card owes), but the sentence says the opposite')
    expect(figureLine({ text: '₹10,000', status: 'not_found', why: '₹10,000 is a figure in your records, but it is "QED\'s own calculation", not what this sentence is about', bound: null }))
      .toBe('₹10,000: not found, it is QED\'s own calculation from your balances, not what this sentence is about')
    expect(figureLine({ text: '$500', status: 'ambiguous', why: 'the sign in $500 could mean USD or SGD, so it cannot be matched to a record', bound: null }))
      .toBe('$500: not found, its sign could mean USD or SGD, so QED cannot tell which of your figures it is')
  })
})

describe('percentages, comparisons, what was taken out, and sources not in the records', () => {
  it('an example rate is said to be one; a fund\'s past change says where it comes from', () => {
    expect(percentLine({ text: '43%', status: 'found', basis: 'assumption', source: 'an example rate QED uses for credit cards in India when your card\'s own rate is not on record', path: 'rates.card.apr', label: 'Credit card rate (an example rate)' }))
      .toBe('43%: found, but only as an example rate QED uses for credit cards in India when your card\'s own rate is not on record')
    expect(percentLine({ text: '7.3%', status: 'found', basis: 'record', source: 'recorded daily values of this fund (a past change, not a forecast)', path: 'instruments[16].pastYear', label: 'A fund\'s past-year change' }))
      .toBe('7.3%: found, a fund\'s change over the past year, from recorded daily values of this fund (a past change, not a forecast)')
    expect(percentLine({ text: '12%', status: 'not_found', basis: null, source: null, path: null, label: null })).toBe('12%: not found in your records or in QED\'s own calculations')
    expect(COMPARED.verified).toBe('A comparison that holds')
  })
  it('a sentence taken out says why; a source the reply named that is not in the records is said plainly', () => {
    expect(removedLine('₹5,000 is a figure in your records ("Credit card owed"), but the sentence does not say what it is')).toBe('A sentence was taken out: ₹5,000 is a figure in your records ("Credit card owed"), but the sentence does not say what it is.')
    expect(missingSources(1)).toBe('One other source it named is not in your records, so it is not shown.')
    expect(missingSources(2)).toBe('2 other sources it named are not in your records, so they are not shown.')
    expect(plainLine('QED checked 7 dollar figures: 7 found in your records or in its own calculations. It cited 1 record that does not exist (not shown), so treat this reply as partly unsupported. Not checked: dates.'))
      .toBe('QED checked 7 dollar figures: 7 found in your records or in its own calculations. One source it named is not in your records (not shown), so treat this reply as partly unsupported. Not checked: dates.')
    expect(plainLine('It cited 2 records that do not exist (not shown), so treat this reply as partly unsupported.')).toBe('2 sources it named are not in your records (not shown), so treat this reply as partly unsupported.')
    expect(plainLine('Nothing to change.')).toBe('Nothing to change.')
  })
})
