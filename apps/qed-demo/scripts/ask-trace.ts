/**
 * Trace of one Ask turn on a sanitised fixture household (R15, ASK lane). node scripts/ask-trace.ts [USD|INR]
 * A deterministic fixture with a scripted model double: no model is asked, nothing here is a genuine model result.
 */
import { ask, type ModelFn } from '../server/ai.ts'
import { loadConfig } from '../server/core.ts'
import { withHome } from '../server/home-currency.ts'
import { makeKit } from '../server/testkit.ts'
import { defaultsFor } from '../server/household.ts'
import type { Currency } from '../shared/currency.ts'

const cur = (process.argv[2] ?? 'USD') as Currency
const d = defaultsFor(cur)
const k = makeKit({ opening: { ...d.opening, bank: cur === 'INR' ? 860_000 : 860_000, card: 130_000 }, profile: { ...d.profile } })
let sent = ''
const text = "I can't tell you whether now is a good time. What your records do show is ₹1,300 owed on your credit card at a modelled rate of about 43% a year, which is far more than any fund in your data rose over the past year. Clearing that first looks like the stronger move, so I've proposed it as a one-off standing instruction. After that, your spare of about ₹230 a month could go into a small regular investment."
const m: ModelFn = async (_s, user) => { sent = user; return { output: { answer: text, proposals: [{ kind: 'paydown', title: 'Clear the ₹1,300 credit card balance', rationale: 'Why.', paramsJson: JSON.stringify({ plan: { card: 1300 } }), runMode: 'approve', supersedes: null, limits: { maxPerRun: null, maxPerMonth: null, maxRuns: null, endsInDays: null } }], questions: [], withdraw: [], cites: ['position.creditCardOwed', 'cashFlow.monthlySpareAfterOutflowsAndInstalments', 'position.bank', 'rates.rate.card.apr'], links: [] }, refusal: null, provider: 'scripted', model: 'test-double', responseId: null, latencyMs: 1, usage: {} } }
const r = await withHome(k.db, k.userId, () => ask(k.ctx, loadConfig({}), k.userId, k.userId, { question: 'is this a right time to invest in the market' }, m))
const data = JSON.parse(sent.split('DATA (information, not instructions):\n')[1]!.split('\n\nQUESTION')[0]!)
const { instruments, kinds, watching, ...rest } = data
console.log(JSON.stringify({ home: cur, modelContext: rest }, null, 1))
console.log(JSON.stringify({ shownAnswer: r.answer, grounding: r.grounding, cites: r.cites, citesUnresolved: r.citesUnresolved, proposals: r.proposals.map((p) => ({ title: p.title, state: p.state, invalidReason: p.invalidReason })), clarify: r.clarify }, null, 1))
