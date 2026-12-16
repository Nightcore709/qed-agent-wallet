/**
 * The service worker (public/sw.js): it NEVER keeps an /api/ answer or anything showing money; it keeps only its allow-list; a
 * page is always the network's; the offline page shows when the network is down; an update waits for a person.
 * The worker's own source is run in a sandbox with a fake cache and a fake network. The last test runs the SAME checks on a
 * worker whose allow-list was loosened to everything, and requires them to fail: the suite can fail. QED_SEED_FAIL=1 fails one on purpose.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { stampServiceWorker } from '../scripts/lib/stamp-sw.ts'

const RAW = readFileSync(join(import.meta.dirname, '..', 'public', 'sw.js'), 'utf8')
const SOURCE = RAW.replaceAll('__QED_BUILD__', 'test1') // what stampServiceWorker does at build time
const ORIGIN = 'https://qed.test'

type Handler = (e: Record<string, unknown>) => void
function makeWorker(src: string, network: (url: string, init: { method: string }) => Response | Promise<Response>) {
  const handlers = new Map<string, Handler>()
  const stores = new Map<string, Map<string, Response>>()
  const key = (r: Request | string): string => (typeof r === 'string' ? new URL(r, ORIGIN).href : r.url)
  const open = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map())
    const m = stores.get(name)!
    return Promise.resolve({
      addAll: async (urls: string[]) => { for (const u of urls) m.set(key(u), (await network(new URL(u, ORIGIN).href, { method: 'GET' })).clone()) },
      put: async (r: Request, res: Response) => { m.set(key(r), res) },
      match: async (r: Request | string) => m.get(key(r))?.clone(),
    })
  }
  const caches = {
    open,
    keys: async () => [...stores.keys()],
    delete: async (n: string) => stores.delete(n),
    match: async (r: Request | string) => { for (const m of stores.values()) { const h = m.get(key(r)); if (h) return h.clone() } return undefined },
  }
  const calls = { skipWaiting: 0, unregistered: 0, navigated: 0 }
  const self = { location: new URL(ORIGIN), addEventListener: (t: string, h: Handler) => handlers.set(t, h), skipWaiting: () => { calls.skipWaiting++ }, registration: { unregister: async () => { calls.unregistered++ } }, clients: { matchAll: async () => [{ url: ORIGIN + '/home', navigate: async () => { calls.navigated++ } }] } }
  const fetched: string[] = []
  const sandbox = { self, caches, URL, Response, Request, Promise, fetch: async (r: Request) => { fetched.push(`${r.method} ${r.url}`); return network(r.url, { method: r.method }) } }
  vm.runInNewContext(src, sandbox)
  const lifecycle = async (type: string): Promise<void> => { let p: Promise<unknown> = Promise.resolve(); handlers.get(type)!({ waitUntil: (x: Promise<unknown>) => { p = x } }); await p }
  const fetchEvent = async (url: string, o: { method?: string; mode?: string; origin?: string } = {}): Promise<Response | 'untouched'> => {
    const request = Object.assign(new Request(new URL(url, o.origin ?? ORIGIN).href, { method: o.method ?? 'GET' }), {})
    Object.defineProperty(request, 'mode', { value: o.mode ?? 'no-cors' })
    let answered: Promise<Response> | null = null
    handlers.get('fetch')!({ request, respondWith: (p: Promise<Response>) => { answered = p } })
    return answered ? await answered : 'untouched'
  }
  const cachedUrls = (): string[] => [...stores.values()].flatMap((m) => [...m.keys()].map((k) => new URL(k).pathname))
  return { handlers, stores, lifecycle, fetchEvent, cachedUrls, calls, fetched, message: (data: unknown) => handlers.get('message')!({ data }) }
}

const net = (down = false) => (url: string): Response => {
  if (down) throw new TypeError('network down')
  const p = new URL(url).pathname
  if (p.startsWith('/api/')) return new Response('{"balance":"12,345.00 INR"}', { status: 200, headers: { 'cache-control': 'max-age=3600' } }) // even if the server says cacheable
  if (p === '/assets/private.js') return new Response('x', { status: 200, headers: { 'cache-control': 'no-store' } })
  if (p === '/assets/missing.js') return new Response('nope', { status: 404 })
  return new Response(`body of ${p}`, { status: 200, headers: { 'cache-control': 'public, max-age=31536000, immutable' } })
}
// the fetch the page makes is a Request whose response type the browser sets; the fake network returns 'default', so mark it basic
function basic(res: Response): Response { Object.defineProperty(res, 'type', { value: 'basic' }); return res }
const netBasic = (down = false) => (url: string, init: { method: string }): Response => (down ? net(true)(url) : basic(net()(url)))

/** The checks, run against any worker source: returns each one's outcome, so the last test can run them on a bad worker too. */
async function neverKeepsMoney(src: string): Promise<{ api: boolean; page: boolean; post: boolean; cross: boolean; noStore: boolean }> {
  const w = makeWorker(src, netBasic())
  await w.lifecycle('install')
  const api = (await w.fetchEvent('/api/accounts')) === 'untouched' && (await w.fetchEvent('/api/events')) === 'untouched' && (await w.fetchEvent('/assets/../api/accounts')) === 'untouched' && (await w.fetchEvent('/api/home?x=/assets/a.js')) === 'untouched'
  await w.fetchEvent('/home', { mode: 'navigate' }); await w.fetchEvent('/', { mode: 'navigate' })
  const post = (await w.fetchEvent('/assets/a.js', { method: 'POST' })) === 'untouched'
  const cross = (await w.fetchEvent('/assets/a.js', { origin: 'https://evil.test' })) === 'untouched'
  await w.fetchEvent('/assets/private.js')
  const kept = w.cachedUrls()
  return { api: api && !kept.some((p) => p.startsWith('/api/')), page: !kept.includes('/home') && !kept.includes('/'), post, cross, noStore: !kept.includes('/assets/private.js') }
}

