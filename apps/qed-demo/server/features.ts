/**
 * What a household may use, said once (R15, D-197). The server decides (its refusals, home-currency.ts RUPEE_ONLY_AREAS and
 * programs.ts HOME_KINDS) and tells the interface in the session; the interface builds its screens from this and keeps no list of
 * its own. A household whose home currency is not the rupee is offered only what it may use; what is closed is named once, plainly,
 * with its currency, and is neither linked nor asked of the server.
 */
import { type Currency, nameWithCode } from '../shared/currency.ts'
import { RUPEE_ONLY_AREAS, RUPEE_ONLY_READ_AREAS } from './home-currency.ts'
import { HOME_KINDS, kindCatalogue } from './programs.ts'
import { usHomeOk } from './us-money.ts'

export interface Features {
  home: Currency
  /** "US dollar (USD)": the household's own currency, named once in the sentence that says a part is closed. */
  homeName: string
  rupeeHome: boolean
  /** The /api areas that work in rupees only and are closed to this household (empty for a rupee household). */
  closed: string[]
  /** The kinds of instruction it may write; null for a rupee household, which may write every kind. */
  kinds: string[] | null
  /** Rupee instruments (funds, shares, coins, bills) can be bought and sold only by a rupee household. */
  rupeeInstruments: boolean
  /** US shares can be bought with US dollars by a rupee or a US-dollar household. */
  usShares: boolean
  /** Test an idea, the Portfolio lab and what they read are closed. */
  ideas: boolean
  lab: boolean
}

export function featuresOf(home: Currency): Features {
  const rupee = home === 'INR'
  const closed = rupee ? [] : [...new Set([...RUPEE_ONLY_AREAS, ...RUPEE_ONLY_READ_AREAS])]
  return {
    home, homeName: nameWithCode(home), rupeeHome: rupee, closed,
    kinds: rupee ? null : kindCatalogue().map((k) => k.kind as string).filter((k) => HOME_KINDS.has(k)),
    rupeeInstruments: rupee, usShares: usHomeOk(home), ideas: rupee, lab: rupee,
  }
}
