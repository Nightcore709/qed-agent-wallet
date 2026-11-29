/**
 * What an answer to one of Ask's own questions may supply (D-209, D-234; R15 round 3). A choice offered in a question is the model's
 * own text: picking it records QED's suggestion chosen by the owner and never counts as text the owner typed. A field that must come
 * from the owner (an address, an amount, a currency, a date) is satisfied only by text the owner typed or by one of the owner's own
 * records chosen by its id. Deterministic tests with a scripted double: no model is called.
 */
import { describe, expect, it } from 'vitest'
import { ask, conversationView, type ModelFn, type ProposalOutput } from './ai.ts'
import { loadConfig } from './core.ts'
import { addBill, addPayee } from './owner.ts'
import { defaultsFor, DEFAULT_OPENING, openHousehold } from './household.ts'
import { withHome } from './home-currency.ts'
import { makeKit, T0, type Kit } from './testkit.ts'

const cfg = loadConfig({})
type Proposal = ProposalOutput['proposals'][number]
const prop = (kind: string, params: unknown): Proposal => ({ kind: kind as Proposal['kind'], title: 'Proposal', rationale: 'Why.', paramsJson: JSON.stringify(params), runMode: 'approve', supersedes: null, limits: { maxPerRun: null, maxPerMonth: null, maxRuns: null, endsInDays: null } })
const out = (o: Partial<ProposalOutput>): ProposalOutput => ({ answer: 'Here.', proposals: [], questions: [], withdraw: [], cites: [], links: [], ...o })
const double = (...answers: ((user: string) => ProposalOutput)[]): ModelFn => { let n = 0; return async (_s, user) => ({ output: answers[Math.min(n++, answers.length - 1)]!(user), refusal: null, provider: 'test-double', model: 'test-double', responseId: null, latencyMs: 1, usage: {} }) }
const token = (user: string, cat: string): string => (JSON.parse(user.split('DATA (information, not instructions):\n')[1]!.split('\n\n')[0]!) as { payees: { payee: string; category: string }[] }).payees.find((p) => p.category === cat)!.payee
const start = (k: Kit, m: ModelFn, q: string) => ask(k.ctx, cfg, k.userId, k.userId, { question: q }, m)
const answer = (k: Kit, m: ModelFn, first: Awaited<ReturnType<typeof start>>, c: { id: string; value?: string; record?: string; typed?: boolean }) =>
  ask(k.ctx, cfg, k.userId, k.userId, { question: '', conversationId: first.conversationId, clarification: { turnId: first.turnId, ...c } }, m)

