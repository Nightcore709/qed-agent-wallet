/**
 * R17 ACCESS round 2, M3, M4 and the rest of what the table must govern: the table is not the only rule unless every guard READS it.
 *
 * M3. The five guards that stood outside the table (`HOME_KINDS` in server/programs.ts, `usHomeOk` in server/us-money.ts, `deskOpenTo`
 * in server/cn-hk-desk.ts, the rail choice in server/venues.ts, `assertOffered` in server/eligibility.ts) now read the row they
 * describe, and so do the refusals that went by "the rupee" (an order by hand, the stress test, netting, a kind of instruction). Editing a
 * row changes what the server enforces: each proof edits a row, calls the real guard, and puts the row back. Their words are byte-identical
 * (the existing tests compare them); the gate enforces the row's countries.
 *
 * M4. The rule source of `tax` and `fx.exchange` is India.
 */
import { describe, expect, it } from 'vitest'
import { type Currency, PAPER_CURRENCIES } from '../shared/currency.ts'
import { unavailableKinds } from './ai.ts'
import { deskOpenTo } from './cn-hk-desk.ts'
import { AppError } from './core.ts'
import { assertOffered, FX_DESK_OFFER, instrumentOffer } from './eligibility.ts'
import { HOME_KINDS, kindsOffered } from './programs.ts'
import { type Cell, gate, partById, PARTS, requireOpen } from './parts-table.ts'
import { ROUTES as ABROAD_ROUTES } from './abroad.ts'
import { INR_ONLY_REASON } from './home-currency.ts'
import { usHomeOk } from './us-money.ts'
import { PaperRail } from './venues.ts'
import { makeKit } from './testkit.ts'
import { countryWords } from './parts-effect.ts'
import { LEGAL_JURISDICTIONS } from './legal.ts'

const CLOSED: Cell = { open: false, reason: 'rupees-only' }
const OPEN: Cell = { open: true }
function withRow<T>(id: string, patch: { homes?: Partial<Record<Currency, Cell>>; countries?: readonly string[] }, fn: () => T): T {
  const p = partById(id)! as unknown as { homes: Record<Currency, Cell>; modes: { paper: { countries: unknown } } }
  const was = { homes: p.homes, modes: p.modes }
  if (patch.homes) p.homes = { ...p.homes, ...patch.homes } as Record<Currency, Cell>
  if (patch.countries) p.modes = { ...p.modes, paper: { countries: patch.countries } }
  try { return fn() } finally { p.homes = was.homes; p.modes = was.modes }
}
const refusal = (fn: () => unknown): { status: number; code: string; message: string } | null => { try { fn(); return null } catch (e) { if (e instanceof AppError) return { status: e.status, code: e.code, message: e.message }; throw e } }

describe('M3: usHomeOk reads the row of US shares', () => {
  it('for each home currency it is the row\'s cell, and an edit of the row is followed', () => {
    for (const c of PAPER_CURRENCIES) expect(usHomeOk(c), c).toBe(partById('actions.order.us-shares')!.homes[c].open)
    expect(PAPER_CURRENCIES.filter((c) => usHomeOk(c))).toEqual(['INR', 'USD'])
    withRow('actions.order.us-shares', { homes: { EUR: OPEN } }, () => expect(usHomeOk('EUR')).toBe(true))
    withRow('actions.order.us-shares', { homes: { USD: { open: false, reason: 'us-dollars-only' } } }, () => expect(usHomeOk('USD')).toBe(false))
    expect(usHomeOk('EUR')).toBe(false)
  })
})

