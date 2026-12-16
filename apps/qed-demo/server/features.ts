/**
 * What a household may use, said once (R15, D-197; R17, ADR-5 decision 14). The server decides and tells the interface in the
 * session; the interface builds its screens from this and keeps no list of its own. A household whose home currency is not the rupee
 * is offered only what it may use; what is closed is named once, plainly, with its currency, and is neither linked nor asked of the
 * server.
 *
 * Since R17 every answer here is read off ONE table, server/parts-table.ts: the areas the gate closes, the kinds of instruction, the
 * markets an order may name, ideas and the lab. The fields the interface has read since R15 are kept as they were (for each of the
 * eleven home currencies they are equal to what they were, server/parts-differential.r17-access.test.ts); `parts` is the table's
 * own answer for the parts that are not simply open, for the screens to move to.
 */
import { type Currency, nameWithCode } from '../shared/currency.ts'
import type { MoneyMode } from './mode.ts'
import { areaOpen, gateClosedAreas, kindsOpen, ordersOpen, type PartsTold, partsToldTo } from './parts-table.ts'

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
  /**
   * R17: the parts table's answer for a household of this home currency, for the parts of the gate that are not simply open (what a
   * screen would hide): closed (part id to the refusal's code, with its words once) or offered in some countries only. A part not named
   * is open. No screen reads this yet; they read the fields above, which come from the same rows. See `PartsTold` in server/parts-table.ts.
   */
  parts: PartsTold
}

export function featuresOf(home: Currency, mode: MoneyMode = 'paper'): Features {
  return {
    home, homeName: nameWithCode(home), rupeeHome: home === 'INR', closed: gateClosedAreas(home),
    kinds: kindsOpen(home),
    rupeeInstruments: ordersOpen('INR', home), usShares: ordersOpen('USD', home), ideas: areaOpen('ideas', home), lab: areaOpen('lab', home),
    parts: partsToldTo(home, mode), // the session tells what the routes do in THIS installation's money mode (R17 mode lane)
  }
}