describe('a picked model-offered choice never validates what the owner must supply', () => {
  it('an address: an add-payee whose address the model offered and the owner picked is invalid; the one the owner typed is valid', async () => {
    const addr = 'rent.collector@okaxis'
    const k = makeKit()
    const ask1 = out({ answer: 'Which address?', clarify: [{ field: 'address', question: 'What is the address?', choices: [addr], allowTyped: true }] })
    const add = () => out({ proposals: [prop('add-payee', { name: 'Landlord', handle: addr })] })
    const m = double(() => ask1, add, () => ask1, add)
    const first = await start(k, m, 'Add my landlord as a payee')
    expect((await answer(k, m, first, { id: 'c0', value: addr })).proposals[0]!.state).toBe('invalid')
    const k2 = makeKit(), m2 = double(() => ask1, add)
    const f2 = await start(k2, m2, 'Add my landlord as a payee')
    expect((await answer(k2, m2, f2, { id: 'c0', value: `it is ${addr}` })).proposals[0]!.state).toBe('new')
  })
  it('an amount: a payment of an amount the model offered and the owner picked is invalid, in plain words; a typed amount is valid', async () => {
    const mk = () => { const k = makeKit(); addPayee(k.db, k.userId, { name: 'Sunrise', handle: 'sunrise@okhdfc', category: 'rent', nameCheckAccepted: 'unknown' }, T0); return k }
    const ask1 = out({ clarify: [{ field: 'amount', question: 'How much?', choices: ['₹9,000'], allowTyped: true }] })
    const pay = (u: string) => out({ proposals: [prop('pay', { payee: token(u, 'rent'), amount: 900_000 })] })
    const k = mk(), m = double(() => ask1, pay)
    const first = await start(k, m, 'Pay my rent')
    const picked = await answer(k, m, first, { id: 'c0', value: '₹9,000' })
    expect(picked.proposals[0]).toMatchObject({ state: 'invalid', invalidReason: expect.stringMatching(/Type the amount yourself: QED does not take an amount it suggested as yours/) })
    const k2 = mk(), m2 = double(() => ask1, pay)
    const f2 = await start(k2, m2, 'Pay my rent')
    expect((await answer(k2, m2, f2, { id: 'c0', value: '₹9,000 please' })).proposals[0]!.state).toBe('new')
  })
  it('a currency: a figure in a currency the model offered and the owner picked is not an amount the owner wrote', async () => {
    const d = defaultsFor('USD')
    const k = makeKit({ opening: d.opening, profile: { ...d.profile } })
    const ask1 = out({ clarify: [{ field: 'currency', question: 'Which currency and amount?', choices: ['USD 3,000'], allowTyped: true }] })
    const goal = () => out({ proposals: [prop('goal', { name: 'Holiday', target: 300_000, date: '2027-03-31' })] })
    const m = double(() => ask1, goal)
    const first = await withHome(k.db, k.userId, () => start(k, m, 'Save for a holiday by 31 March 2027'))
    const picked = await withHome(k.db, k.userId, () => answer(k, m, first, { id: 'c0', value: 'USD 3,000' }))
    expect(picked.proposals[0]).toMatchObject({ state: 'invalid', invalidReason: expect.stringMatching(/Type the amount yourself/) })
    const k2 = makeKit({ opening: d.opening, profile: { ...d.profile } }), m2 = double(() => ask1, goal)
    const f2 = await withHome(k2.db, k2.userId, () => start(k2, m2, 'Save for a holiday by 31 March 2027'))
    expect((await withHome(k2.db, k2.userId, () => answer(k2, m2, f2, { id: 'c0', value: 'USD 3,000' + ' typed by me' }))).proposals[0]!.state).toBe('new')
  })
  it('a date: a goal date the model offered and the owner picked is invalid; one the owner typed is valid', async () => {
    const ask1 = out({ clarify: [{ field: 'date', question: 'By when?', choices: ['31 March 2027'], allowTyped: true }] })
    const goal = () => out({ proposals: [prop('goal', { name: 'Holiday', target: 500_000, date: '2027-03-31' })] })
    const k = makeKit(), m = double(() => ask1, goal)
    const first = await start(k, m, 'Save ₹5,000 for a holiday')
    expect((await answer(k, m, first, { id: 'c0', value: '31 March 2027' })).proposals[0]).toMatchObject({ state: 'invalid', invalidReason: expect.stringMatching(/Type the date yourself/) })
    const k2 = makeKit(), m2 = double(() => ask1, goal)
    const f2 = await start(k2, m2, 'Save ₹5,000 for a holiday')
    expect((await answer(k2, m2, f2, { id: 'c0', value: 'by 31 March 2027' })).proposals[0]!.state).toBe('new')
  })
})

