/**
 * The money mode, as the interface draws it (R17, docs/handoff/r17/ADR-1-money-mode.md decision 10). The server declares the
 * installation's mode once (QED_MONEY_MODE: paper, sandbox or live) and the session carries it with the words that go beside
 * money: "Paper money" in paper, "Test money" in sandbox, nothing in live (GET /api/session `moneyMode`, `moneyModeWords`;
 * server/mode.ts MODE_TABLE). The interface is told these and never guesses them: this file is the one place that reads them.
 *
 * UX only: a label says what kind of money a screen shows. What may move, and in which mode, is decided by the server.
 *
 * R17 round 3: this file never tests the mode by name (server/mode.r17-mode.test.ts scans every file for that). It asks the server's
 * one table what the mode the session names offers (server/mode.ts modeRules), as every server file does.
 */
import type { ReactNode } from 'react'
import { type ModeRules, modeOfRecord, modeRules } from '../../server/mode.ts'
import { type SessionInfo, useSession } from './kit.tsx'

/** The table's row for the session's mode. A session that names none reads as paper, as the server reads a record from before the mode. */
const rulesOf = (s: Pick<SessionInfo, 'moneyMode'>): ModeRules => modeRules(modeOfRecord(s.moneyMode))

/** Paper money: balances are typed at set-up and value may come from a paper counterparty (salary, interest). Paper mode only. */
const paperMoney = (r: ModeRules): boolean => r.openingBalancesTyped && r.paperSources

/**
 * The words beside money, or null in live. R17 review (one name for one thing): the server's words only. While the session has
 * not said them (it is loading, or a server older than the money mode answered), nothing is shown, never a name of the
 * interface's own ("Practice money" was one, beside a "Paper money" chip).
 */
export function moneyModeWords(s: Pick<SessionInfo, 'moneyModeWords'>): string | null {
  return typeof s.moneyModeWords === 'string' && s.moneyModeWords.trim() !== '' ? s.moneyModeWords : null
}

/**
 * Whether a household opens empty: no typed opening balances, and no income or instalments, which nothing could back (server
 * mode.ts: openingBalancesTyped and paperSources are true in paper only; api.ts POST /api/household refuses them otherwise).
 * The server refuses them whatever this says; the form only does not ask for what would be refused.
 */
export function opensEmpty(s: Pick<SessionInfo, 'moneyMode'>): boolean {
  return !paperMoney(rulesOf(s))
}

/** The chip's longer words (its title), shown only where the mode has words: test money; or in paper what is paper and what is a test token. */
export function chipTitle(s: SessionInfo): string {
  const prices = s.prices?.words ?? 'market prices'
  if (!paperMoney(rulesOf(s))) return `Test money: nothing here is real money. Prices: ${prices}.`
  return s.presentation ? 'Every price and value is synthetic, generated on this QED installation.' : `The bank account is paper money and the blockchain wallet holds valueless test tokens. Prices: ${prices}.`
}

/** The line under the signed-out page's example figures: what kind of money QED uses here, and where its prices come from. */
export function examplesWords(s: SessionInfo): string {
  const r = rulesOf(s)
  const prices = s.prices?.words ?? 'market prices'
  // live: the table gives no words, because nothing says the money is not real
  if (r.words === null) return 'Examples.'
  if (!paperMoney(r)) return `Examples. QED here uses test money: nothing here is real money, and ${prices}.`
  // R17 K-UI (the owner, 16 Dec: jargon): plain words for "valueless test tokens on a chain on this QED installation"
  return `Examples. QED here uses paper money: paper balances, test tokens of no value on a blockchain this QED site runs itself, and ${prices}.`
}

/** The label beside the brand on every page, signed in or not: the mode's words, or nothing in live. */
export function MoneyModeChip(): ReactNode {
  const { session } = useSession()
  const words = moneyModeWords(session)
  return words ? <span className="practice-chip" title={chipTitle(session)}>{words}</span> : null
}

/** The mode's words for a screen's own sentence ("Paper money, as of 10:40"), or null in live, where the sentence leaves them out. */
export function useMoneyWords(): string | null {
  return moneyModeWords(useSession().session)
}
