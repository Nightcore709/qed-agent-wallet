/**
 * R17 SPECS-W fault 3. A module fetched ahead of time is a hint: if the fetch fails, nothing is said and nothing is kept.
 * Earn fetched its chain and directory modules ahead without catching (src/screens/Earn.tsx), so when the next page load
 * cancelled those requests, Firefox raised "error loading dynamically imported module" and WebKit "TypeError: Importing a
 * module script failed." as uncaught errors (browser/tests/cross-browser.spec.ts, 11 Dec). It was not a refused chunk: the
 * requests were `cancelled`, and files are served before every request limit (server/api.ts, serveStatic).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { prefetch, sharedLoad } from './prefetch.ts'

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 20))

describe('fetching a module ahead of time', () => {
  it('a prefetch that fails says nothing: no unhandled rejection', async () => {
    const seen: unknown[] = []
    const note = (e: unknown): void => { seen.push(e) }
    process.on('unhandledRejection', note)
    try {
      prefetch(() => Promise.reject(new TypeError('error loading dynamically imported module: /assets/earn-chain.js')))
      await tick()
    } finally { process.off('unhandledRejection', note) }
    expect(seen).toEqual([])
  })

  it('a shared load is fetched once for every caller, and fetched again after it failed', async () => {
    let calls = 0
    const load = sharedLoad(() => { calls++; return calls === 1 ? Promise.reject(new TypeError('cancelled')) : Promise.resolve({ ChainWork: 'module' }) })
    await expect(load()).rejects.toThrow('cancelled')
    expect(await load()).toEqual({ ChainWork: 'module' })
    expect(await load()).toEqual({ ChainWork: 'module' })
    expect(calls).toBe(2)
  })

  it('every module the interface fetches ahead of time catches its failure', () => {
    const src = join(import.meta.dirname, '..')
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) && !p.endsWith('.test.ts') ? [p] : [] })
    const bare: string[] = []
    for (const file of walk(src)) readFileSync(file, 'utf8').split('\n').forEach((line, i) => { if (/\bvoid\s+(?:import\(|load[A-Z]\w*\(\))/.test(line) && !/\.catch\(/.test(line)) bare.push(`${file.slice(src.length + 1)}:${i + 1}`) })
    expect(bare).toEqual([])
    const earn = readFileSync(join(src, 'screens', 'Earn.tsx'), 'utf8')
    expect(earn).toMatch(/prefetch\(loadChain\)/)
    expect(earn).toMatch(/prefetch\(\(\) => import\('\.\.\/ui\/earn-directory\.tsx'\)\)/)
  })
})
