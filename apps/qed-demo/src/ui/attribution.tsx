import { attributionOf } from '../../shared/price-rights.ts'
/** "Market data: Finnhub", linked to finnhub.io: shown beside every observed US price and every value derived from one (Finnhub's terms). The text and link come from the provider register (shared/price-rights.ts), the same one the server uses. */
export const FINNHUB_PROVIDER = 'finnhub'
export const attributionFor = (provider: string | null | undefined): { text: string; url: string } | null => attributionOf(provider)
export function MarketDataAttribution({ provider, attribution }: { provider?: string | null; attribution?: { text: string; url: string } | null }) {
  const a = attribution ?? attributionFor(provider)
  if (!a) return null
  return <a className="market-attribution small" href={a.url} target="_blank" rel="noopener noreferrer">{a.text}</a>
}
