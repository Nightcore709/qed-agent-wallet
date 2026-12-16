/**
 * Settle up's installation switch (R15 clearing review): QED_SETTLE_UP, read once at start into the configuration. On by
 * default; off, every clearing route answers that Settle up is not offered here, and the links offer nothing.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadConfig } from './core.ts'
import { clearingOffer, clearingView, NOT_OFFERED, offered, requireOffered } from './clearing.ts'

const noDb = { get: () => undefined, run: () => undefined, all: () => [] } as never
const who = { workspaceId: 'w1', personId: 'p1', role: 'owner', session: {} } as never

describe('Settle up on this installation', () => {
  it('is on by default and off only when QED_SETTLE_UP=off', () => {
    expect(loadConfig({}).settleUp).toBe(true)
    expect(loadConfig({ QED_SETTLE_UP: 'on' }).settleUp).toBe(true)
    expect(loadConfig({ QED_SETTLE_UP: 'off' }).settleUp).toBe(false)
    expect(loadConfig({ QED_SETTLE_UP: ' OFF ' }).settleUp).toBe(false)
    expect(offered({})).toBe(true)
  })
  it('off: the view says it is not offered, without asking the vault service; the links offer nothing; every request is refused', async () => {
    const cfg = { dbPath: '/nonexistent', settleUp: false }
    expect(await clearingView(cfg, noDb, who)).toMatchObject({ offered: false, available: false, reason: NOT_OFFERED })
    expect(await clearingOffer(cfg, noDb, 'w1')).toMatchObject({ offered: false })
    expect(() => requireOffered(cfg)).toThrow(NOT_OFFERED)
    try { requireOffered(cfg) } catch (e) { expect(e).toMatchObject({ status: 404, code: 'not_offered' }) }
  })
  it('on: the links offer it, and say so after the household has left', async () => {
    expect(await clearingOffer({ settleUp: true, dbPath: '' }, noDb, 'w1')).toMatchObject({ offered: true, left: false })
    const left = { get: () => ({ 1: 1 }), run: () => undefined, all: () => [] } as never
    expect(await clearingOffer({ settleUp: true, dbPath: '' }, left, 'w1')).toMatchObject({ offered: true, left: true })
    expect(() => requireOffered({ settleUp: true })).not.toThrow()
  })
  it('the routes that make something new check the switch; paying and leaving do not (F-9: nothing already owed is stranded); there is no route that joins', () => {
    const api = readFileSync(join(import.meta.dirname, 'api.ts'), 'utf8')
    const posts = api.split('\n').filter((l) => /^route\('POST', '\/api\/clearing\//.test(l))
    expect(posts.length).toBe(5)
    for (const l of posts) expect(l.includes('requireOffered(r.cfg)')).toBe(/\/claims|\/net'/.test(l))
    const src = readFileSync(join(import.meta.dirname, 'clearing.ts'), 'utf8')
    for (const f of ['claimClearing', 'acceptClearingClaim', 'netClearing']) expect(src).toMatch(new RegExp(`function ${f}\\([^)]*\\): Promise<Json> \\{\\n  requireOffered\\(cfg\\)`))
    for (const f of ['payClearing', 'leaveClearing']) expect(src).not.toMatch(new RegExp(`function ${f}\\([^)]*\\): Promise<Json> \\{\\n  requireOffered`))
    expect(api).not.toMatch(/'\/api\/clearing\/join'/)
  })
})
