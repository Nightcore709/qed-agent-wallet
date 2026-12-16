/**
 * D-241 (a) on a store made by release 12's own code (QED_R12_STORE=<path>; skipped without it): a public start is refused before the purge AND after it while the
 * two holdings exist (0.00127 BTC bought at a CoinDCX price, units of a Nifty 50 fund bought at an AMFI NAV); allowed with both providers' permission recorded;
 * and the purge (with a real backup of the store) never touches the holdings.
 */
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { createBackup } from './backup.ts'
import { openDb } from './core.ts'
import { declareDeployment } from './deployment.ts'
import { openKeyring } from './key-config.ts'
import { testKeys } from './key-fixture.ts'

const STORE = process.env.QED_R12_STORE ?? ''
const PUBLIC = { QED_PUBLIC_ORIGIN: 'https://qed.example.test' }
const held = (db: ReturnType<typeof openDb>): string[] => db.all<{ code: string }>("SELECT a.code FROM balances b JOIN accounts a ON a.id = b.account_id WHERE LOWER(a.code) LIKE LOWER('pos:%') AND b.amount_text != '0' ORDER BY a.code").map((r) => r.code)
describe.skipIf(!STORE)('a release-12 store started as a public installation (D-241)', () => {
  it('is refused before and after the purge while the holdings exist, and allowed with the permissions recorded', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-r12-d241-'))
    try {
      const path = join(dir, 'qed.db'); copyFileSync(STORE, path)
      const db = openDb(path)
      try {
        const before = held(db); expect(before.length).toBe(2)
        const msg = (() => { try { declareDeployment(db, 'api', PUBLIC, () => undefined); return '' } catch (e) { return (e as Error).message } })()
        expect(msg).toMatch(/stored price rows/); expect(msg).toMatch(/2 instruments whose market it may not show/)
        // a real sealed backup of this store, then the purge
        const keys = testKeys(dir)
      db.close()
        const manifest = createBackup({ db: path, outDir: join(dir, 'bk'), keyring: openKeyring('backup', { env: keys.env }) }).manifestPath
        execFileSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'purge-denied-provider-data.ts'), '--apply', manifest], { env: { ...process.env, QED_DB: path, ...PUBLIC }, encoding: 'utf8', stdio: 'pipe' })
        const after = openDb(path)
        try {
          expect(held(after)).toEqual(before) // the purge never touches holdings
          const msg2 = (() => { try { declareDeployment(after, 'engine', PUBLIC, () => undefined); return '' } catch (e) { return (e as Error).message } })()
          expect(msg2).toMatch(/2 instruments whose market it may not show/); expect(msg2).not.toMatch(/stored price rows/)
          expect(msg2).toMatch(/QED_PROVIDER_PERMISSION_COINDCX=approved/); expect(msg2).toMatch(/QED_PROVIDER_PERMISSION_AMFI=approved/)
          expect(declareDeployment(after, 'api', { ...PUBLIC, QED_PROVIDER_PERMISSION_COINDCX: 'approved', QED_PROVIDER_PERMISSION_AMFI: 'approved' }, () => undefined).mode).toBe('public')
        } finally { after.close() }
      } finally { try { db.close() } catch { /* already closed */ } }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
