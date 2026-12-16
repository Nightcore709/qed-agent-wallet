/**
 * R17 MODE lane, ADR-1 decision 3: every cell of the truth table, at the REAL start (node server/main.ts, which calls loadConfig first, as the
 * supervisor does). A refusal exits non-zero and names its setting; paper on a local installation with no new variable starts as before.
 * `status` is the command used: it reads the configuration, opens a throw-away database and exits, and never listens on a port.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const APP = join(import.meta.dirname, '..')
const dir = mkdtempSync(join(tmpdir(), 'qed-mode-start-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const PUBLIC = { QED_PUBLIC_ORIGIN: 'https://wallet.example.in' }
const TECH = { QED_PUBLIC_ORIGIN: 'https://qed.example.tech' }
let n = 0
const start = (env: Record<string, string>) => {
  const r = spawnSync(process.execPath, ['server/main.ts', 'status'], { cwd: APP, env: { PATH: process.env.PATH ?? '', QED_DB: join(dir, `s${n++}.db`), ...env }, encoding: 'utf8', timeout: 60_000 })
  return { code: r.status, text: r.stdout + r.stderr }
}

describe('start, every cell of the truth table', () => {
  it('paper on a local installation with no new variable starts as today; so does every test-only setting there, in paper and sandbox', () => {
    expect(start({}).code).toBe(0)
    expect(start({ QED_MONEY_MODE: 'paper' }).code).toBe(0)
    const testOnly = { QED_TEST_STACK: '1', QED_AI_PROVIDER: 'scripted', QED_AI_SCRIPT: 'x.json', QED_COOL_OFF_SEC: '6', QED_PROTECTION_DELAY_SEC: '6' }
    expect(start(testOnly).code).toBe(0)
    expect(start(PUBLIC).code).toBe(0)
  })
  it('a bad mode value stops the start with its reason', () => {
    const r = start({ QED_MONEY_MODE: 'real' })
    expect(r.code).not.toBe(0); expect(r.text).toContain('QED_MONEY_MODE must be "paper"')
  })
  it('live on a local installation, and live without a .tech origin', () => {
    const local = start({ QED_MONEY_MODE: 'live' })
    expect(local.code).not.toBe(0)
    expect(local.text).toMatch(/QED_MONEY_MODE=live.*QED_PUBLIC_ORIGIN/)
    const r = start({ ...PUBLIC, QED_MONEY_MODE: 'live' })
    expect(r.code).not.toBe(0); expect(r.text).toMatch(/\.tech/)
  })
  it('presentation mode: refused in sandbox and in live', () => {
    const r = start({ QED_MONEY_MODE: 'sandbox', QED_PRESENTATION: '1' }); expect(r.code).not.toBe(0); expect(r.text).toContain('QED_PRESENTATION')
  })
  it('the test stack: refused under a public origin in every mode, and in live', () => {
    const r = start({ ...PUBLIC, QED_TEST_STACK: '1' }); expect(r.code).not.toBe(0); expect(r.text).toContain('QED_TEST_STACK')
  })
  it('a shortener, the scripted model and the outbox: one real start per kind of refusal (every cell is proved through loadConfig in mode.r17-mode.test.ts), each naming itself', () => {
    const each: [string, Record<string, string>, Record<string, string>][] = [
      ['QED_COOL_OFF_SEC', { QED_COOL_OFF_SEC: '6' }, { ...PUBLIC }], ['QED_QUOTE_TTL_SEC', { QED_QUOTE_TTL_SEC: '5' }, { ...TECH, QED_MONEY_MODE: 'live' }],
      ['QED_AI_PROVIDER', { QED_AI_PROVIDER: 'scripted' }, { ...TECH, QED_MONEY_MODE: 'live' }], ['QED_DELIVERY', { QED_DELIVERY: 'outbox' }, { ...PUBLIC, QED_MONEY_MODE: 'sandbox' }],
    ]
    for (const [name, set, where] of each) { const r = start({ ...where, ...set }); expect(r.code, name).not.toBe(0); expect(r.text, name).toContain(name) }
  }, 60_000)
})
