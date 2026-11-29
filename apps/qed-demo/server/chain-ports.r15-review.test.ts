/**
 * R15 FIN-B review of 4d578346 (the chain-port fix for F-7), 28 Nov 2026. A same-model-family reviewer's tests, not the
 * author's; a failing test is a finding and is left failing. In the system Chrome (Playwright, channel 'chrome', headless),
 * from an ordinary page on a loopback port the system chooses:
 *
 *   P1  every port of BROWSER_BLOCKED_PORTS that a user can bind (1024 and up) is refused by Chrome's WebSocket. A free port
 *       gets a listener of this test's own that counts connections; a port held by an Anvil (another stack's chain, which
 *       accepts WebSockets on its HTTP port) is judged by the handshake alone: an Anvil would accept, so a WebSocket that does
 *       not open there means Chrome refused it. Nothing is sent to another stack's chain beyond the handshake, and the
 *       socket is closed at once. A port held by anything else is not judged (reported, not passed).
 *   P2  the scripted economy's guarded front (chain-socket.ts startChainGuard), the one chain path that listens on an
 *       ordinary port (QED_RAIL_ECONOMY_ANVIL_PORT, 8547 by default), lets nothing from a page reach the chain's socket: a
 *       JSON fetch, a simple text/plain POST, a no-cors POST, a navigation, a WebSocket, and a request under a rebound name.
 *       A local program's request does reach it (the control).
 *   P3  a fixed port outside the list (6679, 4190, or any ordinary port) is refused by the chain's constructor, so no
 *       configuration or earlier value can bring one back.
 *
 *   npx vitest run server/chain-ports.r15-review.test.ts --maxWorkers=1
 *
 * QED_R15_SEED=1 probes 6679 and 4190 as if they were listed (a seeded fault): P1 must then fail.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { freePort } from './r15-review-ports.ts'
import { type Browser, chromium, type Page } from 'playwright'
import { BROWSER_BLOCKED_PORTS, NOT_BLOCKED_BY_BROWSERS, startChainGuard } from '../chain/rail/chain-socket.ts'

const SEED = process.env.QED_R15_SEED === '1'
const require_ = createRequire(import.meta.url)
const [PAGE_PORT, GUARD_PORT, CONTROL_PORT] = [await freePort(), await freePort(), await freePort()]

let browser: Browser, page: Page, pageServer: HttpServer
beforeAll(async () => {
  pageServer = createHttpServer((_q, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>an ordinary page</title>') })
  await new Promise<void>((ok) => pageServer.listen(PAGE_PORT, '127.0.0.1', () => ok()))
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--host-resolver-rules=MAP rebind.evil.example 127.0.0.1'] })
  page = await (await browser.newContext()).newPage()
  await page.goto(`http://127.0.0.1:${PAGE_PORT}/`)
}, 60_000)
afterAll(async () => { await browser?.close(); await new Promise((ok) => pageServer.close(() => ok(null))) })

/**
 * Whether a WebSocket to host:port opened within 3 s (closed at once if it did), from a browser of its own: Chrome slows
 * new connections to an address after repeated failures, so probes made one after another in one browser stop proving
 * anything (seen in this test's first run: its own control port did not open after fifteen refusals).
 */
async function wsOpens(host: string, port: number): Promise<boolean> {
  let b: Browser | null = null
  const run = (async () => { b = await chromium.launch({ channel: 'chrome', headless: true, timeout: 15_000 }); const pg = await b.newPage(); await pg.goto(`http://127.0.0.1:${PAGE_PORT}/`, { timeout: 10_000 }); return await wsOpensIn(pg, host, port) })()
  // a probe that does not finish is not a pass: it throws, and the port is reported as not judged
  try { return await Promise.race([run, new Promise<never>((_, no) => setTimeout(() => no(new Error(`probe of ${host}:${port} timed out`)), 25_000))]) } finally { await (b as Browser | null)?.close().catch(() => null) }
}
const wsOpensIn = (pg: Page, host: string, port: number): Promise<boolean> => pg.evaluate(([h, p]) => new Promise<boolean>((resolve) => {
  let done = false
  const finish = (v: boolean) => { if (!done) { done = true; resolve(v) } }
  try {
    const w = new WebSocket(`ws://${h}:${p}`)
    w.onopen = () => { w.close(); finish(true) }
    w.onerror = () => finish(false)
    w.onclose = () => finish(false)
    setTimeout(() => { try { w.close() } catch { /* closed */ } finish(false) }, 3000)
  } catch { finish(false) }
}), [host, port] as const)