describe('the service worker never keeps money or an API answer', () => {
  it('leaves every /api/ request alone (no answer, no cache), by every spelling of the path', async () => {
    const w = makeWorker(SOURCE, netBasic())
    await w.lifecycle('install')
    for (const p of ['/api/accounts', '/api/events', '/api/home?a=1', '/api/ledger', '/assets/../api/accounts', '/hooks/p']) expect(await w.fetchEvent(p), p).toBe('untouched')
    expect(w.cachedUrls().filter((u) => u.startsWith('/api/'))).toEqual([])
    expect(w.fetched).toEqual([])
  })

  it('keeps only its allow-list: after a session of requests the cache holds nothing else', async () => {
    const w = makeWorker(SOURCE, netBasic())
    await w.lifecycle('install')
    for (const p of ['/assets/index-abc123.js', '/assets/app-9.css', '/fonts/serif.woff2', '/icons/icon-512.png', '/api/accounts', '/api/passbook', '/export.csv', '/statements/2026.pdf', '/robots.txt', '/assets/', '/assets/a/b.js']) await w.fetchEvent(p)
    await w.fetchEvent('/home', { mode: 'navigate' }); await w.fetchEvent('/wallet/accounts', { mode: 'navigate' })
    const allowed = /^\/(assets\/[\w.-]+|fonts\/[\w.-]+|icons\/[\w.-]+|favicon\.svg|offline\.html|offline\.css)$/
    expect(w.cachedUrls().filter((u) => !allowed.test(u))).toEqual([])
    expect(w.cachedUrls()).toContain('/assets/index-abc123.js')
  })

  it('never keeps a response that says no-store, an error, or a post', async () => {
    const w = makeWorker(SOURCE, netBasic())
    await w.lifecycle('install')
    await w.fetchEvent('/assets/private.js'); await w.fetchEvent('/assets/missing.js')
    expect(w.cachedUrls()).not.toContain('/assets/private.js')
    expect(w.cachedUrls()).not.toContain('/assets/missing.js')
    expect(await w.fetchEvent('/assets/a.js', { method: 'POST' })).toBe('untouched')
  })

  it('a page is always the network\'s and is never kept; with the network down, the offline page', async () => {
    const online = makeWorker(SOURCE, netBasic())
    await online.lifecycle('install')
    const r = await online.fetchEvent('/home', { mode: 'navigate' })
    expect(r === 'untouched' ? '' : await r.text()).toBe('body of /home')
    expect(online.cachedUrls()).not.toContain('/home')
    const down = makeWorker(SOURCE, (u, i) => (new URL(u).pathname === '/offline.html' || new URL(u).pathname.startsWith('/icons') || ['/offline.css', '/favicon.svg'].includes(new URL(u).pathname) ? netBasic()(u, i) : net(true)(u)))
    await down.lifecycle('install')
    const off = await down.fetchEvent('/wallet/balances', { mode: 'navigate' })
    expect(off === 'untouched' ? '' : await off.text()).toBe('body of /offline.html')
    expect(down.cachedUrls().sort()).toEqual(['/favicon.svg', '/icons/icon-192.png', '/icons/mark.svg', '/offline.css', '/offline.html'])
  })

  it('serves a kept asset when the network is gone, and an API call still fails rather than answer from memory', async () => {
    let up = true
    const w = makeWorker(SOURCE, (u, i) => (up ? netBasic()(u, i) : net(true)(u)))
    await w.lifecycle('install')
    await w.fetchEvent('/assets/index-abc123.js')
    up = false
    const hit = await w.fetchEvent('/assets/index-abc123.js')
    expect(hit === 'untouched' ? '' : await hit.text()).toBe('body of /assets/index-abc123.js')
    expect(await w.fetchEvent('/api/accounts')).toBe('untouched')
  })
})

describe('the update flow', () => {
  it('installs and WAITS: it does not take over by itself; it does when the page asks', async () => {
    const w = makeWorker(SOURCE, netBasic())
    await w.lifecycle('install')
    expect(w.calls.skipWaiting).toBe(0)
    w.message('something else'); expect(w.calls.skipWaiting).toBe(0)
    w.message('skip-waiting'); expect(w.calls.skipWaiting).toBe(1)
  })

  it('on activation deletes every cache but its own', async () => {
    const w = makeWorker(SOURCE, netBasic())
    await w.lifecycle('install')
    w.stores.set('qed-shell-v0', new Map([['https://qed.test/assets/old.js', new Response('old')]]))
    await w.lifecycle('activate')
    expect([...w.stores.keys()]).toEqual(['qed-shell-test1'])
  })
})

