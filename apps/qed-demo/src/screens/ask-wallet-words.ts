/**
 * A wallet proposal in the wallet's own words (R15, round 4): the vault's treasury and reserve are test tokens of whichever currency
 * their owner chose, so what Ask says of a payment from it names that token (src/lib/wallet-words.ts), never "test rupees" by habit.
 */
import { fmt } from '../lib/core.ts'
import type { Proposal } from '../lib/types.ts'
import { walletWords } from '../lib/wallet-words.ts'

type Prop = Proposal

/** The vault's own tokens for a wallet proposal, as QED recorded them when it checked it (the usual tINR treasury and tUSD reserve when an older proposal has none). */
export const walletTokens = (p: Prop): { treasury: string; reserve: string } => ((p.analysis as { wallet?: { tokens?: { treasury: string; reserve: string } | null } } | null)?.wallet?.tokens) ?? { treasury: 'tINR', reserve: 'tUSD' }
/** A proposal for the blockchain wallet (N-009) in words: what it would do, with the wallet's own units. */
export function walletSentence(p: Prop): string {
  const q = p.params as Record<string, string | number | undefined>
  const tk = walletTokens(p), tre = walletWords(tk.treasury), res = walletWords(tk.reserve)
  const r = (v: unknown) => (tk.treasury === 'tINR' ? fmt.money(Math.round(Number(v ?? 0) * 100), true) : `${String(v ?? 0)}`)
  if (p.kind === 'wallet-policy') return `Keep ${Number(q.targetFree ?? 0).toFixed(2)} ${res} free in your reserve, converting ${tre} when it falls below that, within your signed mandate. Once you sign it, QED's engine runs it on its own and each conversion is checked by the co-signer and the wallet's contract.`
  if (p.kind === 'wallet-pay') return `Pay ${r(q.amount)} in ${tre} to ${String(q.payee ?? 'a payee')} from your blockchain wallet${q.dueInDays ? `, promised for ${String(q.dueInDays)} days from now` : ', now'}.`
  if (p.kind === 'wallet-ring-fence') return `Set aside ${r(q.amount)} in ${tre} for ${String(q.creditor ?? 'a creditor')}, due in ${String(q.dueInDays ?? '?')} days; only they can receive it.`
  return p.title
}
/** The one figure a wallet proposal leads with, in the wallet's own units, as proposed. */
export function walletLead(p: Prop): { k: string; v: string; s: string } | null {
  const q = p.params as Record<string, string | number | undefined>
  const tk = walletTokens(p)
  const amt = (v: unknown) => (tk.treasury === 'tINR' ? fmt.money(Math.round(Number(v) * 100), true) : String(v))
  if (p.kind === 'wallet-policy' && q.targetFree !== undefined) return { k: 'Kept free in your reserve', v: Number(q.targetFree).toFixed(2), s: `in ${walletWords(tk.reserve)}, as proposed` }
  if (p.kind === 'wallet-pay' && q.amount !== undefined) return { k: 'Pays', v: amt(q.amount), s: `in ${walletWords(tk.treasury)}, as proposed` }
  if (p.kind === 'wallet-ring-fence' && q.amount !== undefined) return { k: 'Sets aside', v: amt(q.amount), s: `in ${walletWords(tk.treasury)}, as proposed` }
  return null
}