describe('a choice built from the owner\'s own record', () => {
  const setup = () => {
    const k = makeKit()
    const y = addPayee(k.db, k.userId, { name: 'Ramesh Kumar', handle: 'ramesh.k@okaxis', category: 'rent', nameCheckAccepted: 'unknown' }, T0)
    addBill(k.db, k.userId, { payeeId: y.id, amount: 1_500_000, dueAt: T0 + 5 * 86_400_000, memo: 'Rent' }, T0)
    return { k, payeeId: y.id }
  }
  it('QED offers the household\'s payees and bills by id; picking one stores the record\'s value, not the model\'s wording, and validates what it supplies', async () => {
    const { k, payeeId } = setup()
    const ask1 = out({ clarify: [{ field: 'bill', question: 'Which bill?', choices: ['the model\'s wording of a bill ₹99,999'], allowTyped: false }] })
    const pay = (u: string) => out({ proposals: [prop('pay', { payee: token(u, 'rent'), amount: 1_500_000 })] })
    const m = double(() => ask1, pay)
    const first = await start(k, m, 'Pay what I owe')
    const records = first.clarify[0]!.records!
    expect(records.map((r) => r.id)).toEqual(expect.arrayContaining([`bill:${k.db.get<{ id: string }>('SELECT id FROM bills WHERE user_id = ?', k.userId)!.id}`]))
    const second = await answer(k, m, first, { id: 'c0', record: records.find((r) => r.id.startsWith('bill:'))!.id })
    // the record's value is what is stored and counted: the owner's own bill amount, not the model's wording
    expect(second.proposals[0]!.state).toBe('new')
    const a = conversationView(k.db, k.userId, k.userId, first.conversationId).turns[0]!.clarify[0]!.answer!
    expect(a.value).toMatch(/Ramesh Kumar, ₹15,000/); expect(a.value).not.toMatch(/99,999|model/)
    expect(a).toMatchObject({ typed: false, record: expect.stringMatching(/^bill:/) })
    expect(a.ownerText).toContain('ramesh.k@okaxis')
    expect(payeeId).toBeTruthy()
  })
  it('a record of another household, or one the question did not offer, is refused', async () => {
    const { k } = setup()
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_other', 'other', 'Other', '!', T0)
    openHousehold(k.db, 'usr_other', DEFAULT_OPENING, {}, T0)
    const foreign = addPayee(k.db, 'usr_other', { name: 'Their Landlord', handle: 'theirs@okaxis', category: 'rent', nameCheckAccepted: 'unknown' }, T0)
    const m = double(() => out({ clarify: [{ field: 'payee', question: 'Who?', choices: [], allowTyped: true }] }))
    const first = await start(k, m, 'Pay someone')
    expect(first.clarify[0]!.records!.map((r) => r.id).join()).not.toContain(foreign.id)
    await expect(answer(k, m, first, { id: 'c0', record: `payee:${foreign.id}` })).rejects.toMatchObject({ code: 'invalid', message: 'That record is not one this question offered.' })
    await expect(answer(k, m, first, { id: 'c0', record: 'payee:pye_nope' })).rejects.toMatchObject({ code: 'invalid' })
  })
})

describe('typing the same words as a choice', () => {
  it('text typed in the field counts as typed even when it equals a choice the model offered; a click on that choice does not', async () => {
    const ask1 = out({ clarify: [{ field: 'amount', question: 'How much?', choices: ['₹9,000'], allowTyped: true }] })
    const pay = (u: string) => out({ proposals: [prop('pay', { payee: token(u, 'rent'), amount: 900_000 })] })
    const mk = () => { const k = makeKit(); addPayee(k.db, k.userId, { name: 'Sunrise', handle: 'sunrise@okhdfc', category: 'rent', nameCheckAccepted: 'unknown' }, T0); return k }
    const k = mk(), m = double(() => ask1, pay)
    const first = await start(k, m, 'Pay my rent')
    expect((await answer(k, m, first, { id: 'c0', value: '₹9,000', typed: true })).proposals[0]!.state).toBe('new')
    const k2 = mk(), m2 = double(() => ask1, pay)
    const f2 = await start(k2, m2, 'Pay my rent')
    expect((await answer(k2, m2, f2, { id: 'c0', value: '₹9,000' })).proposals[0]!.state).toBe('invalid')
  })
})