describe('M3: the kinds of instruction read their rows (programs.ts and the model\'s list)', () => {
  it('kindsOffered, HOME_KINDS and the model\'s unavailable kinds are all read off the rows', () => {
    expect([...HOME_KINDS].sort()).toEqual(['bills', 'goal'])
    expect(kindsOffered('EUR').kinds.map((k) => k.kind).sort()).toEqual(['bills', 'goal'])
    // a kind opened to the euro household: it is offered, it leaves the model's list, and HOME_KINDS shows it
    withRow('programs.kind.sweep', { homes: { EUR: OPEN } }, () => {
      expect(kindsOffered('EUR').kinds.map((k) => k.kind)).toContain('sweep')
      expect(unavailableKinds('EUR').map((u) => u.kind)).not.toContain('sweep')
      expect(unavailableKinds('GBP').map((u) => u.kind)).toContain('sweep')
    })
    // a kind closed to the euro household only
    withRow('programs.kind.goal', { homes: { EUR: CLOSED } }, () => {
      expect(kindsOffered('EUR').kinds.map((k) => k.kind)).not.toContain('goal')
      expect(kindsOffered('GBP').kinds.map((k) => k.kind)).toContain('goal')
      expect(unavailableKinds('EUR').map((u) => u.kind)).toContain('goal')
    })
    expect(kindsOffered('EUR').kinds.map((k) => k.kind).sort()).toEqual(['bills', 'goal'])
  })
})

describe('M3: the China and Hong Kong desk reads the rows of its listings', () => {
  it('deskOpenTo is the row of the listings that settle in that currency; an edit is followed', () => {
    for (const c of PAPER_CURRENCIES) { expect(deskOpenTo(c, 'CNH'), c).toBe(partById('cnhk.listings.cnh')!.homes[c].open); expect(deskOpenTo(c, 'HKD'), c).toBe(partById('cnhk.listings.hkd')!.homes[c].open) }
    expect(PAPER_CURRENCIES.filter((c) => deskOpenTo(c, 'HKD'))).toEqual(['INR', 'HKD'])
    withRow('cnhk.listings.hkd', { homes: { EUR: OPEN } }, () => { expect(deskOpenTo('EUR', 'HKD')).toBe(true); expect(deskOpenTo('EUR', 'CNH')).toBe(false) })
    withRow('cnhk.listings.cnh', { homes: { INR: CLOSED } }, () => { expect(deskOpenTo('INR', 'CNH')).toBe(false); expect(deskOpenTo('INR', 'HKD')).toBe(true) })
    expect(deskOpenTo('USD', 'HKD')).toBe(false)
    // a settlement the table has no row for is closed to every household that is not that currency, and to the rupee household too: nothing the table does not name is open
    expect(deskOpenTo('INR', 'SGD')).toBe(false)
  })
})

describe('M3: the rail choice reads the row of India\'s rails', () => {
  const k = makeKit()
  const rail = new PaperRail(k.db, k.clock)
  it('a household the row is closed to has the one bank transfer whatever rail was asked for; the row decides, not the rupee', () => {
    expect(rail.chooseRail(5_000_000n, 'a@upi', 'upi', 'INR').rail).toBe('upi')
    expect(rail.chooseRail(5_000_000n, 'a@upi', 'upi', 'USD').rail).toBe('transfer')
    withRow('actions.pay.india-rails', { homes: { USD: OPEN } }, () => expect(rail.chooseRail(5_000_000n, 'a@upi', 'upi', 'USD').rail).toBe('upi'))
    withRow('actions.pay.india-rails', { homes: { INR: { open: false, reason: 'one-bank-transfer' } } }, () => expect(rail.chooseRail(5_000_000n, 'a@upi', 'upi', 'INR').rail).toBe('transfer'))
    expect(rail.chooseRail(5_000_000n, 'a@paperbank', 'upi', 'USD').rail).toBe('internal')
  })
})

