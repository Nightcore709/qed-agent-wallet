/**
 * R17 hygiene, part 5: QED_REDIRECT_HOSTS, for moving the public site to a new domain without changing what the old address
 * does to an existing link. A request whose Host is listed is answered 308 to the same path and query on the public origin,
 * before anything else is considered (before the host check that would answer 421), and only when a public origin is set.
 *
 * The order, decided and tested here: (1) a listed host that is NOT also a probe host (QED_EXTRA_HOSTS) is redirected for every
 * path, the probes included; (2) a listed host that IS also a probe host keeps answering the three probes (/api/live, /api/ready,
 * /api/health) for the platform's health check, and redirects everything else, where it used to answer 421. A listed host may not be
 * the public origin's own host, nor be given without a public origin: the start refuses, with the reason. Ports are the ones the system gives, so another lane's stack never collides.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Api, startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { Engine } from './engine.ts'
import { freePort } from './r15-review-ports.ts'

const ORIGIN = 'https://qed.example.tech'
const OLD = 'qed-old.up.railway.app'
const base = { QED_AI_PROVIDER: 'none', QED_DELIVERY: 'none' }
const refused = (env: Record<string, string>): string => { try { loadConfig({ ...base, ...env }); return 'accepted' } catch (e) { return (e as Error).message } }

describe('QED_REDIRECT_HOSTS: the start checks it', () => {
  it('lists host names, lower-cased, with a public origin; unset means none', () => {
    expect(loadConfig({ ...base }).redirectHosts).toEqual([])
    expect(loadConfig({ ...base, QED_PUBLIC_ORIGIN: ORIGIN }).redirectHosts).toEqual([])
    expect(loadConfig({ ...base, QED_PUBLIC_ORIGIN: ORIGIN, QED_REDIRECT_HOSTS: ` ${OLD.toUpperCase()} , old.example.in,${OLD}` }).redirectHosts).toEqual([OLD, 'old.example.in'])
  })
  it('refuses, with the reason: no public origin; the public origin\'s own host; something that is not a host name', () => {
    expect(refused({ QED_REDIRECT_HOSTS: OLD })).toMatch(/QED_REDIRECT_HOSTS needs QED_PUBLIC_ORIGIN/)
    expect(refused({ QED_PUBLIC_ORIGIN: ORIGIN, QED_REDIRECT_HOSTS: 'qed.example.tech' })).toMatch(/QED_REDIRECT_HOSTS lists qed\.example\.tech, which is the public origin's own host/)
    expect(refused({ QED_PUBLIC_ORIGIN: ORIGIN, QED_REDIRECT_HOSTS: `${OLD},QED.example.TECH` })).toMatch(/public origin's own host/)
    for (const bad of ['https://old.example.in', 'old.example.in/path', 'old example.in', '127.0.0.1', '[::1]', 'a..b']) expect(refused({ QED_PUBLIC_ORIGIN: ORIGIN, QED_REDIRECT_HOSTS: bad }), bad).toMatch(/QED_REDIRECT_HOSTS must list host names/)
  })
  it('a host that is also in QED_EXTRA_HOSTS is accepted: the probes still answer there (the order is tested below)', () => {
    expect(loadConfig({ ...base, QED_PUBLIC_ORIGIN: ORIGIN, QED_EXTRA_HOSTS: `${OLD},healthcheck.railway.app`, QED_REDIRECT_HOSTS: OLD })).toMatchObject({ redirectHosts: [OLD], probeHosts: [OLD, 'healthcheck.railway.app'] })
  })
})

interface Answer { status: number; location: string | null; json: Record<string, any>; hsts: string | null }
function ask(port: number, host: string, path: string, method = 'GET'): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, method, path, headers: { host } }, (res) => {
      let t = ''
      res.on('data', (c: Buffer) => { t += c })
      res.on('end', () => { let json: Record<string, any> = {}; try { json = JSON.parse(t) } catch { /* no body */ } resolve({ status: res.statusCode ?? 0, location: (res.headers.location as string) ?? null, json, hsts: (res.headers['strict-transport-security'] as string) ?? null }) })
    })
    r.on('error', reject); r.end(method === 'POST' ? '{}' : undefined)
  })
}

