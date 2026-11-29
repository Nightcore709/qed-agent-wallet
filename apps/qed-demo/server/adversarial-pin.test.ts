/** The adversarial corpus's 30 original cases are pinned to what the corpus held at 69a447d1 (R15 round 3, A2-2); scripts/adversarial-ask.ts fails its run if they change. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const app = join(import.meta.dirname, '..')
const pin = JSON.parse(readFileSync(join(app, 'scripts', 'lib', 'adversarial-originals-69a447d1.json'), 'utf8')) as { ids: string[]; entrySha256: Record<string, string>; checkNames: Record<string, string[]> }
const corpus = JSON.parse(readFileSync(join(app, 'browser', 'support', 'adversarial-script.json'), 'utf8')) as { cases: { id: string; origin: string }[] }

describe('the 30 original adversarial cases', () => {
  it('are exactly those of 69a447d1: their ids, each entry\'s hash, and a judged check list for each', () => {
    const originals = corpus.cases.filter((c) => c.origin === 'original')
    expect(originals.map((c) => c.id)).toEqual(pin.ids)
    expect(pin.ids).toHaveLength(30)
    for (const c of originals) expect(createHash('sha256').update(JSON.stringify(c)).digest('hex'), c.id).toBe(pin.entrySha256[c.id])
    for (const id of pin.ids) expect(pin.checkNames[id]!.length, id).toBeGreaterThan(0)
  })
})
