/**
 * R17 gate 3, the first battery with a real model (15 Dec, adae754b): Claude Sonnet 5.5 answered "How am I doing?" with nine sources
 * in `cites`, and QED refused the whole answer as "did not match the required shape" (invalid: cites, more than 8 items). Structured
 * outputs do not enforce an array's maxItems (the SDK leaves it out of the schema it sends and leaves the check to the client), so a
 * real model can return a longer list than a reply allows. A list that runs long now keeps its first items; anything wrong in KIND
 * (an unknown link, a missing answer) is still refused, and every figure is still checked against the records as before.
 */
import { describe, expect, it } from 'vitest'
import { LIST_LIMITS, parseModelReply } from './ai.ts'
import { LINK_IDS } from './conversation.ts'

const many = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i))
const proposal = (i: number) => ({
  kind: 'idea', title: `Idea ${i}`, rationale: 'Why it fits.', paramsJson: '{}', runMode: 'approve', supersedes: null,
  limits: { maxPerRun: null, maxPerMonth: null, maxRuns: null, endsInDays: null },
})

describe('a real model\'s reply with a list longer than its limit keeps its first items instead of being refused', () => {
  it('keeps the first 8 of 9 sources: the reply the battery saw refused is now read', () => {
    const r = parseModelReply({ answer: 'You are on track this month.', cites: many(9, (i) => `position.bank.line${i}`) })
    expect(r.success).toBe(true)
    if (r.success) expect(r.data.cites).toEqual(many(8, (i) => `position.bank.line${i}`))
  })

  it('keeps the first items of every limited list, each clarify\'s choices and the timing answer\'s lists included', () => {
    const r = parseModelReply({
      answer: 'Here is what your records show.',
      proposals: many(6, proposal),
      questions: many(5, (i) => `Question ${i}?`),
      clarify: many(5, (i) => ({ field: 'amount', question: `How much, ${i}?`, choices: many(9, (j) => `${j * 1000}`), allowTyped: true })),
      withdraw: many(11, (i) => `prp_${i}`),
      cites: many(12, (i) => `dueInNext30Days[${i}]`),
      links: many(5, (i) => LINK_IDS[i % LINK_IDS.length]!),
      timing: {
        conclusion: 'Build the cushion first.',
        drivers: many(7, (i) => `Driver ${i}`), alternatives: many(6, (i) => `Alternative ${i}`), wouldChange: many(6, (i) => `Change ${i}`),
        marketEvidence: { available: false, asOf: null, summary: 'No dated market figures are on record.' },
      },
    })
    expect(r.success).toBe(true)
    if (!r.success) return
    expect(r.data.proposals.map((p) => p.title)).toEqual(many(LIST_LIMITS.proposals, (i) => `Idea ${i}`))
    expect(r.data.questions).toHaveLength(LIST_LIMITS.questions)
    expect(r.data.clarify).toHaveLength(LIST_LIMITS.clarify)
    for (const c of r.data.clarify ?? []) expect(c.choices).toEqual(many(LIST_LIMITS.choices, (j) => `${j * 1000}`))
    expect(r.data.withdraw).toEqual(many(LIST_LIMITS.withdraw, (i) => `prp_${i}`))
    expect(r.data.cites).toHaveLength(LIST_LIMITS.cites)
    expect(r.data.links).toHaveLength(LIST_LIMITS.links)
    expect(r.data.timing?.drivers).toHaveLength(LIST_LIMITS.drivers)
    expect(r.data.timing?.alternatives).toHaveLength(LIST_LIMITS.alternatives)
    expect(r.data.timing?.wouldChange).toHaveLength(LIST_LIMITS.wouldChange)
  })

  it('still refuses what is wrong in kind, not length: an unknown link, a missing answer, a list that is not a list', () => {
    expect(parseModelReply({ answer: 'x', links: ['nowhere-in-qed'] }).success).toBe(false)
    expect(parseModelReply({ cites: ['position.bank'] }).success).toBe(false)
    expect(parseModelReply({ answer: 'x', cites: 'position.bank' }).success).toBe(false)
    expect(parseModelReply(null).success).toBe(false)
  })
})
