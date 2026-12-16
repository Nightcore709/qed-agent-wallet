/** What a holding is counted in, said once for the server and the screens: a share is a share; an ETF, a bill, a bond and a fund are units; anything else is its own asset. */
export const unitsWord = (kind: string, asset: string): string => (kind === 'mutual_fund' || kind === 'etf' || kind === 'tbill' || kind === 'gsec' ? 'units' : kind === 'equity' ? 'shares' : asset)
