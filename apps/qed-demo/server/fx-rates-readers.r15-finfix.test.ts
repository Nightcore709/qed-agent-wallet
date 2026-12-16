/**
 * The one rate rule has one list of readers (the comment at the top of server/fx-rates.ts). This fails when a server file
 * calls referenceRates( or names an ecb: series and is not in the list, or does so more often than its listed count, so a
 * new reader cannot appear without someone saying which rule it decides by.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = import.meta.dirname
const READS = /referenceRates\(|['`"]ecb:/g

describe('every reader of a reference rate is listed with its rule', () => {
  it('the list in fx-rates.ts names every file and its exact count', () => {
    const header = readFileSync(join(DIR, 'fx-rates.ts'), 'utf8').split('*/')[0]!
    const listed = new Map([...header.matchAll(/server\/([\w.-]+\.ts) \((\d+)\)/g)].map((m) => [m[1]!, Number(m[2])]))
    const found = new Map<string, number>()
    for (const f of readdirSync(DIR).filter((x) => x.endsWith('.ts') && !x.endsWith('.test.ts'))) {
      const text = readFileSync(join(DIR, f), 'utf8')
      const n = (f === 'fx-rates.ts' ? text.slice(text.indexOf('*/') + 2) : text).match(READS)?.length ?? 0
      if (n) found.set(f, n)
    }
    expect(Object.fromEntries(found)).toEqual(Object.fromEntries(listed))
  })
})