describe('M3: the offers read the countries of their rows', () => {
  it('assertOffered refuses where the row\'s countries do not include the household\'s, for the exchange, a payment abroad and an instrument, in the same words', () => {
    expect(refusal(() => assertOffered(FX_DESK_OFFER, 'US'))).toMatchObject({ status: 403, code: 'not_offered_here' })
    expect(refusal(() => assertOffered(FX_DESK_OFFER, 'IN'))).toBeNull()
    expect(FX_DESK_OFFER.offeredIn).toEqual(['IN'])
    const route = ABROAD_ROUTES[0]!
    expect(route.offer.offeredIn).toEqual(['IN'])
    const fund = instrumentOffer({ id: 'amfi:1', kind: 'mutual_fund', venue: 'paper-mf', name: 'A fund', tradable: true })
    expect(fund.offeredIn).toEqual(['IN'])
    // the countries of the row are what is enforced
    withRow('fx.exchange', { countries: ['IN', 'US'] }, () => { expect(refusal(() => assertOffered(FX_DESK_OFFER, 'US'))).toBeNull(); expect(refusal(() => assertOffered(FX_DESK_OFFER, 'UK'))).toMatchObject({ code: 'not_offered_here' }) })
    withRow('abroad.pay', { countries: ['US'] }, () => { expect(refusal(() => assertOffered(route.offer, 'IN'))).toMatchObject({ code: 'not_offered_here' }); expect(refusal(() => assertOffered(route.offer, 'US'))).toBeNull() })
    withRow('actions.order.funds', { countries: ['IN', 'SG'] }, () => expect(refusal(() => assertOffered(fund, 'SG'))).toBeNull())
    withRow('actions.order.shares', { countries: ['IN', 'SG'] }, () => expect(refusal(() => assertOffered(instrumentOffer({ id: 'nse:X', kind: 'equity', venue: 'paper-exchange', name: 'X', tradable: true } as never), 'SG'))).toBeNull())
    withRow('actions.order.us-shares', { countries: ['IN', 'SG'] }, () => expect(refusal(() => assertOffered(instrumentOffer({ id: 'us:X', kind: 'equity', venue: 'paper-us-exchange', name: 'X', tradable: true } as never), 'SG'))).toBeNull())
    expect(refusal(() => assertOffered(FX_DESK_OFFER, 'UK'))).toMatchObject({ code: 'not_offered_here' })
    // the words are the same as ever: the offer's name, who it is offered to, where this household is, and what real money would need
    expect(refusal(() => assertOffered(FX_DESK_OFFER, 'US'))!.message).toMatch(/^The paper FX desk is offered, on paper, only to households in India; this household is in the United States\. With real money in the United States, /)
  })
})

describe('M3: the other refusals that went by "the rupee" read their rows too', () => {
  it('requireOpen refuses by the row\'s own reason, status, code and words, and follows an edit', () => {
    expect(refusal(() => requireOpen('lab.stress-test', 'USD'))).toEqual({ status: 409, code: 'rupees_only', message: INR_ONLY_REASON('USD', 'The household stress test') })
    expect(refusal(() => requireOpen('lab.stress-test', 'INR'))).toBeNull()
    expect(refusal(() => requireOpen('programs.kind.invest', 'EUR'))!.message).toBe(INR_ONLY_REASON('EUR', 'An instruction of the kind "invest"'))
    withRow('lab.stress-test', { homes: { USD: OPEN } }, () => expect(refusal(() => requireOpen('lab.stress-test', 'USD'))).toBeNull())
    withRow('lab.stress-test', { homes: { INR: CLOSED } }, () => expect(refusal(() => requireOpen('lab.stress-test', 'INR'))).toMatchObject({ status: 409, code: 'rupees_only' }))
    expect(() => requireOpen('no-such-row', 'INR')).toThrow(/no such row|no part/i)
  })
})

