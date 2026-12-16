/**
 * R17 (parity faults DF-4, DF-7, DF-8): what a household whose home currency is not the rupee is offered and told.
 *   DF-7  a link or a form that leads to a part the household cannot use is not drawn. Which parts are closed is read from the
 *         features object the session carries (server/features.ts), never from a second list kept in the interface.
 *   DF-4  the limit a new passkey works under is said as a figure only where the figure is in the household's own money.
 *   DF-8  the page that already says "these are India's rules" in its own words does not say it again at its foot.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { setHomeCurrencySource } from '../../shared/home-money.ts'
import { cardsOffered, closedLink, kindOpen, type Features } from './closed.tsx'
import { saysIndiaItself } from './india-rules.tsx'
import { newPasskeyLimitWords } from '../screens/Security.tsx'

const F = (over: Partial<Features>): Features => ({ home: 'INR', homeName: 'Indian rupee (INR)', rupeeHome: true, closed: [], kinds: null, rupeeInstruments: true, usShares: true, ideas: true, lab: true, ...over })
const rupee = F({})
const dollar = F({ home: 'USD', homeName: 'US dollar (USD)', rupeeHome: false, rupeeInstruments: false, usShares: true, kinds: ['goal', 'bills'], ideas: false, lab: false, closed: ['vault', 'desk', 'commerce', 'bounties', 'earn'] })
const pound = F({ ...dollar, home: 'GBP', homeName: 'Pound sterling (GBP)', usShares: false })

describe('DF-7: a link to a part the household cannot use (closedLink)', () => {
  const PARTS = ['/vault', '/vault/treasury', '/vault/mandate', '/settle', '/workspace/desk', '/business/services', '/earn/bounties', '/holdings/lab', '/holdings/idea']

  it('a rupee household is offered every part', () => {
    for (const to of PARTS) expect(closedLink(to, rupee), to).toBe(false)
  })

  it('a dollar and a pound household are offered none of the rupee-only parts', () => {
    for (const f of [dollar, pound]) for (const to of PARTS) expect(closedLink(to, f), `${f.home} ${to}`).toBe(true)
  })

  it('settling up goes through the blockchain wallet, so it closes with the wallet and with nothing else', () => {
    expect(closedLink('/settle', F({ rupeeHome: false, closed: ['vault'] }))).toBe(true)
    expect(closedLink('/settle', F({ rupeeHome: false, closed: ['desk', 'commerce', 'bounties'] }))).toBe(false)
  })

  it('a query or a place on the page does not open a closed part', () => {
    for (const to of ['/vault?tab=x', '/vault#stop', '/settle?with=a', '/business/services#new', '/holdings/idea?proposal=1']) expect(closedLink(to, dollar), to).toBe(true)
  })

  it('a part is matched whole: an address that only begins with its letters is another page', () => {
    for (const to of ['/vaulted', '/settlement', '/business', '/business/servicesx', '/earn', '/holdings', '/holdings/ideas-board', '/workspace', '/']) expect(closedLink(to, dollar), to).toBe(false)
  })

  it('each flag closes its own part only', () => {
    expect(closedLink('/holdings/lab', F({ lab: false }))).toBe(true)
    expect(closedLink('/holdings/idea', F({ lab: false }))).toBe(false)
    expect(closedLink('/holdings/idea', F({ ideas: false }))).toBe(true)
    expect(closedLink('/workspace/desk', F({ closed: ['desk'] }))).toBe(true)
    expect(closedLink('/vault', F({ closed: ['desk'] }))).toBe(false)
  })
})

describe('DF-7: an instruction kind the household may not write is not offered (kindOpen)', () => {
  it('a rupee household may write every kind', () => {
    for (const k of ['invest', 'swp', 'rebalance', 'exit', 'floor', 'split', 'goal', 'bills']) expect(kindOpen(k, rupee), k).toBe(true)
  })

  it('a household in another currency is offered only the kinds the session names', () => {
    for (const k of ['goal', 'bills']) expect(kindOpen(k, dollar), k).toBe(true)
    for (const k of ['invest', 'swp', 'rebalance', 'exit', 'floor', 'split']) expect(kindOpen(k, dollar), k).toBe(false)
  })
})

describe('DF-4: the limit a new passkey works under (newPasskeyLimitWords)', () => {
  afterEach(() => setHomeCurrencySource(() => 'INR'))

  it('a rupee household reads its figure, as before', () => {
    expect(newPasskeyLimitWords({ newPasskeyLimitPaise: 1_000_000, newPasskeyLimitText: '₹10,000' }, true)).toBe('payments above ₹10,000')
  })

  it('a household in another currency reads the figure the server converted, in its own money (server/passkeys.ts newPasskeyLimit)', () => {
    setHomeCurrencySource(() => 'USD')
    expect(newPasskeyLimitWords({ newPasskeyLimitPaise: 10_000, newPasskeyLimitText: 'USD 100' }, false)).toBe('payments above USD 100')
    setHomeCurrencySource(() => 'GBP')
    const said = newPasskeyLimitWords({ newPasskeyLimitPaise: 8_100, newPasskeyLimitText: '£81' }, false)
    expect(said).toBe('payments above £81')
    expect(said).not.toMatch(/₹|rupee/)
  })

  it('with no reference rate the server states no limit: a new passkey approves nothing of a stated size, and no figure is said', () => {
    setHomeCurrencySource(() => 'SGD')
    const said = newPasskeyLimitWords({ newPasskeyLimitPaise: 0, newPasskeyLimitText: 'No limit can be stated because no reference rate is recorded: a new passkey approves nothing of a stated size in its first 24 hours.' }, false)
    expect(said).toBe('any payment of a stated size (no limit can be stated: no reference rate is recorded)')
    expect(said).not.toMatch(/₹|rupee|\d/)
  })

  it('the figure is the server\'s exact words, never rounded up past what is allowed (R17 review)', () => {
    setHomeCurrencySource(() => 'USD')
    expect(newPasskeyLimitWords({ newPasskeyLimitPaise: 999_999, newPasskeyLimitText: 'USD 9,999.99' }, false)).toBe('payments above USD 9,999.99')
    setHomeCurrencySource(() => 'INR')
    expect(newPasskeyLimitWords({ newPasskeyLimitPaise: 1_000_050 }, true)).toBe('payments above ₹10,000.50')
  })

  it('a server that sends no words has not converted the limit: only a rupee household reads a figure, and never a rupee one for another', () => {
    expect(newPasskeyLimitWords({ newPasskeyLimitPaise: 1_000_000 }, true)).toBe('payments above ₹10,000')
    const said = newPasskeyLimitWords({ newPasskeyLimitPaise: 1_000_000 }, false)
    expect(said).toBe('a payment above the limit for a new passkey')
    expect(said).not.toMatch(/₹|rupee|\d/)
  })

  it('no figure from the server is said in words, never as zero or as "NaN"', () => {
    for (const v of [undefined, Number.NaN, Number.POSITIVE_INFINITY]) expect(newPasskeyLimitWords({ newPasskeyLimitPaise: v }, true)).toBe('a payment above the limit for a new passkey')
    expect(newPasskeyLimitWords(undefined, true)).toBe('a payment above the limit for a new passkey')
  })
})

describe('DF-8: one line a page saying these are India\'s rules', () => {
  it('the tax statement and a dispute pack say it themselves, so the foot of the page does not repeat it', () => {
    expect(saysIndiaItself('/tax')).toBe(true)
    expect(saysIndiaItself('/record/act_123/pack')).toBe(true)
  })

  it('every other page carries the one line at its foot', () => {
    for (const p of ['/', '/activity', '/passbook', '/record/act_123', '/record/act_123/pack/print', '/tax/2026', '/security']) expect(saysIndiaItself(p), p).toBe(false)
  })
})

describe('G-WALK W-15: More offers Cards only where cards are offered (cardsOffered reads the session\'s parts)', () => {
  const told = (closed: Record<string, string>, offeredIn: Record<string, readonly string[]>): Features => F({ home: 'USD', rupeeHome: false, parts: { closed, words: {}, offeredIn } } as Partial<Features>)
  it('a dollar household in the United States is offered Cards', () => {
    expect(cardsOffered(told({}, { cards: ['US'] }), 'US')).toBe(true)
  })
  it('a dollar household elsewhere, or with no country on record, is not', () => {
    expect(cardsOffered(told({}, { cards: ['US'] }), 'IN')).toBe(false)
    expect(cardsOffered(told({}, { cards: ['US'] }), undefined)).toBe(false)
  })
  it('a household whose home currency closes the part is not, and a session that tells nothing offers nothing', () => {
    expect(cardsOffered(told({ cards: 'home_currency' }, { cards: ['US'] }), 'US')).toBe(false)
    expect(cardsOffered(F({}), 'US')).toBe(false)
  })
  it('the More page asks it for the Cards row', () => {
    const app = readFileSync(new URL('../app/App.tsx', import.meta.url), 'utf8')
    expect(app).toContain("(to !== '/accounts/cards' || cardsOffered(features, countryOf(session)))")
  })
})
