/**
 * R17 round 3, item 0: the interface draws the money mode without testing it by name. Each sentence is chosen by the mode's row
 * in the server's one table (server/mode.ts modeRules), so the screens and the table cannot drift apart unseen, and the repo-wide
 * scan (server/mode.r17-mode.test.ts) finds no comparison in src/. The words are held exactly as they were before the change.
 */
import { describe, expect, it } from 'vitest'
import { MODES, modeRules } from '../../server/mode.ts'
import type { SessionInfo } from './kit.tsx'
import { chipTitle, examplesWords, opensEmpty } from './money-mode.tsx'

const session = (moneyMode: SessionInfo['moneyMode'], presentation = false): SessionInfo => ({ authenticated: false, moneyMode, presentation, prices: { words: 'prices from public feeds' } }) as SessionInfo
// R17 K-UI (the owner, 16 Dec: jargon): the first page's line in plain words; "valueless test tokens on a chain on this QED installation" said the same
const PAPER_EXAMPLES = 'Examples. QED here uses paper money: paper balances, test tokens of no value on a blockchain this QED site runs itself, and prices from public feeds.'

describe('the money mode, as the interface draws it, reads the server\'s table', () => {
  it('a household opens empty wherever the table refuses typed opening balances or paper sources (the server refuses either)', () => {
    for (const m of MODES) expect(opensEmpty({ moneyMode: m }), m).toBe(!modeRules(m).openingBalancesTyped || !modeRules(m).paperSources)
    expect([opensEmpty({ moneyMode: 'paper' }), opensEmpty({ moneyMode: 'sandbox' }), opensEmpty({ moneyMode: 'live' })]).toEqual([false, true, true])
    expect(opensEmpty({}), 'a session that names no mode reads as paper, as the server reads an old record').toBe(false)
  })
  it('the signed-out page\'s line under the example figures: paper money, test money, or nothing about the money in live', () => {
    expect(examplesWords(session('paper'))).toBe(PAPER_EXAMPLES)
    expect(examplesWords(session('sandbox'))).toBe('Examples. QED here uses test money: nothing here is real money, and prices from public feeds.')
    expect(examplesWords(session('live'))).toBe('Examples.')
    expect(examplesWords(session(undefined))).toBe(PAPER_EXAMPLES)
  })
  it('the chip\'s longer words: test money in sandbox; in paper what is paper and what is a test token, or synthetic in presentation', () => {
    expect(chipTitle(session('sandbox'))).toBe('Test money: nothing here is real money. Prices: prices from public feeds.')
    expect(chipTitle(session('paper'))).toBe('The bank account is paper money and the blockchain wallet holds valueless test tokens. Prices: prices from public feeds.')
    expect(chipTitle(session('paper', true))).toBe('Every price and value is synthetic, generated on this QED installation.')
  })
})
