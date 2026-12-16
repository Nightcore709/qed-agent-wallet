/**
 * R17 round K (16 Dec 2026, 08:46 IST): GitHub's push protection refused the H25 release ("Persona Sandbox Api Key" in
 * server/adapters/persona/index.ts and sim/persona/index.ts). Both held QED's own simulator placeholder, a fake key in the
 * shape of a real one (the documented `persona_sandbox_` prefix and 36 characters). The simulator's key is plainly a
 * placeholder now, still in the sandbox form the adapter reads as a test key, and no source file holds a Persona key of a
 * real key's length.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { simulator } from '../../sim/persona/index.ts'
import { proveCredential } from './persona/index.ts'

const APP = join(import.meta.dirname, '..', '..')
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f)
  return statSync(p).isDirectory() ? (f === 'node_modules' ? [] : files(p)) : /\.(ts|tsx|mjs|js|json)$/.test(f) ? [p] : []
})

describe('no source file holds a Persona key in the shape of a real one', () => {
  it('the scan finds none in server, sim, src, shared and scripts', () => {
    const hits: string[] = []
    for (const d of ['server', 'sim', 'src', 'shared', 'scripts']) {
      for (const p of files(join(APP, d))) {
        readFileSync(p, 'utf8').split('\n').forEach((line, i) => { if (/persona_(sandbox|production)_[A-Za-z0-9-]{30,}/.test(line)) hits.push(`${relative(APP, p)}:${i + 1}`) })
      }
    }
    expect(hits).toEqual([])
  })

  it('the simulator\'s own key is still a sandbox key, which the adapter reads as a test key', () => {
    expect(proveCredential(simulator().apiKey)).toBe('test')
  })
})
