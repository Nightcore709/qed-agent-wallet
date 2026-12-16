/**
 * R17 MODE lane, ADR-1 decision 1: the API and the engine declare the money mode they computed, as they declare the deployment
 * context, and the second to start refuses a mismatch. The other process is stood in for by this test's parent (alive, not this process).
 */
import { describe, expect, it } from 'vitest'
import { declareDeployment, declareDeploymentFor } from './deployment.ts'
import { openDb } from './core.ts'

const record = (db: ReturnType<typeof openDb>, who: 'api' | 'engine', value: unknown): void => { db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', `deployment.${who}`, JSON.stringify(value)) }
const quiet = (): void => undefined

describe('the money mode is declared from the configuration, never from process.env (M5)', () => {
  it('a QED_MONEY_MODE in the environment changes nothing: the mode passed is the one recorded', () => {
    const db = openDb(':memory:')
    declareDeployment(db, 'engine', { QED_MONEY_MODE: 'live' }, quiet, 'sandbox')
    expect(JSON.parse(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'deployment.engine')!.value)).toMatchObject({ moneyMode: 'sandbox' })
  })
  it('startApi and the Engine themselves refuse a live configuration unless the preflight passes', async () => {
    const { startApi } = await import('./api.ts')
    const { loadConfig } = await import('./core.ts')
    const { Engine } = await import('./engine.ts')
    const live = { ...loadConfig({ QED_DB: ':memory:', QED_API_PORT: '1' }), moneyMode: 'live' as const }
    expect(() => startApi(live)).toThrow(/QED_MONEY_MODE=live is refused: \d+ requirements are not met/)
    expect(() => new Engine(live)).toThrow(/QED_MONEY_MODE=live is refused/)
  })
})

describe('the money mode is declared and compared like the deployment context', () => {
  it('records the mode with the process, and the second to start must agree', () => {
    const db = openDb(':memory:')
    declareDeployment(db, 'engine', {}, quiet, 'sandbox')
    expect(JSON.parse(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'deployment.engine')!.value)).toMatchObject({ mode: 'local', moneyMode: 'sandbox', pid: process.pid })
    // the engine (this process, so not counted as "another"), then an API that agrees
    record(db, 'engine', { mode: 'local', moneyMode: 'sandbox', pid: process.ppid })
    expect(() => declareDeployment(db, 'api', {}, quiet, 'sandbox')).not.toThrow()
  })
  it('the API refuses to start beside an engine that runs another mode, and the engine beside an API', () => {
    const db = openDb(':memory:')
    record(db, 'engine', { mode: 'local', moneyMode: 'sandbox', pid: process.ppid })
    expect(() => declareDeployment(db, 'api', {}, quiet, 'paper')).toThrow(/Configuration: .*engine.*sandbox money mode.*computes paper.*QED_MONEY_MODE/)
    const db2 = openDb(':memory:')
    record(db2, 'api', { mode: 'local', moneyMode: 'paper', pid: process.ppid })
    expect(() => declareDeployment(db2, 'engine', {}, quiet, 'sandbox')).toThrow(/Configuration: .*api.*money mode/)
  })
  it('a record made before this build (no money mode) is paper; a process that has gone does not block', () => {
    const db = openDb(':memory:')
    record(db, 'engine', { mode: 'local', pid: process.ppid })
    expect(() => declareDeployment(db, 'api', {}, quiet, 'paper')).not.toThrow()
    expect(() => declareDeployment(db, 'api', {}, quiet, 'sandbox')).toThrow(/money mode/)
    const gone = openDb(':memory:')
    record(gone, 'engine', { mode: 'local', moneyMode: 'sandbox', pid: 2 ** 22 + 12345 })
    expect(() => declareDeployment(gone, 'api', {}, quiet, 'paper')).not.toThrow()
  })
  it('the line logged at start names the mode', () => {
    const lines: string[] = []
    declareDeployment(openDb(':memory:'), 'api', {}, (l) => lines.push(l), 'sandbox')
    expect(JSON.parse(lines[0]!)).toMatchObject({ moneyMode: 'sandbox' })
  })
})

describe('production callers use the mode-required form (R5-4)', () => {
  it('nothing outside a test file calls the four-argument declareDeployment', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs')
    const { join } = await import('node:path')
    const root = join(import.meta.dirname, '..')
    const walk = (d: string, out: string[] = []): string[] => { for (const n of readdirSync(d)) { if (['node_modules', 'dist', 'out', 'cache'].includes(n) || n.startsWith('.')) continue; const p = join(d, n); if (statSync(p).isDirectory()) walk(p, out); else if (/\.(ts|tsx|mjs)$/.test(n) && !/\.(test|spec)\./.test(n)) out.push(p) } return out }
    const hits = ['server', 'scripts', 'shared', 'src'].flatMap((d) => walk(join(root, d))).map((f) => f.slice(root.length + 1)).filter((rel) => rel !== 'server/deployment.ts')
      .filter((rel) => /(?<![\w.])declareDeployment\(/.test(readFileSync(join(root, rel), 'utf8')))
    expect(hits).toEqual([])
  })
  it('declareDeploymentFor needs the mode and records it', () => {
    const db = openDb(':memory:')
    declareDeploymentFor(db, 'api', 'sandbox', {}, quiet)
    expect(JSON.parse(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'deployment.api')!.value)).toMatchObject({ moneyMode: 'sandbox' })
  })
})
