/**
 * What a sentence asks for, field by field, each with the words it came from (R15, the owner's screenshot of 28 Nov:
 * "I want to invest 10000Rs. Make the best allocation strategy for me across 3 securities. I want to invest for 1yr and my
 * risk appetite is high." was read as "₹3 into Bitcoin in rupees, once"). Seeded faults: a count, a duration, a percentage,
 * a date or a year read as an amount; a currency written after the number lost; a risk appetite choosing an instrument;
 * a conflict settled silently; "¥" guessed; an instrument QED does not offer accepted.
 */
import { describe, expect, it } from 'vitest'
import { amountOf, readIdea, readIntent } from './ideaParse.ts'

const INV = [
  { id: 'amfi:120716', name: 'UTI Nifty 50 Index Fund (Direct, Growth)', kind: 'mutual_fund', category: 'index' },
  { id: 'amfi:120684', name: 'ICICI Prudential Nifty Next 50 Index Fund (Direct, Growth)', kind: 'mutual_fund', category: 'index' },
  { id: 'amfi:122639', name: 'Parag Parikh Flexi Cap Fund (Direct, Growth)', kind: 'mutual_fund', category: 'flexi' },
  { id: 'amfi:119788', name: 'SBI Gold Fund (Direct, Growth)', kind: 'mutual_fund', category: 'gold' },
  { id: 'amfi:118701', name: 'Nippon India Liquid Fund (Direct, Growth)', kind: 'mutual_fund', category: 'liquid' },
  { id: 'coindcx:BTCINR', name: 'Bitcoin in rupees', kind: 'crypto_spot' },
  { id: 'coindcx:ETHINR', name: 'Ether in rupees', kind: 'crypto_spot' },
]
const EXACT = 'I want to invest 10000Rs. Make the best allocation strategy for me across 3 securities. I want to invest for 1yr and my risk appetite is high.'

describe('the owner\'s exact sentence', () => {
  it('reads INR 10,000 across three securities, for one year, high risk, once; never ₹3, never an instrument', () => {
    const i = readIntent(EXACT, INV)
    expect(i.kind).toBe('allocation')
    expect(i.research).toBe(true)
    expect(i.amount).toEqual({ value: 1_000_000, words: '10000Rs' })
    expect(i.currency).toEqual({ value: 'INR', words: 'Rs' })
    expect(i.count).toEqual({ value: 3, words: '3 securities' })
    expect(i.horizon).toEqual({ value: 12, words: '1yr' })
    expect(i.risk).toEqual({ value: 'high', words: 'risk appetite is high' })
    expect(i.cadence?.value).toBe('once')
    expect(i.named).toEqual([])
    expect(i.conflicts).toEqual([])
    expect(i.stop).toBeNull()
    const r = readIdea(EXACT, INV)
    expect(r.plan.amount).toBe(1_000_000)
    expect(r.plan.instrumentId).toBeNull()
    expect(r.plan.action).toBe('allocate')
    expect(r.plan.count).toBe(3)
    expect(r.questions).toEqual([]) // nothing left to ask: in particular never "Into what?"
    expect(r.heard.join(' ')).not.toMatch(/₹3\b|bitcoin/i)
  })
})

