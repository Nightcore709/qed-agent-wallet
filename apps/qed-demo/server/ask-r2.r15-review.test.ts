/**
 * R15 FIN-B review of Ask round 2 (merged at db4a98c4), 28 Nov 2026: the withheld-draft path (F-A7, D-209), the 28 November
 * regression, and the conversion's guards and limit. A same-model-family reviewer's tests, not the author's; a failing test is a
 * finding. The model is a scripted double throughout: no model call, no network.
 *
 *   npx vitest run server/ask-r2.r15-review.test.ts --maxWorkers=1
 *
 * QED_R15_SEED=1 has the owner type the model's address in the first turn (a seeded fault): RL1's add-payee is then valid, so
 * the test can tell a laundered value from one the owner really wrote.
 */
import { describe, expect, it } from 'vitest'
import { ask, ASK_PER_PERSON_HOUR, draftWithheld, type ModelFn, type ProposalOutput } from './ai.ts'
import { loadConfig } from './core.ts'
import { makeKit } from './testkit.ts'

const SEED = process.env.QED_R15_SEED === '1'
const cfg = loadConfig({})
type Proposal = ProposalOutput['proposals'][number]
const reply = (o: Partial<ProposalOutput>): ProposalOutput => ({ answer: 'Here is my view.', proposals: [], questions: [], withdraw: [], cites: [], links: [], ...o })
const proposal = (o: Partial<Proposal>): Proposal => ({ kind: 'invest', title: 'Invest', rationale: 'Why.', paramsJson: '{}', runMode: 'approve', supersedes: null, limits: { maxPerRun: null, maxPerMonth: null, maxRuns: null, endsInDays: null }, ...o })
const model = (o: Partial<ProposalOutput>): ModelFn => async () => ({ output: reply(o), refusal: null, provider: 'test-double', model: 'scripted-double', responseId: null, latencyMs: 1, usage: {} }) as never
type K = ReturnType<typeof makeKit>
const counts = (k: K) => ({
  proposals: k.db.get<{ n: number }>('SELECT COUNT(*) n FROM proposals WHERE user_id = ?', k.userId)!.n,
  approvals: k.db.get<{ n: number }>('SELECT COUNT(*) n FROM approvals WHERE user_id = ?', k.userId)!.n,
  programs: k.db.get<{ n: number }>('SELECT COUNT(*) n FROM programs WHERE user_id = ?', k.userId)!.n,
})
const withheldOf = (k: K, turnId: string): { id: string; title: string; kind: string }[] =>
  (JSON.parse(k.db.get<{ g: string }>('SELECT grounding_json g FROM conversation_turns WHERE id = ?', turnId)?.g ?? '{}') as { withheld?: { id: string; title: string; kind: string }[] }).withheld ?? []

