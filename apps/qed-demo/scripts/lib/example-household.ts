/**
 * R17 G-SETUP: household set-up takes no default (shared/setup-fields.ts): whoever opens a household states every field. A script
 * that opens one for a journey states the example household's figures in a currency, read from the server it runs against (GET
 * /api/household/defaults: the figures the set-up form once filled in by itself), every field given. Where the household opens
 * empty (test money: the example's balances read as zero), it states the currency, the everyday spending and the floor only.
 * `over` replaces any figure.
 */
type Figures = Record<string, number>
export async function exampleHousehold(get: (path: string) => Promise<unknown>, currency = 'INR', over: { opening?: Figures; profile?: Record<string, unknown> } = {}): Promise<{ opening?: Figures; profile: Record<string, unknown> }> {
  const d = await get(`/api/household/defaults?currency=${encodeURIComponent(currency)}`) as { opening: Figures; profile: Figures }
  const { income, spending, line, personalLoanEmi, homeLoanEmi } = d.profile
  if (Object.values(d.opening).every((v) => Number(v) === 0)) return { profile: { spending, line, homeCurrency: currency, ...over.profile } }
  return { opening: { ...d.opening, ...over.opening }, profile: { income, spending, line, personalLoanEmi, homeLoanEmi, homeCurrency: currency, ...over.profile } }
}
