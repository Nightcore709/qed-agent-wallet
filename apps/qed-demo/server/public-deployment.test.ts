/**
 * RISK-046 enforced at the price boundary (R15): a deployment declares itself public (QED_PUBLIC_ORIGIN) or is the owner's own local review.
 * On a public address a provider's prices are fetched, stored, read and shown only where its right is permitted, or the owner has recorded
 * that provider's written permission (QED_PROVIDER_PERMISSION_<ID>=approved); otherwise its market is generated and says so. On the local
 * review nothing changes. A test for each provider and each use, on both kinds of stack.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { liveHolders, processAlive } from './deployment.ts'
import { researchProviders, researchShown } from './lab.ts'
import { openDb } from './core.ts'
import { createBackup } from './backup.ts'
import { openKeyring } from './key-config.ts'
import { testKeys } from './key-fixture.ts'
import { allowedProviders, allowedSql, boundaryContextFrom, declareDeployment, deniedProviders, deploymentMode, permissionVar, providerMay } from './deployment.ts'
import { buildProviders, Market } from './market.ts'
import { history, marketView } from './views.ts'
import { SyntheticProvider } from './synthetic.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { ownerOrder } from './us-test-helpers.ts'
import { investigate } from './ideas.ts'
import { PRICE_USES, PROVIDER_RIGHTS } from '../shared/price-rights.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it seals the SQLite store file before purging')

const PUBLIC = { QED_PUBLIC_ORIGIN: 'https://qed.example.in' }
const withEnv = (env: Record<string, string>, f: () => void | Promise<void>) => async () => {
  const saved: Record<string, string | undefined> = {}
  for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k] }
  try { await f() } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v } }
}
afterEach(() => { delete process.env.QED_PUBLIC_ORIGIN })
const REAL = Object.keys(PROVIDER_RIGHTS).filter((id) => !id.startsWith('synthetic'))

describe('which providers a deployment may use, for each use', () => {
  it('the owner\'s own local review denies none: the existing gates stand', () => {
    expect([...deniedProviders(boundaryContextFrom({}))]).toEqual([])
    for (const id of REAL) for (const u of PRICE_USES) if (!(id === 'finnhub')) expect(providerMay(boundaryContextFrom({}), id, u).allowed || ['conditional'].includes(providerMay(boundaryContextFrom({}), id, u).status), `${id}.${u}`).toBe(true)
  })
  it('a public address denies every real provider that is not permitted, for display and for storage; synthetic is never denied', () => {
    const d = deniedProviders(boundaryContextFrom(PUBLIC))
    for (const id of ['coindcx', 'amfi', 'mfapi-history', 'binance', 'coinbase', 'nyfed', 'finnhub', 'frankfurter']) expect(d.has(id), id).toBe(true)
    expect(d.has('synthetic')).toBe(false); expect(d.has('synthetic-markets')).toBe(false)
  })
  it('on a public address each use of each real provider is denied unless the right is permitted: CoinDCX and AMFI in every use', () => {
    const bc = boundaryContextFrom(PUBLIC)
    for (const id of ['coindcx', 'amfi']) for (const u of PRICE_USES) expect(providerMay(bc, id, u).allowed, `${id}.${u}`).toBe(false)
    // the one permitted right: NY Fed storage, and Frankfurter storage (no restriction found); display of either is still denied
    expect(providerMay(bc, 'nyfed', 'storage').allowed).toBe(true); expect(providerMay(bc, 'nyfed', 'display').allowed).toBe(false)
  })
  it('the owner\'s recorded written permission, one per provider, lifts exactly that provider', () => {
    const bc = boundaryContextFrom({ ...PUBLIC, [permissionVar('coindcx')]: 'approved' })
    expect(permissionVar('mfapi-history')).toBe('QED_PROVIDER_PERMISSION_MFAPI_HISTORY')
    for (const u of PRICE_USES) expect(providerMay(bc, 'coindcx', u).allowed, u).toBe(true)
    expect(providerMay(bc, 'amfi', 'display').allowed).toBe(false)
    expect(deniedProviders(bc).has('coindcx')).toBe(false); expect(deniedProviders(bc).has('amfi')).toBe(true)
    expect(boundaryContextFrom({ ...PUBLIC, [permissionVar('amfi')]: 'yes' }).permission.has('amfi')).toBe(false) // only the word "approved"
  })
})

describe('on a public stack', () => {
  it('stores nothing from a denied provider and does not read what is stored; generated prices (synthetic) pass', withEnv(PUBLIC, () => {
    const k = makeKit()
    k.market.update({ instrumentId: 'coindcx:BTCINR', type: 'bid', price: '5000000.00', sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'coindcx' })
    k.market.update({ instrumentId: 'coindcx:ETHINR', type: 'bid', price: '260000.00', sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic' })
    k.market.flush()
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM quotes WHERE provider = 'coindcx'")!.n).toBe(0)
    expect(k.market.get('coindcx:BTCINR', 'bid')).toBeUndefined()
    expect(k.market.get('coindcx:ETHINR', 'bid')?.provider).toBe('synthetic')
    // a row stored earlier (before the deployment was public) is not read
    k.db.run("INSERT INTO quotes (instrument_id, price_type, price, size, source_ts, source_precision, recv_ts, provider, seq) VALUES ('coindcx:SOLINR', 'bid', '1', NULL, 1, 'ms', 1, 'coindcx', 9)")
    expect(new Market(k.db, k.clock).get('coindcx:SOLINR', 'bid')).toBeUndefined()
  }))
  it('is not given a fetcher for a denied provider; the permitted one it is', withEnv(PUBLIC, () => {
    expect(buildProviders(makeKit().market).map((p) => p.name)).toEqual([])
  }))
  it('a permission brings back exactly that provider\'s fetcher', withEnv({ ...PUBLIC, [permissionVar('coindcx')]: 'approved' }, () => {
    expect(buildProviders(makeKit().market).map((p) => p.name)).toEqual(['coindcx'])
  }))
  it('the generator covers exactly the denied providers\' markets, labelled synthetic', withEnv(PUBLIC, () => {
    const k = makeKit()
    new SyntheticProvider(k.market, { only: k.market.denied }).tick(k.clock.now()); k.market.flush()
    const row = (id: string) => k.db.get<{ provider: string }>('SELECT provider FROM quotes WHERE instrument_id = ? LIMIT 1', id)
    expect(row('coindcx:BTCINR')?.provider).toBe('synthetic')
    expect(row('amfi:120716')?.provider).toBe('synthetic')
    expect(row('xus:SPY')).toBeUndefined() // the securities desks are generated by their own feed
  }))
  it('the market view omits a denied provider\'s stored quote and says every provider\'s rights', withEnv(PUBLIC, () => {
    const k = makeKit()
    k.db.run("INSERT INTO quotes (instrument_id, price_type, price, size, source_ts, source_precision, recv_ts, provider, seq) VALUES ('coindcx:BTCINR', 'bid', '5000000.00', NULL, 1, 'ms', 1, 'coindcx', 1)")
    const v = marketView(k.db, k.market, k.clock.now()) as { instruments: { id: string; quotes: Record<string, unknown> }[]; rights: Record<string, { uses: Record<string, { allowed: boolean }> }> }
    expect(v.instruments.find((i) => i.id === 'coindcx:BTCINR')!.quotes.bid).toBeUndefined()
    expect(v.rights.coindcx!.uses.display!.allowed).toBe(false)
  }))
  it('a chart does not draw a denied provider\'s history, streamed or daily', withEnv(PUBLIC, () => {
    const k = makeKit()
    k.db.run("INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES ('amfi:120716', '2026-11-16', '100.0000', 1, 'amfi')")
    k.db.run("INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES ('amfi:120716', '2026-11-17', '101.0000', 1, 'synthetic')")
    const h = history(k.db, 'amfi:120716', { days: 30 }) as { points: { t: string }[]; sources: string[] }
    expect(h.sources).toEqual(['synthetic']); expect(h.points.map((p) => p.t)).toEqual(['2026-11-17'])
    k.db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts) VALUES ('coindcx:BTCINR', 'bid', '5', 1, ?)", Date.now())
    expect((history(k.db, 'coindcx:BTCINR', { hours: 6 }) as { points: unknown[] }).points).toEqual([])
  }))
  it('the derived-value readers compute from no denied provider: an idea on a fund whose only record is AMFI\'s has no record to judge by, on public; on local it has', async () => {
    const run = async (): Promise<number> => {
      const k = makeKit(); k.nav('amfi:120716', '2026-11-17', '205.0000')
      for (let d = 1; d <= 600; d++) { const date = new Date(Date.parse('2025-03-01') + d * 86_400_000); if (date.getUTCDay() % 6 === 0) continue; k.db.run('INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, ?, ?, ?, ?) ON CONFLICT (instrument_id, value_date) DO UPDATE SET value = excluded.value, recv_ts = excluded.recv_ts, source = excluded.source', 'amfi:120716', date.toISOString().slice(0, 10), (100 + d / 10).toFixed(4), 1, 'amfi') }
      const i = await investigate(k.ctx, k.userId, '₹50,000 into the Nifty 50 index fund', { cadence: 'once' }, k.clock.now())
      return i.evidence.windows
    }
    const local = await run()
    expect(local).toBeGreaterThan(0)
    process.env.QED_PUBLIC_ORIGIN = PUBLIC.QED_PUBLIC_ORIGIN
    expect(await run()).toBe(0)
  })
})

describe('fail closed: an installation is local only when provably local', () => {
  it('loopback and no origin is local; an origin is public; a non-loopback bind with no origin is public; the image\'s own environment is public', () => {
    expect(deploymentMode({}).public).toBe(false) // QED_HOST defaults to 127.0.0.1
    expect(deploymentMode({ QED_HOST: '127.0.0.1' }).public).toBe(false)
    expect(deploymentMode({ QED_HOST: '::1' }).public).toBe(false)
    expect(deploymentMode({ QED_HOST: 'localhost' }).public).toBe(false)
    expect(deploymentMode({ QED_PUBLIC_ORIGIN: 'https://qed.example.in' }).public).toBe(true)
    expect(deploymentMode({ QED_PUBLIC_ORIGIN: '  ' }).public).toBe(false) // empty is unset
    expect(deploymentMode({ QED_HOST: '0.0.0.0' })).toMatchObject({ public: true, why: expect.stringMatching(/not a loopback address/) }) // a bind reachable from the network, with no origin (unset or mistyped on this process)
    expect(deploymentMode({ QED_HOST: '192.168.1.20' }).public).toBe(true)
    expect(deploymentMode({ QED_TRUST_PROXY_HOPS: '1' }).public).toBe(true) // a proxy stands in front: public, so forwarding headers are expected
    expect(deploymentMode({ QED_TRUST_PROXY_HOPS: '0' }).public).toBe(false)
    expect(deploymentMode({ NODE_ENV: 'production', QED_HOST: '0.0.0.0', QED_PUBLIC_ORIGIN: 'https://qed-judges-preview-production.up.railway.app' }).public).toBe(true)
    expect(deploymentMode({ NODE_ENV: 'production', QED_HOST: '0.0.0.0' }).public).toBe(true) // the image's own environment with the origin missing: closed
  })
  it('the owner\'s review build keeps what it shows: its own environment shape (ports 5174 to 5176, loopback, no origin) denies nothing', () => {
    const review = { QED_API_PORT: '5175', QED_WEB_PORT: '5174', QED_DB: '/x/qed.db' }
    expect(deploymentMode(review).public).toBe(false)
    expect([...deniedProviders(boundaryContextFrom(review))]).toEqual([]); expect(allowedProviders(boundaryContextFrom(review))).toBeNull(); expect(allowedSql('provider', review)).toBe('1 = 1')
  })
  it('an unknown provider id is denied everywhere on a public installation, and passes on the local review', withEnv(PUBLIC, async () => {
    const bc = boundaryContextFrom(PUBLIC)
    for (const u of PRICE_USES) expect(providerMay(bc, 'made-up-feed', u).allowed, u).toBe(false)
    expect(allowedProviders(bc)).not.toContain('made-up-feed')
    expect(allowedSql('source', PUBLIC)).not.toMatch(/made-up/); expect(allowedSql('source', PUBLIC)).toMatch(/^source IN \(/)
    const k = makeKit()
    k.market.update({ instrumentId: 'coindcx:BTCINR', type: 'bid', price: '1.00', sourceTs: 1, precision: 'ms', recvTs: 1, provider: 'made-up-feed' }); k.market.flush()
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM quotes WHERE provider = 'made-up-feed'")!.n).toBe(0)
    k.db.run("INSERT INTO quotes (instrument_id, price_type, price, size, source_ts, source_precision, recv_ts, provider, seq) VALUES ('coindcx:SOLINR', 'bid', '1', NULL, 1, 'ms', 1, 'old-release-id', 9)")
    expect(k.market.get('coindcx:SOLINR', 'bid')).toBeUndefined()
    expect(k.db.all(`SELECT 1 FROM quotes WHERE ${allowedSql('provider')}`)).toEqual([])
    // the source value the data model really writes for AMFI's daily NAVs is covered (alias), not a hole
    expect(providerMay(bc, 'amfi-navall', 'display').allowed).toBe(false); expect(providerMay(boundaryContextFrom({ ...PUBLIC, [permissionVar('amfi')]: 'approved' }), 'amfi-navall', 'display').allowed).toBe(true)
    k.db.run("INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES ('amfi:120716', '2026-11-16', '1', 1, 'amfi-navall')")
    expect(k.db.all(`SELECT 1 FROM daily_values WHERE ${allowedSql('source')}`)).toEqual([])
    delete process.env.QED_PUBLIC_ORIGIN
    expect(allowedSql('source')).toBe('1 = 1')
    expect(providerMay(boundaryContextFrom({}), 'made-up-feed', 'display').allowed).toBe(false) // the register answers "no rights row"; the local review does not ask it
    expect(makeKit().market.allows('made-up-feed')).toBe(true)
  }))
  it('the engine and the API must agree: a live process of the other kind with another mode refuses the start', () => {
    const k = makeKit()
    k.db.run('INSERT INTO meta (key, value) VALUES (?, ?)', 'deployment.engine', JSON.stringify({ mode: 'public', pid: process.ppid }))
    expect(() => declareDeployment(k.db, 'api', {}, () => undefined)).toThrow(/Both must read the same QED_PUBLIC_ORIGIN and QED_HOST/)
    const lines: string[] = []
    expect(declareDeployment(k.db, 'api', PUBLIC, (l) => lines.push(l)).mode).toBe('public')
    expect(JSON.parse(lines[0]!)).toMatchObject({ deployment: 'public', who: 'api' })
    k.db.run('UPDATE meta SET value = ? WHERE key = ?', JSON.stringify({ mode: 'public', pid: 999_999_999 }), 'deployment.engine') // a dead process's record does not block
    expect(declareDeployment(k.db, 'api', {}, () => undefined).mode).toBe('local')
  })
})

describe('a public start over stored data of a denied provider is refused', () => {
  it('names how many rows of which providers and the purge command; the local review start is unchanged; clean data starts', () => {
    const k = makeKit()
    k.db.run("INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES ('amfi:120716', '2026-11-16', '1', 1, 'amfi-navall')")
    k.db.run("INSERT INTO quotes (instrument_id, price_type, price, size, source_ts, source_precision, recv_ts, provider, seq) VALUES ('coindcx:SOLINR', 'bid', '1', NULL, 1, 'ms', 1, 'old-release-id', 9)")
    expect(() => declareDeployment(k.db, 'api', PUBLIC, () => undefined)).toThrow(/2 stored price rows of providers it may not use: 1 in quotes from unknown "old-release-id"; 1 in daily_values from amfi.*scripts\/purge-denied-provider-data\.ts/)
    expect(declareDeployment(k.db, 'engine', {}, () => undefined).mode).toBe('local') // the owner's own review starts as before
    k.db.run('DELETE FROM daily_values'); k.db.run('DELETE FROM quotes')
    k.db.run("INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES ('amfi:120716', '2026-11-16', '1', 1, 'synthetic')")
    expect(declareDeployment(k.db, 'api', PUBLIC, () => undefined).mode).toBe('public')
  })
})

describe('B-4: only what the allow-list denies is blanked in a chart', () => {
  it('a generated market\'s own samples show on a public installation; a denied provider\'s and a sample of unknown origin do not; a local review shows all', withEnv(PUBLIC, () => {
    const k = makeKit(); const now = Date.now()
    const ins = (price: string, provider: string | null, dt: number) => k.db.run('INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES (?, ?, ?, ?, ?, ?)', 'coindcx:BTCINR', 'bid', price, 1, now - dt, provider)
    ins('1', 'synthetic', 3000); ins('2', 'coindcx', 2000); ins('3', null, 1000)
    const h = history(k.db, 'coindcx:BTCINR', { hours: 6 }) as { points: { v: number }[] }
    expect(h.points.map((p) => p.v)).toEqual([1])
    delete process.env.QED_PUBLIC_ORIGIN
    expect((history(k.db, 'coindcx:BTCINR', { hours: 6 }) as { points: unknown[] }).points).toHaveLength(3)
  }))
})

describe('B-5 and PR4: a process that exists is alive (EPERM), and the purge refuses beside a running installation and without a manifest', () => {
  it('EPERM from kill(pid, 0) means the process exists; ESRCH means it does not', () => {
    const spy = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('eperm'), { code: 'EPERM' }) })
    try { expect(processAlive(4242)).toBe(true) } finally { spy.mockRestore() }
    const gone = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('esrch'), { code: 'ESRCH' }) })
    try { expect(processAlive(4242)).toBe(false) } finally { gone.mockRestore() }
    expect(processAlive(process.pid)).toBe(true)
  })
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('the purge needs --apply <manifest>, refuses while an engine or API process recorded in the database still exists, and then runs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-r15-purge2-'))
    try {
      const path = join(dir, 'qed.db'); const db = openDb(path)
      db.run("INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES ('amfi:120716', '2026-11-16', '1', 1, 'amfi-navall')")
      db.run('INSERT INTO meta (key, value) VALUES (?, ?)', 'deployment.engine', JSON.stringify({ mode: 'public', pid: process.ppid }))
      expect(liveHolders(db)).toEqual([{ who: 'engine', pid: process.ppid }])
      db.close()
      // a real, sealed backup of THIS database and its manifest (server/sealed.ts), as the backup script writes them
      const keys = testKeys(dir)
      const manifest = createBackup({ db: path, outDir: join(dir, 'bk'), keyring: openKeyring('backup', { env: keys.env }) }).manifestPath
      const run = (...a: string[]) => execFileSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'purge-denied-provider-data.ts'), ...a], { env: { ...process.env, QED_DB: path, ...PUBLIC }, encoding: 'utf8', stdio: 'pipe' })
      expect(() => run('--apply')).toThrow(/needs the backup manifest path/)
      expect(() => run('--apply', manifest)).toThrow(/still hold/) // the engine holds the database: refused before the database is opened for writing
      const empty = join(dir, 'empty.json'); writeFileSync(empty, '')
      expect(() => run('--apply', dir)).toThrow(/still hold|not a manifest of a verified backup/); expect(() => run('--apply', empty)).toThrow(/still hold|not a manifest of a verified backup/)
      const d2 = openDb(path); d2.run('DELETE FROM meta WHERE key = ?', 'deployment.engine'); d2.close()
      expect(() => run('--apply', dir)).toThrow(/not a manifest of a verified backup of this database/) // a directory
      expect(() => run('--apply', empty)).toThrow(/not a manifest of a verified backup of this database/) // an empty file
      const other = join(dir, 'other.db'); const o = openDb(other); o.close()
      const foreign = createBackup({ db: other, outDir: join(dir, 'bk2'), keyring: openKeyring('backup', { env: keys.env }) }).manifestPath
      expect(() => run('--apply', foreign)).toThrow(/a backup of "other\.db"/) // the manifest of another database
      expect(run('--apply', manifest)).toMatch(/Removed/)
      const d3 = openDb(path); try { expect(d3.get<{ n: number }>('SELECT COUNT(*) n FROM daily_values')!.n).toBe(0); expect(d3.get<{ n: number }>("SELECT COUNT(*) n FROM audit WHERE action = 'provider-data.purged'")!.n).toBe(1) } finally { d3.close() }
      expect(existsSync(path)).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }) })
})

describe('R3-1: a public start is refused while a household holds an instrument whose market this installation may not show', () => {
  it('refused before and after the purge while the holding exists; allowed with the provider\'s permission recorded; allowed on an empty database', async () => {
    const k = makeKit(); k.btc(6_600_000)
    k.book('coindcx:BTCINR', [['6599000', '0.5']], [['6601000', '0.5']])
    ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'h1', params: { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', purpose: 'manual', amount: '1000000', maxSlippageBps: 100 } as never })
    await settle(k, 6)
    k.db.run(`UPDATE snapshots SET body_json = json_set(body_json, '$.provider', 'coindcx')`) // a real CoinDCX book priced the fill
    const hold = k.db.get<{ n: number }>("SELECT COUNT(*) n FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.code = 'pos:coindcx:BTCINR' AND b.amount_text != '0'")!.n
    expect(hold).toBe(1)
    const msg = (() => { try { declareDeployment(k.db, 'api', PUBLIC, () => undefined); return '' } catch (e) { return (e as Error).message } })()
    expect(msg).toMatch(/1 household holds 1 instrument whose market it may not show \(Bitcoin in rupees \[coindcx\]\)/)
    expect(msg).toMatch(/The purge never touches holdings, and no stand-in price is put under a holding bought at a real one/)
    expect(msg).toMatch(/QED_PROVIDER_PERMISSION_COINDCX=approved/); expect(msg).toMatch(/the owner's decision, which is not built/)
    // after the purge (the stored rows go; the holding stays) it is still refused, and now only for the holding
    k.db.run('DELETE FROM quotes'); k.db.run('DELETE FROM quote_history'); k.db.run('DELETE FROM daily_values')
    const msg2 = (() => { try { declareDeployment(k.db, 'engine', PUBLIC, () => undefined); return '' } catch (e) { return (e as Error).message } })()
    expect(msg2).toMatch(/1 household holds 1 instrument/); expect(msg2).not.toMatch(/stored price rows/)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.code = 'pos:coindcx:BTCINR' AND b.amount_text != '0'")!.n).toBe(1) // never touched
    // with the permission recorded nothing is denied, so it starts (and no stand-in exists for that market)
    const withPermission = { ...PUBLIC, QED_PROVIDER_PERMISSION_COINDCX: 'approved' }
    expect(declareDeployment(k.db, 'api', withPermission, () => undefined).mode).toBe('public')
    expect(deniedProviders(boundaryContextFrom(withPermission)).has('coindcx')).toBe(false)
    // an empty database starts; a local review is unchanged
    expect(declareDeployment(makeKit({ user: false }).db, 'api', PUBLIC, () => undefined).mode).toBe('public')
    expect(declareDeployment(k.db, 'engine', {}, () => undefined).mode).toBe('local')
  })
})

describe('R3-5: the recorded study\'s data sources have rights rows, and the study is shown only where they allow', () => {
  it('every publisher of lab-research.json maps to a row; local shows the study; public does not, until each source is permitted', () => {
    const ids = researchProviders()
    expect(ids.sort()).toEqual(['bis', 'fed-h10', 'fed-h15', 'french-data-library'])
    for (const id of ids) { expect(PROVIDER_RIGHTS[id], id).toBeDefined(); for (const u of PRICE_USES) expect(PROVIDER_RIGHTS[id]!.rights[u].status).toBe('unverified') }
    expect(researchShown({}).shown).toBe(true)
    const r = researchShown(PUBLIC)
    expect(r.shown).toBe(false); expect(r.why).toMatch(/not shown on this installation.*which this installation may not display/)
    const all = { ...PUBLIC, ...Object.fromEntries(ids.map((id) => [permissionVar(id), 'approved'])) }
    expect(researchShown(all).shown).toBe(true)
  })
})

describe('BR1: a holding bought here at the stand-in\'s own price is a practice trade, not a holding of a market it may not show', () => {
  const buy = (k: Kit, eid: string) => ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: eid, params: { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', purpose: 'manual', amount: '500000', maxSlippageBps: 100 } as never })
  it('an empty public start, three practice trades and two restarts all start', async () => {
    const k = makeKit()
    expect(declareDeployment(k.db, 'api', PUBLIC, () => undefined).mode).toBe('public')
    const stand = new SyntheticProvider(k.market, { only: new Set(['coindcx']) }); stand.seedHistory(k.clock.now())
    for (const n of ['p1', 'p2', 'p3']) { k.clock.advance(5000); stand.tick(k.clock.now()); buy(k, n); await settle(k, 4) }
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills')!.n).toBe(3)
    for (const who of ['engine', 'api'] as const) expect(declareDeployment(k.db, who, PUBLIC, () => undefined).mode).toBe('public') // two restarts
  }, 60_000)
  it('one instrument with both kinds of fill in one household is refused, and the message says why', async () => {
    const k = makeKit()
    const stand = new SyntheticProvider(k.market, { only: new Set(['coindcx']) }); stand.seedHistory(k.clock.now())
    for (const n of ['m1', 'm2']) { k.clock.advance(5000); stand.tick(k.clock.now()); buy(k, n); await settle(k, 4) }
    const first = k.db.get<{ id: string }>('SELECT id FROM pv_fills ORDER BY ts LIMIT 1')!.id
    k.db.run("UPDATE snapshots SET body_json = json_set(body_json, '$.provider', 'coindcx') WHERE id = (SELECT snapshot_id FROM pv_fills WHERE id = ?)", first) // one fill was priced by a real provider
    const msg = (() => { try { declareDeployment(k.db, 'api', PUBLIC, () => undefined); return '' } catch (e) { return (e as Error).message } })()
    expect(msg).toMatch(/1 household holds 1 instrument/); expect(msg).toMatch(/has fills priced by this installation's own generator as well as by a provider it may not use: this can only arise if a permission was recorded and later withdrawn, so it is refused too/)
  }, 60_000)
})

describe('D-252: the refusal is about what is held now; and it fails closed where the walk cannot be trusted or no fill exists', () => {
  const buyAt = (k: Kit, eid: string, side: 'buy' | 'sell', rest: Record<string, string>) => ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: eid, params: { instrumentId: 'coindcx:BTCINR', side, type: 'market', purpose: 'manual', maxSlippageBps: 100, ...rest } as never })
  const realBook = (k: Kit, bid: string, ask: string): void => { k.market.setBook({ instrumentId: 'coindcx:BTCINR', bids: [{ price: bid, qty: '0.5' }], asks: [{ price: ask, qty: '0.5' }], sourceTs: k.clock.now(), recvTs: k.clock.now(), provider: 'coindcx' } as never); for (const [t, p] of [['bid', bid], ['ask', ask]] as const) k.market.update({ instrumentId: 'coindcx:BTCINR', type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'coindcx' } as never) }
  const starts = (k: Kit, env: Record<string, string> = PUBLIC): string => { try { declareDeployment(k.db, 'engine', env, () => undefined); return 'starts' } catch (e) { return `refused: ${(e as Error).message}` } }
  it('a held position with no fill recorded is judged by its instrument\'s own provider', async () => {
    const k = makeKit(); realBook(k, '6543200', '6543210')
    buyAt(k, 'nf1', 'buy', { amount: '1000000' }); await settle(k, 4)
    k.db.run('DELETE FROM pv_fills') // harness write: a position with no fill behind it
    expect(starts(k)).toMatch(/^refused: .*1 household holds 1 instrument whose market it may not show \(Bitcoin in rupees \[coindcx\]\)/) // CoinDCX is denied
    expect(starts(k, { ...PUBLIC, QED_PROVIDER_PERMISSION_COINDCX: 'approved' })).toBe('starts') // judged by its provider, which is now permitted
  }, 60_000)
  it('where the running quantity does not reproduce the ledger\'s balance, the whole history is judged', async () => {
    const k = makeKit(); realBook(k, '6543200', '6543210')
    buyAt(k, 'w1', 'buy', { amount: '1000000' }); await settle(k, 4)
    const units = k.db.get<{ t: string }>("SELECT b.amount_text t FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.code = 'pos:coindcx:BTCINR'")!.t
    k.clock.advance(60_000); realBook(k, '6612340', '6612350')
    buyAt(k, 'w2', 'sell', { qty: units }); await settle(k, 4)
    const stand = new SyntheticProvider(k.market, { only: new Set(['coindcx']) }); stand.seedHistory(k.clock.now()); k.clock.advance(60_000); stand.tick(k.clock.now())
    buyAt(k, 'w3', 'buy', { amount: '1000000' }); await settle(k, 4)
    k.db.run('DELETE FROM quotes'); k.db.run('DELETE FROM quote_history'); k.db.run('DELETE FROM daily_values')
    expect(starts(k)).toBe('starts') // closed dealings count for nothing
    k.db.run("DELETE FROM pv_fills WHERE side = 'sell'") // the sale's fill goes missing: the walk no longer adds up
    expect(starts(k)).toMatch(/^refused: .*1 household holds 1 instrument/) // so the whole history is judged, as before
  }, 90_000)
})
