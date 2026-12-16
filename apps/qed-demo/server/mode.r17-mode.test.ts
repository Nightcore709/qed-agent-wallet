/**
 * R17 MODE lane (ADR-1, decisions 1 to 3): the one setting, the one table, the one refusal function, the registry, and the
 * rule that no other file tests the mode by name. Every cell of decision 3's table is read through loadConfig (the supervisor
 * and main.ts both call it); server/mode-start.r17-mode.test.ts spawns the real main.ts for the same cells.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadConfig } from './core.ts'
import { ORDINARY_SETTINGS } from './ordinary-settings.ts'
import { detectProvider } from './ai.ts'
import { PRODUCTION_WAIT_SEC } from './production-waits.ts'
import { cliModelAllowed, DELAY_SHORTENERS, reservedTestContext, flows, MODE_TABLE, MODES, modeRefusals, modeRules, parseMoneyMode, registerFlow, TEST_ONLY_SETTINGS } from './mode.ts'

const PUBLIC = { QED_PUBLIC_ORIGIN: 'https://wallet.example.in' }
const TECH = { QED_PUBLIC_ORIGIN: 'https://qed.example.tech' }
const refusedBy = (env: Record<string, string>): string => { try { loadConfig(env); return '' } catch (e) { return (e as Error).message } }

describe('the one setting', () => {
  it('is paper when absent or empty, and read once into the configuration', () => {
    expect(parseMoneyMode({})).toBe('paper')
    expect(parseMoneyMode({ QED_MONEY_MODE: '' })).toBe('paper')
    expect(loadConfig({}).moneyMode).toBe('paper')
    expect(loadConfig({ QED_MONEY_MODE: 'sandbox' }).moneyMode).toBe('sandbox')
    expect(loadConfig({ ...TECH, QED_MONEY_MODE: 'live' }).moneyMode).toBe('live')
  })
  it('any other value stops the start with a plain reason', () => {
    for (const v of ['Paper', 'test', 'LIVE', 'production', '1', ' paper']) {
      const why = refusedBy({ QED_MONEY_MODE: v })
      expect(why, v).toMatch(/^Configuration: QED_MONEY_MODE must be "paper".*"sandbox".*"live"/)
    }
  })
})

describe('the one table', () => {
  it('says per mode what exists, and nothing is looser than today in paper', () => {
    expect(MODES).toEqual(['paper', 'sandbox', 'live'])
    expect(MODE_TABLE.paper).toMatchObject({ openingBalancesTyped: true, moneyInByHand: true, words: 'Paper money', preflight: false, localInstallation: true })
    expect(MODE_TABLE.sandbox).toMatchObject({ openingBalancesTyped: false, moneyInByHand: false, cliModel: false, words: 'Test money', preflight: false, localInstallation: true })
    expect(MODE_TABLE.live).toMatchObject({ openingBalancesTyped: false, moneyInByHand: false, cliModel: false, words: null, preflight: true, localInstallation: false })
    expect(modeRules('sandbox')).toBe(MODE_TABLE.sandbox)
  })
  it('lists the refused settings per mode, every test-only one in live', () => {
    expect(MODE_TABLE.paper.refusedSettings).toEqual([])
    expect(MODE_TABLE.sandbox.refusedSettings).toEqual(['QED_PRESENTATION'])
    expect(MODE_TABLE.live.refusedSettings).toEqual(['QED_PRESENTATION', ...TEST_ONLY_SETTINGS.map((s) => s.name)])
    for (const n of ['QED_PROTECTION_DELAY_SEC', 'QED_RECOVERY_DELAY_SEC', 'QED_COOL_OFF_SEC', 'QED_DELETION_DELAY_SEC', 'QED_QUOTE_TTL_SEC', 'QED_NEW_PAYEE_HOLD_SEC', 'QED_TEST_STACK', 'QED_AI_PROVIDER', 'QED_DELIVERY', 'QED_AI_SCRIPT'])
      expect(TEST_ONLY_SETTINGS.map((s) => s.name), n).toContain(n)
    expect(DELAY_SHORTENERS.map((s) => s.name)).toHaveLength(6)
  })
})

describe('decision 3, every cell, through loadConfig', () => {
  it('paper on a local installation with no new variable behaves as today', () => {
    expect(() => loadConfig({})).not.toThrow()
    expect(() => loadConfig({ QED_PRESENTATION: '1', QED_TEST_STACK: '1', QED_AI_PROVIDER: 'scripted', QED_AI_SCRIPT: 'x.json', QED_DELIVERY: 'outbox', QED_PROTECTION_DELAY_SEC: '6', QED_RECOVERY_DELAY_SEC: '6', QED_COOL_OFF_SEC: '6', QED_DELETION_DELAY_SEC: '6', QED_QUOTE_TTL_SEC: '5', QED_NEW_PAYEE_HOLD_SEC: '5' })).not.toThrow()
    expect(() => loadConfig(PUBLIC)).not.toThrow()
    expect(() => loadConfig({ ...PUBLIC, QED_PRESENTATION: '1' })).not.toThrow()
  })
  it('live on a local installation is refused, and live needs a public origin that ends in .tech', () => {
    expect(refusedBy({ QED_MONEY_MODE: 'live' })).toMatch(/QED_MONEY_MODE=live.*QED_PUBLIC_ORIGIN/)
    expect(refusedBy({ QED_MONEY_MODE: 'live', QED_TRUST_PROXY_HOPS: '1' })).toMatch(/QED_MONEY_MODE=live.*QED_PUBLIC_ORIGIN/)
    expect(refusedBy({ ...PUBLIC, QED_MONEY_MODE: 'live' })).toMatch(/QED_MONEY_MODE=live.*\.tech/)
    expect(refusedBy({ QED_PUBLIC_ORIGIN: 'https://qed.tech.example.in', QED_MONEY_MODE: 'live' })).toMatch(/\.tech/)
    expect(refusedBy({ ...TECH, QED_MONEY_MODE: 'live' })).toBe('')
    expect(refusedBy({ QED_PUBLIC_ORIGIN: 'https://qed.tech', QED_MONEY_MODE: 'live' })).toBe('')
  })
  it('presentation mode: allowed in paper, refused in sandbox and live', () => {
    expect(refusedBy({ QED_MONEY_MODE: 'paper', QED_PRESENTATION: '1' })).toBe('')
    expect(refusedBy({ QED_MONEY_MODE: 'sandbox', QED_PRESENTATION: '1' })).toMatch(/QED_PRESENTATION/)
    expect(refusedBy({ ...TECH, QED_MONEY_MODE: 'live', QED_PRESENTATION: '1' })).toMatch(/QED_PRESENTATION/)
  })
  it('the test stack: local paper and sandbox only; refused under a public origin in every mode and in live', () => {
    expect(refusedBy({ QED_TEST_STACK: '1' })).toBe('')
    expect(refusedBy({ QED_TEST_STACK: '1', QED_MONEY_MODE: 'sandbox' })).toBe('')
    for (const m of ['paper', 'sandbox']) expect(refusedBy({ ...PUBLIC, QED_TEST_STACK: '1', QED_MONEY_MODE: m }), m).toMatch(/QED_TEST_STACK/)
    expect(refusedBy({ ...TECH, QED_TEST_STACK: '1', QED_MONEY_MODE: 'live' })).toMatch(/QED_TEST_STACK/)
    // a proxy hop with no public origin is not local and never qualifies for the reserved-name exception
    expect(refusedBy({ QED_TEST_STACK: '1', QED_TRUST_PROXY_HOPS: '1' })).toContain('QED_TEST_STACK')
    // only the value the code honours counts as set
    expect(refusedBy({ ...PUBLIC, QED_TEST_STACK: '0' })).toBe('')
  })
  it('each other test-only setting: local only; refused under a public origin in every mode; refused in live; each names itself', () => {
    const cases: Record<string, Record<string, string>> = {
      QED_PROTECTION_DELAY_SEC: { QED_PROTECTION_DELAY_SEC: '6' }, QED_RECOVERY_DELAY_SEC: { QED_RECOVERY_DELAY_SEC: '6' }, QED_COOL_OFF_SEC: { QED_COOL_OFF_SEC: '6' },
      QED_DELETION_DELAY_SEC: { QED_DELETION_DELAY_SEC: '6' }, QED_QUOTE_TTL_SEC: { QED_QUOTE_TTL_SEC: '5' }, QED_NEW_PAYEE_HOLD_SEC: { QED_NEW_PAYEE_HOLD_SEC: '5' },
      QED_AI_PROVIDER: { QED_AI_PROVIDER: 'scripted' }, QED_DELIVERY: { QED_DELIVERY: 'outbox' }, QED_AI_SCRIPT: { QED_AI_SCRIPT: 'x.json' },
      QED_TEST_CLOCK_FILE: { QED_TEST_CLOCK_FILE: 'c' }, QED_TEST_SYNTHETIC_NAV_FILE: { QED_TEST_SYNTHETIC_NAV_FILE: 'n' }, QED_TEST_SYNTHETIC_PAUSE_FILE: { QED_TEST_SYNTHETIC_PAUSE_FILE: 'p' },
      QED_TEST_FORCE_INTENT: { QED_TEST_FORCE_INTENT: 'action' },
    }
    for (const [name, set] of Object.entries(cases)) {
      for (const m of ['paper', 'sandbox']) {
        expect(refusedBy({ QED_MONEY_MODE: m, ...set }), `${name} local ${m}`).toBe('')
        // QED_DELIVERY=outbox with a public origin already stopped, in its own words; the new refusal must come first or agree
        expect(refusedBy({ ...PUBLIC, QED_MONEY_MODE: m, ...set }), `${name} public ${m}`).toContain(name)
      }
      expect(refusedBy({ ...TECH, QED_MONEY_MODE: 'live', ...set }), `${name} live`).toContain(name)
    }
  })
  it('a delay that is not shorter than its production value is not a shortener (the browser suite sets production values under a public origin)', () => {
    const prod = { QED_COOL_OFF_SEC: '86400', QED_RECOVERY_DELAY_SEC: '259200', QED_PROTECTION_DELAY_SEC: '259200' }
    expect(refusedBy({ ...PUBLIC, ...prod })).toBe('')
    expect(refusedBy({ ...PUBLIC, QED_COOL_OFF_SEC: '86399' })).toContain('QED_COOL_OFF_SEC')
    expect(refusedBy({ ...PUBLIC, QED_COOL_OFF_SEC: '999999' })).toBe('')
    // live refuses by name whatever the value
    expect(refusedBy({ ...TECH, QED_MONEY_MODE: 'live', QED_COOL_OFF_SEC: '86400' })).toContain('QED_COOL_OFF_SEC')
  })
  it('the command-line model client is never allowed outside paper', () => {
    expect(refusedBy({ QED_MONEY_MODE: 'sandbox', QED_AI_PROVIDER: 'claude-cli' })).toContain('QED_AI_PROVIDER')
    expect(refusedBy({ QED_AI_PROVIDER: 'claude-cli' })).toBe('')
  })
  it('modeRefusals is the one function and names every refused setting at once', () => {
    const r = modeRefusals('paper', { ...PUBLIC, QED_TEST_STACK: '1', QED_COOL_OFF_SEC: '6' })
    expect(r.map((x) => x.setting).sort()).toEqual(['QED_COOL_OFF_SEC', 'QED_TEST_STACK'])
    expect(modeRefusals('paper', {})).toEqual([])
  })
})

describe('each delay setting weakens by its own predicate (M3)', () => {
  const by = (name: string) => TEST_ONLY_SETTINGS.find((x) => x.name === name)!
  const weak = (name: string, v: string): boolean => by(name).weakens({ [name]: v })
  const WAITS: [string, number][] = [['QED_PROTECTION_DELAY_SEC', PRODUCTION_WAIT_SEC.protection], ['QED_RECOVERY_DELAY_SEC', PRODUCTION_WAIT_SEC.recovery], ['QED_COOL_OFF_SEC', PRODUCTION_WAIT_SEC.coolOff], ['QED_DELETION_DELAY_SEC', PRODUCTION_WAIT_SEC.deletion], ['QED_NEW_PAYEE_HOLD_SEC', PRODUCTION_WAIT_SEC.newPayeeHold]]
  for (const [name, prod] of WAITS) {
    it(`${name}: a shorter wait weakens; production, longer, NaN, negative, a unit suffix and a blank do not`, () => {
      expect(weak(name, String(prod))).toBe(false)
      expect(weak(name, String(prod - 1))).toBe(true)
      expect(weak(name, String(prod + 1))).toBe(false)
      for (const v of ['NaN', '-5', '-1e9', '6s', '5m', '', ' ', 'Infinity', '0']) expect(weak(name, v), JSON.stringify(v)).toBe(false)
      expect(weak(name, ' 6 ')).toBe(true) // white space around a number is a number to the code that reads it
      expect(by(name).isSet({ [name]: 'NaN' })).toBe(true) // live still refuses it by name
    })
  }
  it('QED_QUOTE_TTL_SEC: ANY value other than production weakens (a longer life is the weaker side)', () => {
    const n = 'QED_QUOTE_TTL_SEC'
    expect(weak(n, '60')).toBe(false)
    expect(weak(n, '59')).toBe(true)
    expect(weak(n, '61')).toBe(true)
    expect(weak(n, '3600')).toBe(true)
    for (const v of ['NaN', '-5', '60s', '', ' ', '0']) expect(weak(n, v), JSON.stringify(v)).toBe(false)
    expect(weak(n, ' 5 ')).toBe(true)
    expect(refusedBy({ QED_PUBLIC_ORIGIN: 'https://wallet.example.in', QED_QUOTE_TTL_SEC: '61' })).toContain('QED_QUOTE_TTL_SEC')
    expect(refusedBy({ QED_PUBLIC_ORIGIN: 'https://wallet.example.in', QED_QUOTE_TTL_SEC: '60' })).toBe('')
  })
  it('a raised request limit or cost budget weakens; the production value or a lower one does not', () => {
    expect(weak('QED_REQUESTS_PER_MINUTE', '1500')).toBe(false); expect(weak('QED_REQUESTS_PER_MINUTE', '600')).toBe(false); expect(weak('QED_REQUESTS_PER_MINUTE', '1501')).toBe(true)
    expect(weak('QED_COST_MS_PER_MINUTE', '20000')).toBe(false); expect(weak('QED_COST_MS_PER_MINUTE', '20001')).toBe(true)
    expect(refusedBy({ QED_PUBLIC_ORIGIN: 'https://wallet.example.in', QED_REQUESTS_PER_MINUTE: '100000' })).toContain('QED_REQUESTS_PER_MINUTE')
    expect(refusedBy({ QED_PUBLIC_ORIGIN: 'https://wallet.example.in', QED_REQUESTS_PER_MINUTE: '600' })).toBe('')
    expect(refusedBy({ ...TECH, QED_MONEY_MODE: 'live', QED_REQUESTS_PER_MINUTE: '600' })).toBe('')
  })
  it('the production lengths exist once: the modules that apply the waits read them from server/production-waits.ts', () => {
    for (const f of ['passkeys.ts', 'records.ts', 'fx.ts', 'owner.ts', 'new-payee.ts']) expect(readFileSync(join(import.meta.dirname, f), 'utf8'), f).toContain("PRODUCTION_WAIT_SEC")
    for (const f of ['passkeys.ts', 'records.ts']) expect(readFileSync(join(import.meta.dirname, f), 'utf8'), f).not.toMatch(/seconds\('QED_[A-Z_]+', [0-9]/)
  })
})

describe('the one exception: a context that can never exist on the internet (R17 A8)', () => {
  const T = { QED_TEST_STACK: '1', QED_COOL_OFF_SEC: '6', QED_AI_PROVIDER: 'scripted' }
  const RES = { QED_PUBLIC_ORIGIN: 'https://qed.example.test' }
  it('the exact environments of the three browser stacks and the reviewer\'s test load without refusal', () => {
    expect(refusedBy({ ...RES, QED_EXTRA_HOSTS: 'localhost:7000', QED_AI_PROVIDER: 'none', QED_TEST_STACK: '1', QED_RECOVERY_DELAY_SEC: '6', QED_PROTECTION_DELAY_SEC: '6', QED_COOL_OFF_SEC: '6' })).toBe('') // prices-sentence.spec.ts
    expect(refusedBy({ QED_PUBLIC_ORIGIN: 'http://qed.localhost:7162', QED_EXTRA_HOSTS: 'localhost:7162', QED_TEST_STACK: '1', QED_AI_PROVIDER: 'none', QED_COOL_OFF_SEC: '6' })).toBe('') // generated-words.spec.ts, second stack
    expect(refusedBy({ QED_PUBLIC_ORIGIN: 'http://qed.localhost:7443', QED_EXTRA_HOSTS: 'localhost:7443', QED_TEST_STACK: '1', QED_COOL_OFF_SEC: '86400', QED_RECOVERY_DELAY_SEC: '259200', QED_PROTECTION_DELAY_SEC: '259200' })).toBe('') // wallet-first-run.spec.ts
    expect(refusedBy({ ...RES, QED_DB: ':memory:', QED_API_PORT: '1', QED_TEST_STACK: '1', QED_AI_PROVIDER: 'none', QED_REQUESTS_PER_MINUTE: '100000' })).toBe('') // boundary-r4.r15-review.test.ts
    for (const m of ['paper', 'sandbox']) expect(refusedBy({ ...RES, QED_MONEY_MODE: m, ...T }), m).toBe('')
    for (const tld of ['test', 'localhost', 'invalid', 'example']) expect(refusedBy({ QED_PUBLIC_ORIGIN: `https://a.b.${tld}`, ...T }), tld).toBe('')
  })
  it('a real name, the .tech name, the live site and a proxy hop with no origin are refused by name', () => {
    for (const origin of ['https://qed.example.tech', 'https://wallet.example.in', 'https://qed-judges-preview-production.up.railway.app', 'https://test.example.com', 'https://example.test.in'])
      expect(refusedBy({ QED_PUBLIC_ORIGIN: origin, QED_TEST_STACK: '1' }), origin).toContain('QED_TEST_STACK')
    expect(refusedBy({ QED_TRUST_PROXY_HOPS: '1', QED_TEST_STACK: '1' })).toContain('QED_TEST_STACK') // the proxy-hop clause is gone
    expect(refusedBy({ QED_TRUST_PROXY_HOPS: '1', QED_COOL_OFF_SEC: '6' })).toContain('QED_COOL_OFF_SEC')
  })
  it('a bind beyond loopback, or an empty or padded QED_HOST, never qualifies; the last two stop the start', () => {
    expect(refusedBy({ ...RES, QED_HOST: '0.0.0.0', QED_TEST_STACK: '1' })).toContain('QED_TEST_STACK')
    expect(refusedBy({ ...RES, QED_HOST: '::1', QED_TEST_STACK: '1' })).toBe('')
    expect(refusedBy({ QED_HOST: '' })).toMatch(/^Configuration: QED_HOST is empty/)
    expect(refusedBy({ QED_HOST: ' 127.0.0.1' })).toMatch(/^Configuration: QED_HOST .*spaces/)
    expect(refusedBy({ QED_HOST: '127.0.0.1 ' })).toMatch(/spaces/)
  })
  it('what the real server does with an empty host is not assumed: it listens and reads its address (so loadConfig refuses the empty one)', async () => {
    const { createServer } = await import('node:net')
    const addr = await new Promise<{ address: string; family: string }>((resolve, reject) => { const s = createServer(); s.once('error', reject); s.listen(0, '', () => { const a = s.address() as { address: string; family: string }; s.close(); resolve(a) }) })
    // whatever it is, it is NOT loopback only: that is why the empty host is refused at start rather than read as 127.0.0.1
    expect(['127.0.0.1', '::1']).not.toContain(addr.address)
  })
  it('every other host the installation answers for or names must be loopback or a reserved name', () => {
    const base = { host: '127.0.0.1', publicOrigin: 'https://qed.example.test', rpId: 'qed.example.test', probeHosts: [] as string[], redirectHosts: [] as string[], linkOrigin: 'https://qed.example.test' }
    expect(reservedTestContext(base)).toBe(true)
    expect(reservedTestContext({ ...base, probeHosts: ['localhost:7000', '127.0.0.1:7000', 'x.invalid'] })).toBe(true)
    expect(reservedTestContext({ ...base, host: '0.0.0.0' })).toBe(false)
    expect(reservedTestContext({ ...base, publicOrigin: null })).toBe(false)
    expect(reservedTestContext({ ...base, rpId: 'example.com' })).toBe(false)
    expect(reservedTestContext({ ...base, probeHosts: ['healthcheck.railway.app'] })).toBe(false)
    expect(reservedTestContext({ ...base, redirectHosts: ['old.example.in'] })).toBe(false)
    expect(reservedTestContext({ ...base, linkOrigin: 'https://wallet.example.in' })).toBe(false)
    expect(refusedBy({ ...RES, QED_EXTRA_HOSTS: 'real.example.com', QED_TEST_STACK: '1' })).toContain('QED_TEST_STACK')
    expect(refusedBy({ ...RES, QED_REDIRECT_HOSTS: 'old.example.in', QED_TEST_STACK: '1' })).toContain('QED_TEST_STACK')
  })
  it('live refuses every test-only setting with no exception', () => {
    expect(refusedBy({ ...RES, QED_MONEY_MODE: 'live', QED_TEST_STACK: '1' })).toContain('QED_TEST_STACK')
    expect(modeRefusals('live', { QED_PUBLIC_ORIGIN: 'https://qed.example.tech', QED_TEST_STACK: '1' }).map((r) => r.setting)).toContain('QED_TEST_STACK')
  })
})

describe('production still starts (R4-5)', () => {
  // the names the live site sets, read on 10 Dec (no values read): these are production-shaped made-up values
  const PRODUCTION: Record<string, string> = {
    QED_AI_BUDGET_USD: '12.5', QED_AI_HOURLY_USD: '3', QED_AI_MAX_ATTEMPTS: '3', QED_AI_MAX_INPUT_TOKENS: '40000', QED_AI_MAX_OUTPUT_TOKENS: '8000', QED_AI_MODELS: 'claude-sonnet-5-5,claude-opus-5-5',
    QED_AI_PERSON_DAILY_USD: '2', QED_AI_PROVIDER: 'anthropic', QED_AI_RESERVE_USD: '1', QED_AI_SESSION_USD: '1', QED_AI_TIMEOUT_MS: '180000', QED_BACKUP_EVERY_MIN: '60', QED_DATA_DIR: '/data',
    QED_EXTRA_HOSTS: 'healthcheck.railway.app', QED_FINNHUB_DISPLAY: 'approved', QED_FINNHUB_KEY: 'made-up-key', QED_GOOGLE_CLIENT_ID: 'made-up.apps.googleusercontent.com', QED_GOOGLE_CLIENT_SECRET: 'made-up-secret',
    QED_KEK: 'made-up-kek', QED_PUBLIC_ORIGIN: 'https://qed-judges-preview-production.up.railway.app', QED_SESSION_IDLE_MINUTES: '30', QED_SESSION_MAX_MINUTES: '720', QED_STOP_GRACE_MS: '15000', QED_TRUST_PROXY_HOPS: '1',
  }
  it('exactly these 24 names, with no QED_HOST and no QED_MONEY_MODE, load as paper with no refusal', () => {
    expect(Object.keys(PRODUCTION)).toHaveLength(24)
    expect(Object.keys(PRODUCTION)).not.toContain('QED_HOST')
    const cfg = loadConfig({ ...PRODUCTION })
    expect(cfg.moneyMode).toBe('paper')
    expect(cfg.publicOrigin).toBe(PRODUCTION.QED_PUBLIC_ORIGIN)
    expect(modeRefusals('paper', PRODUCTION)).toEqual([])
    // the image sets the bind address and a few more; they are not test settings either
    expect(() => loadConfig({ ...PRODUCTION, QED_HOST: '0.0.0.0', QED_AI_PROVIDER: 'none', QED_DELIVERY: 'none', QED_IN_IMAGE: '1' })).not.toThrow()
  })
  it('each name is an ordinary setting, and none of them is set in a way the test-only list refuses', () => {
    for (const n of Object.keys(PRODUCTION)) {
      expect(ORDINARY_SETTINGS, n).toContain(n)
      for (const t of TEST_ONLY_SETTINGS.filter((x) => x.name === n)) { expect(t.isSet(PRODUCTION), `${n} is on the test-only list only for a test value (${t.why})`).toBe(false); expect(t.weakens(PRODUCTION)).toBe(false) }
    }
  })
})

describe('the mode is never optional (R4-4)', () => {
  it('an engine or an API given no mode refuses to start, whatever the database', async () => {
    const { Engine } = await import('./engine.ts')
    const { startApi } = await import('./api.ts')
    const noMode = { ...loadConfig({ QED_DB: ':memory:', QED_API_PORT: '1' }) } as Record<string, unknown>
    delete noMode.moneyMode
    expect(() => new Engine(noMode as never, { live: false })).toThrow(/no money mode/)
    expect(() => startApi(noMode as never)).toThrow(/no money mode/)
  })
})

describe('the command-line model client', () => {
  const cfg = (env: Record<string, string>) => loadConfig(env)
  it('is allowed only on a local installation in paper', () => {
    expect(cliModelAllowed('paper', {})).toBe(true)
    expect(cliModelAllowed('sandbox', {})).toBe(false)
    expect(cliModelAllowed('live', {})).toBe(false)
    expect(cliModelAllowed('paper', { QED_PUBLIC_ORIGIN: 'https://wallet.example.in' })).toBe(false)
    expect(cliModelAllowed('paper', { QED_PUBLIC_ORIGIN: 'https://qed.example.test' })).toBe(false)
    expect(cliModelAllowed('paper', { QED_TRUST_PROXY_HOPS: '1' })).toBe(false)
  })
  it('detectProvider with auto and no key never picks it where it is not allowed', () => {
    const env = { PATH: process.env.PATH ?? '' }
    // the client is found on this machine or not; where it is not allowed the answer is none whatever
    for (const e of [{ QED_MONEY_MODE: 'sandbox' }, { QED_PUBLIC_ORIGIN: 'https://wallet.example.in' }, { QED_PUBLIC_ORIGIN: 'https://qed.example.test' }] as Record<string, string>[]) {
      expect(detectProvider(cfg({ ...e, QED_AI_PROVIDER: 'auto' }), env).provider, JSON.stringify(e)).toBe('none')
      expect(detectProvider(cfg({ ...e, QED_AI_PROVIDER: 'auto' }), env).detail).toMatch(/command-line/)
    }
    expect(['claude-cli', 'none']).toContain(detectProvider(cfg({ QED_AI_PROVIDER: 'auto' }), env).provider)
  })
})

describe('the registry of money flows and outside services', () => {
  it('holds only the flows of this stage (the two typed-money flows and the paper counterparties), each with a row per mode, and the card programme', () => {
    expect(flows().map((f) => f.id).sort()).toEqual(['card', 'money-in-by-hand', 'opening-balances', 'paper-counterparties'])
    // R17 CARDS (the lead's decision, 10 Dec): the card programme's own row, a service through one issuer-processor: its simulator, its test environment, closed in live
    // sandbox: the simulator, until the fixed-host proof is wired (a Lithic key proves nothing by its form and is refused; the CARDS review, round 2)
    expect(flows().find((f) => f.id === 'card')).toMatchObject({ kind: 'service', modes: { paper: { offered: true, via: 'simulator' }, sandbox: { offered: true, via: 'simulator' }, live: { offered: false } } })
    for (const f of flows().filter((x) => x.id !== 'card')) {
      expect(Object.keys(f.modes)).toEqual(['paper', 'sandbox', 'live'])
      expect(f.modes.paper).toMatchObject({ offered: true })
      for (const m of ['sandbox', 'live'] as const) expect(f.modes[m]).toMatchObject({ offered: false, reason: expect.stringContaining('only from a linked account or a pay-in') })
    }
  })
  it('a later lane registers a flow of its own; an id is declared once; a flow must say something for every mode', () => {
    const row = { offered: false as const, reason: 'Not built.' }
    registerFlow({ id: 'x-test-flow', kind: 'flow', words: 'A test flow', modes: { paper: row, sandbox: row, live: row } })
    expect(flows().some((f) => f.id === 'x-test-flow')).toBe(true)
    expect(() => registerFlow({ id: 'x-test-flow', kind: 'flow', words: 'again', modes: { paper: row, sandbox: row, live: row } })).toThrow(/already/)
    expect(() => registerFlow({ id: 'x-other', kind: 'service', words: 'w', modes: { paper: row } as never })).toThrow(/every mode/)
  })
})

// ---------------------------------------------------------------------------------------------------------- the scans
const APP = join(import.meta.dirname, '..')
const SKIP = ['node_modules', 'dist', 'evidence', 'browser', 'vendor', 'out', 'cache', 'broadcast', 'lib', 'artifacts', 'third-party-source', 'test']
function walk(dir: string, out: string[] = [], exts = /\.(ts|tsx|mjs)$/): string[] {
  if (!existsSync(dir)) return out
  for (const n of readdirSync(dir)) {
    if (SKIP.includes(n) || n.startsWith('.')) continue
    const p = join(dir, n), s = statSync(p)
    if (s.isDirectory()) walk(p, out, exts)
    else if (exts.test(n) && !/\.(test|spec)\.[tj]sx?$/.test(n)) out.push(p)
  }
  return out
}
const LIT = `['"\`](?:paper|sandbox|live)['"\`]`
/** One pattern per way of testing the mode by name; the self-test below has a failing sample for each. */
const MODE_TESTS: { name: string; re: RegExp; sample: string; fine: string }[] = [
  { name: 'comparison', re: new RegExp(`moneyMode\\s*[!=]==?\\s*${LIT}|${LIT}\\s*[!=]==?\\s*[\\w.?]*moneyMode`), sample: "if (cfg.moneyMode === 'live') x()", fine: 'if (modeRules(cfg.moneyMode).moneyInByHand) x()' },
  { name: 'case label on its own line', re: new RegExp(`^\\s*case\\s+${LIT}\\s*:\\s*(?://.*)?$`), sample: "    case 'live':", fine: "    case 'live-prices': return 1" },
  { name: 'alias', re: /(?:const|let|var)\s+\w+\s*=\s*[\w.?!]*moneyMode\s*;?\s*$/, sample: 'const m = cfg.moneyMode', fine: 'const rules = modeRules(cfg.moneyMode)' },
  { name: 'object lookup keyed by the mode', re: /\[\s*[\w.?!]*moneyMode\s*\]/, sample: "const words = { paper: 'a' }[cfg.moneyMode]", fine: 'x({ moneyMode: r.cfg.moneyMode })' },
  { name: 'destructuring', re: /\{[^}]*\bmoneyMode\b[^}]*\}\s*=\s*[\w.?!()]+/, sample: 'const { moneyMode } = cfg', fine: 'const r = { moneyMode: cfg.moneyMode }' },
  { name: 'a read of the setting', re: /env\.QED_MONEY_MODE\b|env\[['"]QED_MONEY_MODE|parseMoneyMode\(/, sample: 'const v = env.QED_MONEY_MODE', fine: "const v = env.QED_MONEY_MODE_X_NOT" },
]
describe('no other file tests the mode by name', () => {
  it('only mode.ts and core.ts compare, alias, look up, destructure or read the money mode; server, shared, scripts, src and chain are scanned', () => {
    const hits: string[] = []
    for (const f of ['server', 'shared', 'scripts', 'src', 'chain'].flatMap((d) => walk(join(APP, d)))) {
      const rel = f.slice(APP.length + 1)
      if (rel === 'server/mode.ts' || rel === 'server/core.ts') continue
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => { for (const t of MODE_TESTS) if (t.re.test(line)) hits.push(`${rel}:${i + 1} (${t.name}): ${line.trim().slice(0, 100)}`) })
    }
    expect(hits).toEqual([])
  })
  for (const t of MODE_TESTS) it(`the scan catches a ${t.name}, and passes a use of the table`, () => {
    expect(t.re.test(t.sample), t.sample).toBe(true)
    expect(t.re.test(t.fine), t.fine).toBe(false)
  })
})

describe('no setting is added unclassified (M7)', () => {
  it('every QED_, ANTHROPIC_ or CLAUDE_ name the code mentions is in the test-only list or the ordinary list', () => {
    const seen = new Map<string, string>()
    for (const f of ['server', 'scripts', 'chain', 'shared'].flatMap((d) => walk(join(APP, d), [], /\.(ts|tsx|mjs|js|sh)$/))) {
      const rel = f.slice(APP.length + 1)
      if (rel === 'server/mode.ts' || rel === 'server/ordinary-settings.ts') continue
      for (const m of readFileSync(f, 'utf8').matchAll(/\b((?:QED|ANTHROPIC|CLAUDE)_[A-Z0-9]+(?:_[A-Z0-9]+)*)/g)) if (!seen.has(m[1]!)) seen.set(m[1]!, rel)
    }
    const known = new Set([...TEST_ONLY_SETTINGS.map((s) => s.name), ...ORDINARY_SETTINGS, 'QED_PRESENTATION'])
    expect([...seen].filter(([n]) => !known.has(n)).map(([n, f]) => `${n} (first in ${f})`)).toEqual([])
  })
  it('the lead\'s list of switches is all classified as test-only, with its owner', () => {
    const byName = new Map(TEST_ONLY_SETTINGS.map((s) => [s.name, s.scope]))
    for (const n of ['QED_TEST_SEED_D234', 'QED_TEST_CNHK_FREEZE', 'QED_TEST_CNHK_CALENDAR_OPEN', 'QED_TEST_SYNTHETIC_PRICES_FILE', 'QED_TEST_SYNTHETIC_FREEZE_FILE', 'QED_REQUESTS_PER_MINUTE', 'QED_COST_MS_PER_MINUTE']) expect(byName.get(n), n).toBe('server')
    for (const n of ['QED_RAIL_ACCOUNT_DELAY_S', 'QED_RAIL_ACCOUNT_RECOVERY_DELAY_S', 'QED_RAIL_BOUNTY_AUTO', 'QED_RAIL_BOUNTY_REVEAL_DELAY_S', 'QED_RAIL_BOUNTY_CONTEST_S', 'QED_RAIL_FAUCET_OWNER_PAISE', 'QED_RAIL_FAUCET_VAULT_PAISE', 'QED_RAIL_CONFIRMATIONS', 'QED_RAIL_CONFIRM_MINE', 'QED_RAIL_FAULT', 'QED_RAIL_ALLOW_FAULTS', 'QED_RAIL_BOUNTY_CONTROLS', 'QED_RAIL_OWNER_ACCOUNT_BUILD', 'QED_RAIL_COSIGNER']) expect(byName.get(n), n).toBe('wallet')
    expect(byName.get('QED_ALLOW_SHARED_USER')).toBe('supervisor')
  })
  it('a name that is in neither list is caught (self-test)', () => {
    expect(new Set([...TEST_ONLY_SETTINGS.map((s) => s.name), ...ORDINARY_SETTINGS]).has('QED_NEW_SWITCH_NOBODY_CLASSIFIED')).toBe(false)
  })
})
