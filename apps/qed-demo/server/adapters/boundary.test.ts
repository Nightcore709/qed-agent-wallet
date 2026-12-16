/**
 * The import boundary (ADR-3 amendment A7): "no money call outside the worker" is enforced by what may IMPORT an adapter, not by a text scan. Adapters are
 * importable only by the worker (server/outbox-worker.ts, server/outbox-worker-main.ts) and by tests. What the API may import is the pure half: the webhook
 * verifiers through the generated hook registry, and types. Also: no provider name appears outside server/adapters/ and sim/ beyond a recorded baseline that
 * may only shrink; no non-test code reaches the wire except through the one transport.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ADAPTERS } from './registry.generated.ts'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const ADAPTER_DIR = join(APP, 'server', 'adapters')
const isTest = (f: string): boolean => /\.test\.tsx?$/.test(f) || /(^|\/)test-support[\w-]*\.ts$/.test(f)

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    if (n === 'node_modules' || n === 'dist' || n.startsWith('.')) continue
    const p = join(dir, n)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|tsx|mjs|js)$/.test(n)) out.push(p)
  }
  return out
}
/** Comments out of the text (so a commented import is not one), then every way a module is named: static, side-effect, re-export, dynamic and require. */
const stripComments = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
const specifiers = (raw: string): { spec: string; typeOnly: boolean }[] => {
  const text = stripComments(raw)
  const out: { spec: string; typeOnly: boolean }[] = []
  // static imports and re-exports, including those that span several lines
  for (const m of text.matchAll(/\b(import|export)\s+(type\s+)?(?:[\w*${}\s,]*?\s*from\s*)?['"]([^'"]+)['"]/g)) out.push({ spec: m[3]!, typeOnly: !!m[2] })
  // dynamic imports and requires: a literal is read; anything else (a template string, a variable, a concatenation) is itself a violation (the spec is marked)
  for (const m of text.matchAll(/\b(?:import|require)\(\s*([^)]*)\)/g)) {
    const arg = m[1]!.trim()
    const lit = /^(['"])([^'"`]+)\1\s*(?:,.*)?$/.exec(arg)
    out.push({ spec: lit ? lit[2]! : `<non-literal: ${arg.slice(0, 40)}>`, typeOnly: false })
  }
  if (/\bcreateRequire\b/.test(text)) out.push({ spec: '<createRequire>', typeOnly: false })
  return out
}

/** Files that build a require on purpose, each with its reason; the real-graph test holds that none reaches an adapter. */
const NAMED_EXCEPTIONS: ReadonlySet<string> = new Set([
  'server/db-ratchet-scan.ts' /* the database lane's scan tool: it reads sources and imports nothing of the server */,
  'server/egress-scan.ts' /* the money-mode lane's scan tool: it reads sources (and names createRequire as a form it looks for); it imports nothing of the server */,
  'server/egress-exceptions.ts' /* a table of call-site TEXT (strings such as "import(...)" that the egress scan must find); it has no import of its own beyond a type, and any real import in it is still checked */,
])
export interface Violation { file: string; spec: string; why: string }
/** Pure, so that the test can show it fails a violation. `files` are paths relative to the app. */
export function violations(files: { path: string; text: string }[]): Violation[] {
  const out: Violation[] = []
  for (const f of files) {
    if (isTest(f.path)) continue
    const inAdapters = f.path.startsWith('server/adapters/')
    const worker = f.path === 'server/outbox-worker.ts' || f.path === 'server/outbox-worker-main.ts'
    for (const { spec, typeOnly } of specifiers(f.text)) {
      if (spec.startsWith('<')) { if (!NAMED_EXCEPTIONS.has(f.path) && !inAdapters && !worker && !/^scripts\/(?!deploy\/)|^e2e\/|^browser\/|^chain\//.test(f.path)) out.push({ file: f.path, spec, why: 'a module is named in a way that cannot be resolved by reading (a template, a variable or createRequire); name it as a literal' }); continue }
      if (spec.startsWith('#') || spec.startsWith('file:')) { if (!inAdapters && !worker) out.push({ file: f.path, spec, why: 'a package-internal or file: specifier hides what is imported' }); continue }
      if (!spec.startsWith('.') && !spec.startsWith('/')) continue
      const target = spec.startsWith('/') ? (/\/(server\/adapters\/.*)$/.exec(spec)?.[1] ?? spec) : relative(APP, resolve(APP, dirname(f.path), spec)).replaceAll('\\', '/')
      if (!target.startsWith('server/adapters/')) continue
      if (inAdapters || worker) continue
      if (typeOnly) continue
      // the pure half the API may load: the generated hook registry and the shared types, nothing else
      if (target === 'server/adapters/hook-registry.generated.ts' || target === 'server/adapters/types.ts') continue
      out.push({ file: f.path, spec, why: 'only the worker and tests may import an adapter' })
    }
    // the pure half must stay pure: a verifier makes no call and imports nothing from the server
    if (/^server\/adapters\/[a-z0-9-]+\/hook\.ts$/.test(f.path)) {
      for (const { spec } of specifiers(f.text)) if (!(spec.startsWith('node:crypto') || spec === '../types.ts')) out.push({ file: f.path, spec, why: 'a webhook verifier imports only node:crypto and ../types.ts' })
      if (/\b(fetch|XMLHttpRequest|node:http|node:https|node:net|node:dns)\b/.test(f.text.replace(/\/\*[\s\S]*?\*\//g, ''))) out.push({ file: f.path, spec: '(a call)', why: 'a webhook verifier makes no call' })
    }
    // a simulator imports no adapter and no server module but ports (it is the provider, not QED)
    if (f.path.startsWith('sim/')) for (const { spec } of specifiers(f.text)) { if (spec.startsWith('.') && /server\//.test(spec) && !/server\/ports\//.test(spec)) out.push({ file: f.path, spec, why: 'a simulator imports only the ports\' types from the server' }) }
    // test support is for tests alone
    if (!isTest(f.path)) for (const { spec } of specifiers(f.text)) if (/test-support/.test(spec)) out.push({ file: f.path, spec, why: 'test support is imported by tests only' })
  }
  return out
}

const all = (): { path: string; text: string }[] => ['server', 'scripts', 'sim', 'shared', 'chain', 'e2e', 'browser', 'src'].filter((d) => { try { return statSync(join(APP, d)).isDirectory() } catch { return false } }).flatMap((d) => walk(join(APP, d))).map((p) => ({ path: relative(APP, p).replaceAll('\\', '/'), text: readFileSync(p, 'utf8') }))

describe('the REAL module graph (A7, review M5)', () => {
  const run = (entries: string[]): { parent: string; url: string }[] => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-graph-'))
    const log = join(dir, 'graph.tsv')
    try {
      execFileSync(process.execPath, ['--import', join(ADAPTER_DIR, 'graph-register.mjs'), join(ADAPTER_DIR, 'graph-entry.mjs'), ...entries], { cwd: APP, env: { ...process.env, QED_GRAPH_LOG: log, QED_DB: ':memory:', QED_MONEY_MODE: 'paper' }, stdio: 'pipe', timeout: 90_000 })
      return readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => { const [parent, url] = l.split('\t'); return { parent: parent!, url: url! } })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
  const PURE = (rel: string): boolean => rel === 'server/adapters/types.ts' || rel === 'server/adapters/hook-registry.generated.ts' || /^server\/adapters\/[a-z0-9-]+\/hook\.ts$/.test(rel)
  const entries = (): string[] => readdirSync(join(APP, 'server')).filter((f) => f.endsWith('.ts') && !/\.test\.ts$/.test(f) && !['main.ts', 'outbox-worker-main.ts', 'outbox-worker.ts', 'pg-test-cleanup.ts' /* vitest's setup file (R17 PG5): it registers hooks, and only a test runner can load it */].includes(f) && !/-worker\.ts$/.test(f) && !/fixture|testkit|stress-fixtures|keys-fake|rail-fake|test-passkey|softauthn/.test(f)).map((f) => `server/${f}`)
  it('the API, the engine and every other server module reach no adapter but the pure verifiers and the types', () => {
    const seen = run(entries())
    expect(seen.length).toBeGreaterThan(100)
    expect(seen.some((s) => s.url.endsWith('/server/api.ts'))).toBe(true)
    expect(seen.some((s) => s.url.endsWith('/server/engine.ts'))).toBe(true)
    const rels = [...new Set(seen.map((s) => relative(APP, fileURLToPath(s.url)).replaceAll('\\', '/')))]
    expect(rels.filter((r) => r.startsWith('server/adapters/') && !PURE(r) && !/graph-entry\.mjs$/.test(r))).toEqual([])
    expect(rels.some((r) => r === 'server/adapters/hook-registry.generated.ts')).toBe(true) // the probe does see the pure half: it is not blind
  })
  it('the probe sees an adapter when one is imported (it can fail), and the worker reaches them', () => {
    const seen = run(['server/outbox-worker.ts'])
    const rels = new Set(seen.map((s) => relative(APP, fileURLToPath(s.url)).replaceAll('\\', '/')))
    expect(rels.has('server/adapters/select.ts')).toBe(true)
  })
})

describe('the import boundary (A7)', () => {
  it('no file but the worker and tests imports an adapter', () => {
    expect(violations(all())).toEqual([])
  })
  it('the check fails what it should: the API, the engine, a script, a type-less import, a dynamic import, a verifier that calls out', () => {
    const bad = (path: string, text: string): number => violations([{ path, text }]).length
    expect(bad('server/api.ts', "import { adapter } from './adapters/ecb/index.ts'")).toBe(1)
    expect(bad('server/engine.ts', "import { ADAPTERS } from './adapters/registry.generated.ts'")).toBe(1)
    expect(bad('scripts/x.ts', "import { adapter } from '../server/adapters/postmark/index.ts'")).toBe(1)
    expect(bad('server/ledger.ts', "const m = await import('./adapters/ecb/index.ts')")).toBe(1)
    expect(bad('server/ledger.ts', "export { adapter } from './adapters/ecb/index.ts'")).toBe(1)
    expect(bad('server/hooks.ts', "import { HOOKS } from './adapters/hook-registry.generated.ts'")).toBe(0)
    expect(bad('server/outbox-worker.ts', "import { ADAPTERS } from './adapters/registry.generated.ts'")).toBe(0)
    expect(bad('server/api.ts', "import type { AdapterModule } from './adapters/types.ts'")).toBe(0)
    expect(bad('server/adapters/postmark/hook.ts', "import { x } from '../../core.ts'")).toBe(1)
    expect(bad('server/adapters/postmark/hook.ts', "const r = await fetch('https://x')")).toBe(1)
    expect(bad('sim/ecb/index.ts', "import { x } from '../../server/core.ts'")).toBe(1)
    expect(bad('server/api.ts', "import { x } from './adapters/test-support.ts'")).toBeGreaterThan(0)
    // the forms the first scan missed
    expect(bad('server/api.ts', "import {\n  adapter,\n  other,\n} from './adapters/ecb/index.ts'")).toBe(1)
    expect(bad('server/api.ts', 'const m = await import(`./adapters/${name}/index.ts`)')).toBe(1)
    expect(bad('server/api.ts', "const m = await import(path)")).toBe(1)
    expect(bad('server/api.ts', "import { createRequire } from 'node:module'\nconst r = createRequire(import.meta.url)")).toBeGreaterThan(0)
    expect(bad('server/api.ts', "import x from '#adapters/ecb'")).toBe(1)
    expect(bad('server/api.ts', "import x from '/abs/server/adapters/ecb/index.ts'")).toBe(1)
    expect(bad('server/api.ts', "// import { adapter } from './adapters/ecb/index.ts'")).toBe(0)
    expect(bad('server/api.test.ts', "import { adapter } from './adapters/ecb/index.ts'")).toBe(0)
  })
  it('every adapter folder is a module with an index.ts and is in the registry; the worker is the registry\'s only importer', () => {
    const importers = all().filter((f) => !isTest(f.path) && !f.path.startsWith('server/adapters/')).filter((f) => specifiers(f.text).some((x) => x.spec.startsWith('.') && relative(APP, resolve(APP, dirname(f.path), x.spec)).replaceAll('\\', '/') === 'server/adapters/registry.generated.ts')).map((f) => f.path)
    expect(importers.sort()).toEqual(['server/outbox-worker-main.ts'])
    expect(Object.keys(ADAPTERS).sort()).toEqual(readdirSync(ADAPTER_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort())
  })
})

/** Provider names that exist today outside the adapters and the simulators: each file's count may only FALL. A new file naming a provider fails. */
const BASELINE: Readonly<Record<string, number>> = {
  'server/lab.ts': 2, 'server/fx.ts': 1, 'server/postmark-standin.ts': 9, 'server/engine.ts': 7, 'server/securities.ts': 1, 'server/postmark-config.ts': 14, 'server/core.ts': 15,
  'server/stress-model.ts': 4, 'server/registry.ts': 5, 'server/fx-rates.ts': 11, 'server/market.ts': 1, 'server/postmark.ts': 30, 'server/log.ts': 2, 'server/recovery.ts': 2,
  'server/delivery.ts': 11, 'shared/instrument.ts': 1, 'shared/price-rights.ts': 16,
}
describe('no provider name outside server/adapters/ and sim/', () => {
  const names = (): RegExp => new RegExp(`\\b(${Object.keys(ADAPTERS).join('|')})\\b`, 'gi')
  it('a registry provider\'s name appears in no other non-test file beyond the recorded baseline (which may only shrink)', () => {
    const over: string[] = []
    for (const f of all()) {
      if (isTest(f.path) || f.path.startsWith('server/adapters/') || f.path.startsWith('sim/') || f.path.startsWith('src/') || f.path.startsWith('chain/') || f.path.startsWith('e2e/') || f.path.startsWith('browser/')) continue
      if (f.path.startsWith('server/ports/') || f.path === 'server/recordings.ts' || f.path === 'scripts/gen-adapters.ts') continue
      const n = (f.text.match(names()) ?? []).length
      if (n > (BASELINE[f.path] ?? 0)) over.push(`${f.path}: ${n} (baseline ${BASELINE[f.path] ?? 0})`)
    }
    expect(over).toEqual([])
  })
})
