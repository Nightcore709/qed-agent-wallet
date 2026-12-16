/**
 * The simulator host (R17, ADR-3 section 1): ONE local process on ONE loopback port, a path per provider (`/<provider>/...`). Each provider's
 * simulator (`sim/<provider>/index.ts`) reproduces the documented subset its adapter uses: the same paths, payloads, status codes, signature
 * scheme and webhooks, and the provider's own documented test values. It offers exactly the abilities its adapter declares and no more (a test
 * compares the two), so a simulator cannot make an adapter look better than its provider is.
 *
 * It binds 127.0.0.1 only. It is test and demonstration support: nothing presents it as a provider, and QED reaches it only in `paper` mode
 * (and in `sandbox` where no test-environment key is set, which is then said).
 *
 * Faults are part of the host, not of each provider, so every provider gets the same ones through the same call (`host.fault`):
 *   refuse-before  the connection is closed before the request is read: the provider did NOT act and the caller saw no answer
 *   drop-after     the provider handles the request (it ACTS) and then the connection is cut with no answer: the in-doubt case
 *   delay          the answer waits this long (a caller's timeout fires while the provider goes on to act)
 *   status         the provider answers with this status and text without handling the request
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { Abilities } from '../server/ports/common.ts'

export interface SimRequest { method: string; path: string; query: URLSearchParams; headers: IncomingHttpHeaders; body: Buffer }
export interface SimResponse { status: number; headers?: Record<string, string>; body?: string | Buffer }
export interface SimProvider {
  /** The folder name, and so the path prefix: `/<id>`. */
  readonly id: string
  /** What the simulator offers. A test compares it with the adapter's flags. */
  readonly abilities: Abilities
  handle(req: SimRequest): SimResponse | Promise<SimResponse>
  /** Forget everything the simulator remembers (between tests). */
  reset?(): void
}

export type Fault =
  | { kind: 'refuse-before' }
  | { kind: 'drop-after' }
  | { kind: 'delay'; ms: number }
  | { kind: 'status'; status: number; text?: string }

export interface SimHost {
  readonly port: number
  /** `http://127.0.0.1:<port>` */
  readonly origin: string
  /** The address of one provider's simulator: the adapter's `baseUrl` for its simulator flavour. */
  urlOf(provider: string): string
  mount(p: SimProvider): void
  provider<T extends SimProvider = SimProvider>(id: string): T
  /** The next request to this provider meets this fault (queued in order, one request each). */
  fault(provider: string, f: Fault): void
  /** Requests received per provider, handled or not. */
  readonly seen: Readonly<Record<string, number>>
  reset(): void
  close(): Promise<void>
}

const readBody = (req: NodeJS.ReadableStream, max: number): Promise<Buffer | null> => new Promise((done) => {
  const chunks: Buffer[] = []; let n = 0
  req.on('data', (c: Buffer) => { n += c.length; if (n > max) { done(null); return }; chunks.push(c) })
  req.on('end', () => done(Buffer.concat(chunks)))
  req.on('error', () => done(null))
})

export async function startSimHost(o: { port?: number; providers?: readonly SimProvider[] } = {}): Promise<SimHost> {
  const providers = new Map<string, SimProvider>()
  const faults = new Map<string, Fault[]>()
  const seen: Record<string, number> = {}
  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://sim.invalid')
      const m = /^\/([a-z][a-z0-9-]*)(\/.*)?$/.exec(url.pathname)
      const p = m ? providers.get(m[1]!) : undefined
      const send = (status: number, body: string | Buffer, headers: Record<string, string> = {}): void => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers }); res.end(body) }
      if (!p) return send(404, JSON.stringify({ error: 'no simulator at this path' }))
      seen[p.id] = (seen[p.id] ?? 0) + 1
      const fault = faults.get(p.id)?.shift()
      if (fault?.kind === 'refuse-before') { req.socket.destroy(); return }
      if (fault?.kind === 'status') return send(fault.status, fault.text ?? JSON.stringify({ error: 'simulated fault' }))
      const body = await readBody(req, 5_000_000)
      if (body === null) return send(413, JSON.stringify({ error: 'too large' }))
      if (fault?.kind === 'delay') await new Promise((r) => setTimeout(r, fault.ms))
      const out = await p.handle({ method: req.method ?? 'GET', path: m![2] ?? '/', query: url.searchParams, headers: req.headers, body })
      if (fault?.kind === 'drop-after') { req.socket.destroy(); return }
      send(out.status, out.body ?? '', out.headers)
    })().catch(() => { try { res.writeHead(500); res.end() } catch { /* gone */ } })
  })
  await new Promise<void>((done) => server.listen(o.port ?? 0, '127.0.0.1', () => done()))
  const port = (server.address() as { port: number }).port
  const host: SimHost = {
    port, origin: `http://127.0.0.1:${port}`,
    urlOf: (id) => `http://127.0.0.1:${port}/${id}`,
    mount: (p) => { if (providers.has(p.id)) throw new Error(`A simulator for ${p.id} is already mounted.`); providers.set(p.id, p) },
    provider: <T extends SimProvider>(id: string): T => { const p = providers.get(id); if (!p) throw new Error(`No simulator for ${id}.`); return p as T },
    fault: (id, f) => { const q = faults.get(id) ?? []; q.push(f); faults.set(id, q) },
    seen,
    reset: () => { faults.clear(); for (const k of Object.keys(seen)) delete seen[k]; for (const p of providers.values()) p.reset?.() },
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()) }),
  }
  for (const p of o.providers ?? []) host.mount(p)
  return host
}
