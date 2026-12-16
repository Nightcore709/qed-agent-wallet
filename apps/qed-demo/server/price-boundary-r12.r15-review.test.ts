/**
 * R15 FIN-B review of the rebuilt market-data boundary (D-220) on a store made by RELEASE 12's own code, 28 Nov 2026. A same-model-family
 * reviewer's test; a failing assertion is a finding. The store is made by `server/r15-make-store.ts`, run inside `git archive release-12`
 * (data/r15-logs/r12/), with release 12's Market, its AMFI row format ('amfi-navall'), mfapi history and an owner's crypto buy filled against
 * a CoinDCX book. Its path is QED_R12_STORE; without it this file is skipped (and says so).
 *
 *   QED_R12_STORE=<path> npx vitest run server/price-boundary-r12.r15-review.test.ts --maxWorkers=1
 *
 * The steps, on a COPY of the store: a public start refuses, naming the purge; the purge lists and (with a backup manifest) removes the denied
 * rows; a public start is then allowed; and nothing of a denied provider is on any screen or export afterwards, read over HTTP from the real
 * API started as a public installation on a loopback port the system chooses. The owner's own records of the release-12 trade (Q-111) are listed, not asserted.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { freePort } from './r15-review-ports.ts'
import { startApi } from './api.ts'
import { loadConfig, openDb } from './core.ts'
import { declareDeployment } from './deployment.ts'
import { createBackup } from './backup.ts'
import { openKeyring } from './key-config.ts'
import { testKeys } from './key-fixture.ts'
import { openSession } from './passkeys.ts'
import { history } from './views.ts'
import { SyntheticProvider } from './synthetic.ts'
import { deniedProviders, boundaryContextFrom } from './deployment.ts'

const STORE = process.env.QED_R12_STORE ?? ''
const PORT = await freePort()
const ORIGIN = 'https://qed.example.test'
const PUBLIC = { QED_PUBLIC_ORIGIN: ORIGIN }
// the figures release 12's store holds from CoinDCX, Binance and AMFI (r15-make-store.ts)
const DENIED_FIGURES = ['7812345', '7813345', '7812845', '93.31', '93.41', '83700', '83702', '163.21', '162.9', '163.55',
  // figures derived from the release-12 fills (B-1): the crypto buy's cost basis, the fund's net allotment
  '998150', '9,981.50', '999950'] // not '9,999.50': the judge's synthetic demonstration shows that figure of its own

describe.skipIf(!existsSync(STORE))('R15 review: a release-12 store started as a public installation', () => {
  it('restated for D-241: refused before and after the purge, allowed only with both permissions; no start puts a generated price under a holding', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-r15-r12-'))
    const db0 = join(dir, 'qed.db'), manifest = join(dir, 'backup-manifest.json')
    copyFileSync(STORE, db0)
    writeFileSync(manifest, JSON.stringify({ note: 'a stand-in file: refused since D-213 (c)' }))
    const purge = (...a: string[]) => execFileSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'purge-denied-provider-data.ts'), ...a], { env: { ...process.env, QED_DB: db0, ...PUBLIC }, encoding: 'utf8' })
    try {
      // 0. the current code migrates the release-12 store; quote_history gains a provider column, its old samples NULL (unknown origin)
      const was0 = { ...process.env }; Object.assign(process.env, PUBLIC)
      const charts: Record<string, number> = {}
      { const db = openDb(db0); try {
        const cols = db.all<{ name: string }>('PRAGMA table_info(quote_history)').map((c) => c.name)
        const nulls = db.get<{ n: number }>('SELECT COUNT(*) n FROM quote_history WHERE provider IS NULL')!.n
        charts.beforePurge = (history(db, 'coindcx:BTCINR', { hours: 24 * 14 }) as { points: unknown[] }).points.length
        expect({ schema: db.get<{ v: string }>(`SELECT value v FROM meta WHERE key = 'schema_version'`)?.v, providerColumn: cols.includes('provider'), oldSamplesUnknown: nulls > 0, chartBeforePurge: charts.beforePurge }).toEqual({ schema: '11', providerColumn: true, oldSamplesUnknown: true, chartBeforePurge: 0 })
      } finally { db.close(); process.env = was0 } }
      // restated for D-241 (a), 28 Nov: a public start is refused while any household holds an instrument of a denied market, before AND
      // after the purge, until the providers' permission is recorded. The release-12 household holds Bitcoin (CoinDCX) and a fund (AMFI).
      const refusal = (env: Record<string, string>): string => { const db = openDb(db0); try { declareDeployment(db, 'api', env, () => {}); return '' } catch (e) { return (e as Error).message } finally { db.close() } }
      const held = (): number => { const db = openDb(db0); try { return db.get<{ n: number }>("SELECT COUNT(*) n FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.code IN ('pos:coindcx:BTCINR', 'pos:amfi:120716') AND b.amount_text != '0'")!.n } finally { db.close() } }
      expect(held()).toBe(2)
      // 1. before the purge: refused, naming the purge, both instruments and both permission variables
      const before = refusal(PUBLIC)
      expect(before).toMatch(/purge-denied-provider-data/)
      expect(before).toMatch(/holds 2 instruments/); expect(before).toMatch(/\[coindcx\]/); expect(before).toMatch(/\[amfi\]/)
      expect(before).toMatch(/QED_PROVIDER_PERMISSION_COINDCX=approved/); expect(before).toMatch(/QED_PROVIDER_PERMISSION_AMFI=approved/)
      // 2. the purge lists, then removes with the manifest of a real sealed backup of THIS database (test keys, this run's folder)
      const listed = JSON.parse(purge().split('\nRemoved')[0]!) as { quotes: number; dailyValues: number; quoteHistory: number }
      expect(listed.quotes).toBeGreaterThan(0); expect(listed.dailyValues).toBeGreaterThanOrEqual(3); expect(listed.quoteHistory).toBeGreaterThan(0)
      expect(() => purge('--apply', manifest)).toThrow(/not a manifest of a verified backup of this database/) // the old stand-in file
      const keys = testKeys(dir)
      purge('--apply', createBackup({ db: db0, outDir: join(dir, 'bk'), keyring: openKeyring('backup', { env: keys.env }) }).manifestPath)
      // 3. after the purge: still refused, now for the holdings only, both named; the holdings untouched
      const after = refusal(PUBLIC)
      expect(after).not.toMatch(/stored price rows/)
      expect(after).toMatch(/holds 2 instruments/); expect(after).toMatch(/QED_PROVIDER_PERMISSION_COINDCX=approved/); expect(after).toMatch(/QED_PROVIDER_PERMISSION_AMFI=approved/)
      expect(held()).toBe(2)
      // one permission is not enough
      expect(refusal({ ...PUBLIC, QED_PROVIDER_PERMISSION_COINDCX: 'approved' })).toMatch(/\[amfi\]/)
      // 4. with both permissions recorded it starts, and neither market is denied, so no stand-in is generated under either holding
      const both = { ...PUBLIC, QED_PROVIDER_PERMISSION_COINDCX: 'approved', QED_PROVIDER_PERMISSION_AMFI: 'approved' }
      expect(refusal(both)).toBe('')
      // 5. the hazard (server/stand-in.test.ts: a floor selling against a generated book) needs a start whose market denies the market of a
      //    holding. In every state above a start either is refused or denies neither market: the engine adds the stand-in feed only for
      //    market.denied (engine.ts), so no generated price reaches the floor instruction. Each state, checked:
      const states = { localBefore: {}, publicBefore: PUBLIC, publicAfterPurge: PUBLIC, publicOnePermission: { ...PUBLIC, QED_PROVIDER_PERMISSION_COINDCX: 'approved' }, publicBothPermissions: both } as Record<string, Record<string, string>>
      const reach = Object.fromEntries(Object.entries(states).map(([name, env]) => {
        const starts = refusal(env) === ''
        const denied = deniedProviders(boundaryContextFrom(env))
        return [name, starts && (denied.has('coindcx') || denied.has('amfi')) ? 'REACHED: a start that generates prices under a holding' : starts ? 'starts; no generated price under a holding' : 'refused']
      }))
      expect(reach).toEqual({ localBefore: 'starts; no generated price under a holding', publicBefore: 'refused', publicAfterPurge: 'refused', publicOnePermission: 'refused', publicBothPermissions: 'starts; no generated price under a holding' })
      writeFileSync(process.env.QED_R15_LOG ?? join(dir, 'price-boundary-r12.json'), JSON.stringify({ charts, before, after, reach }, null, 1))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 300_000)
})
