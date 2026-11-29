/**
 * The blockchain wallet's own units in words (R15, D-197): a wallet's treasury is a test token of whichever currency its owner
 * chose (tINR by default; tCNY, tCNH, tHKD and the rest since S5 and R15), so a screen that summarises it names that token, never
 * "test rupees" by habit, and writes its figure at the token's own decimals, not through the household's currency formatter.
 */
import { tokenBySymbol, unitsText } from '../../shared/chain-assets.ts'
import { fmt } from './core.ts'

/** "test rupees", "test onshore renminbi": the token's words; test rupees when the symbol is not given (the usual treasury). */
export const walletWords = (token?: string | null): string => (token ? tokenBySymbol(token)?.many ?? 'test tokens' : 'test rupees') // rupee-ok: the usual wallet treasury is tINR, test rupees

/** A raw token amount: the usual tINR in the household's own formatter, any other token at its decimals with its words. */
export function walletAmount(raw: string | number, token?: string | null, decimals?: number | null): string {
  if (!token || token === 'tINR') return fmt.money(Number(raw), true)
  const t = tokenBySymbol(token)
  return `${unitsText(BigInt(raw), decimals ?? t?.decimals ?? 2)} ${t?.many ?? token}`
}
