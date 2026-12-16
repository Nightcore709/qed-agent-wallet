/**
 * R17 DRAFTS (RR-8.9): the help screen's topics. Every topic has a unique id, a short question and a short answer, links only
 * to screens the app has, and claims nothing QED does not have (no licence, no deposit insurance, no approval).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GROUPS, TOPICS, helpPath, resolveHash } from './topics.ts'

const app = readFileSync(join(import.meta.dirname, '../../app/App.tsx'), 'utf8')
const routes = new Set([...app.matchAll(/path === '(\/[a-z/-]*)'/g)].map((m) => m[1]!))
const words = (t: { q: string; a: string[] }) => [t.q, ...t.a].join(' ')

describe('help topics', () => {
  it('have unique ids and belong to a group', () => {
    expect(new Set(TOPICS.map((t) => t.id)).size).toBe(TOPICS.length)
    for (const t of TOPICS) expect(GROUPS.map((g) => g.id)).toContain(t.group)
    for (const g of GROUPS) expect(TOPICS.some((t) => t.group === g.id)).toBe(true)
  })
  it('are short: a question under 70 characters, at most three answer lines of 45 words', () => {
    for (const t of TOPICS) {
      expect(t.q.length).toBeLessThan(70)
      expect(t.a.length).toBeGreaterThan(0)
      expect(t.a.length).toBeLessThanOrEqual(3)
      for (const l of t.a) expect(l.split(/\s+/).length).toBeLessThanOrEqual(45)
    }
  })
  it('link only to screens the app has', () => {
    expect(routes.has('/security')).toBe(true)
    for (const t of TOPICS) for (const l of t.links ?? []) expect(routes.has(l.to), `${t.id} -> ${l.to}`).toBe(true)
  })
  it('claim no licence, insurance, approval or guarantee, (server/copy-claims.test.ts scans these files too)', () => {
    for (const t of TOPICS) {
      const w = words(t)
      expect(w, t.id).not.toMatch(/\b(FDIC|FSCS|deposit guarantee|licensed by|regulated by|approved by|guaranteed|insured)\b/i)
    }
  })
  it('say plainly that nothing here is real money, and that Ask is software', () => {
    expect(words(TOPICS.find((t) => t.id === 'real-money')!)).toMatch(/paper money/i) // the money mode's own name (server/mode.ts), one name for one thing
    expect(words(TOPICS.find((t) => t.id === 'ask')!)).toMatch(/software|not a person/i)
  })
  it('say what QED does, never what is missing or not open yet (R17 H-CLEAR, the rule for every public surface)', () => {
    for (const t of TOPICS) expect(words(t), t.id).not.toMatch(/not built|not yet|None is open|not in operation|no partner is connected|is planned|does not hold a licence|It does not today/i)
    for (const t of TOPICS) for (const l of t.links ?? []) if (l.to === '/readiness') expect(l.label).toBe('The path to real money')
  })
  it('helpPath builds a deep link to a known topic and refuses an unknown one', () => {
    expect(helpPath('passkey')).toBe('/help#passkey')
    expect(() => helpPath('nope')).toThrow()
  })
  it('every help anchor written anywhere in src or shared exists as a topic (and as an element id in the screen)', () => {
    const root = join(import.meta.dirname, '../..')
    const files: string[] = []
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(tsx?|css)$/.test(f) && !/\.test\.ts$/.test(f)) files.push(p) } }
    walk(root); walk(join(root, '../shared'))
    const used = new Set<string>()
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      for (const m of src.matchAll(/\/help#([a-z][a-z0-9-]*)/g)) used.add(m[1]!)
      for (const m of src.matchAll(/helpPath\(\s*['"]([a-z][a-z0-9-]*)['"]/g)) used.add(m[1]!)
    }
    const ids = new Set(TOPICS.map((t) => t.id))
    for (const id of used) expect(ids.has(id), `help anchor ${id}`).toBe(true)
    expect(readFileSync(join(import.meta.dirname, 'Help.tsx'), 'utf8')).toContain('id={t.id}')
    for (const t of TOPICS) expect(() => helpPath(t.id)).not.toThrow()
  })
  it('resolveHash reads a hash without throwing: a topic opens, a group only scrolls, an empty hash does nothing, an unknown one says so', () => {
    expect(resolveHash('#passkey')).toEqual({ kind: 'topic', id: 'passkey' })
    expect(resolveHash('passkey')).toEqual({ kind: 'topic', id: 'passkey' })
    expect(resolveHash('#group-start')).toEqual({ kind: 'group', id: 'start' })
    expect(resolveHash('')).toEqual({ kind: 'none' })
    expect(resolveHash('#')).toEqual({ kind: 'none' })
    expect(resolveHash('#%')).toEqual({ kind: 'unknown', id: '%' })
    expect(resolveHash('#nope')).toEqual({ kind: 'unknown', id: 'nope' })
  })
  it('no topic id equals a group element id, and each is a valid element id', () => {
    const els = [...TOPICS.map((t) => t.id), ...GROUPS.map((g) => `group-${g.id}`)]
    expect(new Set(els).size).toBe(els.length)
    for (const e of els) expect(e).toMatch(/^[a-z][a-z0-9-]*$/)
  })
  it('say where deletion and the floor stand, as the pages do', () => {
    expect(words(TOPICS.find((t) => t.id === 'my-data')!)).toMatch(/money is in flight/i)
    expect(words(TOPICS.find((t) => t.id === 'my-data')!)).toMatch(/pseudonym/i)
    expect(words(TOPICS.find((t) => t.id === 'floor')!)).toMatch(/purchases and agent actions/i)
    expect(words(TOPICS.find((t) => t.id === 'floor')!)).toMatch(/warned/i)
  })
})
