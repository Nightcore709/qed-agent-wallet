/**
 * R17 MODE lane, stage 2 item 4: every process agrees. The wallet service and the supervisor read the mode through ONE function (server/mode.ts processMode), agree with the
 * store's recorded mode or refuse to start, and refuse their own test switches exactly as loadConfig does the API's.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, describe, expect, it } from 'vitest'
import { assertWalletMode } from '../chain/rail/mode-guard.ts'
import { MODES, processMode, TEST_ONLY_SETTINGS, type MoneyMode } from './mode.ts'
import { agreeWithStore, bindArtifactMode, bindModeInFile, bindWalletStores } from './store-mode-file.ts'
import { existsSync, mkdirSync, writeFileSync, rmSync as rm } from 'node:fs'

const dir = mkdtempSync(join(tmpdir(), 'qed-agree-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const TECH = { QED_PUBLIC_ORIGIN: 'https://qed.example.tech' }, REAL = { QED_PUBLIC_ORIGIN: 'https://wallet.example.in' }, RESERVED = { QED_PUBLIC_ORIGIN: 'http://qed.localhost:7443', QED_EXTRA_HOSTS: 'localhost:7443' }
const VALUES: Record<string, string> = { QED_RAIL_ACCOUNT_DELAY_S: '60', QED_RAIL_ACCOUNT_RECOVERY_DELAY_S: '60', QED_RAIL_BOUNTY_REVEAL_DELAY_S: '1', QED_RAIL_BOUNTY_CONTEST_S: '1', QED_RAIL_FAUCET_OWNER_PAISE: '999999999', QED_RAIL_FAUCET_VAULT_PAISE: '999999999', QED_RAIL_CONFIRMATIONS: '1', QED_RAIL_CONFIRM_MINE: '0', QED_RAIL_BOUNTY_AUTO: '0', QED_RAIL_FAULT: 'x', QED_RAIL_OWNER_ACCOUNT_BUILD: 'unreviewed', QED_RAIL_COSIGNER: 'in-process' }
const sample = (name: string): Record<string, string> => ({ [name]: VALUES[name] ?? '1' })
const WALLET = TEST_ONLY_SETTINGS.filter((s) => s.scope === 'wallet').map((s) => s.name)

describe('the wallet service refuses its own test switches as loadConfig does the API\'s', () => {
  it('knows the switches the review named', () => {
    for (const n of ['QED_RAIL_ACCOUNT_DELAY_S', 'QED_RAIL_ACCOUNT_RECOVERY_DELAY_S', 'QED_RAIL_BOUNTY_AUTO', 'QED_RAIL_BOUNTY_REVEAL_DELAY_S', 'QED_RAIL_BOUNTY_CONTEST_S', 'QED_RAIL_FAUCET_OWNER_PAISE', 'QED_RAIL_FAUCET_VAULT_PAISE', 'QED_RAIL_CONFIRMATIONS', 'QED_RAIL_CONFIRM_MINE', 'QED_RAIL_FAULT', 'QED_RAIL_ALLOW_FAULTS', 'QED_RAIL_BOUNTY_CONTROLS', 'QED_RAIL_OWNER_ACCOUNT_BUILD', 'QED_RAIL_COSIGNER']) expect(WALLET).toContain(n)
  })
  for (const name of WALLET) {
    it(`${name}: allowed on a local installation in paper and sandbox; refused by name under a real public origin, in live, and beside a real host in the reserved-name context`, () => {
      const set = sample(name)
      for (const m of ['paper', 'sandbox'] as const) expect(assertWalletMode({ QED_MONEY_MODE: m, ...set }), `local ${m}`).toBe(m)
      for (const m of ['paper', 'sandbox'] as const) expect(() => assertWalletMode({ QED_MONEY_MODE: m, ...REAL, ...set }), `public ${m}`).toThrow(new RegExp(name))
      expect(() => assertWalletMode({ QED_MONEY_MODE: 'live', ...TECH, ...set })).toThrow(new RegExp(name))
      expect(assertWalletMode({ QED_MONEY_MODE: 'paper', ...RESERVED, ...set })).toBe('paper') // the reserved-name exception, as for the API
      expect(() => assertWalletMode({ QED_MONEY_MODE: 'paper', ...RESERVED, QED_EXTRA_HOSTS: 'real.example.com', ...set })).toThrow(new RegExp(name))
    })
  }
  it('the documented production values still start the wallet service under a real public origin (the paper preview must not stop)', () => {
    const documented = { QED_RAIL_ACCOUNT_DELAY_S: '259200', QED_RAIL_ACCOUNT_RECOVERY_DELAY_S: '259200', QED_RAIL_BOUNTY_REVEAL_DELAY_S: '60', QED_RAIL_BOUNTY_CONTEST_S: '300', QED_RAIL_CONFIRMATIONS: '2', QED_RAIL_CONFIRM_MINE: '1', QED_RAIL_BOUNTY_AUTO: '1', QED_RAIL_FAUCET_OWNER_PAISE: '1000000', QED_RAIL_FAUCET_VAULT_PAISE: '10000000', QED_RAIL_MODE: 'multi-tenant', QED_RAIL_OWNER_ACCOUNT_BUILD: 'declared', QED_RAIL_ANVIL: '/usr/local/bin/anvil', QED_RAIL_PORT: '5176', QED_RAIL_DATA: '/data/app' }
    expect(assertWalletMode({ ...REAL, ...documented })).toBe('paper')
    expect(assertWalletMode({ ...REAL })).toBe('paper')
  })
  it('reads the mode through the one function, and refuses a wrong value', () => {
    expect(assertWalletMode({})).toBe('paper')
    expect(() => assertWalletMode({ QED_MONEY_MODE: 'real' })).toThrow(/QED_MONEY_MODE must be/)
    expect(() => assertWalletMode({ QED_MONEY_MODE: 'live' })).toThrow(/QED_PUBLIC_ORIGIN/)
    expect(processMode('wallet', { QED_MONEY_MODE: 'sandbox' })).toBe('sandbox')
  })
})

describe('B3: the wallet service refuses live outright, by name, until a mainnet adapter exists', () => {
  it('a live start of the wallet service is refused even when every other requirement of live is satisfied', () => {
    expect(() => assertWalletMode({ QED_MONEY_MODE: 'live', ...TECH })).toThrow(/wallet service does not run in the live money mode.*no mainnet adapter/)
    expect(assertWalletMode({ QED_MONEY_MODE: 'sandbox' })).toBe('sandbox')
  })
  it('main.ts asks first, before the data folder is touched', () => {
    const text = readFileSync(join(import.meta.dirname, '..', 'chain', 'rail', 'main.ts'), 'utf8')
    expect(text.indexOf('assertWalletMode(')).toBeGreaterThan(-1); expect(text.indexOf('assertWalletMode(')).toBeLessThan(text.indexOf('mkdirSync(cfg.dataDir'))
    expect(readFileSync(join(import.meta.dirname, '..', 'chain', 'rail', 'mode-guard.ts'), 'utf8')).toContain('setEgressMode(mode)')
  })
})

describe('M3: every wallet store carries the mode: the registry, the key files, the per-workspace stores, the chain state', () => {
  const make = (name: string, material = false): { db: string; rail: string } => {
    const root = join(dir, name); const rail = join(root, 'rail'); mkdirSync(rail, { recursive: true })
    if (material) { writeFileSync(join(rail, 'master.key'), 'k'); mkdirSync(join(rail, 'workspaces', 'ws1'), { recursive: true }); writeFileSync(join(rail, 'workspaces', 'ws1', 'x'), '1'); writeFileSync(join(rail, 'anvil-state.hex'), '0x') }
    return { db: join(root, 'rail.db'), rail }
  }
  it('a fresh folder is bound as a whole, and each store has its marker', () => {
    const f = make('fresh'); bindWalletStores(f.db, f.rail, 'sandbox')
    for (const m of ['keys.mode', 'workspaces.mode', 'chain.mode']) expect(existsSync(join(f.rail, m)), m).toBe(true)
    bindWalletStores(f.db, f.rail, 'sandbox')
    for (const other of ['paper', 'live'] as const) expect(() => bindWalletStores(f.db, f.rail, other)).toThrow(/sandbox/)
  })
  it('material made in paper, with no binding, is paper: sandbox and live refuse each store by name; paper binds them', () => {
    for (const [i, mode] of (['sandbox', 'live'] as const).entries()) {
      const f = make(`legacy-${i}`, true)
      expect(() => bindArtifactMode('key files', join(f.rail, 'keys.mode'), true, mode)).toThrow(/key files.*paper/)
      expect(() => bindArtifactMode('per-workspace stores', join(f.rail, 'workspaces.mode'), true, mode)).toThrow(/per-workspace stores/)
      expect(() => bindArtifactMode('chain state', join(f.rail, 'chain.mode'), true, mode)).toThrow(/chain state/)
    }
    const f = make('legacy-paper', true); bindWalletStores(f.db, f.rail, 'paper')
    expect(existsSync(join(f.rail, 'keys.mode'))).toBe(true)
  })
  it('a deleted binding never lets paper\'s material be reused under another mode, and a deleted marker of one store is caught by the others and by itself', () => {
    const f = make('deleted', true); bindWalletStores(f.db, f.rail, 'paper')
    for (const m of ['keys.mode', 'workspaces.mode', 'chain.mode']) rm(join(f.rail, m)) // the markers are deleted
    expect(() => bindWalletStores(f.db, f.rail, 'sandbox')).toThrow(/paper/) // rail.db still says paper
    rm(f.db); rm(`${f.db}-wal`, { force: true }); rm(`${f.db}-shm`, { force: true }) // and the registry is deleted too: the material is still there
    expect(() => bindWalletStores(f.db, f.rail, 'sandbox')).toThrow(/no recorded mode|paper/)
    // a sandbox folder that lost its markers: its material is present, unbound, so it is refused as anything but paper
    const g = make('sandbox-lost'); bindWalletStores(g.db, g.rail, 'sandbox'); writeFileSync(join(g.rail, 'master.key'), 'k'); rm(join(g.rail, 'keys.mode'))
    expect(() => bindWalletStores(g.db, g.rail, 'sandbox')).toThrow(/key files/)
  })
  it('the registry\'s freshness exemption is its key-value table only: the API schema\'s reference tables do not count for it', () => {
    const path = join(dir, 'rail-assets.db'); const db = new DatabaseSync(path)
    db.exec("CREATE TABLE assets (id TEXT PRIMARY KEY); INSERT INTO assets VALUES ('INR');"); db.close()
    for (const m of ['sandbox', 'live'] as const) expect(() => bindModeInFile(path, m)).toThrow(/assets/)
  })
})

describe('the wallet service\'s own store agrees with the mode or refuses to start', () => {
  for (const [was, now] of [['paper', 'sandbox'], ['sandbox', 'paper'], ['sandbox', 'live']] as [MoneyMode, MoneyMode][]) {
    it(`${was} then ${now}: refused, naming both, and the row is unchanged`, () => {
      const path = join(dir, `rail-${was}-${now}.db`)
      expect(bindModeInFile(path, was)).toBe(was)
      expect(bindModeInFile(path, was)).toBe(was)
      expect(() => bindModeInFile(path, now)).toThrow(new RegExp(`${was}.*${now}|${now}.*${was}`))
      const db = new DatabaseSync(path, { readOnly: true })
      expect((db.prepare("SELECT value FROM meta WHERE key = 'money_mode'").get() as { value: string }).value).toBe(was); db.close()
    })
  }
  it('a registry that already holds data from paper cannot become sandbox or live', () => {
    const path = join(dir, 'rail-old.db'); const db = new DatabaseSync(path)
    db.exec("CREATE TABLE workspaces (id TEXT PRIMARY KEY); INSERT INTO workspaces VALUES ('ws1');"); db.close()
    for (const m of ['sandbox', 'live'] as const) expect(() => bindModeInFile(path, m)).toThrow(/workspaces/)
    expect(bindModeInFile(path, 'paper')).toBe('paper')
  })
  it('the supervisor\'s check reads a file without writing it: a mismatch refuses, a file with no row or no file agrees', () => {
    const path = join(dir, 'main.db')
    expect(() => agreeWithStore(path, 'sandbox')).not.toThrow()
    bindModeInFile(path, 'sandbox')
    expect(() => agreeWithStore(path, 'sandbox')).not.toThrow()
    for (const m of ['paper', 'live'] as const) expect(() => agreeWithStore(path, m)).toThrow(/sandbox/)
  })
  it('the wallet service\'s start uses them: main.ts asks the one function and binds its store', () => {
    const text = readFileSync(join(import.meta.dirname, '..', 'chain', 'rail', 'main.ts'), 'utf8')
    expect(text).toContain('assertWalletMode('); expect(text).toContain('bindWalletStores(')
  })
})

describe('the supervisor', () => {
  const run = (env: Record<string, string>) => spawnSync(process.execPath, ['scripts/deploy/supervise.ts'], { cwd: join(import.meta.dirname, '..'), env: { PATH: process.env.PATH ?? '', QED_DB: join(dir, 'sup.db'), QED_WEB_DIST: dir, QED_WALLET: 'off', ...env }, encoding: 'utf8', timeout: 30_000 })
  it('refuses the shared-user switch in live and under a real public origin, naming it, and starts nothing', () => {
    for (const env of [{ ...REAL }, { ...TECH, QED_MONEY_MODE: 'live' }]) {
      const r = run({ QED_ALLOW_SHARED_USER: '1', QED_IN_IMAGE: '1', ...env })
      expect(r.status, JSON.stringify(env)).toBe(2)
      expect(r.stdout + r.stderr).toContain('QED_ALLOW_SHARED_USER')
    }
  })
  it('reads the mode through the one function, passes it on to its children, and checks the store after the migration', () => {
    const text = readFileSync(join(import.meta.dirname, '..', 'scripts', 'deploy', 'supervise.ts'), 'utf8')
    expect(text).toContain("processMode('supervisor'"); expect(text).toContain('agreeWithStore('); expect(text).toMatch(/QED_MONEY_MODE: supervisorMode/)
    expect(text).toContain('const preflightOnly = livePreflightRefusal('); expect(text).toContain('if (!preflightOnly) {') // R17 item 6: no engine and no wallet service in preflight-only
  })
  it('the list of modes the guard knows is all three', () => { expect(MODES).toHaveLength(3) })
})
