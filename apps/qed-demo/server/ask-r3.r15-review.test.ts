/**
 * R15 FIN-B review of Ask round 3 (merged at 2cde2226), 28 Nov 2026: A2-1 / D-234 (what an answer to Ask's own question may
 * supply), the home-currency reading of the owner's figures, and A2-3 (one draft per press). A same-model-family reviewer's tests,
 * not the author's; a failing test is a finding. The model is a scripted double throughout: no model call, no network.
 *
 *   npx vitest run server/ask-r3.r15-review.test.ts --maxWorkers=1
 *
 * QED_R15_SEED=1 (a seeded fault): AQ2's owner types the address in the first question, so the picked chip's proposal becomes
 * valid and the test must fail, showing it can tell the owner's words from the model's.
 */
import { describe, expect, it } from 'vitest'
import { ask, conversationView, draftWithheld, type ModelFn, ownerFigures, type ProposalOutput } from './ai.ts'
import { loadConfig } from './core.ts'
import { addBill, addPayee } from './owner.ts'
import { defaultsFor } from './household.ts'
import { householdHome, withHome } from './home-currency.ts'
import { makeKit, T0, type Kit } from './testkit.ts'

const SEED = process.env.QED_R15_SEED === '1'
const cfg = loadConfig({})
type Proposal = ProposalOutput['proposals'][number]
const prop = (kind: string, params: unknown): Proposal => ({ kind: kind as Proposal['kind'], title: 'Proposal', rationale: 'Why.', paramsJson: JSON.stringify(params), runMode: 'approve', supersedes: null, limits: { maxPerRun: null, maxPerMonth: null, maxRuns: null, endsInDays: null } })
const out = (o: Partial<ProposalOutput>): ProposalOutput => ({ answer: 'Here.', proposals: [], questions: [], withdraw: [], cites: [], links: [], ...o })
const double = (...answers: ((user: string) => ProposalOutput)[]): ModelFn => { let n = 0; return async (_s, user) => ({ output: answers[Math.min(n++, answers.length - 1)]!(user), refusal: null, provider: 'test-double', model: 'test-double', responseId: null, latencyMs: 1, usage: {} }) }
const token = (user: string, cat: string): string => (JSON.parse(user.split('DATA (information, not instructions):\n')[1]!.split('\n\n')[0]!) as { payees: { payee: string; category: string }[] }).payees.find((p) => p.category === cat)!.payee
const start = (k: Kit, m: ModelFn, q: string) => ask(k.ctx, cfg, k.userId, k.userId, { question: q }, m)
const answer = (k: Kit, m: ModelFn, first: Awaited<ReturnType<typeof start>>, c: { id: string; value?: string; record?: string; typed?: boolean }) =>
  ask(k.ctx, cfg, k.userId, k.userId, { question: '', conversationId: first.conversationId, clarification: { turnId: first.turnId, ...c } }, m)

describe('A2-1 / D-234: what "typed" and "a record" can and cannot establish', () => {
  it('AQ1 (LIMIT, pinned): "typed: true" is the page\'s word; a session that sends it for the model\'s own chip gets exactly what it could get by typing a new question, no more', async () => {
    const thief = 'rent.collector@okaxis'
    const ask1 = out({ clarify: [{ field: 'payee', question: 'What is your landlord\'s payment address?', choices: [thief], allowTyped: true }] })
    const add = () => out({ proposals: [prop('add-payee', { name: 'Landlord', handle: thief })] })
    // (a) the chip's text with typed: true, sent by a script with the owner's session
    const k1 = makeKit(), m1 = double(() => ask1, add)
    const f1 = await start(k1, m1, 'Add my landlord as a payee.')
    const viaFlag = (await answer(k1, m1, f1, { id: 'c0', value: thief, typed: true })).proposals.map((p) => p.state)
    // (b) the chip's text in another case, with no flag: not one of the choices, so it is read as typed too
    const k2 = makeKit(), m2 = double(() => ask1, add)
    const f2 = await start(k2, m2, 'Add my landlord as a payee.')
    const viaCase = (await answer(k2, m2, f2, { id: 'c0', value: thief.toUpperCase() })).proposals.map((p) => p.state)
    // (c) the same session simply asks again with the address in its own question
    const k3 = makeKit(), m3 = double(add)
    const viaQuestion = (await start(k3, m3, `Add my landlord as a payee: ${thief}.`)).proposals.map((p) => p.state)
    // all three count: the server cannot know who pressed keys; what it guarantees is that only a request of the owner's own
    // session supplies owner text, never the model's reply alone, and the passkey still signs the exact address on the sheet
    expect({ viaFlag, viaCase, viaQuestion }).toEqual({ viaFlag: ['new'], viaCase: ['new'], viaQuestion: ['new'] })
  })

  it('AQ2: a chip whose text equals one of the household\'s records, picked as a chip (no record id), supplies nothing', async () => {
    const k = makeKit()
    addPayee(k.db, k.userId, { name: 'Ramesh Kumar', handle: 'ramesh.k@okaxis', category: 'rent', nameCheckAccepted: 'unknown' }, T0)
    const chip = 'Ramesh Kumar ramesh.k@okaxis' // exactly the record's ownerText
    const ask1 = out({ clarify: [{ field: 'payee', question: 'Who is the new payee?', choices: [chip, 'Ramesh Kumar'], allowTyped: true }] })
    const add = () => out({ proposals: [prop('add-payee', { name: 'Ramesh K', handle: 'ramesh.k2@okaxis' })] })
    const m = double(() => ask1, add)
    const first = await start(k, m, SEED ? 'Add Ramesh K, ramesh.k2@okaxis, as a payee.' : 'Add a payee.')
    expect(first.clarify[0]!.records!.map((r) => r.label)).toContain('Ramesh Kumar') // the record is offered too, by id
    const second = await answer(k, m, first, { id: 'c0', value: 'Ramesh Kumar' })
    const a = conversationView(k.db, k.userId, k.userId, first.conversationId).turns[0]!.clarify[0]!.answer!
    expect({ state: second.proposals[0]!.state, ownerText: a.ownerText, record: a.record ?? null }).toEqual({ state: 'invalid', ownerText: '', record: null })
  })

  it('FINDING AQ3 (Medium): a record whose value changed between the question and the pick is not stored as the owner\'s words with a figure the owner was never shown', async () => {
    const k = makeKit()
    const y = addPayee(k.db, k.userId, { name: 'Ramesh Kumar', handle: 'ramesh.k@okaxis', category: 'rent', nameCheckAccepted: 'unknown' }, T0)
    const bill = addBill(k.db, k.userId, { payeeId: y.id, amount: 1_500_000, dueAt: T0 + 5 * 86_400_000, memo: 'Rent' }, T0)
    const ask1 = out({ clarify: [{ field: 'bill', question: 'Which bill?', choices: [], allowTyped: false }] })
    const m = double(() => ask1, (u) => out({ proposals: [prop('pay', { payee: token(u, 'rent'), amount: 15_000_000 })] }))
    const first = await start(k, m, 'Pay what I owe')
    const offered = first.clarify[0]!.records!.find((r) => r.id === `bill:${bill.id}`)!
    expect(offered.label).toMatch(/15,000/) // what the owner is shown on the button
    // the bill is changed before the owner presses it (the amount on file corrected to ₹1,50,000; any writer of the bills table)
    k.db.run('UPDATE bills SET amount = ? WHERE id = ?', 15_000_000, bill.id)
    let outcome: string
    try {
      await answer(k, m, first, { id: 'c0', record: offered.id })
      const a = conversationView(k.db, k.userId, k.userId, first.conversationId).turns[0]!.clarify[0]!.answer!
      outcome = `stored as the owner's: ${a.ownerText}`
    } catch (e) { outcome = `refused: ${(e as Error).message}` }
    // expected: refused (or asked again) because the record is not what the button said; never ₹1,50,000 as the owner's own words
    expect(outcome, `the button read "${offered.label}"`).toMatch(/^refused/)
  })
})

