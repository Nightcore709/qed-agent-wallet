/**
 * R15 (D-197): the words a household reads are its own currency's. A dollar, a pound and a Hong Kong dollar household are
 * offered only the kinds of instruction it may use, are told once and plainly about the rest, read its own unit in what it is
 * asked to correct, and never the rupee's name in them. (server/home-money-scan.test.ts holds the scan of the source for the words.)
 */
import { describe, expect, it } from 'vitest'
import { inHomeCurrency } from './home-currency.ts'
import { previewAction } from './owner.ts'
import { HOME_KINDS, kindCatalogue, kindsOffered } from './programs.ts'
import { makeKit } from './testkit.ts'
import { type Currency } from '../shared/currency.ts'
import { homeMinor, homeUnit, homeUnits } from '../shared/home-money.ts'

const HOMES: [Currency, string, string, string][] = [['USD', 'dollars', 'dollar', 'cents'], ['GBP', 'pounds', 'pound', 'pence'], ['HKD', 'Hong Kong dollars', 'Hong Kong dollar', 'cents'], ['EUR', 'euros', 'euro', 'cents'], ['JPY', 'yen', 'yen', 'yen'], ['CNH', 'offshore yuan', 'offshore yuan', 'fen']]

describe('the home currency in words', () => {
  it.each(HOMES)('%s reads %s, one %s, counted in %s', (c, many, one, minor) => {
    expect([homeUnits(c), homeUnit(c), homeMinor(c)]).toEqual([many, one, minor])
    inHomeCurrency(c, () => expect([homeUnits(), homeUnit(), homeMinor()]).toEqual([many, one, minor]))
  })
  it('the rupee reads rupees, rupee, paise, as it always did', () => { expect([homeUnits('INR'), homeUnit('INR'), homeMinor('INR')]).toEqual(['rupees', 'rupee', 'paise']) })
})

describe('the kinds of instruction a household in another currency is offered', () => {
  it('a rupee household is offered every kind and no note', () => {
    const r = kindsOffered('INR')
    expect(r.kinds).toEqual(kindCatalogue())
    expect(r.closedNote).toBeNull()
  })
  it.each(HOMES.map((h) => h[0]))('%s is offered only the kinds it may use, and told once, plainly, that the rest work in rupees only', (c) => {
    const r = kindsOffered(c)
    expect(r.kinds.map((k) => k.kind).sort()).toEqual([...HOME_KINDS].sort())
    for (const k of r.kinds) expect(`${k.label} ${k.blurb}`, k.kind).not.toMatch(/rupee|paise|₹/i)
    expect(r.closedNote).toMatch(/^Other kinds of instruction \(.*invest regularly.*\) work in rupees only, and your home currency is /)
    expect(r.closedNote).not.toMatch(/Buy a fixed rupee amount|Redeem a fixed rupee amount/)
  })
})

describe('what a household is asked to correct names its own unit', () => {
  it.each(HOMES.slice(0, 3))('%s: a payment with no amount says "in %s", not rupees', async (c, many) => {
    const k = makeKit({ profile: { homeCurrency: c } })
    const err = await inHomeCurrency(c, () => previewAction(k.ctx, k.userId, { kind: 'payment', amount: 'x' })).then(() => null, (e: { fields?: Record<string, string>; message?: string }) => e)
    expect(JSON.stringify(err?.fields ?? err?.message)).toContain(`in ${many}`)
    expect(JSON.stringify(err)).not.toMatch(/rupee|₹/i)
  })
})
