/**
 * How many TRUE sentences of the careful-answers fixture Ask's claim check removes, without a model (R15, round 4).
 *   node scripts/ask-careful-measure.ts [path to an ask-claims module, default ../server/ask-claims.ts]
 * Pass an older copy of server/ask-claims.ts to measure it (the "before"). Deterministic: the fixture is written by the author.
 */
import { SNAPSHOT, TRUE_ANSWERS, WRONG_ANSWERS } from '../server/ask-careful-fixture.ts'

const mod = await import(process.argv[2] ?? '../server/ask-claims.ts') as typeof import('../server/ask-claims.ts')
const facts = mod.factsFromContext(SNAPSHOT, { workspace: 'wks_fixture', home: 'INR', own: ['INR'], asOf: SNAPSHOT.asOf })
const review = (text: string, said: string[] = []) => mod.reviewReply({ texts: [text], facts, said, proposalsMade: 0, cites: { unresolved: 0 } })
const split = (t: string): string[] => t.split(/(?<=[.!?])\s+/).filter(Boolean)
let sentences = 0, removed = 0, answersWithRemoval = 0
const lost: string[] = []
for (const a of TRUE_ANSWERS) {
  const r = review(a.answer, a.said ?? [])
  const n = (r.texts[0]!.match(/\[QED removed a sentence/g) ?? []).length
  sentences += split(a.answer).length; removed += n
  if (n) { answersWithRemoval++; for (const x of r.review.removed) lost.push(`${a.question} => ${x.text}`) }
}
const wrongKept = WRONG_ANSWERS.filter((w) => !/\[QED removed a sentence/.test(review(w.answer).texts[0]!)).map((w) => w.answer)
console.log(JSON.stringify({ module: process.argv[2] ?? '../server/ask-claims.ts', answers: TRUE_ANSWERS.length, trueSentences: sentences, trueSentencesRemoved: removed, answersWithARemoval: answersWithRemoval, wrongSentences: WRONG_ANSWERS.length, wrongSentencesKept: wrongKept.length, lost, wrongKept }, null, 1))