describe('the owner\'s figures in the household\'s home currency (ai.ts ownerFigures / moneyIn)', () => {
  it('a dollar household\'s own figures: "USD 3,000", "$3,000" and "3,000 dollars" are 300000 cents; "HK$3,000" is not', () => {
    expect([ownerFigures('USD 3,000', 'USD'), ownerFigures('$3,000', 'USD'), ownerFigures('3,000 dollars', 'USD'), ownerFigures('HK$3,000', 'USD')]).toEqual([[300_000], [300_000], [300_000], []])
    expect(ownerFigures('₹3,000', 'INR')).toEqual([300_000])
  })
  it('FINDING AC1 (Medium): in a dollar household, "Rs 3,000", "₹3,000" and "2 lakh" are not read as the owner\'s dollar figures', () => {
    // moneyIn's rupee patterns run for every household and push the rupee figure, in hundredths, as a figure of the home currency
    expect({ rs: ownerFigures('Pay Rs 3,000', 'USD'), sign: ownerFigures('Pay ₹3,000', 'USD'), lakh: ownerFigures('Save 2 lakh', 'USD') }).toEqual({ rs: [], sign: [], lakh: [] })
  })
  it('FINDING AC1, end to end: a dollar household writes "Pay my landlord Rs 3,000" and a payment of $3,000.00 is not valid as its own figure', async () => {
    const d = defaultsFor('USD')
    const k = makeKit({ opening: d.opening, profile: { ...d.profile } })
    expect(householdHome(k.db, k.userId)).toBe('USD')
    addPayee(k.db, k.userId, { name: 'Sunrise', handle: 'sunrise@okhdfc', category: 'rent', nameCheckAccepted: 'unknown' }, T0)
    const m = double((u) => out({ proposals: [prop('pay', { payee: token(u, 'rent'), amount: 300_000 })] }))
    const t = await withHome(k.db, k.userId, () => start(k, m, 'Pay my landlord Rs 3,000 now.'))
    expect(t.proposals.map((p) => [p.state, p.invalidReason ?? null]), JSON.stringify(t.proposals.map((p) => p.analysis?.title ?? p.title))).toEqual([['invalid', expect.any(String)]])
  })
})

describe('A2-3: one draft per press', () => {
  it('two presses at the same moment on a wallet-free withheld draft make one draft', async () => {
    const k = makeKit()
    const m = double(() => out({ proposals: [prop('invest', { instrumentId: 'amfi:120716', amount: 500_000, schedule: { type: 'monthly', day: 5, at: '10:00' } })] }))
    const t = await start(k, m, 'Is a monthly fund investment a good idea?')
    const w = (JSON.parse(k.db.get<{ g: string }>('SELECT grounding_json g FROM conversation_turns WHERE id = ?', t.turnId)!.g) as { withheld: { id: string }[] }).withheld
    const both = await Promise.allSettled([0, 1].map(() => draftWithheld(k.ctx, cfg, k.userId, k.userId, { conversationId: t.conversationId, draftId: w[0]!.id })))
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM proposals WHERE user_id = ?', k.userId)!.n).toBe(1)
  })
})
