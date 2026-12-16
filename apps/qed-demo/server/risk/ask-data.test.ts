/**
 * No payment data to a foreign model provider (R17 RISK lane, RR-7.10), proved over the real `ask` and every field it sends: the snapshot, the earlier turns and the
 * question. A household is seeded with payees, a payee abroad (an IBAN and a BIC), a history payee, a bill and an earlier turn that names them; the model is a double that
 * keeps exactly the text it is given.
 */
import { describe, expect, it } from 'vitest'
import { ask, type ModelFn } from '../ai.ts'
import { loadConfig } from '../core.ts'
import { makeKit, T0 } from '../testkit.ts'
import { sha256hex } from '../receipts.ts'
import { giveConsent, withdrawConsent } from './consent.ts'
import { tokensFor } from '../conversation.ts'
import { createMasker, knownPaymentData, leaksIn, maskPaymentData } from './ask-data.ts'

const cfg = loadConfig({})
const NAME = 'Ravi Kumar', HANDLE = 'ravi.kumar@okhdfc', ABROAD = 'Hanna Becker', IBAN = 'DE89370400440532013000', BIC = 'COBADEFFXXX', HIST = 'Sunita Verma Traders'
const seed = (k: ReturnType<typeof makeKit>): void => {
  k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'pay_r', k.userId, NAME, HANDLE, 'family', T0 - 9 * 86_400_000, T0 - 9 * 86_400_000)
  k.db.run('INSERT INTO xb_payees (id, user_id, name, country, currency, scheme, account, bank, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', 'xbp_h', k.userId, ABROAD, 'DE', 'EUR', 'iban', IBAN, BIC, T0)
  k.db.run('INSERT INTO spending_history (id, user_id, at, kind, amount_text, currency, label, payee, account, source, reference, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', 'sh_1', k.userId, T0 - 86_400_000, 'payment', '150000', 'INR', 'Rent', HIST, 'bank', 'example', 'r1', T0)
  k.db.run('INSERT INTO bills (id, user_id, payee_id, amount, due_at, memo, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 'bill_1', k.userId, 'pay_r', 250_000, T0 + 5 * 86_400_000, `rent for ${NAME}`, 'due', T0)
}
const capture = (): { model: ModelFn; sent: string[] } => {
  const sent: string[] = []
  return { sent, model: async (_s, u) => { sent.push(u); return { output: { answer: 'Fine.', proposals: [], questions: [], withdraw: [], cites: [], links: [] }, refusal: null, provider: 'test-double', model: 'test-double', responseId: null, latencyMs: 1, usage: {} } } }
}

const reply = (answer: string) => ({ output: { answer, proposals: [], questions: [], withdraw: [], cites: [], links: [] }, refusal: null, provider: 'test-double', model: 'test-double', responseId: null, latencyMs: 1, usage: {} })
describe('what the real Ask sends, over every field, in paper (production today) and everywhere', () => {
  it('carries no payee name, handle, account or bank of the household, nor an address the owner typed, in the snapshot, the earlier turns or the question', async () => {
    const k = makeKit(); seed(k)
    const { model, sent } = capture()
    const t1 = await ask(k.ctx, cfg, k.userId, k.userId, { question: `How much have I paid ${NAME} and ${HANDLE} this month?` }, model)
    await ask(k.ctx, cfg, k.userId, k.userId, { question: `And what about ${ABROAD}, account ${IBAN}, bank ${BIC}, and ${HIST}, or newperson@okaxis, or card ４１１１ １１１１ １１１１ １１１１?`, conversationId: t1.conversationId }, model)
    await ask(k.ctx, cfg, k.userId, k.userId, { question: 'What is my position?', conversationId: t1.conversationId }, model)
    const known = knownPaymentData(k.db, k.userId)
    expect(known.names).toEqual(expect.arrayContaining([NAME, ABROAD, HIST]))
    for (const [i, text] of sent.entries()) expect(leaksIn(text, known), `turn ${i + 1}`).toEqual([])
    expect(sent[1]).not.toContain('newperson@okaxis')
    // what is STORED of the calls is what was SENT: no unmasked address, name, account or card in any call's record
    for (const r of k.db.all<{ sent_json: string }>('SELECT sent_json FROM ai_calls')) { expect(leaksIn(r.sent_json, known)).toEqual([]); expect(r.sent_json).not.toContain('newperson@okaxis') }
  })
  it('the draft comes back with the real address: a placeholder the model was sent is restored on the server', async () => {
    const k = makeKit(); seed(k)
    const model: ModelFn = async (_s, u) => { const ph = /\[ADDRESS_\d+\]/.exec(u)?.[0]; expect(ph).toBeTruthy(); return reply(`I would add ${ph} as a payee.`) }
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Please add newperson@okaxis as a payee called Nina.' }, model)
    expect(r.answer).toContain('newperson@okaxis')
    expect(r.answer).not.toContain('[ADDRESS_')
  })
  it('a placeholder the model invents is refused, and nothing of the answer is used', async () => {
    const k = makeKit(); seed(k)
    await expect(ask(k.ctx, cfg, k.userId, k.userId, { question: 'What is my position?' }, async () => reply('Pay [ADDRESS_7] now.'))).rejects.toMatchObject({ code: 'model_error' })
  })
})