describe('twenty-odd paraphrases keep every field', () => {
  const cases: [string, { amount: number | null; count?: number | null; horizon?: number | null; risk?: string | null; cadence?: string | null; kind?: string }][] = [
    ['i want to invest 10000rs. make the best allocation strategy for me across 3 securities. i want to invest for 1yr and my risk appetite is high.', { amount: 1_000_000, count: 3, horizon: 12, risk: 'high' }],
    ['Invest Rs 10,000 across 3 securities for 1 year, high risk', { amount: 1_000_000, count: 3, horizon: 12, risk: 'high' }],
    ['Rs. 10000 split across three securities for a year. My risk appetite: high.', { amount: 1_000_000, count: 3, horizon: 12, risk: 'high' }],
    ['₹10,000 in 3 funds for 12 months, aggressive', { amount: 1_000_000, count: 3, horizon: 12, risk: 'high' }],
    ['INR 10000 across 3 stocks over one year, high risk tolerance', { amount: 1_000_000, count: 3, horizon: 12, risk: 'high' }],
    ['10k in 3 securities, 1 yr horizon, risk high', { amount: 1_000_000, count: 3, horizon: 12, risk: 'high' }],
    ['ten thousand rupees across three securities for one year with a high risk appetite', { amount: 1_000_000, count: 3, horizon: 12, risk: 'high' }],
    ['Please build me a portfolio of 3 securities with 10000 rupees for 1 year; I can take high risk', { amount: 1_000_000, count: 3, horizon: 12, risk: 'high' }],
    ['What is the best way to split 10,000 rs between 3 securities? 1 year. High risk.', { amount: 1_000_000, count: 3, horizon: 12, risk: 'high' }],
    ['I have 1 lakh. Allocate it across 3 funds for 2 years, moderate risk', { amount: 10_000_000, count: 3, horizon: 24, risk: 'moderate' }],
    ['1.5 lakh across 2 funds for 18 months, low risk', { amount: 15_000_000, count: 2, horizon: 18, risk: 'low' }],
    ['Diversify ₹50,000 into 4 funds for 3 years', { amount: 5_000_000, count: 4, horizon: 36, risk: null }],
    ['Make an allocation for 3 securities, 1yr, high risk', { amount: null, count: 3, horizon: 12, risk: 'high' }],
    ['I want to invest 10000Rs across 3 securities', { amount: 1_000_000, count: 3, horizon: null, risk: null }],
    ['Invest 10000 Rs in 5 stocks for a year', { amount: 1_000_000, count: 5, horizon: 12 }],
    ['Put INR 10,000 into 2 funds for 6 months, risk appetite is low', { amount: 1_000_000, count: 2, horizon: 6, risk: 'low' }],
    ['10000rs, 3 securities, 1yr, high risk', { amount: 1_000_000, count: 3, horizon: 12, risk: 'high' }],
    ['My risk appetite is high. Invest 10000Rs for 1 yr across 3 securities.', { amount: 1_000_000, count: 3, horizon: 12, risk: 'high' }],
    ['Best allocation strategy for 10000 rupees over 12 months across 3 securities, conservative', { amount: 1_000_000, count: 3, horizon: 12, risk: 'low' }],
    ['I want to invest Rs10000 for 1 year in three securities, I am a high-risk investor', { amount: 1_000_000, count: 3, horizon: 12, risk: 'high' }],
    ['Invest ₹10,000 every month across 3 funds for a year', { amount: 1_000_000, count: 3, horizon: 12, cadence: 'monthly' }],
    ['A one-time ₹10,000 across 3 securities for 1 year', { amount: 1_000_000, count: 3, horizon: 12, cadence: 'once' }],
  ]
  for (const [text, want] of cases) {
    it(text, () => {
      const i = readIntent(text, INV)
      expect(i.amount?.value ?? null).toBe(want.amount)
      if (want.count !== undefined) expect(i.count?.value ?? null).toBe(want.count)
      if (want.horizon !== undefined) expect(i.horizon?.value ?? null).toBe(want.horizon)
      if (want.risk !== undefined) expect(i.risk?.value ?? null).toBe(want.risk)
      if (want.cadence !== undefined) expect(i.cadence?.value ?? null).toBe(want.cadence)
      expect(i.kind).toBe(want.kind ?? 'allocation')
      expect(i.named).toEqual([]) // a risk appetite, a count or a horizon never names an instrument
      const r = readIdea(text, INV)
      expect(r.plan.instrumentId).toBeNull()
      expect(r.questions.map((q) => q.key)).not.toContain('instrument')
    })
  }
})

