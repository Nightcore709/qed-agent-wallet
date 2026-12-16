/**
 * The one price boundary (R15). A price that leaves the server for a screen, a chart, a cache, an export or the judge page is
 * wrapped here with its provider's licence, source, source time, receipt time, coverage and freshness, and with what the provider's
 * terms let QED do with it, one answer per use (shared/price-rights.ts). The market view, the price history and the live stream
 * use it; server/price-boundary-scan.test.ts fails when any other server file reads a price table, so a new reader has to be
 * listed and reviewed. A provider QED has no record of is reported as unknown, never as permitted.
 */
import { freshness, type Tick } from './market.ts'
import type { Instrument } from './registry.ts'
import { mayUse, PRICE_USES, PROVIDER_RIGHTS, providerRecord, type PriceUse, type ProviderRecord, type RightStatus } from '../shared/price-rights.ts'

export interface PriceEnvelope {
  provider: string
  known: boolean
  name: string | null
  licence: string | null
  sourceUrl: string | null
  coverage: string | null
  cadence: string | null
  attribution: { text: string; url: string } | null
  synthetic: boolean
  sourceTs: number | null
  recvTs: number
  precision: string
  freshness: { ageMs: number | null; stale: boolean; usableForExecution: boolean; label: string }
  /** Per use: the status, and whether a third party (anyone who is not the owner reviewing their own build) may be shown it in this deployment. */
  uses: Record<PriceUse, { status: RightStatus | 'unknown'; allowed: boolean }>
}

export { boundaryContextFrom, deniedProviders, providerMay, permissionVar, type BoundaryContext } from './deployment.ts'
import { providerMay, type BoundaryContext } from './deployment.ts'

export function envelope(t: Pick<Tick, 'provider' | 'sourceTs' | 'recvTs' | 'precision'>, inst: Instrument, now: number, bc: BoundaryContext): PriceEnvelope {
  const r: ProviderRecord | null = providerRecord(t.provider)
  const f = freshness(t as Tick, inst, now)
  const uses = Object.fromEntries(PRICE_USES.map((u) => {
    const v = providerMay(bc, t.provider, u)
    return [u, { status: v.status, allowed: v.allowed }]
  })) as PriceEnvelope['uses']
  return {
    provider: t.provider, known: r !== null, name: r?.name ?? null, licence: r?.licence ?? null, sourceUrl: r?.sourceUrl ?? null, coverage: r?.coverage ?? null, cadence: r?.cadence ?? null,
    attribution: r?.attribution ?? null, synthetic: r?.class === 'synthetic', sourceTs: t.sourceTs, recvTs: t.recvTs, precision: t.precision,
    freshness: { ageMs: Number.isFinite(f.ageMs) ? f.ageMs : null, stale: f.stale, usableForExecution: f.usableForExecution, label: f.label }, uses,
  }
}

/** The register as the market view carries it, once: every provider QED knows, with its licence, coverage and each use. */
export function registryView(bc: BoundaryContext): Record<string, Omit<ProviderRecord, 'rights'> & { uses: PriceEnvelope['uses'] }> {
  const out: Record<string, Omit<ProviderRecord, 'rights'> & { uses: PriceEnvelope['uses'] }> = {}
  for (const id of Object.keys(PROVIDER_RIGHTS)) {
    const r = providerRecord(id)!
    const { rights: _r, ...rest } = r
    void _r
    out[id] = { ...rest, uses: Object.fromEntries(PRICE_USES.map((u) => { const v = providerMay(bc, id, u); return [u, { status: v.status, allowed: v.allowed }] })) as PriceEnvelope['uses'] }
  }
  return out
}
