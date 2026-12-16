/**
 * The one table of record names (shared/record-names.ts) against the screens and the snapshot (R15, round 4). A name a screen shows for a
 * record must stay in that screen, and every money value the model is sent must have an entry, so Ask's claim check and the interface can
 * never drift apart without a test saying so. Deterministic; no model.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildContext } from './ai.ts'
import { isMoneyLeaf } from './ask-claims.ts'
import { defaultsFor } from './household.ts'
import { withHome } from './home-currency.ts'
import { ensureCurrencyAccounts } from './fx.ts'
import { makeKit, T0 } from './testkit.ts'
import { RECORD_NAMES, recordNameOf } from '../shared/record-names.ts'

const app = join(import.meta.dirname, '..')
const walk = (dir: string, out: string[] = []): string[] => { for (const f of readdirSync(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) { if (!/node_modules|dist|data|evidence/.test(f)) walk(p, out) } else if (/\.(tsx?)$/.test(f) && !/\.test\.|record-names|ask-claims|ask-careful/.test(f)) out.push(p) } return out }
const sources = ['src', 'server', 'shared'].flatMap((d) => walk(join(app, d))).map((p) => readFileSync(p, 'utf8').toLowerCase()).join('\n')

describe('the names the screens show for a record', () => {
  it('each name in the table is still written on a screen or in the server that builds what a screen shows', () => {
    const missing = RECORD_NAMES.flatMap((r) => r.screen.filter((n) => !sources.includes(n.toLowerCase())).map((n) => `${r.sample}: "${n}"`))
    expect(missing).toEqual([])
  })
  it('a sample path of each entry finds that entry, and no earlier one', () => {
    for (const r of RECORD_NAMES) expect(recordNameOf(r.sample), r.sample).toBe(r)
  })
  it('every money value of the snapshot a household is sent has an entry, in rupees, in dollars, and with another currency held', () => {
    const leaves = (v: unknown, path: string, out: string[] = []): string[] => {
      if (isMoneyLeaf(v)) out.push(path)
      else if (Array.isArray(v)) v.forEach((x, i) => leaves(x, `${path}[${i}]`, out))
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) leaves(x, path ? `${path}.${k}` : k, out)
      return out
    }
    const rupee = makeKit(), d = defaultsFor('USD'), dollar = makeKit({ opening: d.opening, profile: { ...d.profile } })
    ensureCurrencyAccounts(rupee.db, rupee.userId, 'USD')
    const paths = [...leaves(withHome(rupee.db, rupee.userId, () => buildContext(rupee.ctx, rupee.userId, T0)), ''), ...leaves(withHome(dollar.db, dollar.userId, () => buildContext(dollar.ctx, dollar.userId, T0)), '')]
    expect(paths.length).toBeGreaterThan(20)
    expect([...new Set(paths.filter((p) => !recordNameOf(p)))]).toEqual([])
    // the total of what is due, which Home shows as "Due in the next 30 days", is a record Ask can be asked about
    expect(paths).toContain('qedCalculations.dueInNext30DaysTotal')
  })
})