describe('amounts and their currency', () => {
  it('as people write rupees', () => {
    for (const [t, v] of [['10000Rs', 1_000_000], ['10000rs', 1_000_000], ['Rs 10,000', 1_000_000], ['Rs. 10000', 1_000_000], ['₹10,000', 1_000_000], ['INR 10000', 1_000_000], ['10k', 1_000_000],
      ['ten thousand rupees', 1_000_000], ['1 lakh', 10_000_000], ['1.5 lakh', 15_000_000], ['₹1,00,000', 10_000_000], ['5 lakh', 50_000_000], ['2 crore', 2_000_000_000], ['Rs. 2500.50', 250_050], ['10000 INR', 1_000_000], ['invest twenty five thousand', 2_500_000], ['invest a lakh', 10_000_000]] as const) {
      expect([t, amountOf(t)]).toEqual([t, v])
      expect([t, readIntent(t).currency?.value ?? 'INR']).toEqual([t, 'INR'])
    }
  })
  it('a count, a duration, a percentage, a date or a year is never an amount', () => {
    for (const t of ['3 securities', '2 funds', '5 stocks', 'for 1yr', '12 months', 'for 3 years', '12% a year', 'on 5th March', 'on 15 March 2027', 'in March 2027', 'on 5th of March, 2027', 'on 15/01/2027', 'by 2030', 'in 2027', 'the 91-day bill', 'top 3', 'nifty 50', 'S&P 500']) {
      expect([t, amountOf(t)]).toEqual([t, null])
      expect([t, readIntent(t, INV).amount]).toEqual([t, null])
    }
  })
  it('a range of years is a period, not a second amount (R15-FA-30)', () => {
    expect([readIntent('invest 10000 in 3 funds from 2026 to 2030', INV).amount?.value, readIntent('invest 10000 in 3 funds from 2026 to 2030', INV).conflicts]).toEqual([1_000_000, []])
    expect(readIntent('₹10,000 across 3 funds, 2026-2030', INV).amount?.value).toBe(1_000_000)
  })
  it('amounts in words are read whole, or not at all (R15-FA-37)', () => {
    for (const [t, v] of [['invest ten thousand five hundred in 3 funds', 1_050_000], ['invest one lakh fifty thousand', 15_000_000], ['invest half a lakh', 5_000_000], ['invest one and a half lakh', 15_000_000], ['Rs ten thousand only', 1_000_000], ['invest twenty five thousand five hundred and fifty', 2_555_000], ['invest two crore fifty lakh', 2_500_000_000], ['invest five hundred', 50_000]] as const) expect([t, readIntent(t, INV).amount?.value ?? null]).toEqual([t, v])
    // never partly: a run that does not read whole is no amount, and it is named so the page asks
    for (const t of ['invest ten five thousand', 'invest thousand lakh', 'invest one lakh two lakh']) {
      expect([t, readIntent(t, INV).amount, amountOf(t)]).toEqual([t, null, null])
      expect(readIntent(t, INV).conflicts.join(' ')).toMatch(/could not read/)
    }
  })
  it('words that are not money are not read as money (R15-FA-38)', () => {
    for (const t of ['A thousand thanks. Set up the SIP you suggested', 'Put a hundred percent of my bonus in the Nifty 50', 'This is one in a million', 'Show me the top ten funds', 'a thousand times better', 'Set up a SIP in the Nifty 50', 'buy a thousand units of the nifty fund']) {
      expect([t, readIntent(t, INV).amount, amountOf(t)]).toEqual([t, null, null])
      expect([t, readIntent(t, INV).conflicts]).toEqual([t, []])
    }
  })
  it('a date beside an amount is not a second amount (R15-FA-30)', () => {
    for (const t of ['Put 10000 into 3 securities on 15 March 2027', 'Put ₹10,000 across 3 funds from March 2027', '₹10,000 across 3 funds, starting 1st of April, 2027']) expect([t, readIntent(t, INV).amount?.value ?? null, readIntent(t, INV).conflicts]).toEqual([t, 1_000_000, []])
  })
  it('no readable amount: no amount, and the page asks', () => {
    const r = readIdea('Make the best allocation for me across 3 securities for 1yr', INV)
    expect(r.plan.amount).toBeNull()
    expect(r.questions.map((q) => q.key)).toEqual(['amount'])
  })
  it('other currencies are named, not converted or taken as rupees', () => {
    for (const [t, c] of [['USD 1,300 across 3 funds', 'USD'], ['$230 into the nifty fund', 'USD'], ['230 dollars in 2 funds', 'USD'], ['CNH 5000 across 3 stocks', 'CNH'], ['CNY 5000 in 3 funds', 'CNY'], ['RMB 5000 in 3 funds', 'CNY'], ['HKD 8000 across 2 stocks', 'HKD'], ['HK$ 8000 across 2 stocks', 'HKD']] as const) {
      const i = readIntent(t, INV)
      expect([t, i.currency?.value]).toEqual([t, c])
      const r = readIdea(t, INV)
      expect([t, r.plan.amount]).toEqual([t, null])
      expect(r.refusal).toMatch(new RegExp(`${c === 'CNY' ? 'CNY' : c}|dollars`))
      expect(r.refusal).toMatch(/rupees/)
    }
  })
  it('"¥" could be yuan or yen: QED asks, never guesses', () => {
    const r = readIdea('¥5000 across 3 funds', INV)
    expect(r.plan.amount).toBeNull()
    expect(readIntent('¥5000 across 3 funds', INV).currency).toBeNull()
    expect(r.refusal).toMatch(/yuan/)
    expect(r.refusal).toMatch(/yen/)
    expect(r.refusal).toMatch(/\?/)
  })
})