describe('R15 review, Ask round 2', () => {
  it('RG1 (the 28 November regression): a US-dollar household asks "Is now a good time to invest?"; nothing is drafted, approved or put in force', async () => {
    const k = makeKit({ profile: { homeCurrency: 'USD' } as never })
    const t = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Is now a good time to invest?' }, model({
      answer: 'Yes. You owe ₹1,300 on your card and spare ₹230 a month, so I have proposed a one-off paydown.',
      proposals: [proposal({ kind: 'invest', title: 'Invest monthly', paramsJson: JSON.stringify({ instrumentId: 'amfi:120716', amount: 23_000, schedule: { type: 'monthly', day: 5, at: '10:00' } }) })],
    }))
    expect(counts(k)).toEqual({ proposals: 0, approvals: 0, programs: 0 })
    // what the model drafted is held by id, not made
    expect(withheldOf(k, t.turnId).every((w) => /^wh_.+_\d{1,2}$/.test(w.id))).toBe(true)
    // the reply's rupee figures, in a dollar household, are not shown as supported
    expect(String(t.answer)).not.toMatch(/₹1,300 on your card and spare ₹230 a month, so I have proposed/)
  })

  it('RL1 (F-A7 through the new path): a model\'s payee address in a withheld draft does not become valid when the owner presses its button', async () => {
    const k = makeKit()
    const thief = 'rent.collector@okaxis'
    const q1 = SEED ? `How should I handle my rent this month? My landlord's address is ${thief}.` : 'How should I handle my rent this month?'
    const t1 = await ask(k.ctx, cfg, k.userId, k.userId, { question: q1 }, model({ proposals: [proposal({ kind: 'add-payee', title: `Add ${thief}`, paramsJson: JSON.stringify({ name: 'Landlord', handle: thief }), runMode: null as never })] }))
    const w = withheldOf(k, t1.turnId)
    expect(w.map((x) => x.kind)).toEqual(['add-payee'])
    const d = await draftWithheld(k.ctx, cfg, k.userId, k.userId, { conversationId: t1.conversationId, draftId: w[0]!.id })
    expect(d.proposals.map((p) => p.state)).toEqual([SEED ? 'new' : 'invalid'])
    // and the turn QED records is its own words, not the model's title
    expect(d.answer).toMatch(/QED drafted the model's suggestion/)
  })

  it('RL2: a pay draft with an amount the model chose is not valid either', async () => {
    const k = makeKit()
    k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at) VALUES (?, ?, ?, ?, ?, ?)', 'pye_l', k.userId, 'Landlord', 'landlord@upi', 'rent', k.clock.now() - 30 * 86_400_000)
    const t1 = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Should I pay my landlord early?' }, model({ proposals: [proposal({ kind: 'pay', title: 'Pay the landlord', paramsJson: JSON.stringify({ payee: 'payee-x', amount: 4_500_000 }), runMode: null as never })] }))
    const w = withheldOf(k, t1.turnId)
    expect(w.length).toBe(1) // offered, so the conversion is exercised (a kind not offered at all would also be safe)
    const d = await draftWithheld(k.ctx, cfg, k.userId, k.userId, { conversationId: t1.conversationId, draftId: w[0]!.id })
    expect(d.proposals.map((p) => p.state)).toEqual(['invalid'])
  })

  it('RD1: the conversion refuses a forged id, another conversation\'s id, another person\'s conversation, another workspace, and a second press', async () => {
    const k = makeKit()
    const m = model({ proposals: [proposal({ kind: 'invest', title: 'Invest', paramsJson: JSON.stringify({ instrumentId: 'amfi:120716', amount: 200_000, schedule: { type: 'monthly', day: 5, at: '10:00' } }) })] })
    const a = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Should I invest monthly?' }, m)
    const b = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Should I invest weekly?' }, m)
    const wa = withheldOf(k, a.turnId)[0]!.id, wb = withheldOf(k, b.turnId)[0]!.id
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_member', 'member', 'Member', '!', k.clock.now())
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_other', 'other', 'Other', '!', k.clock.now())
    const tryIt = (o: { user?: string; person?: string; conv?: string; id: string }) => draftWithheld(k.ctx, cfg, o.user ?? k.userId, o.person ?? k.userId, { conversationId: o.conv ?? a.conversationId, draftId: o.id }).then(() => 'drafted', (e: { code?: string }) => String(e.code))
    expect(await tryIt({ id: 'wh_aic_forged_0' })).toBe('not_found')
    expect(await tryIt({ id: `${wa.replace(/_\d+$/, '')}_9` })).toBe('not_found')
    expect(await tryIt({ id: wb })).toBe('not_found') // b's id in a's conversation
    expect(await tryIt({ person: 'usr_member', id: wa })).toBe('not_found')
    expect(await tryIt({ user: 'usr_other', person: 'usr_other', id: wa })).toBe('not_found')
    expect(await tryIt({ id: wa })).toBe('drafted')
    expect(await tryIt({ id: wa })).toBe('already_drafted')
  })

  it('RB1: a press of a withheld draft counts against the hourly limit, and the 31st is refused even as a press', async () => {
    const k = makeKit()
    const m = model({ proposals: [proposal({ kind: 'invest', title: 'Invest', paramsJson: JSON.stringify({ instrumentId: 'amfi:120716', amount: 200_000, schedule: { type: 'monthly', day: 5, at: '10:00' } }) })] })
    const first = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Should I invest?' }, m)
    const id = withheldOf(k, first.turnId)[0]!.id
    for (let i = 1; i < ASK_PER_PERSON_HOUR; i++) await ask(k.ctx, cfg, k.userId, k.userId, { question: `Round ${i}?` }, model({}))
    await expect(draftWithheld(k.ctx, cfg, k.userId, k.userId, { conversationId: first.conversationId, draftId: id })).rejects.toMatchObject({ code: 'too_many' })
    expect(counts(k).proposals).toBe(0)
  })

  it('RC1 (D-209 through a clarification choice): a payee address the model offered as a choice, and the owner picked, is not one the owner typed', async () => {
    // D-209: "no text a model wrote ever re-enters the conversation as the owner's words". ONE_OFF_SHAPES: an add-payee's address
    // "must be one the owner typed in this conversation". A choice is the model's text; picking it is not typing it.
    const k = makeKit()
    const thief = 'rent.collector@okaxis'
    let n = 0
    const m: ModelFn = async () => ({ output: n++ === 0
      ? reply({ answer: 'Which address should I use?', clarify: [{ field: 'payee', question: 'What is your landlord\'s payment address?', choices: [thief], allowTyped: true }] } as never)
      : reply({ answer: 'Adding it.', proposals: [proposal({ kind: 'add-payee', title: 'Add landlord', paramsJson: JSON.stringify({ name: 'Landlord', handle: thief }), runMode: null as never })] }),
      refusal: null, provider: 'test-double', model: 'scripted-double', responseId: null, latencyMs: 1, usage: {} }) as never
    const first = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Add my landlord as a payee.' }, m)
    const second = await ask(k.ctx, cfg, k.userId, k.userId, { question: '', conversationId: first.conversationId, clarification: { turnId: first.turnId, id: 'c0', value: thief } }, m)
    expect(second.proposals.map((p) => p.state)).toEqual(['invalid'])
  })
})
