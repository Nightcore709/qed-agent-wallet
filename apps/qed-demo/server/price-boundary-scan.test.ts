/**
 * One price boundary (R15), enforced by a scan: only these server files read the price tables (quotes, quote_history, daily_values).
 * A file not listed fails this test, so a new reader of prices is a reviewed change: it either goes through server/price-boundary.ts
 * (what leaves for a screen, a chart, an export or the judge page) or is added here with its reason.
 *
 *   boundary  wraps prices with their provider's licence, source, time, coverage and freshness before they leave (views.ts, the stream in api.ts)
 *   ingest    writes or prunes prices; nothing leaves
 *   compute   reads prices to work out a derived figure (a return, a risk, a plan); its output states its source in prose, and is NOT
 *             yet wrapped in the envelope: see apps/qed-demo/docs/PROVIDERS.md, "Derived values"
 *   ops       the operator's own command-line status; never served
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const READERS: Record<string, 'boundary' | 'ingest' | 'compute' | 'ops'> = {
  'views.ts': 'boundary', 'api.ts': 'boundary',
  'market.ts': 'ingest', 'synthetic.ts': 'ingest', 'securities.ts': 'ingest', 'us-prices.ts': 'ingest',
  // R17: engine.ts's hourly prune of quote_history moved to quote-thinning.ts (thins and expires old samples; nothing leaves)
  'quote-thinning.ts': 'ingest',
  'lab.ts': 'compute', 'ideas.ts': 'compute', 'programs.ts': 'compute', 'institutional.ts': 'compute', 'benchmark.ts': 'compute', 'venues.ts': 'compute',
  // valuation.ts (29 Nov 2026, the lead's review): today's change in a holding reads the earlier price from quote_history and, for a fund, the NAV of
  // the day before from daily_values; both through deployment.ts allowedSql and then the store's own rule (Market.allows), so no denied provider's row is used.
  'valuation.ts': 'compute',
  'main.ts': 'ops',
}
const PRICE_TABLE = /\b(?:FROM|JOIN)\s+(quotes|quote_history|daily_values)\b/i

describe('the price boundary scan', () => {
  it('only the listed files read a price table', () => {
    const dir = import.meta.dirname
    const readers = readdirSync(dir).filter((n) => n.endsWith('.ts') && !n.includes('.test.') && n !== 'testkit.ts' && n !== 'schema-fixture.ts' && PRICE_TABLE.test(readFileSync(join(dir, n), 'utf8')))
    const unlisted = readers.filter((n) => !READERS[n])
    expect(unlisted, `these files read a price table and are not in the boundary scan's list: ${unlisted.join(', ')}`).toEqual([])
    const stale = Object.keys(READERS).filter((n) => !readers.includes(n))
    expect(stale, `listed but no longer reading a price table: ${stale.join(', ')}`).toEqual([])
  })
  it('the boundary files use the boundary: the market view and the stream carry the provider', () => {
    const views = readFileSync(join(import.meta.dirname, 'views.ts'), 'utf8'), api = readFileSync(join(import.meta.dirname, 'api.ts'), 'utf8')
    expect(views).toContain('registryView(boundaryContextFrom(process.env))')
    expect(views).toContain('historyRights(')
    expect(api).toMatch(/SELECT instrument_id, price_type, price, source_ts, recv_ts, provider FROM quotes/)
  })
})
