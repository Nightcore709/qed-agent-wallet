/**
 * R17 DF-2: the amount in words under a signed instruction's figure is said in the household's own currency. Until now it was
 * `inrWords` for every household, so a dollar household's goal of USD 500.00 read "five hundred rupees, each time."
 *
 * The line is display only (worked out in the interface from the document's parameters; server/programs.ts hashes `doc`, which
 * carries no such line), so nothing here bears on what is signed. For the rupee the words are `inrWords` unchanged.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { PAPER_CURRENCIES, type Currency } from '../../shared/currency.ts'
import { homeMoneyWords, MINOR_WORD, minorPerUnit, UNIT_ONE, UNITS_WORD } from '../../shared/home-money.ts'
import { inrWords } from '../../shared/money.ts'
import { setHomeCurrency } from '../lib/core.ts'
import { amountInWords, type AuthDoc, boundLine } from './instrument.tsx'

const SUMS = [0, 1, 5, 49, 99, 100, 101, 105, 150, 999, 1_000, 1_001, 1_234, 2_000, 50_000, 50_050, 199_999, 12_345_678, 80_000_000, 99_999_999_999, -150, -80_000_000]
const OTHERS = PAPER_CURRENCIES.filter((c) => c !== 'INR')

describe('a sum in words, in its own currency (shared/home-money.ts homeMoneyWords)', () => {
  it('for whole rupees it is inrWords, byte for byte (lakh and crore)', () => {
    // one rupee is "one rupee" (inrWords says "one rupees"); every other whole sum is inrWords' own words
    for (const p of [...SUMS.filter((x) => x % 100 === 0 && Math.abs(x) !== 100)]) expect(homeMoneyWords(p, 'INR')).toBe(inrWords(p))
    expect(homeMoneyWords(100, 'INR')).toBe('one rupee')
    expect(homeMoneyWords(50_000, 'INR')).toBe('five hundred rupees')
    expect(homeMoneyWords(80_000_000, 'INR')).toBe('eight lakh rupees')
  })

  it('the rupee says its paise, never rounded to the rupee (R17 review: ₹2,500.50 read "two thousand five hundred one rupees")', () => {
    expect(homeMoneyWords(50_050, 'INR')).toBe('five hundred rupees and fifty paise')
    expect(homeMoneyWords(99_950, 'INR')).toBe('nine hundred ninety-nine rupees and fifty paise')
    expect(homeMoneyWords(250_050, 'INR')).toBe('two thousand five hundred rupees and fifty paise')
    expect(homeMoneyWords(25_137, 'INR')).toBe('two hundred fifty-one rupees and thirty-seven paise')
    expect(homeMoneyWords(101, 'INR')).toBe('one rupee and one paisa')
    expect(homeMoneyWords(49, 'INR')).toBe('forty-nine paise')
    expect(homeMoneyWords(-150, 'INR')).toBe('minus one rupee and fifty paise')
    expect(homeMoneyWords(Number.NaN, 'INR')).toBe('')
    expect(homeMoneyWords(1e12 * 100, 'INR')).toBe('')
  })

  it('two-decimal currencies: whole units, then the smaller unit, each by its own name', () => {
    expect(homeMoneyWords(50_000, 'USD')).toBe('five hundred dollars')
    expect(homeMoneyWords(50_050, 'USD')).toBe('five hundred dollars and fifty cents')
    expect(homeMoneyWords(99_950, 'USD')).toBe('nine hundred ninety-nine dollars and fifty cents')
    expect(homeMoneyWords(99_950, 'GBP')).toBe('nine hundred ninety-nine pounds and fifty pence')
    expect(homeMoneyWords(50_050, 'GBP')).toBe('five hundred pounds and fifty pence')
    expect(homeMoneyWords(101, 'USD')).toBe('one dollar and one cent')
    expect(homeMoneyWords(99, 'USD')).toBe('ninety-nine cents')
    expect(homeMoneyWords(1, 'USD')).toBe('one cent')
    expect(homeMoneyWords(0, 'USD')).toBe('zero dollars')
    expect(homeMoneyWords(123_456_789, 'USD')).toBe('one million two hundred thirty-four thousand five hundred sixty-seven dollars and eighty-nine cents')
    expect(homeMoneyWords(100_000_000_000, 'USD')).toBe('one billion dollars')
    expect(homeMoneyWords(-150, 'USD')).toBe('minus one dollar and fifty cents')
    expect(homeMoneyWords(50_000, 'GBP')).toBe('five hundred pounds')
    expect(homeMoneyWords(105, 'GBP')).toBe('one pound and five pence')
    expect(homeMoneyWords(101, 'GBP')).toBe('one pound and one penny')
    expect(homeMoneyWords(250_000, 'EUR')).toBe('two thousand five hundred euros')
    expect(homeMoneyWords(100, 'EUR')).toBe('one euro')
    expect(homeMoneyWords(150, 'AED')).toBe('one dirham and fifty fils')
    expect(homeMoneyWords(39_000, 'AED')).toBe('three hundred ninety dirhams')
    expect(homeMoneyWords(13_000, 'SGD')).toBe('one hundred thirty dollars')
    expect(homeMoneyWords(71_000, 'CNY')).toBe('seven hundred ten yuan')
    expect(homeMoneyWords(5, 'CNY')).toBe('five fen')
    expect(homeMoneyWords(71_000, 'CNH')).toBe('seven hundred ten offshore yuan')
    expect(homeMoneyWords(84_000, 'HKD')).toBe('eight hundred forty Hong Kong dollars')
    expect(homeMoneyWords(100, 'HKD')).toBe('one Hong Kong dollar')
  })

  it('a currency with no smaller unit (the yen) is counted whole: 1,500 is one thousand five hundred yen, not fifteen', () => {
    expect(minorPerUnit('JPY')).toBe(1)
    expect(homeMoneyWords(1_500, 'JPY')).toBe('one thousand five hundred yen')
    expect(homeMoneyWords(1, 'JPY')).toBe('one yen')
    expect(homeMoneyWords(50_000, 'JPY')).toBe('fifty thousand yen')
    for (const p of SUMS) expect(homeMoneyWords(p, 'JPY')).not.toMatch(/ and /)
  })

  it('a currency with three places (the dinar) reads its thousandths as fils: 1.234 is one dinar and two hundred thirty-four fils', () => {
    expect(minorPerUnit('BHD')).toBe(1000)
    expect(homeMoneyWords(1_234, 'BHD')).toBe('one dinar and two hundred thirty-four fils')
    expect(homeMoneyWords(500, 'BHD')).toBe('five hundred fils')
    expect(homeMoneyWords(2_000, 'BHD')).toBe('two dinars')
    expect(homeMoneyWords(1_001, 'BHD')).toBe('one dinar and one fils')
    expect(homeMoneyWords(50_000, 'BHD')).toBe('fifty dinars')
  })

  it('no other currency is ever said in rupees, paise, lakh or crore', () => {
    for (const c of OTHERS) for (const p of SUMS) expect(`${c} ${p}: ${homeMoneyWords(p, c)}`).not.toMatch(/rupee|paise|paisa|lakh|crore/i)
  })

  it('exact, never rounded: the smaller unit is said whenever there is one, and the whole unit whenever there is one', () => {
    for (const c of OTHERS) {
      const unit = minorPerUnit(c)
      for (const p of SUMS.filter((x) => x > 0)) {
        const w = homeMoneyWords(p, c), whole = Math.floor(p / unit), part = p % unit
        const unitSaid = w.includes(` ${whole === 1 ? UNIT_ONE[c] : UNITS_WORD[c]}`)
        expect(`${c} ${p}: ${w} / whole ${unitSaid}`).toBe(`${c} ${p}: ${w} / whole ${whole > 0 || unit === 1}`)
        if (unit > 1) expect(`${c} ${p}: ${w} / part ${/ (cents?|pence|penny|fils|fen)$/.test(w)}`).toBe(`${c} ${p}: ${w} / part ${part > 0}`)
        if (unit > 1 && part > 1) expect(w.endsWith(` ${MINOR_WORD[c]}`)).toBe(true)
      }
    }
  })

  it('a sum that is not a number, or is past the names of the numbers, has no words (the caller writes none)', () => {
    for (const c of OTHERS) { expect(homeMoneyWords(Number.NaN, c)).toBe(''); expect(homeMoneyWords(Number.POSITIVE_INFINITY, c)).toBe('') }
    expect(homeMoneyWords(1e30, 'JPY')).toBe('')
    expect(homeMoneyWords(9_007_199_254_740_000, 'JPY')).toBe('nine quadrillion seven trillion one hundred ninety-nine billion two hundred fifty-four million seven hundred forty thousand yen')
  })
})

describe('the words line of the instruction document (src/ui/instrument.tsx amountInWords)', () => {
  const doc = (params: Record<string, unknown>): AuthDoc => ({ params } as unknown as AuthDoc)
  const as = (c: Currency, params: Record<string, unknown>): string | null => { setHomeCurrency(c); return amountInWords(doc(params)) }
  afterEach(() => setHomeCurrency('INR'))

  it('a rupee household reads its whole figures as it always did, and its paise too', () => {
    expect(as('INR', { amount: 50_000 })).toBe('five hundred rupees, each time.')
    expect(as('INR', { amount: 250_050 })).toBe('two thousand five hundred rupees and fifty paise, each time.')
    expect(as('INR', { capPerBill: 25_137 })).toBe('No bill above two hundred fifty-one rupees and thirty-seven paise.')
    expect(as('INR', { capPerBill: 500_000 })).toBe('No bill above five thousand rupees.')
    expect(as('INR', { plan: { card: 5_000, fd: 2_500, home_loan: 0 } })).toBe('seven thousand five hundred rupees in all.')
    expect(as('INR', { plan: { card: 0 } })).toBeNull()
    expect(as('INR', {})).toBeNull()
  })

  it('a dollar household reads dollars and cents: a goal of USD 500.00 a month, a bill cap of USD 5,000.00', () => {
    expect(as('USD', { amount: 50_000 })).toBe('five hundred dollars, each time.')
    expect(as('USD', { amount: 12_550 })).toBe('one hundred twenty-five dollars and fifty cents, each time.')
    expect(as('USD', { capPerBill: 500_000 })).toBe('No bill above five thousand dollars.')
  })

  it('a pound household reads pounds and pence', () => {
    expect(as('GBP', { amount: 8_100 })).toBe('eighty-one pounds, each time.')
    expect(as('GBP', { amount: 8_105 })).toBe('eighty-one pounds and five pence, each time.')
    expect(as('GBP', { capPerBill: 500_000 })).toBe('No bill above five thousand pounds.')
  })

  it('zero and three decimal places read correctly, and a plan of whole units is counted at the currency\'s own unit', () => {
    expect(as('JPY', { amount: 1_500 })).toBe('one thousand five hundred yen, each time.')
    expect(as('JPY', { plan: { card: 5_000 } })).toBe('five thousand yen in all.')
    expect(as('BHD', { capPerBill: 1_234 })).toBe('No bill above one dinar and two hundred thirty-four fils.')
    expect(as('BHD', { plan: { card: 5 } })).toBe('five dinars in all.')
  })

  it('no household in another currency reads the rupee in this line, and a sum with no words gets no line', () => {
    for (const c of OTHERS) for (const params of [{ amount: 50_000 }, { amount: 12_345_678 }, { capPerBill: 500_000 }, { plan: { card: 5_000 } }]) expect(`${c}: ${as(c, params)}`).not.toMatch(/rupee|paise|lakh|crore/i)
    expect(as('USD', { amount: Number.NaN })).toBeNull()
    expect(as('USD', { capPerBill: 1e40 })).toBeNull()
  })
})

describe('the document\'s bound, exact to the smaller unit (src/ui/instrument.tsx boundLine)', () => {
  const at = Date.UTC(2027, 0, 9, 6, 0)
  const bound = (c: Currency, ceilingPaise: number | null): string => { setHomeCurrency(c); return boundLine({ ceiling: '', ceilingPaise, authority: { expiresAt: at } as AuthDoc['authority'] }) }
  afterEach(() => setHomeCurrency('INR'))

  it('a limit with a smaller unit is never rounded (R17 review: "Not over USD 3,519" above "at most USD 3,519.18")', () => {
    expect(bound('USD', 351_918)).toMatch(/^Not over USD\u00a03,519\.18 before /)
    expect(bound('GBP', 8_105)).toMatch(/^Not over £81\.05 before /)
    expect(bound('INR', 2_000_050)).toMatch(/^Not over ₹20,000\.50 before /)
  })

  it('a whole limit is written whole, and a sell-only document says so', () => {
    expect(bound('USD', 351_900)).toMatch(/^Not over USD\u00a03,519 before /)
    expect(bound('INR', 2_000_000)).toMatch(/^Not over ₹20,000 before /)
    expect(bound('INR', null)).toBe('Sells only. Never buys, never pays anyone.')
  })
})
