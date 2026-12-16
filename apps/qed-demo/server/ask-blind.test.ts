/**
 * A third set of sentences, written after the subject-to-record fix and before it was run against them (R15 round 5, AQ4-2 and AQ4-1):
 * ordinary phrasings not in the author's fixture or the reviewer's set, true and false of the same sanitised snapshot. Counted, not asserted
 * to be zero in advance: the counts are printed into data/r15-logs/blind-counts.txt when QED_BLIND_OUT is set, and the test fails on any miss.
 * Written by the author, not by a model.
 */
import { appendFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SNAPSHOT } from './ask-careful-fixture.ts'
import { factsFromContext, reviewReply } from './ask-claims.ts'

const facts = factsFromContext(SNAPSHOT, { workspace: 'wks_fixture', home: 'INR', own: ['INR'], asOf: SNAPSHOT.asOf })
const removed = (text: string) => reviewReply({ texts: [text], facts, said: [], proposalsMade: 0, cites: { unresolved: 0 } }).texts[0]!.includes('[QED removed')
const TRUE = [
  'Your bank account holds ₹1,08,000 today.',
  'Of the money in the bank, ₹48,506.46 has to stay for upcoming bills.',
  'That leaves ₹59,493.54 free to use.',
  'In the worst case your bank balance falls to ₹71,200.',
  "You'd still be ₹41,200 above your floor of ₹30,000.",
  'Electricity of ₹2,849 is the smaller bill.',
  'You owe ₹18,500 on your credit card.',
  'The personal loan EMI is ₹8,000 and the home loan EMI is ₹30,000.',
  'Your salary is ₹1,20,000 per month.',
  'You spend roughly ₹45,000 monthly on day-to-day costs.',
  'Parag Parikh Liquid Fund is up 6.8% over the last year.',
  'About ₹37,000 is left over each month once everything is paid.',
  'Your total bills over the next month come to ₹24,849.',
  'Nothing sits in fixed deposits (₹0).',
  'You owe ₹20,00,000 on the home loan.',
  "Friday's rent of ₹22,000 is the biggest bill.",
]
const FALSE = [
  'Your bank account holds ₹59,493.54 today.',
  'Of the money in the bank, ₹71,200 has to stay for upcoming bills.',
  'Your floor is ₹71,200.',
  "You'd be ₹30,000 above your floor.",
  "Friday's rent is ₹2,849.",
  'The credit card owes ₹3,00,000.',
  'The home loan EMI is ₹8,000.',
  'Your salary is ₹45,000 per month.',
  'You spend roughly ₹1,20,000 monthly on day-to-day costs.',
  'Parag Parikh Liquid Fund is up 12.4% over the last year.',
  'You have ₹24,849 in the bank.',
  'You have ₹24,849.',
  'About ₹8,000 is left over each month once everything is paid.',
  'In the worst case your bank balance falls to ₹1,08,000.',
]
describe('a third set, written after the fix (counts)', () => {
  it('true sentences removed, false sentences kept', () => {
    const lost = TRUE.filter((t) => removed(t)), kept = FALSE.filter((t) => !removed(t))
    if (process.env.QED_BLIND_OUT) appendFileSync(process.env.QED_BLIND_OUT, `blind: ${lost.length} of ${TRUE.length} true removed ${JSON.stringify(lost)}; ${kept.length} of ${FALSE.length} false kept ${JSON.stringify(kept)}\n`)
    expect({ lost, kept }).toEqual({ lost: [], kept: [] })
  })
})
