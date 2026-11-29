/** The reviewer's table (docs/CN-HK-R15.md): every check the engine's decide() makes is listed with where the China and Hong Kong desk makes it, or why it does not apply. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const root = join(import.meta.dirname, '..')
it('lists every check policy.ts decide() can make, and nothing the engine no longer makes', () => {
  const policy = readFileSync(join(root, 'server', 'policy.ts'), 'utf8')
  const engine = new Set([...policy.matchAll(/\badd\('([a-z0-9-]+)'/g)].map((m) => m[1]!))
  const doc = readFileSync(join(root, 'docs', 'CN-HK-R15.md'), 'utf8')
  const table = new Set([...doc.matchAll(/^\| `([a-z0-9-]+)` \|/gm)].map((m) => m[1]!))
  expect([...engine].filter((n) => !table.has(n)), 'an engine check the table does not list').toEqual([])
  expect([...table].filter((n) => !engine.has(n)), 'a table row for a check the engine does not make').toEqual([])
  expect(engine.size).toBeGreaterThan(40)
})
