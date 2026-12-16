/**
 * R17 MODE lane, stage 2 item 2 (ADR-1 amendment A1): a money provider's credential is accepted for a mode only when proved to belong to that mode's environment, in a fixed
 * order: (1) its documented key format, checked with no network call; (2) the fixed host of the flavour, a constant in the adapter and never configuration; (3) only then
 * the provider's own lookup on a read-only endpoint, so that the proof can never be the first live contact. A provider with none of the three has no sandbox flavour.
 * Every value here is made up. No message, line or result may hold a value.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadConfig } from './core.ts'
import { credentialRefusals, proveCredential, readSandboxCredentialFile, registerCredentialProvider, type CredentialProvider, type Environment } from './environment-proof.ts'

const TEST_KEY = 'tb_test_a1b2c3d4', LIVE_KEY = 'tb_live_e5f6a7b8', ODD_KEY = 'plainlookingkey00'
let lookups: { host: string; env: Environment }[] = []
const bank = (answers: Record<string, Environment | null> = {}): CredentialProvider => ({
  id: 'testbank', label: 'Test Bank', vars: ['TESTBANK_KEY'], formats: { test: [/^tb_test_[a-z0-9]{8}$/], live: [/^tb_live_[a-z0-9]{8}$/] }, hosts: { test: 'sandbox.testbank.example', live: 'api.testbank.example' },
  lookup: async (value, host) => { lookups.push({ host, env: 'test' }); return answers[value] ?? null },
})
const noSandbox: CredentialProvider = { id: 'livebank', label: 'Live Bank', vars: ['LIVEBANK_KEY'], formats: { test: [], live: [/^lb_[a-z0-9]{8}$/] }, hosts: { live: 'api.livebank.example' } }
const noFormat: CredentialProvider = { id: 'opaquebank', label: 'Opaque Bank', vars: ['OPAQUE_KEY'], formats: { test: [], live: [] }, hosts: { test: 'sandbox.opaque.example', live: 'api.opaque.example' } }

describe('the order of the proof', () => {
  it('a live key is refused in paper and in sandbox on its format alone: no network call, no lookup', async () => {
    lookups = []
    for (const mode of ['paper', 'sandbox'] as const) {
      const r = await proveCredential(bank({ [LIVE_KEY]: 'live' }), LIVE_KEY, mode)
      expect(r.ok, mode).toBe(false)
    }
    expect(lookups).toEqual([])
  })
  it('a test key is refused in live on its format alone', async () => {
    lookups = []
    expect((await proveCredential(bank(), TEST_KEY, 'live')).ok).toBe(false)
    expect(lookups).toEqual([])
  })
  it('a test key is accepted in sandbox after the format and the fixed test host, and the lookup then confirms it against the TEST host only', async () => {
    lookups = []
    const r = await proveCredential(bank({ [TEST_KEY]: 'test' }), TEST_KEY, 'sandbox')
    expect(r).toMatchObject({ ok: true, environment: 'test', by: 'lookup' })
    expect(lookups).toEqual([{ host: 'sandbox.testbank.example', env: 'test' }])
  })
  it('a live key given a test-looking prefix is refused where the provider\'s own answer says live', async () => {
    lookups = []
    const disguised = 'tb_test_deadbeef'
    const r = await proveCredential(bank({ [disguised]: 'live' }), disguised, 'sandbox')
    expect(r.ok).toBe(false); expect(r.reason).toMatch(/provider.*live/i)
    expect(lookups).toHaveLength(1)
  })
  it('a live key is accepted in live and a lookup naming the live host runs only after the format passed', async () => {
    lookups = []
    expect(await proveCredential(bank({ [LIVE_KEY]: 'live' }), LIVE_KEY, 'live')).toMatchObject({ ok: true, environment: 'live' })
    expect(lookups.map((l) => l.host)).toEqual(['api.testbank.example'])
  })
  it('a key of no known format needs the lookup; without one it cannot be proved and is refused', async () => {
    lookups = []
    expect((await proveCredential(bank({ [ODD_KEY]: 'test' }), ODD_KEY, 'sandbox')).ok).toBe(true)
    expect(lookups).toHaveLength(1)
    const { lookup: _l, ...withoutLookup } = bank()
    const r = await proveCredential(withoutLookup, ODD_KEY, 'sandbox')
    expect(r.ok).toBe(false); expect(r.reason).toMatch(/cannot be proved/)
    expect((await proveCredential(noFormat, 'whatever12345', 'sandbox')).ok).toBe(false)
  })
  it('a provider with no test flavour has no sandbox flavour; and paper holds no money credential at all', async () => {
    const r = await proveCredential(noSandbox, 'lb_12345678', 'sandbox')
    expect(r.ok).toBe(false); expect(r.reason).toMatch(/no sandbox flavour/)
    expect((await proveCredential(noSandbox, 'lb_12345678', 'live')).ok).toBe(true)
    const p = await proveCredential(bank({ [TEST_KEY]: 'test' }), TEST_KEY, 'paper')
    expect(p.ok).toBe(false); expect(p.reason).toMatch(/paper holds no credential/)
  })
  it('a lookup that fails or answers nothing refuses; it never accepts', async () => {
    const failing: CredentialProvider = { ...bank(), lookup: async () => { throw new Error('network down') } }
    expect((await proveCredential(failing, ODD_KEY, 'sandbox')).ok).toBe(false)
    expect((await proveCredential(bank({ [ODD_KEY]: null }), ODD_KEY, 'sandbox')).ok).toBe(false)
  })
})

describe('values are never printed, logged or kept', () => {
  it('no reason, line or refusal holds the credential or a long part of it', async () => {
    const secrets = [TEST_KEY, LIVE_KEY, ODD_KEY, 'tb_test_deadbeef']
    for (const mode of ['paper', 'sandbox', 'live'] as const) for (const k of secrets) {
      const r = await proveCredential(bank({ [k]: 'live' }), k, mode)
      for (const part of [k, k.slice(3), k.slice(-8)]) expect(JSON.stringify(r), `${mode} ${k}`).not.toContain(part)
    }
  })
})

describe('the start refuses a credential that does not fit the mode, naming the variable and never the value', () => {
  registerCredentialProvider(bank())
  it('sandbox with a live-format key in the provider\'s variable stops loadConfig', () => {
    const why = (() => { try { loadConfig({ QED_MONEY_MODE: 'sandbox', TESTBANK_KEY: LIVE_KEY }); return '' } catch (e) { return (e as Error).message } })()
    expect(why).toMatch(/TESTBANK_KEY/); expect(why).not.toContain(LIVE_KEY); expect(why).not.toContain('e5f6a7b8')
    expect(() => loadConfig({ QED_MONEY_MODE: 'sandbox', TESTBANK_KEY: TEST_KEY })).not.toThrow()
    expect(() => loadConfig({ TESTBANK_KEY: TEST_KEY })).toThrow(/TESTBANK_KEY.*paper holds no credential|paper holds no credential.*TESTBANK_KEY/)
    expect(() => loadConfig({})).not.toThrow()
  })
  it('credentialRefusals lists each variable that does not fit, with no value', () => {
    const r = credentialRefusals('live', { TESTBANK_KEY: TEST_KEY, OTHER: 'x' })
    expect(r).toHaveLength(1); expect(r[0]).toMatchObject({ variable: 'TESTBANK_KEY' }); expect(JSON.stringify(r)).not.toContain(TEST_KEY)
  })
})

describe('the owner\'s sandbox file: read only through this code path, only in sandbox, only if present, no value shown', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-cred-'))
  const file = join(dir, 'r17-sandbox.env')
  writeFileSync(file, `# made-up\nTESTBANK_KEY=${TEST_KEY}\nEMPTY=\nOTHER_NAME='quoted-made-up-value'\n`)
  it('returns the names and a verdict per name, never the values, and reads nothing outside sandbox', () => {
    const sb = readSandboxCredentialFile('sandbox', file)
    expect(sb.names()).toEqual(['EMPTY', 'OTHER_NAME', 'TESTBANK_KEY'])
    expect(sb.describe()).not.toContain(TEST_KEY); expect(JSON.stringify(sb)).not.toContain(TEST_KEY); expect(String(sb)).not.toContain(TEST_KEY); expect(`${JSON.stringify(Object.entries(sb))}`).not.toContain(TEST_KEY)
    expect(sb.use('TESTBANK_KEY')).toBe(TEST_KEY) // the one way a value leaves it: handed to an adapter
    for (const mode of ['paper', 'live'] as const) expect(readSandboxCredentialFile(mode, file).names()).toEqual([])
    expect(readSandboxCredentialFile('sandbox', join(dir, 'absent.env')).names()).toEqual([])
    rmSync(dir, { recursive: true, force: true })
  })
})