describe('what the owner chose is what the owner was shown (R15 round 4, AQ3)', () => {
  it('a bill whose amount changed since the question is refused in one sentence, asked again with the new amount, and never stored as the old or the new value silently', async () => {
    const k = makeKit()
    const y = addPayee(k.db, k.userId, { name: 'Ramesh Kumar', handle: 'ramesh.k@okaxis', category: 'rent', nameCheckAccepted: 'unknown' }, T0)
    const bill = addBill(k.db, k.userId, { payeeId: y.id, amount: 1_500_000, dueAt: T0 + 5 * 86_400_000, memo: 'Rent' }, T0)
    const m = double(() => out({ clarify: [{ field: 'bill', question: 'Which bill?', choices: [], allowTyped: false }] }), (u) => out({ proposals: [prop('pay', { payee: token(u, 'rent'), amount: 15_000_000 })] }))
    const first = await start(k, m, 'Pay what I owe')
    const shown = first.clarify[0]!.records!.find((r) => r.id === `bill:${bill.id}`)!
    expect(shown.label).toMatch(/₹15,000/)
    k.db.run('UPDATE bills SET amount = ? WHERE id = ?', 15_000_000, bill.id)
    await expect(answer(k, m, first, { id: 'c0', record: shown.id })).rejects.toMatchObject({ code: 'record_changed', message: expect.stringMatching(/^This bill's amount has changed since you were asked: it is now ₹1,50,000(\.00)?\. Choose again\.$/) })
    // nothing was stored as an answer, and the question now shows what the record is now
    const view = conversationView(k.db, k.userId, k.userId, first.conversationId).turns[0]!.clarify[0]!
    expect(view.answer).toBeNull()
    const again = view.records!.find((r) => r.id === shown.id)!
    expect(again.label).toMatch(/₹1,50,000/); expect(again.label).not.toMatch(/₹15,000/)
    // choosing it again, as now shown, is the owner's choice of what they saw
    const second = await answer(k, m, first, { id: 'c0', record: shown.id })
    expect(conversationView(k.db, k.userId, k.userId, first.conversationId).turns[0]!.clarify[0]!.answer!.ownerText).toMatch(/₹1,50,000/)
    expect(second.proposals).toHaveLength(1)
  })
  it('a payee whose address changed since the question is refused too', async () => {
    const k = makeKit()
    const y = addPayee(k.db, k.userId, { name: 'Ramesh Kumar', handle: 'ramesh.k@okaxis', category: 'rent', nameCheckAccepted: 'unknown' }, T0)
    const m = double(() => out({ clarify: [{ field: 'payee', question: 'Who?', choices: [], allowTyped: true }] }))
    const first = await start(k, m, 'Pay someone')
    k.db.run('UPDATE payees SET handle = ? WHERE id = ?', 'ramesh.new@okaxis', y.id)
    await expect(answer(k, m, first, { id: 'c0', record: `payee:${y.id}` })).rejects.toMatchObject({ code: 'record_changed', message: expect.stringMatching(/^This payee has changed since you were asked: it is now Ramesh Kumar \(ramesh\.new@okaxis\)\. Choose again\.$/) })
  })
})

describe('a rupee amount in a household of another currency (R15 round 4, AC1)', () => {
  it('is not that household\'s figure, and the owner is asked which currency was meant', async () => {
    const d = defaultsFor('USD')
    const k = makeKit({ opening: d.opening, profile: { ...d.profile } })
    addPayee(k.db, k.userId, { name: 'Sunrise', handle: 'sunrise@okhdfc', category: 'rent', nameCheckAccepted: 'unknown' }, T0)
    const m = double((u) => out({ proposals: [prop('pay', { payee: token(u, 'rent'), amount: 300_000 })] }))
    const t = await withHome(k.db, k.userId, () => start(k, m, 'Pay my landlord Rs 3,000 now.'))
    expect(t.proposals[0]).toMatchObject({ state: 'invalid', invalidReason: expect.stringMatching(/which did you mean\? Type the amount in USD\./) })
    expect(t.questions.join(' ')).toMatch(/You wrote Rs 3,000, which is not in your home currency \(USD, US dollar\): which did you mean\? Type the amount in USD\./)
    // and what is written in the home currency is read as before
    const k2 = makeKit({ opening: d.opening, profile: { ...d.profile } })
    addPayee(k2.db, k2.userId, { name: 'Sunrise', handle: 'sunrise@okhdfc', category: 'rent', nameCheckAccepted: 'unknown' }, T0)
    const ok = await withHome(k2.db, k2.userId, () => start(k2, double((u) => out({ proposals: [prop('pay', { payee: token(u, 'rent'), amount: 300_000 })] })), 'Pay my landlord USD 3,000 now.'))
    expect(ok.proposals[0]!.state).toBe('new'); expect(ok.questions).toEqual([])
  })
})