describe('m1 to m3: the service\'s own addresses, one cache per release, a kill switch', () => {
  it('m1: a page load of /api/ or /hooks/ is never answered, online or off', async () => {
    for (const down of [false, true]) {
      const w = makeWorker(SOURCE, netBasic(down))
      await w.lifecycle('install').catch(() => undefined)
      for (const p of ['/api/accounts', '/api/export.csv', '/hooks/provider', '/api/']) expect(await w.fetchEvent(p, { mode: 'navigate' }), `${p} down=${down}`).toBe('untouched')
    }
  })

  it('m2: the build stamps a cache name from the built files; a different build gives a different name; the placeholder is gone', () => {
    const dist = mkdtempSync(join(tmpdir(), 'qed-sw-stamp-'))
    try {
      mkdirSync(join(dist, 'assets')); writeFileSync(join(dist, 'assets', 'a-1.js'), 'one'); writeFileSync(join(dist, 'sw.js'), RAW)
      const h1 = stampServiceWorker(dist)!
      expect(h1).toMatch(/^[0-9a-f]{12}$/)
      expect(readFileSync(join(dist, 'sw.js'), 'utf8')).toContain(`qed-shell-${h1}`)
      expect(readFileSync(join(dist, 'sw.js'), 'utf8')).not.toContain('__QED_BUILD__')
      writeFileSync(join(dist, 'sw.js'), RAW); writeFileSync(join(dist, 'assets', 'a-1.js'), 'two')
      expect(stampServiceWorker(dist)).not.toBe(h1)
    } finally { rmSync(dist, { recursive: true, force: true }) }
  })

  it('m2: icons, the favicon and the offline page follow the server (network first): a changed icon is served new; kept only for when the network is gone', async () => {
    let body = 'icon v1', up = true
    const w = makeWorker(SOURCE, (u, i) => (up ? (new URL(u).pathname === '/icons/icon-512.png' ? basic(new Response(body, { status: 200 })) : netBasic()(u, i)) : net(true)(u)))
    await w.lifecycle('install')
    const a = await w.fetchEvent('/icons/icon-512.png'); expect(a === 'untouched' ? '' : await a.text()).toBe('icon v1')
    body = 'icon v2'
    const b = await w.fetchEvent('/icons/icon-512.png'); expect(b === 'untouched' ? '' : await b.text()).toBe('icon v2')
    up = false
    const c = await w.fetchEvent('/icons/icon-512.png'); expect(c === 'untouched' ? '' : await c.text()).toBe('icon v2')
  })

  it('m2: the kill switch: a worker shipped with KILL = true clears every cache, unregisters, reloads the pages, and answers nothing', async () => {
    const live = makeWorker(SOURCE, netBasic())
    await live.lifecycle('install')
    await live.fetchEvent('/assets/index-abc123.js')
    const killSrc = SOURCE.replace('const KILL = false', 'const KILL = true')
    expect(killSrc).not.toBe(SOURCE)
    const k = makeWorker(killSrc, netBasic())
    k.stores.set('qed-shell-old', new Map([['https://qed.test/assets/x.js', new Response('x')]]))
    await k.lifecycle('install')
    expect(k.calls.skipWaiting).toBe(1) // at once, not waiting for a person
    await k.lifecycle('activate')
    expect([...k.stores.keys()]).toEqual([])
    expect(k.calls.unregistered).toBe(1)
    expect(k.calls.navigated).toBe(1)
    expect(await k.fetchEvent('/assets/index-abc123.js')).toBe('untouched')
    expect(await k.fetchEvent('/home', { mode: 'navigate' })).toBe('untouched')
  })

  it('m3: the offline page says QED cannot be reached and that an action in flight may or may not have arrived', () => {
    const html = readFileSync(join(import.meta.dirname, '..', 'public', 'offline.html'), 'utf8')
    expect(html).toMatch(/QED cannot be reached/)
    expect(html).toMatch(/may or may not have reached QED/)
    expect(html).not.toMatch(/Nothing was lost|You are offline/)
  })
})

describe('the suite can fail', () => {
  it('a worker whose allow-list was loosened to everything FAILS the same checks', async () => {
    const good = await neverKeepsMoney(SOURCE)
    expect(good).toEqual({ api: true, page: true, post: true, cross: true, noStore: true })
    const bad = SOURCE.replace(/const KEEP = .*\n/, 'const KEEP = /.*/\n').replace("if (req.method !== 'GET') return", '').replace("if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/hooks/')) return", '')
    expect(bad).not.toBe(SOURCE)
    const r = await neverKeepsMoney(bad)
    expect(r.api).toBe(false)
  })

  it('SEEDED FAILURE: with QED_SEED_FAIL=1 this expectation is false', async () => {
    const r = await neverKeepsMoney(SOURCE)
    expect(r.api).toBe(process.env.QED_SEED_FAIL === '1' ? false : true)
  })
})
