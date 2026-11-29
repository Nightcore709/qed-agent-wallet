/**
 * The ports the blockchain wallet's service may give its local chain are refused by the browsers themselves, checked by trying.
 *
 *   node scripts/blocked-ports-check.ts [--json <file>] [--engines chrome,firefox,webkit]
 *
 * Why: the chain's listener (Anvil) asks for no credential, so what keeps a web page away from it is the browser's own refusal
 * to connect to certain ports (chain/rail/chain-socket.ts BROWSER_BLOCKED_PORTS). On 28 Nov 2026 two ports in that list, 4190
 * and 6679, turned out to be on the Fetch standard's list of bad ports (Node's fetch refuses them, which was the only check)
 * yet open to Chrome's WebSocket: a page moved a test chain's clock by two years (FIN-B F-7). This check asks the browsers.
 *
 * How: on every listed port that this user can bind on the loopback address, a listener counts the connections that arrive
 * and answers a WebSocket handshake. Then each browser engine (the system Chrome; Playwright's Firefox and WebKit) opens a page
 * and tries, for every port, a WebSocket and a fetch to 127.0.0.1 and to localhost. A port passes for an engine only if
 * nothing arrived at its listener and no WebSocket opened. A port already held by another process cannot be counted: an
 * open WebSocket there proves it was reached, anything else proves nothing, and the report says the port was not judged. A port this user cannot bind is reported as not
 * checked here: it is not a pass. The two ports known to be open (NOT_BLOCKED_BY_BROWSERS) are probed as a control: the check
 * itself is broken if a listener on one of them sees nothing from Chrome.
 *
 * Two more controls, for every engine. An ordinary port the system hands out, on neither list, is probed before the first
 * listed port and again after the last: an engine that cannot reach it at either end proves nothing about the others (Chrome
 * delays new WebSocket connections to an address after repeated failures, so a run of refused ports could otherwise look the
 * same as a run of ports never tried). And what arrived is counted once more a few seconds after the last probe: a connection
 * that was only delayed past its probe's wait still counts as reached.
 *
 * Exit status: 0 when every listed port this user can bind was judged and refused in every engine and the control was seen;
 * 1 when a listed port was reached or the control was not; 2 when nothing was reached but some ports were held by another
 * process and so could not be judged (not a pass). Loopback only; it
 * sends nothing beyond the handshake and stops its listeners when it ends. It never touches a running QED service: a port
 * that is in use is only connected to, with no request sent.
 */
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { type AddressInfo, createServer, type Server } from 'node:net'
import { parseArgs } from 'node:util'
import { type Browser, chromium, firefox, webkit } from 'playwright'
import { BROWSER_BLOCKED_PORTS, NOT_BLOCKED_BY_BROWSERS } from '../chain/rail/chain-socket.ts'

const { values } = parseArgs({ options: { json: { type: 'string' }, engines: { type: 'string' } } })
const ENGINES = (values.engines ?? 'chrome,firefox,webkit').split(',').map((s) => s.trim()).filter(Boolean)

type Bound = 'listening' | 'in-use' | 'cannot-bind'
const seen = new Map<number, number>()
const servers: Server[] = []
const state = new Map<number, Bound>()

