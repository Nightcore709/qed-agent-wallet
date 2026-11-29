/** What Ask says of a blockchain-wallet proposal names the wallet's own tokens, not rupees by habit (R15, round 4). */
import { describe, expect, it } from 'vitest'
import { walletLead, walletSentence } from './ask-wallet-words.ts'

const prop = (kind: string, params: Record<string, unknown>, tokens?: { treasury: string; reserve: string }): never => ({ id: 'prp_1', kind, title: 'T', params, analysis: tokens ? { wallet: { tokens } } : {} }) as never

describe('a wallet proposal in the wallet\'s own words', () => {
  it('a treasury of another currency is named by its token, at the token\'s own figure', () => {
    const p = prop('wallet-pay', { payee: 'vault-payee-ab12cd', amount: '25.00', dueInDays: 3 }, { treasury: 'tCNY', reserve: 'tUSD' })
    expect(walletSentence(p)).toMatch(/^Pay 25\.00 in test .*renminbi.* to vault-payee-ab12cd from your blockchain wallet, promised for 3 days from now\.$/)
    expect(walletSentence(p)).not.toMatch(/rupee/i)
    expect(walletLead(p)).toMatchObject({ k: 'Pays', v: '25.00', s: expect.stringMatching(/^in test .*renminbi.*, as proposed$/) })
  })
  it('a ring-fence and a policy name the treasury and the reserve tokens they are in', () => {
    const t = { treasury: 'tHKD', reserve: 'tEUR' }
    expect(walletSentence(prop('wallet-ring-fence', { creditor: 'vault-payee-ab12cd', amount: '9.00', dueInDays: 5 }, t))).toMatch(/^Set aside 9\.00 in test Hong Kong dollars for /)
    const policy = walletSentence(prop('wallet-policy', { targetFree: '10' }, t))
    expect(policy).toMatch(/^Keep 10\.00 test euros free in your reserve, converting test .*dollars? when it falls below that/)
    expect(policy).not.toMatch(/rupee/i)
  })
  it('the usual rupee treasury, and a proposal stored before the tokens were recorded, read as they always did', () => {
    for (const p of [prop('wallet-pay', { payee: 'vault-payee-ab12cd', amount: '25.00' }, { treasury: 'tINR', reserve: 'tUSD' }), prop('wallet-pay', { payee: 'vault-payee-ab12cd', amount: '25.00' })]) {
      expect(walletSentence(p)).toMatch(/^Pay ₹25\.00 in test rupees to vault-payee-ab12cd from your blockchain wallet, now\.$/)
      expect(walletLead(p)).toMatchObject({ s: 'in test rupees, as proposed' })
    }
  })
})
