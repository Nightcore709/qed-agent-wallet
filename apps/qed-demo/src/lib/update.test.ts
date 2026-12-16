/**
 * R17: the offer of a new version waits while a passkey ceremony runs (lib/update.ts). What a page holds (a typed field, an open
 * sheet) is read from the document, and is checked in the browser (evidence/design/r17-design/after/update/); here, the ceremony.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { busyNow, duringCeremony } from './update.ts'

describe('every passkey ceremony is marked, the sign-in autofill included (R17 review)', () => {
  it('each call that starts one in lib/passkey.ts runs inside duringCeremony', () => {
    const src = readFileSync(new URL('./passkey.ts', import.meta.url), 'utf8')
    const calls = src.split('\n').filter((l) => /\bstart(Authentication|Registration)\(/.test(l) && !/^\s*(\/\/|\*|import)/.test(l))
    expect(calls.length).toBeGreaterThanOrEqual(3)
    for (const l of calls) expect(l).toMatch(/duringCeremony\((async )?\(\) => (\{ try \{ return await )?start(Authentication|Registration)\(/)
    expect(calls.some((l) => l.includes('useBrowserAutofill: true'))).toBe(true)
  })
})

describe('a new version is not offered in the middle of a passkey ceremony', () => {
  it('is busy while a ceremony runs and free once it ends', async () => {
    expect(busyNow()).toBe(false)
    let seen = false
    const r = await duringCeremony(async () => { seen = busyNow(); return 7 })
    expect(seen).toBe(true)
    expect(r).toBe(7)
    expect(busyNow()).toBe(false)
  })

  it('a ceremony that fails (a closed prompt) still ends', async () => {
    await expect(duringCeremony(async () => { throw new Error('closed') })).rejects.toThrow('closed')
    expect(busyNow()).toBe(false)
  })

  it('two ceremonies at once: busy until both have ended', async () => {
    let end1: () => void = () => undefined
    const one = duringCeremony(() => new Promise<void>((r) => { end1 = r }))
    const two = duringCeremony(async () => undefined)
    await two
    expect(busyNow()).toBe(true)
    end1(); await one
    expect(busyNow()).toBe(false)
  })
})
