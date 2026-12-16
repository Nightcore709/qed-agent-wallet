/**
 * R17 G-DEPLOY (the lead, 14:30 IST): a request that reaches the owner's own local review through a proxy or a tunnel is refused
 * (R15 PR7, `proxied_local`). The person who sent it reads plain words: what happened, that nothing was saved or changed, and what
 * they can do; never a setting's name, a file or a command. The operator's detail, with its fix, goes to the log instead (the pattern
 * of G-START's OPERATOR_FAULT_WORDS). Ports are the ones the system gives.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { type Api, PROXIED_LOCAL_WORDS, startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { Engine } from './engine.ts'
import { freePort } from './r15-review-ports.ts'

const NAMES = /QED_[A-Z_]+|docs\/|\.md\b|https?:\/\/|\b[a-z-]+\.(ts|sh|json)\b|npm |node /

function ask(port: number, path: string, headers: Record<string, string>): Promise<{ status: number; json: Record<string, any> }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, method: 'GET', path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let t = ''
      res.on('data', (c: Buffer) => { t += c })
      res.on('end', () => { let json: Record<string, any> = {}; try { json = JSON.parse(t) } catch { /* no body */ } resolve({ status: res.statusCode ?? 0, json }) })
    })
    r.on('error', reject); r.end()
  })
}

describe('a request through a proxy or a tunnel to the owner\'s own local review', () => {
  let port = 0, dir = '', api: Api | null = null, engine: Engine | null = null
  beforeAll(async () => {
    port = await freePort()
    dir = mkdtempSync(join(tmpdir(), 'qed-proxied-'))
    const cfg = loadConfig({ QED_AI_PROVIDER: 'none', QED_DELIVERY: 'none', QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(port), QED_WEB_DIST: dir })
    api = startApi(cfg)
    engine = new Engine(cfg, { live: false }); engine.start()
  })
  afterAll(async () => { api?.close(); await engine?.stopGracefully(2_000); rmSync(dir, { recursive: true, force: true }) })

  it('is refused as before (421, proxied_local), in words a person can act on, naming no setting, file or command', async () => {
    const a = await ask(port, '/api/session', { 'x-forwarded-for': '203.0.113.9' })
    expect([a.status, a.json.error?.code]).toEqual([421, 'proxied_local'])
    expect(a.json.error.message).toBe(PROXIED_LOCAL_WORDS)
    expect(a.json.error.message).not.toMatch(NAMES)
    expect(a.json.error.message).toMatch(/Nothing was saved or changed\./)
    expect(a.json.error.message).toMatch(/Ask whoever runs it/)
  })
  it('the operator reads what happened and the fix in the log', async () => {
    const lines: string[] = []
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(((s: string | Uint8Array) => { lines.push(String(s)); return true }) as typeof process.stderr.write)
    try { await ask(port, '/', { forwarded: 'for=203.0.113.9' }) } finally { spy.mockRestore() }
    const said = lines.join('')
    expect(said).toMatch(/proxy or a tunnel/)
    expect(said).toMatch(/QED_PUBLIC_ORIGIN/)
    expect(said).toMatch(/forwarded/)
  })
})