describe('QED_REDIRECT_HOSTS: what the API answers', () => {
  const dirs: string[] = []
  const apis: Api[] = []
  const engines: Engine[] = []
  afterAll(async () => { for (const a of apis) a.close(); for (const e of engines) await e.stopGracefully(2_000); for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
  function up(port: number, env: Record<string, string>): void {
    const dir = mkdtempSync(join(tmpdir(), 'qed-redirect-')); dirs.push(dir)
    const cfg = loadConfig({ ...base, QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(port), QED_WEB_DIST: dir, QED_PUBLIC_ORIGIN: ORIGIN, ...env })
    apis.push(startApi(cfg))
    const e = new Engine(cfg, { live: false }); e.start(); engines.push(e)
  }

  const P = { a: 0, b: 0, c: 0 }
  beforeAll(async () => {
    // the old host is a probe host as well: the platform's health check may still use it
    P.a = await freePort(); up(P.a, { QED_EXTRA_HOSTS: `${OLD},healthcheck.railway.app`, QED_REDIRECT_HOSTS: OLD })
    // the old host is only redirected
    P.b = await freePort(); up(P.b, { QED_REDIRECT_HOSTS: `${OLD},other-old.example.in`, QED_EXTRA_HOSTS: 'healthcheck.railway.app' })
    // nothing is redirected
    P.c = await freePort(); up(P.c, {})
  })

  it('answers 308 to the same path and query on the public origin, for any method, before the host check', async () => {
    for (const port of [P.a, P.b]) {
      const a = await ask(port, OLD, '/people/7?tab=cash&x=%20y')
      expect([a.status, a.location]).toEqual([308, `${ORIGIN}/people/7?tab=cash&x=%20y`])
      expect(a.hsts).toMatch(/max-age=31536000/) // the headers every response carries are still there
      expect((await ask(port, OLD, '/api/session', 'POST')).status).toBe(308)
      expect((await ask(port, OLD, '/')).location).toBe(`${ORIGIN}/`)
      expect((await ask(port, OLD.toUpperCase(), '/a')).location).toBe(`${ORIGIN}/a`) // a Host name has no case
    }
    expect((await ask(P.b, 'other-old.example.in', '/x')).location).toBe(`${ORIGIN}/x`)
  })
  it('never sends the visitor anywhere but the public origin, whatever the path looks like', async () => {
    for (const path of ['//evil.example/x', '/\\evil.example', '/..//evil.example', '/%2f%2fevil.example']) {
      const a = await ask(P.b, OLD, path)
      expect(a.status).toBe(308)
      expect(a.location!.startsWith(`${ORIGIN}/`), path).toBe(true)
      expect(new URL(a.location!).origin).toBe(ORIGIN)
    }
  })
  it('a listed host that is not a probe host is redirected on the probes too', async () => {
    for (const p of ['/api/live', '/api/ready', '/api/health']) expect((await ask(P.b, OLD, p)).status, p).toBe(308)
  })
  it('a listed host that is also a probe host still answers the three probes, and redirects everything else', async () => {
    expect(await ask(P.a, OLD, '/api/live')).toMatchObject({ status: 200, json: { live: true }, location: null })
    const ready = await ask(P.a, OLD, '/api/ready')
    expect([200, 503]).toContain(ready.status); expect(ready.location).toBeNull(); expect(ready.json).toHaveProperty('ready')
    expect(await ask(P.a, OLD, '/api/health')).toMatchObject({ location: null, json: { engine: { running: expect.any(Boolean) } } })
    for (const p of ['/', '/api/session', '/api/home', '/api/live/extra']) expect(await ask(P.a, OLD, p), p).toMatchObject({ status: 308, location: `${ORIGIN}${p}` })
  })
  it('the platform\'s own health-check host and the public host are not touched', async () => {
    expect((await ask(P.a, 'healthcheck.railway.app', '/api/live')).status).toBe(200)
    expect((await ask(P.a, 'healthcheck.railway.app', '/')).status).toBe(421) // as before: the probes only
    expect((await ask(P.a, 'qed.example.tech', '/api/live')).status).toBe(200)
    expect((await ask(P.a, 'qed.example.tech', '/api/live')).location).toBeNull()
  })
  it('a host that is not listed and not allowed is refused as before (421), never redirected', async () => {
    const a = await ask(P.b, 'stranger.example.org', '/anything?x=1')
    expect([a.status, a.location, a.json.error?.code]).toEqual([421, null, 'wrong_host'])
  })
  it('with nothing listed, the old host is refused as before', async () => {
    expect((await ask(P.c, OLD, '/')).status).toBe(421)
  })
})