describe('the last filter, for what the tokens do not know', () => {
  it('masks an address, an e-mail, a phone number, an IBAN, an account number and a card number, and leaves figures and dates alone', () => {
    const t = 'Pay newperson@okaxis 5,000, mail meera@example.com, call +91 98765 43210 or 9876543210, IBAN DE89 3704 0044 0532 0130 00, account 123456789012, card 4111 1111 1111 1111, on 2026-12-10, ₹12,50,000, 3 payments, INR 1000000.'
    const m = maskPaymentData(t)
    expect(m).toBe('Pay [ADDRESS_1] 5,000, mail [EMAIL_1], call [PHONE_1] or [PHONE_2], IBAN [ACCOUNT_1], account [ACCOUNT_2], card [CARD_1], on 2026-12-10, ₹12,50,000, 3 payments, INR 1000000.')
    expect(leaksIn(m, { names: [], handles: [], accounts: [], banks: [] })).toEqual([])
  })
  it('a number that is only a long figure is not a card; one that passes the card check is', () => {
    expect(maskPaymentData('4111111111111111')).toBe('[CARD_1]')
    expect(maskPaymentData('1234567890123456')).toBe('[ACCOUNT_1]')
    expect(maskPaymentData('12345678')).toBe('12345678')
  })
  it('is reversible for one request: the same datum is the same placeholder, restore puts the real value back, and a placeholder never made is found', () => {
    const m = createMasker({ names: ['Ravi Kumar'], handles: ['ravi@okhdfc'], accounts: [], banks: [] })
    const sent = m.mask('Pay Ravi Kumar at ravi@okhdfc, or newperson@okaxis; Ravi Kumar again; Ravi Kumarasamy is another person.')
    expect(sent).toBe('Pay [PAYEE_1] at [ADDRESS_1], or [ADDRESS_2]; [PAYEE_1] again; Ravi Kumarasamy is another person.') // word boundaries
    expect(m.restore({ answer: 'Pay [PAYEE_1] at [ADDRESS_2].', proposals: [{ paramsJson: JSON.stringify({ handle: '[ADDRESS_2]', name: '[PAYEE_1]' }) }] })).toEqual({ answer: 'Pay Ravi Kumar at newperson@okaxis.', proposals: [{ paramsJson: JSON.stringify({ handle: 'newperson@okaxis', name: 'Ravi Kumar' }) }] })
    expect(m.invented({ a: 'Pay [ADDRESS_9] and [PAYEE_1]', b: [JSON.stringify({ h: '[ACCOUNT_3]' })] })).toEqual(['[ADDRESS_9]', '[ACCOUNT_3]'])
    expect(createMasker({ names: [], handles: [], accounts: [], banks: [] }).invented('[PAYEE_1]')).toEqual(['[PAYEE_1]']) // a fresh request knows nothing of another's
  })
  it('catches full-width digits (NFKC) and names inside titles and memos', () => {
    const m = createMasker({ names: ['Sunita Verma Traders'], handles: [], accounts: [], banks: [] })
    expect(m.mask('card ４１１１ １１１１ １１１１ １１１１')).toBe('card [CARD_1]')
    expect(m.mask('rent: "Payment to SUNITA VERMA TRADERS (memo: sunita verma traders)"')).toBe('rent: "Payment to [PAYEE_1] (memo: [PAYEE_1])"')
  })
  it('leaksIn finds each kind of leak it is asked about', () => {
    const known = { names: ['Ravi Kumar'], handles: ['ravi@okhdfc'], accounts: ['DE89370400440532013000'], banks: ['COBADEFFXXX'] }
    expect(leaksIn('a ravi kumar and RAVI@OKHDFC and DE89370400440532013000 and cobadeffxxx', known)).toHaveLength(6) // four known strings, a handle pattern and an IBAN pattern
    expect(leaksIn('tok_payee_1 owes 3000', known)).toEqual([])
  })
})

