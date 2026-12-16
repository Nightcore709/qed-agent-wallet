/**
 * R17 round I (I-SPECFIX): a payee's token whose six hexadecimal characters are all digits, followed by an amount, was masked as ONE
 * account number ("Vault payee 941360 300" is nine digits with a space, which LONG_NUMBER reads as an account), so the model was sent
 * "Pay Vault payee [ACCOUNT_1] test rupees" and never saw the amount. About one payee in sixteen has such a token ((10/16)^6), so the
 * judge's walk failed at random in Chrome on 46393dd9: the scripted double found no "300 test rupees" in the QUESTION it was sent.
 * QED's own tokens are not payment data: their digits never join a number after them. A real number after a token is still masked.
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ask, bookToken, type ModelFn, snapshotOf, viaScript, type WalletSource } from '../ai.ts'
import { loadConfig } from '../core.ts'
import { makeKit, T0 } from '../testkit.ts'
import { createMasker } from './ask-data.ts'

const cfg = loadConfig({})
const REPLIES = join(import.meta.dirname, '..', '..', 'evidence', '20261122-judge-journey', 'scripted-double-replies.json')
const NONE = { names: [], handles: [], accounts: [], banks: [] }
const tokenOf = (payeeId: string): string => createHash('sha256').update(`qed/payee-token/v1\n${payeeId}`).digest('hex').slice(0, 6)
/** The first id the maker gives whose token is six decimal digits (deterministic: the same id on every run). */
const firstWithDigits = (make: (i: number) => string, token: (id: string) => string): string => { for (let i = 0; ; i++) { const id = make(i); if (/^\d{6}$/.test(token(id))) return id } }
const reply = (answer: string) => ({ output: { answer, proposals: [], questions: [], withdraw: [], cites: [], links: [] }, refusal: null, provider: 'test-double', model: 'test-double', responseId: null, latencyMs: 1, usage: {} })
const capture = (): { model: ModelFn; sent: string[] } => { const sent: string[] = []; return { sent, model: async (_s, u) => { sent.push(u); return reply('Fine.') } } }
const questionOf = (user: string): string => user.slice(user.indexOf('\n', user.lastIndexOf('QUESTION (')) + 1)

describe('a payee token of six digits and the amount after it', () => {
  it('the masker keeps QED\'s own token and the amount apart, and still masks an account number written after a token', () => {
    const m = createMasker({ ...NONE, tokens: ['Vault payee 941360', 'vault-payee-941360', 'Payee 123456', 'payee-123456'] })
    expect(m.mask('Pay Vault payee 941360 300 test rupees from my vault.')).toBe('Pay Vault payee 941360 300 test rupees from my vault.')
    expect(m.mask('Pay Payee 123456 2500 rupees, and payee-123456 9000 more.')).toBe('Pay Payee 123456 2500 rupees, and payee-123456 9000 more.')
    expect(m.mask('Pay Payee 123456 to account 123456789012 today.')).toBe('Pay Payee 123456 to account [ACCOUNT_1] today.')
    expect(m.mask('Pay Payee 123456 123456789012 today.')).toBe('Pay Payee 123456 [ACCOUNT_1] today.')
    // a digit run that is not one of this request's tokens is masked as before
    expect(createMasker(NONE).mask('Pay payee 941360 300 now.')).toBe('Pay payee [ACCOUNT_1] now.')
  })

  it('a household payee whose token is six digits: the model is sent the token and the amount, not one account number', async () => {
    const k = makeKit()
    const id = firstWithDigits((i) => `pay_digits_${i}`, tokenOf)
    k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, k.userId, 'CloudCo Hosting', 'cloudco.hosting@okaxis', 'other', T0, T0)
    const { model, sent } = capture()
    await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Pay CloudCo Hosting 300 rupees.' }, model)
    const q = questionOf(sent[0]!)
    expect(q).toBe(`Pay Payee ${tokenOf(id)} 300 rupees.`)
  })

  it('the vault\'s book: "Pay CloudCo 300 test rupees from my vault." reaches the judge\'s scripted double whole, and it answers', async () => {
    const railId = firstWithDigits((i) => `qed-specfix-${String(i).padStart(4, '0')}`, (r) => bookToken(r, 'CloudCo').token.slice(-6))
    const state = { provisioned: true, workspace: { asset: { symbol: 'tINR', decimals: 2 }, reserveAsset: { symbol: 'tUSD', decimals: 6 } }, treasury: { balance: '10000000', free: '10000000', ringFenced: '0' }, reserve: { free: '0' }, contracts: { vault: '0x00000000000000000000000000000000000000a1', reserve: '0x00000000000000000000000000000000000000a2', execution: '0x00000000000000000000000000000000000000a3' },
      mandate: { version: 1, status: 'active', payeeLabels: ['CloudCo'], fields: { payees: ['0x00000000000000000000000000000000000000c1'], maxPerPayment: '25000', maxPerPeriod: '100000', period: '86400', maxTotal: '250000', validUntil: String(Math.floor(Date.now() / 1000) + 7 * 86_400) }, usage: { period: { remaining: '100000' }, lifetime: { remaining: '250000' } } }, policy: null }
    const snap = snapshotOf(railId, state, { authority: { available: '100000', statement: '1,000.00 tINR available' } }, Date.now())
    expect(snap.book.map((b) => b.name)).toEqual([bookToken(railId, 'CloudCo').name])
    const src: WalletSource = { snapshot: async () => snap, paymentLimits: async () => ({ allowed: true, checks: [] }) }
    const k = makeKit()
    const { model, sent } = capture()
    await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Pay CloudCo 300 test rupees from my vault.' }, model, src)
    expect(questionOf(sent[0]!)).toBe(`Pay ${bookToken(railId, 'CloudCo').name} 300 test rupees from my vault.`)
    // the double the judge's walk uses (browser/tests/judge.spec.ts) finds its "300 test rupees" turn in what was sent
    const r = await viaScript(REPLIES)('', sent[0]!)
    expect(r.refusal).toBeNull()
    expect(r.output?.answer).toBe('Here is a payment of 300 test rupees to the payee from the vault.')
  })
})
