/**
 * R17 review (item 7): Grow offered a pound household one button, and it opened the China and Hong Kong desk, which refuses every
 * order from a pound household. The desk is now offered only where it takes orders (src/ui/closed.tsx deskOpen). Until the session
 * tells the desk's listing parts (the lead's decision D-a), deskOpen follows the server's parts table; this holds it to that table
 * for every home currency, so the two cannot drift apart unseen. In its own file: the server's table sets the server's source of
 * the home currency when it loads, which no other test here should share.
 */
import { describe, expect, it } from 'vitest'
import { PAPER_CURRENCIES } from '../../shared/currency.ts'
import { listingOpenTo } from '../../server/parts-table.ts'
import { deskOpen } from './closed.tsx'

describe('the China and Hong Kong desk is offered only to a household it takes orders from (deskOpen)', () => {
  it('follows the parts table for every home currency (the mainland route is closed to every household by its own row)', () => {
    for (const home of PAPER_CURRENCIES) expect(`${home}: ${deskOpen({ home })}`).toBe(`${home}: ${listingOpenTo('CNH', home) || listingOpenTo('HKD', home)}`)
  })

  it('a rupee, an offshore-renminbi and a Hong Kong dollar household are offered it; a pound or a dollar household is not', () => {
    expect([deskOpen({ home: 'INR' }), deskOpen({ home: 'CNH' }), deskOpen({ home: 'HKD' })]).toEqual([true, true, true])
    expect([deskOpen({ home: 'GBP' }), deskOpen({ home: 'USD' }), deskOpen({ home: 'CNY' })]).toEqual([false, false, false])
  })
})
