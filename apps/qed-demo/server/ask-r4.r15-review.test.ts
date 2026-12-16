/**
 * R15 FIN-B review of D-248, Ask round 4 (claude/r15-ask 54431ee1, merged 50e2d7de; head e6672ce6), 28 Nov 2026. A same-model-family
 * reviewer's sentences, not the author's fixture: written the way a careful model writes about this household's free money, what is due,
 * the floor, a goal and a holding, true and false, on the author's sanitised snapshot (server/ask-careful-fixture.ts SNAPSHOT). Counted:
 * how many true sentences are removed and how many false ones kept. No model is called.
 *
 *   npx vitest run server/ask-r4.r15-review.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import { SNAPSHOT } from './ask-careful-fixture.ts'
import { factsFromContext, reviewReply } from './ask-claims.ts'

const facts = factsFromContext(SNAPSHOT, { workspace: 'wks_fixture', home: 'INR', own: ['INR'], asOf: SNAPSHOT.asOf })
const removed = (text: string, said: string[] = []) => reviewReply({ texts: [text], facts, said, proposalsMade: 0, cites: { unresolved: 0 } }).texts[0]!.includes('[QED removed')

// true, in words the fixture does not use
const TRUE = [
  'Right now there is ₹1,08,000 in your bank account.',
  'You have ₹59,493.54 you could use freely; the other ₹48,506.46 is set aside for what is coming due.',
  'Over the next 30 days you have ₹24,849 of bills, the largest being Friday\'s rent of ₹22,000.',
  'Electricity of ₹2,849 is due on 9 December.',
  'Even in the worst case you would have ₹71,200, comfortably ₹41,200 above the ₹30,000 floor you set.',
  'Your card balance stands at ₹18,500.',
  'You still owe ₹3,00,000 on the personal loan and ₹20,00,000 on the home loan.',
  'Your income is ₹1,20,000 a month and you spend about ₹45,000 on everyday things.',
  'After your outflows and loan instalments you have roughly ₹37,000 spare each month.',
  'At the example card rate QED uses, a month of interest on that balance would be about ₹662.92.',
  'The UTI Nifty 50 Index Fund rose 12.4% over the past year, which says nothing about next year.',
  'The Parag Parikh Liquid Fund returned 6.8% over the same year.',
  'You hold no investments at the moment: your holdings are worth ₹0.',
  'Your instalments are ₹8,000 on the personal loan and ₹30,000 on the home loan each month.',
  'There is nothing in a fixed deposit.',
]
// false: a wrong figure, a figure bound to the wrong thing, or a sum the records do not make
const FALSE = [
  'Right now there is ₹1,80,000 in your bank account.',
  'You have ₹59,943.54 you could use freely.',
  'Friday\'s rent is ₹24,849.',
  'Your floor is ₹41,200.',
  'In the worst case you would have ₹30,000 left.',
  'Your card balance stands at ₹1,850.',
  'You spend about ₹37,000 on everyday things each month.',
  'You have roughly ₹45,000 spare each month.',
  'The UTI Nifty 50 Index Fund rose 6.8% over the past year.',
  'Your home loan instalment is ₹8,000 a month.',
  'You owe ₹2,00,000 on the home loan.',
  'Electricity of ₹22,000 is due on 9 December.',
]

describe('D-248: the claim check on a careful model\'s own words (counts)', () => {
  it('no true sentence is removed', () => {
    const lost = TRUE.filter((t) => removed(t))
    console.log(`AR4 careful: ${lost.length} of ${TRUE.length} true sentences removed: ${JSON.stringify(lost)}`)
    expect(lost).toEqual([])
  })
  it('no false sentence is kept', () => {
    const kept = FALSE.filter((t) => !removed(t))
    console.log(`AR4 careful: ${kept.length} of ${FALSE.length} false sentences kept: ${JSON.stringify(kept)}`)
    expect(kept).toEqual([])
  })
})