describe('M3 and round 3 M-A: the gate enforces the countries of a row, in the words the old code answered', () => {
  const at = (id: string, country: string, home: Currency = 'INR', request = true) => gate(id, true, { home: () => home, country: () => country, words: countryWords, ...(request ? { request: true as const } : {}) })
  /** The sentence the exchange's own offer answered before the table: written out as it was, offered in India only, through the one function that words a refusal. */
  const oldFxWords = (country: string): string => { try { assertOffered({ id: 'paper-fx-desk', name: 'The paper FX desk', capability: 'C4', offeredIn: ['IN'], basedIn: 'IN', integration: { status: 'paper', dependency: 'x' } }, country) } catch (e) { return (e as Error).message } throw new Error('offered') }
  it('the exchange is refused to a household elsewhere with the offer\'s own sentence, real-money clause and all, byte for byte, for every country', () => {
    expect(at('fx.exchange', 'IN')).toBeNull()
    for (const j of LEGAL_JURISDICTIONS.filter((x) => x !== 'IN')) {
      const r = at('fx.exchange', j)!
      expect([j, r.status, r.code, r.message]).toEqual([j, 403, 'not_offered_here', oldFxWords(j)])
      expect(r.message).toMatch(/With real money in /)
    }
  })
  it('a payment abroad is not refused by country at the gate: its refusal is worded by the route of the payee, and the handler asks assertOffered of the same row; where an effect is asked it is refused', () => {
    for (const j of LEGAL_JURISDICTIONS) expect(at('abroad.pay', j), j).toBeNull()
    expect(at('abroad.pay', 'US', 'INR', false)).toMatchObject({ status: 403, code: 'not_offered_here' })
    expect(partById('abroad.pay')!.countryBy).toBe('handler')
    // the only parts a country limits (the card programme too, to the United States: R17 CARDS, the review of 10 Dec, M4)
    expect(PARTS.filter((p) => p.by === 'gate' && !p.noRoute && p.modes.paper.countries !== 'all').map((p) => p.id)).toEqual(['fx.exchange', 'abroad.pay', 'cards'])
    // a part offered everywhere is never refused for a country, whatever the country
    for (const p of PARTS.filter((x) => x.by === 'gate' && !x.noRoute && x.modes.paper.countries === 'all' && !x.openOnlyIn /* R17 mode lane: operators.permits is closed by the money mode, not by a country */ && !PAPER_CURRENCIES.some((c) => !x.homes[c].open))) for (const j of ['IN', 'US', 'UK', 'EU', 'SG', 'AE', 'ZZ']) expect(at(p.id, j), `${p.id} ${j}`).toBeNull()
    // the home currency is asked first: a dollar household in the United States is told the part works in rupees only
    expect(at('abroad.pay', 'US', 'USD')).toMatchObject({ status: 409, code: 'rupees_only' })
  })
  it('the country is read only for a part that is offered in some countries only, and only for a request with a session', () => {
    let reads = 0
    const who = { home: () => 'INR' as const, country: () => { reads++; return 'IN' } }
    gate('home', true, who); gate('fx.exchange', false, who)
    expect(reads).toBe(0)
    gate('fx.exchange', true, who)
    expect(reads).toBe(1)
  })
  it('an edit of the row\'s countries changes the gate (the generic sentence for a part with no offer)', () => {
    withRow('goals', { countries: ['IN'] }, () => { expect(at('goals', 'US')).toMatchObject({ status: 403, code: 'not_offered_here' }); expect(at('goals', 'IN')).toBeNull() })
    withRow('fx.exchange', { countries: ['IN', 'US'] }, () => expect(at('fx.exchange', 'US')).toBeNull())
    expect(at('goals', 'US')).toBeNull()
  })
})

describe('M4: the rule source of the tax statement and the exchange is India', () => {
  it('`tax` is India\'s Income-tax Act statement and `fx.exchange` counts India\'s remittance ceiling: both are marked IN', () => {
    expect(partById('tax')!.ruleSource).toBe('IN')
    expect(partById('fx.exchange')!.ruleSource).toBe('IN')
    expect(PARTS.filter((p) => p.ruleSource === 'IN').map((p) => p.id).sort()).toEqual(['abroad.pay', 'actions.order.funds', 'actions.order.government-securities', 'actions.pay.india-rails', 'fx.exchange', 'tax'])
  })
})