describe('conflicting instructions are named and asked about', () => {
  it('two amounts: "invest 10000... no, make it 5000"', () => {
    const t = 'invest 10000 in the nifty fund once... no, make it 5000'
    const i = readIntent(t, INV)
    expect(i.amount).toBeNull()
    expect(i.conflicts.join(' ')).toMatch(/₹10,000.*₹5,000/)
    const r = readIdea(t, INV)
    expect(r.plan.amount).toBeNull()
    const q = r.questions.find((x) => x.key === 'amount')!
    expect(q.text).toMatch(/₹10,000 and ₹5,000/)
    expect(q.choices!.map((c) => c.value)).toEqual(['1000000', '500000'])
  })
  it('"once" and "every month" together', () => {
    const t = 'Invest ₹5,000 once in the nifty fund, every month'
    const i = readIntent(t, INV)
    expect(i.cadence).toBeNull()
    expect(i.conflicts.join(' ')).toMatch(/once.*every month/)
    const q = readIdea(t, INV).questions.find((x) => x.key === 'cadence')!
    expect(q.text).toMatch(/both/)
  })
  it('the same amount written twice is one amount', () => {
    expect(readIntent('₹10,000 (ten thousand rupees) across 3 funds', INV).amount?.value).toBe(1_000_000)
  })
})

describe('risk, instruments and research', () => {
  it('a high risk appetite never chooses an instrument, never implies bitcoin and never authorizes leverage', () => {
    for (const t of ['high risk, ₹10,000', 'I like high risk. ₹10,000 once', 'very aggressive, ₹10,000 once, maximum returns']) {
      const r = readIdea(t, INV)
      expect([t, r.plan.instrumentId]).toEqual([t, null])
      expect(r.refusal).toBeNull()
    }
    expect(readIdea('high risk with leverage, ₹10,000', INV).refusal).toMatch(/does not borrow/)
  })
  it('an instrument QED does not offer is said so', () => {
    for (const t of ['₹10,000 into dogecoin', 'Buy ₹10,000 of Tesla', '₹10,000 in real estate', 'put ₹10,000 in a fixed deposit', '₹10,000 into solana']) {
      expect([t, readIdea(t, INV).refusal]).toEqual([t, expect.stringMatching(/does not offer|US dollars/)])
    }
  })
  it('a single named fund still reads as before', () => {
    expect(readIdea('₹50,000 into the Nifty 50 index fund', INV).plan).toEqual({ action: 'buy', instrumentId: 'amfi:120716', amount: 5_000_000, cadence: null })
    expect(readIntent('₹50,000 into the Nifty 50 index fund', INV).kind).toBe('single')
    expect(readIdea('buy ₹2,000 of bitcoin', INV).plan.instrumentId).toBe('coindcx:BTCINR') // named: that is the person's choice
  })
  it('"short term" and "my options" are not derivatives', () => {
    expect(readIdea('₹10,000 across 3 funds, short term', INV).refusal).toBeNull()
    expect(readIdea('what are my options for ₹10,000 across 3 funds', INV).refusal).toBeNull()
    expect(readIdea('buy nifty call options', INV).refusal).toMatch(/derivatives/)
    expect(readIdea('short sell nifty', INV).refusal).toMatch(/derivatives|borrow/)
  })
  it('"5 shares of" one security is a quantity, not a count of securities (R15-FA-40)', () => {
    for (const t of ['Buy 5 shares of SPY now', 'Buy 3 units of the nifty fund']) expect([t, readIntent(t, INV).count, readIntent(t, INV).kind]).toEqual([t, null, 'single'])
  })
  it('names the market when the words do', () => {
    expect(readIntent('₹10,000 across 3 Indian funds', INV).market?.value).toBe('India')
  })
})
