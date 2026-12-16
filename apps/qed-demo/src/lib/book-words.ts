/**
 * Where a price came from, in a sentence. One decision, the server's: the provider's own record (shared/price-rights.ts basisFor). A price this
 * installation generated is never called a book that belongs to someone; a source the record does not hold is neither called generated nor
 * given a book (it is said to be unrecorded); only a recorded market keeps "<provider>'s order book". One place for the Grow fills list, the
 * Record page and the estimate's age line.
 */
import { basisFor } from '../../shared/price-rights.ts'
import { sourceName } from './core.ts'

type Src = string | null | undefined
export const isGenerated = (provider: Src): boolean => basisFor(provider) === 'generated'
const unrecorded = (provider: Src): boolean => basisFor(provider) === 'unrecorded'
const owner = (provider: Src): string => (provider ? `${sourceName(provider)}'s` : 'The venue\'s')
/** "against CoinDCX's order book", "at a price generated on this QED installation, not market data", or "at a price whose source is not recorded". */
export const againstBook = (provider: Src): string => (isGenerated(provider) ? 'at a price generated on this QED installation, not market data' : unrecorded(provider) ? 'at a price whose source is not recorded' : `against ${owner(provider)} order book`)
/** The start of a sentence about a price's source. */
export const bookSubject = (provider: Src): string => (isGenerated(provider) ? 'A price generated on this QED installation, not market data' : unrecorded(provider) ? 'A price whose source is not recorded' : `${owner(provider)} order book`)
/** "Priced on CoinDCX's order book", "Priced from prices generated on this QED installation, not market data", or "Priced from a source that is not recorded". */
export const pricedOn = (provider: Src): string => (isGenerated(provider) ? 'Priced from prices generated on this QED installation, not market data' : unrecorded(provider) ? 'Priced from a source that is not recorded' : `Priced on ${owner(provider)} order book`)