async function listen(port: number): Promise<Bound> {
  return new Promise((resolve) => {
    const s = createServer((sock) => {
      seen.set(port, (seen.get(port) ?? 0) + 1)
      sock.once('data', (d) => {
        const m = /sec-websocket-key:\s*(\S+)/i.exec(String(d))
        if (m) sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(`${m[1]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`)
        else sock.write('HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\n\r\n')
        setTimeout(() => sock.destroy(), 300)
      })
      sock.on('error', () => undefined)
    })
    s.once('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'EADDRINUSE' ? 'in-use' : 'cannot-bind'))
    s.listen(port, '127.0.0.1', () => { servers.push(s); resolve('listening') })
  })
}

const ports = [...BROWSER_BLOCKED_PORTS, ...NOT_BLOCKED_BY_BROWSERS]
/** A port the system hands out that is on neither list: the control every engine must reach, before and after the rest. */
async function ordinaryPort(): Promise<number> {
  for (let i = 0; i < 20; i++) {
    const probeServer = createServer()
    const p = await new Promise<number>((res) => probeServer.listen(0, '127.0.0.1', () => res((probeServer.address() as AddressInfo).port)))
    await new Promise<void>((res) => probeServer.close(() => res()))
    if (!ports.includes(p) && (await listen(p)) === 'listening') return p
  }
  throw new Error('no ordinary port could be opened for the control')
}
const web = createHttpServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<!doctype html><title>port check</title>') })
await new Promise<void>((res) => web.listen(0, '127.0.0.1', res))
const origin = `http://127.0.0.1:${(web.address() as AddressInfo).port}/`
for (const p of ports) state.set(p, await listen(p))
const ORDINARY = await ordinaryPort()
/** How long after an engine's last probe the arrivals are counted again: longer than a browser's delay before a retried connection. */
const LATE_MS = 6000

/** In the page: one WebSocket and one fetch per host; resolves to whether a WebSocket opened. */
const probe = async (port: number): Promise<{ opened: boolean }> => {
  const ws = (host: string) => new Promise<boolean>((resolve) => {
    let done = false
    const fin = (v: boolean) => { if (!done) { done = true; resolve(v) } }
    try {
      const w = new WebSocket(`ws://${host}:${port}`)
      w.onopen = () => { w.close(); fin(true) }
      w.onerror = () => fin(false)
      w.onclose = () => fin(false)
    } catch { fin(false) }
    setTimeout(() => fin(false), 2500)
  })
  let opened = false
  for (const host of ['127.0.0.1', 'localhost']) {
    opened = (await ws(host)) || opened
    await fetch(`http://${host}:${port}/`, { method: 'POST', mode: 'no-cors', body: 'x' }).catch(() => undefined)
  }
  return { opened }
}

interface Row { port: number; listener: Bound; arrived: number | null; websocketOpened: boolean; verdict: 'refused' | 'REACHED' | 'not checked here' | 'held by another process: not judged' }
const report: Record<string, { version: string; rows: Row[]; controlSeen: boolean | null; ordinary: { port: number; reachedBefore: boolean; reachedAfter: boolean }; arrivedLate: number[] }> = {}
let failed = false
let incomplete = false

for (const name of ENGINES) {
  let browser: Browser
  try {
    browser = name === 'chrome' ? await chromium.launch({ channel: 'chrome', headless: true }) : name === 'firefox' ? await firefox.launch({ headless: true }) : await webkit.launch({ headless: true })
  } catch (e) {
    console.log(`${name}: could not be started (${String(e).split('\n')[0]}): NOT CHECKED`)
    failed = true
    continue
  }
  const page = await (await browser.newContext()).newPage()
  // a page on an ordinary http origin, as a web page a person visits would be (a data: page has no origin, and Chrome was
  // seen to connect from one without ever reporting the WebSocket open)
  await page.goto(origin)
  const rows: Row[] = []
  const reachedOrdinary = async (): Promise<boolean> => {
    const before = seen.get(ORDINARY) ?? 0
    const r = await page.evaluate(probe, ORDINARY)
    return r.opened || (seen.get(ORDINARY) ?? 0) > before
  }
  const reachedBefore = await reachedOrdinary()
  const startCount = new Map(ports.map((p) => [p, seen.get(p) ?? 0]))
  for (const p of ports) {
    const before = seen.get(p) ?? 0
    const listener = state.get(p)!
    if (listener === 'cannot-bind') { rows.push({ port: p, listener, arrived: null, websocketOpened: false, verdict: 'not checked here' }); continue }
    const r = await page.evaluate(probe, p)
    const arrived = listener === 'listening' ? (seen.get(p) ?? 0) - before : null
    // only a listener of our own can count what arrived: for a port another process holds, an open WebSocket proves it was
    // reached, but a WebSocket that did not open proves nothing (the other process may simply not speak WebSocket)
    rows.push({ port: p, listener, arrived, websocketOpened: r.opened, verdict: r.opened || (arrived ?? 0) > 0 ? 'REACHED' : listener === 'in-use' ? 'held by another process: not judged' : 'refused' })
  }
  const reachedAfter = await reachedOrdinary()
  // a connection the browser only delayed arrives after its own probe gave up: count once more, after the longest such delay
  await new Promise((res) => setTimeout(res, LATE_MS))
  const arrivedLate: number[] = []
  for (const row of rows) {
    if (row.listener !== 'listening') continue
    const total = (seen.get(row.port) ?? 0) - startCount.get(row.port)!
    if (total > (row.arrived ?? 0)) { arrivedLate.push(row.port); row.arrived = total; row.verdict = 'REACHED' }
  }
  const control = rows.filter((r) => NOT_BLOCKED_BY_BROWSERS.includes(r.port) && r.listener !== 'cannot-bind')
  // the control proves the probe can see an open port; only Chrome is known to leave these two open
  const controlSeen = name === 'chrome' ? (control.length ? control.some((r) => r.verdict === 'REACHED') : null) : null
  const listed = rows.filter((r) => BROWSER_BLOCKED_PORTS.includes(r.port))
  const reached = listed.filter((r) => r.verdict === 'REACHED')
  report[name] = { version: browser.version(), rows, controlSeen, ordinary: { port: ORDINARY, reachedBefore, reachedAfter }, arrivedLate }
  await browser.close()
  const judged = listed.filter((r) => r.verdict === 'refused' || r.verdict === 'REACHED')
  const held = listed.filter((r) => r.verdict === 'held by another process: not judged')
  const unbindable = listed.filter((r) => r.verdict === 'not checked here')
  console.log(`${name} ${report[name]!.version}: ${judged.length - reached.length} of ${judged.length} judged ports refused; ${held.length} held by another process and not judged${held.length ? ` (${held.map((r) => r.port).join(', ')})` : ''}; ${unbindable.length} not checked here (this user cannot bind them)${reached.length ? `; REACHED: ${reached.map((r) => r.port).join(', ')}` : ''}`)
  if (held.length) incomplete = true
  console.log(`  control (${NOT_BLOCKED_BY_BROWSERS.join(', ')}): ${control.map((r) => `${r.port} ${r.verdict}`).join(', ') || 'not bindable here'}`)
  if (reached.length) failed = true
  if (controlSeen === false) { console.log('  the control port was not reached by Chrome: the probe proves nothing, so this run fails'); failed = true }
  console.log(`  an ordinary port (${ORDINARY}): ${reachedBefore ? 'reached' : 'NOT reached'} before the first listed port, ${reachedAfter ? 'reached' : 'NOT reached'} after the last${arrivedLate.length ? `; arrived late and counted as reached: ${arrivedLate.join(', ')}` : ''}`)
  if (!reachedBefore || !reachedAfter) { console.log(`  ${name} could not reach an ordinary port ${!reachedBefore ? 'at the start' : 'at the end'}: its refusals prove nothing, so this run fails`); failed = true }
}

for (const s of servers) s.close()
web.close()
if (values.json) writeFileSync(values.json, JSON.stringify({ at: new Date().toISOString(), listed: BROWSER_BLOCKED_PORTS, control: NOT_BLOCKED_BY_BROWSERS, ordinaryControl: ORDINARY, lateCountAfterMs: LATE_MS, engines: report }, null, 1))
console.log(failed ? 'FAILED' : incomplete ? 'INCOMPLETE: some listed ports were held by another process, so they were not judged; stop the other stacks and run again' : 'passed')
process.exit(failed ? 1 : incomplete ? 2 : 0)
