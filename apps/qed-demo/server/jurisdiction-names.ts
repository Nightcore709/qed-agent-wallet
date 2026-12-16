/**
 * The countries a household can declare, in the words a refusal uses (R17: a leaf module, so that the parts table and the offers of
 * server/eligibility.ts say a country and a list of countries in the same words without importing one another).
 */
export const JURISDICTION_NAMES: Readonly<Record<string, string>> = { IN: 'India', US: 'the United States', UK: 'the United Kingdom', EU: 'the European Union', SG: 'Singapore', AE: 'the United Arab Emirates' }
export const nameOf = (j: string): string => JURISDICTION_NAMES[j] ?? j
export const listOf = (js: readonly string[]): string => (js.length === 1 ? nameOf(js[0]!) : `${js.slice(0, -1).map(nameOf).join(', ')} and ${nameOf(js.at(-1)!)}`)