describe('Ask can be switched off with every journey still working', () => {
  it('the image sets QED_AI_PROVIDER=none, and with it Ask answers one plain refusal while a payment still goes through', async () => {
    const k = makeKit(); seed(k)
    const off = loadConfig({ QED_AI_PROVIDER: 'none' })
    await expect(ask(k.ctx, off, k.userId, k.userId, { question: 'What is my position?' })).rejects.toMatchObject({ status: 503, code: 'no_model' })
    const a = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: 'off1', params: { payeeHandle: HANDLE, payeeName: NAME, amount: '50000', purpose: 'spend' } })
    const { stepAction } = await import('../execute.ts'); const { settle } = await import('../testkit.ts')
    await stepAction(k.ctx, a.id); await settle(k)
    expect((await import('../execute.ts')).getAction(k.db, a.id)!.state).toBe('done')
  })
})

// R17 RISK round 3 (items 3, 4, 5)
describe('what is stored is what was sent, and hashes to the context hash (item 3)', () => {
  it('maskValues masks values only: a payee named "Bank" does not turn the key bank into a placeholder', () => {
    const m = createMasker({ names: ['Bank'], handles: [], accounts: [], banks: [] })
    const out = m.maskValues({ position: { bank: 'Bank', note: 'paid Bank today' }, 'Bank': 1 })
    expect(Object.keys(out.position)).toEqual(['bank', 'note'])
    expect(Object.keys(out)).toEqual(['position', 'Bank'])
    expect(out.position.bank).toMatch(/^\[PAYEE_1\]$/)
  })
  it('the stored data hashes to the stored context hash, so the evidence check can pass; the model got exactly the stored text', async () => {
    const k = makeKit(); seed(k)
    k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'pay_bank', k.userId, 'Bank', 'bank.person@okhdfc', 'other', T0 - 9 * 86_400_000, T0 - 9 * 86_400_000)
    const { model, sent } = capture()
    await ask(k.ctx, cfg, k.userId, k.userId, { question: `How much have I paid ${NAME} this month?` }, model)
    const row = k.db.get<{ sent_json: string; context_hash: string }>('SELECT sent_json, context_hash FROM ai_calls ORDER BY ts DESC LIMIT 1')!
    const stored = JSON.parse(row.sent_json) as { data: unknown }
    expect(sha256hex(JSON.stringify(stored.data))).toBe(row.context_hash)
    expect(sent[0]).toContain(JSON.stringify(stored.data))
    expect(row.sent_json).not.toMatch(/\[PAYEE_\d+\]":/) // no key was rewritten
  })
})
describe('Chinese names (item 4)', () => {
  const known = { names: ['王小芳', '王芳'], handles: [], accounts: [], banks: [] }
  it('masks a name inside a sentence with no spaces, and a two-character name', () => {
    const m = createMasker(known)
    expect(m.mask('付给王小芳多少钱')).toBe('付给[PAYEE_1]多少钱')
    expect(m.mask('我欠王芳多少')).toContain('[PAYEE_2]')
    expect(leaksIn('付给王小芳多少钱', known)).not.toEqual([])
  })
  it('keeps two-character CJK payee names among the known strings', () => {
    const k = makeKit()
    k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'pay_w', k.userId, '王芳', 'wang.fang@okhdfc', 'family', T0, T0)
    expect(knownPaymentData(k.db, k.userId).names).toContain('王芳')
  })
  it('the payee tokens redact a Chinese name inside a sentence, and a Latin name is still whole-word only', () => {
    const k = makeKit()
    k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'pay_w', k.userId, '王小芳', 'wang.xf@okhdfc', 'family', T0, T0)
    k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'pay_r2', k.userId, 'Ravi', 'ravi2@okhdfc', 'family', T0, T0)
    const t = tokensFor(k.db, k.userId)
    expect(t.redact('付给王小芳多少钱')).not.toContain('王小芳')
    expect(t.redact('Ravindra paid')).toBe('Ravindra paid')
  })
})
describe('Ask asks for consent (item 5)', () => {
  it('withdrawing "ask-model" stops Ask before anything is sent; giving it again restores Ask', async () => {
    const k = makeKit(); seed(k)
    const { model, sent } = capture()
    await ask(k.ctx, cfg, k.userId, k.userId, { question: 'What is my position?' }, model)
    expect(sent).toHaveLength(1)
    giveConsent(k.db, k.userId, { purpose: 'ask-model', accept: true, shownVersion: 'ask-1' }, T0)
    withdrawConsent(k.db, k.userId, 'ask-model', T0 + 1)
    await expect(ask(k.ctx, cfg, k.userId, k.userId, { question: 'What is my position now?' }, model)).rejects.toMatchObject({ code: 'consent_withdrawn' })
    expect(sent).toHaveLength(1)
    giveConsent(k.db, k.userId, { purpose: 'ask-model', accept: true, shownVersion: 'ask-1' }, T0 + 2)
    await ask(k.ctx, cfg, k.userId, k.userId, { question: 'What is my position again?' }, model)
    expect(sent).toHaveLength(2)
  })
})