/** A listener that answers a WebSocket handshake and counts every connection that arrives. */
function wsListener(port: number): Promise<{ server: Server; arrived: () => number } | null> {
  let n = 0
  const server = createServer((sock) => {
    n++
    sock.once('data', (d) => {
      const m = /Sec-WebSocket-Key: (.+)\r\n/i.exec(d.toString())
      if (m) sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(`${m[1]!.trim()}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`)
    })
    sock.on('error', () => {})
  })
  return new Promise((ok) => { server.once('error', () => ok(null)); server.listen(port, '127.0.0.1', () => ok({ server, arrived: () => n })) })
}
const holder = (port: number): string => { try { return execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fc']).toString().split('\n').find((l) => l.startsWith('c'))?.slice(1) ?? '' } catch { return '' } }

describe('R15 review of the chain-port fix (4d578346)', () => {
  it('P1: Chrome refuses a WebSocket to every listed port a user can bind; the control port is reached', async () => {
    const probe = [...BROWSER_BLOCKED_PORTS.filter((p) => p >= 1024), ...(SEED ? NOT_BLOCKED_BY_BROWSERS : [])]
    const reached: string[] = [], judged: string[] = [], notJudged: string[] = []
    const log = (): void => { if (process.env.QED_R15_LOG) require_('node:fs').writeFileSync(process.env.QED_R15_LOG, JSON.stringify({ judged, notJudged, reached, partial: true }, null, 1)) }
    for (const port of probe) {
      log()
      try { await probeOne(port) } catch (e) { notJudged.push(`${port}: ${(e as Error).message}`) }
    }
    async function probeOne(port: number): Promise<void> {
      const own = await wsListener(port)
      if (own) {
        try {
          const opened = (await wsOpens('127.0.0.1', port)) || (await wsOpens('localhost', port))
          await new Promise((r) => setTimeout(r, 200))
          if (opened || own.arrived() > 0) reached.push(`${port} (own listener: opened ${opened}, arrived ${own.arrived()})`); else judged.push(`${port} own`)
        } finally { await new Promise((ok) => own.server.close(() => ok(null))) }
      } else if (/^anvil/.test(holder(port))) {
        if (await wsOpens('127.0.0.1', port)) reached.push(`${port} (another stack's Anvil accepted a page's WebSocket)`); else judged.push(`${port} anvil-held`)
      } else notJudged.push(`${port} held by ${holder(port) || 'an unknown process'}`)
    }
    // the control: an ordinary port with a listener of our own is reached, so a refusal above is Chrome's
    const ctl = (await wsListener(CONTROL_PORT))!
    const controlOpened = (await wsOpens('127.0.0.1', CONTROL_PORT)) && ctl.arrived() > 0
    await new Promise((ok) => ctl.server.close(() => ok(null)))
    process.env.QED_R15_LOG && (await import('node:fs')).writeFileSync(process.env.QED_R15_LOG, JSON.stringify({ judged, notJudged, reached, controlOpened }, null, 1))
    expect(controlOpened).toBe(true)
    expect(reached).toEqual([])
    // every high port must be judged one way or the other; one held by something unknown is not a pass
    expect(notJudged).toEqual([])
  }, 600_000)

  it('P2: the economy run\'s guarded front lets nothing a page sends reach the chain; a local program\'s request does', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-r15-guard-'))
    const sockPath = join(dir, 'anvil.ipc')
    let reachedChain = 0
    // a stand-in for Anvil's IPC socket: newline-delimited JSON-RPC, as ChainSocket reads it; it counts every request
    const fakeChain = createServer((s) => {
      let buf = ''
      s.on('data', (d) => { buf += d.toString(); let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue; reachedChain++; const m = JSON.parse(line) as { id: unknown }; s.write(`${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: '0x1' })}\n`) } })
      s.on('error', () => {})
    })
    await new Promise<void>((ok) => fakeChain.listen(sockPath, () => ok()))
    const guard = await startChainGuard(GUARD_PORT, sockPath)
    try {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'evm_increaseTime', params: [63_072_000] })
      const attempts = await page.evaluate(async ([port, b]) => {
        const out: Record<string, string> = {}
        const tryIt = async (k: string, f: () => Promise<Response>) => { try { const r = await Promise.race([f(), new Promise<never>((_, no) => setTimeout(() => no(new Error('timeout')), 4000))]); out[k] = `status ${r.status}` } catch (e) { out[k] = `error ${(e as Error).message}` } }
        await tryIt('json-cors', () => fetch(`http://127.0.0.1:${port}/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: b }))
        await tryIt('text-plain', () => fetch(`http://127.0.0.1:${port}/`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: b }))
        await tryIt('no-cors-json', () => fetch(`http://localhost:${port}/`, { method: 'POST', mode: 'no-cors', headers: { 'content-type': 'application/json' }, body: b }))
        await tryIt('rebound', () => fetch(`http://rebind.evil.example:${port}/`, { method: 'POST', mode: 'no-cors', body: b }))
        await tryIt('get', () => fetch(`http://127.0.0.1:${port}/`, { mode: 'no-cors' }))
        out.ws = await new Promise<string>((resolve) => { const w = new WebSocket(`ws://127.0.0.1:${port}`); w.onopen = () => { w.close(); resolve('opened') }; w.onerror = () => resolve('error'); setTimeout(() => resolve('timeout'), 3000) })
        // a form post, the oldest way a page sends to another origin
        const f = document.createElement('form'); f.method = 'POST'; f.action = `http://127.0.0.1:${port}/`; f.enctype = 'text/plain'; f.target = 'sink'
        const i = document.createElement('input'); i.name = b.slice(0, -1); i.value = '}'; f.appendChild(i)
        const fr = document.createElement('iframe'); fr.name = 'sink'; document.body.append(fr, f); f.submit()
        await new Promise((r) => setTimeout(r, 1500))
        return out
      }, [GUARD_PORT, body] as const)
      await page.goto(`http://127.0.0.1:${GUARD_PORT}/`, { timeout: 5000 }).catch(() => null) // a navigation
      await page.goto(`http://127.0.0.1:${PAGE_PORT}/`)
      const fromPage = reachedChain
      // the control: a local program (Node's fetch sends no Origin and no Sec-Fetch-Site or -Dest) reaches the chain
      const local = await fetch(`http://127.0.0.1:${GUARD_PORT}/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'eth_chainId', params: [] }) })
      if (process.env.QED_R15_LOG) (await import('node:fs')).writeFileSync(`${process.env.QED_R15_LOG}.guard.json`, JSON.stringify({ attempts, fromPage, local: local.status, reachedChain }, null, 1))
      expect([fromPage, local.status, reachedChain >= 1]).toEqual([0, 200, true])
      expect(attempts.ws).not.toBe('opened')
    } finally {
      await new Promise((ok) => guard.close(() => ok(null)))
      await new Promise((ok) => fakeChain.close(() => ok(null)))
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('P3: the chain refuses a fixed port a browser can reach, the two removed ones included', async () => {
    // loaded at run time: chain/ has its own tsconfig, and a static import would put chain/rail/anvil.ts under the app's
    const { Anvil } = (await import(['..', 'chain', 'rail', 'anvil.ts'].join('/'))) as { Anvil: new (o: { bin: string; stateFile: string; pidFile: string; port?: number }) => unknown }
    for (const port of [6679, 4190, 8546, 8547, GUARD_PORT]) {
      expect(() => new Anvil({ bin: 'anvil', stateFile: join(tmpdir(), 'x.hex'), pidFile: join(tmpdir(), 'r15-x.pid'), port })).toThrow(/can be reached by a web page/)
    }
    expect(BROWSER_BLOCKED_PORTS.some((p) => NOT_BLOCKED_BY_BROWSERS.includes(p))).toBe(false)
  })
})
