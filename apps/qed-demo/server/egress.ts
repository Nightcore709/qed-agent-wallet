/**
 * THE EGRESS DOOR (R17, ADR-1 decision 5, mandate section 11). Every outbound network call of every process of an installation passes through this one module:
 * `egressFetch`, `egress.webSocket` and `egress.spawn`. It holds, per money mode, the destinations that mode allows; a call to a destination that is not on the
 * mode's list is refused BEFORE any byte is sent (before a socket is opened, before a name is resolved), with a typed error and a kept line.
 *
 *   paper and sandbox   loopback (the simulators), the public market-data and reference-rate hosts the rights register lets an installation read, the model API, the
 *                       identity and delivery providers, and the one off-site backup endpoint the operator names. The named sandbox and test hosts of a provider are added
 *                       with `registerDestination('sandbox', ...)` by that provider's adapter.
 *   live                the same plus the providers' LIVE hosts, added with `registerDestination('live', ...)`. A sandbox host is not on live's list and a live host is not on
 *                       sandbox's or paper's: that is what "paper and sandbox cannot reach a live endpoint" means, and server/egress.r17-mode.test.ts proves it with
 *                       listeners that record connections.
 * A scan (server/egress-scan.r17-mode.test.ts, parser-based) fails on any `fetch`, `http(s)` request, socket, WebSocket or child process in server/, scripts/, chain/
 * and shared/ that is not through this module or on the named list of exceptions, each with its reason.
 *
 * Two honest limits (ADR-1 amendment A2): a door in the process cannot see what a vendor library or a child process does with a name it was given (the model SDK is
 * handed this module's fetch; the command-line model client is a child process and is allowed only where server/mode.ts says); and on a host with no outbound
 * filtering (Railway) there is no layer outside the process, so no claim is made for one.
 */
import { spawn, type ChildProcess } from 'node:child_process'
type SpawnOptions = NonNullable<Parameters<typeof spawn>[2]>
// spawn's own first overload, so a caller that passes no stdio option sees stdin, stdout and stderr as non-null (without importing node's names for them)
type PipedChild = ChildProcess & { stdin: NonNullable<ChildProcess['stdin']>; stdout: NonNullable<ChildProcess['stdout']>; stderr: NonNullable<ChildProcess['stderr']> }
import { lookup } from 'node:dns/promises'
import { AppError } from './core.ts'
import { egressMode, setEgressMode } from '../shared/egress-mode.ts'
import { log } from './log.ts'
import { MODES, type MoneyMode } from './mode.ts'

export type Scheme = 'http' | 'https' | 'ws' | 'wss'
export interface Destination {
  /** The adapter that may use it ('*' for any: loopback). */
  adapter: string
  /** An exact host, a `*.suffix`, or null when `fromEnv` names it. */
  host: string | null
  /** The name of an environment variable whose value is a URL: that URL's host (and its subdomains) is the destination (the operator's backup endpoint). */
  fromEnv?: string
  ports?: readonly number[]
  schemes: readonly Scheme[]
  kind: 'loopback' | 'public-data' | 'model' | 'identity' | 'delivery' | 'backup' | 'sandbox' | 'live'
  why: string
  /** The flavour of an adapter this destination belongs to (a push service per browser, a provider's test or live environment): a closed list of origins per mode and per flavour. */
  flavour?: string
  /** The PAGE may connect here too (a provider's hosted field): it goes into the Content-Security-Policy's connect-src for this mode, and only this mode. */
  browser?: boolean
}

const WEB: Scheme[] = ['http', 'https', 'ws', 'wss']
/**
 * Loopback is decided PER ADAPTER and is refused by default (R17 stage 2 review, W1). An adapter that takes its destination from a user (web push) never reaches this computer: an endpoint a
 * user supplies could otherwise point at the wallet service or the API. An adapter that needs a local simulator is NAMED here, each exactly.
 */
export const LOOPBACK_ADAPTERS: readonly string[] = ['wallet-service', 'commerce', 'probes', 'delivery', 'google', 'offsite', 'market', 'finnhub', 'anthropic', 'evidence-rpc']
const LOOPBACKS: Destination[] = LOOPBACK_ADAPTERS.map((a) => ({ adapter: a, host: null, schemes: WEB, kind: 'loopback' as const, why: `this computer, for the ${a} adapter: its simulator, the wallet service, the health probes or its test stand-in` }))
const market = (host: string, schemes: Scheme[] = ['https'], why = 'a public market-data or reference-rate source the rights register allows'): Destination => ({ adapter: 'market', host, schemes, kind: 'public-data', why })
/** In every mode: what carries no money and is not a money provider's environment. */
const COMMON: Destination[] = [
  ...LOOPBACKS,
  market('data-stream.binance.vision', ['wss']), market('data-api.binance.vision'), market('ws-feed.exchange.coinbase.com', ['wss']), market('api.coindcx.com'), market('public.coindcx.com'),
  market('portal.amfiindia.com'), market('api.mfapi.in'), market('api.frankfurter.dev'), market('markets.newyorkfed.org'),
  { adapter: 'finnhub', host: 'finnhub.io', schemes: ['https'], kind: 'public-data', why: 'US share prices, with a key and the provider\'s permission' },
  { adapter: 'anthropic', host: 'api.anthropic.com', schemes: ['https'], kind: 'model', why: 'Ask\'s model, through the official SDK, which is handed this door\'s fetch' },
  { adapter: 'google', host: 'oauth2.googleapis.com', schemes: ['https'], kind: 'identity', why: 'sign in with Google: the token exchange' },
  { adapter: 'google', host: 'www.googleapis.com', schemes: ['https'], kind: 'identity', why: 'sign in with Google: the signing keys' },
  { adapter: 'delivery', host: 'api.postmarkapp.com', schemes: ['https'], kind: 'delivery', why: 'email through the delivery provider (one host serves test and live: the credential proof of A1 tells them apart, not the host)' },
  { adapter: 'offsite', host: null, fromEnv: 'QED_OFFSITE_ENDPOINT', schemes: ['https'], kind: 'backup', why: 'the one off-site backup endpoint the operator names' },
]
/**
 * Push (a browser's push service): a browser's push subscription names the service that browser uses, so an endpoint a user supplies is allowed only if its ORIGIN is on this closed
 * list, checked before any byte is sent. The official hosts and where each was read are recorded in docs/handoff/r17/push-hosts.md.
 * Microsoft Edge's push host is not listed: its documentation was not read for it, so it is NOT VERIFIED and not allowed.
 */
const push = (host: string, flavour: string, kind: Destination['kind'] = 'delivery', why = 'a browser\'s push service'): Destination => ({ adapter: 'push', host, schemes: ['https'], kind, flavour, why: `${why} (${flavour})` })
const PUSH_PRODUCTION: Destination[] = [push('fcm.googleapis.com', 'chrome'), push('updates.push.services.mozilla.com', 'firefox'), push('*.push.apple.com', 'safari')]
const PUSH_TEST: Destination[] = [push('updates-autopush.stage.mozaws.net', 'firefox-stage', 'sandbox', 'Mozilla\'s staging push service'), push('updates-autopush.dev.mozaws.net', 'firefox-dev', 'sandbox', 'Mozilla\'s development push service')]
const table: Record<MoneyMode, Destination[]> = { paper: [...COMMON, ...PUSH_PRODUCTION], sandbox: [...COMMON, ...PUSH_PRODUCTION, ...PUSH_TEST], live: [...COMMON, ...PUSH_PRODUCTION] }
/** A provider's adapter adds its destinations here: its test hosts in sandbox, its live hosts in live. Never both in one mode. */
export function registerDestination(mode: MoneyMode, d: Destination): void { table[mode].push(d) }
export const destinationsOf = (mode: MoneyMode): readonly Destination[] => table[mode]

/** The refusal: nothing was sent. */
export class EgressRefused extends AppError {
  readonly adapter: string; readonly destination: string; readonly mode: MoneyMode
  constructor(adapter: string, destination: string, mode: MoneyMode, why: string) {
    super(403, 'egress_refused', `The ${adapter} adapter may not reach ${destination} in the ${mode} money mode: ${why}`)
    this.adapter = adapter; this.destination = destination; this.mode = mode
  }
}

const isLoopbackLiteral = (h: string): boolean => h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]'
const isLoopbackAddress = (a: string): boolean => a === '::1' || /^127\.\d+\.\d+\.\d+$/.test(a)
const hostMatches = (pattern: string, host: string): boolean => (pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern)
const schemeOf = (u: URL): string => u.protocol.slice(0, -1)

export interface EgressOptions { resolve?: (host: string) => Promise<string[]>; table?: (mode: MoneyMode) => readonly Destination[]; mode?: () => MoneyMode; env?: () => Record<string, string | undefined>; sink?: (e: EgressRefused) => void; loopbackAlways?: boolean }
export class Egress {
  private readonly tableOf: (m: MoneyMode) => readonly Destination[]
  private readonly modeOf: () => MoneyMode
  private readonly envOf: () => Record<string, string | undefined>
  private sink: (e: EgressRefused) => void
  private readonly loopbackAlways: boolean
  private readonly resolver: (host: string) => Promise<string[]>
  /** `*.localhost` names that were looked up: true only when every address was loopback. A name under .localhost is a name, not an address, so it is trusted only after this. */
  private readonly resolved = new Map<string, boolean>()
  constructor(o: EgressOptions = {}) {
    this.resolver = o.resolve ?? (async (h) => (await lookup(h, { all: true })).map((a) => a.address))
    this.tableOf = o.table ?? destinationsOf; this.modeOf = o.mode ?? (() => egressMode()); this.envOf = o.env ?? (() => process.env)
    this.sink = o.sink ?? defaultSink; this.loopbackAlways = o.loopbackAlways ?? true
  }
  /** The kept line: where refusals are recorded (a process with a database replaces it with an audit row). */
  setSink(sink: (e: EgressRefused) => void): void { this.sink = sink }
  /** Null when allowed, else the reason. Pure: opens nothing. */
  verdict(adapter: string, target: string | URL): string | null {
    let u: URL
    try { u = typeof target === 'string' ? new URL(target) : target } catch { return 'it is not a URL' }
    if (u.username || u.password) return 'a URL with credentials in it is not carried'
    const scheme = schemeOf(u)
    if (!(WEB as string[]).includes(scheme)) return `the scheme ${scheme} is not one the door carries`
    const host = u.hostname.toLowerCase()
    const mode = this.modeOf(), env = this.envOf()
    const loopback = (h: string): boolean => isLoopbackLiteral(h) || (h.endsWith('.localhost') && this.resolved.get(h) === true)
    if (this.loopbackAlways && LOOPBACK_ADAPTERS.includes(adapter) && loopback(host)) return null
    for (const d of this.tableOf(mode)) {
      if (d.adapter !== '*' && d.adapter !== adapter) continue
      if (!d.schemes.includes(scheme as Scheme)) continue
      if (d.ports && u.port && !d.ports.includes(Number(u.port))) continue
      if (d.host !== null) {
        if (hostMatches(d.host, host)) return null
        continue
      }
      if (d.fromEnv) {
        let base = ''
        try { base = new URL(env[d.fromEnv] ?? '').hostname.toLowerCase() } catch { /* not set */ }
        if (base && (host === base || host.endsWith(`.${base}`))) return null
        continue
      }
      if (d.kind === 'loopback' && d.adapter === adapter && loopback(host)) return null
    }
    return `that destination is not on the ${mode} list`
  }
  /** Throws EgressRefused (and records it) when the destination is not allowed; opens nothing. */
  check(adapter: string, target: string | URL): void {
    const why = this.verdict(adapter, target)
    if (why === null) return
    let shown = String(target)
    try { const u = new URL(String(target)); shown = `${u.protocol}//${u.host}` } catch { /* shown as given */ }
    const e = new EgressRefused(adapter, shown, this.modeOf(), why)
    try { this.sink(e) } catch { /* a failing sink does not let the call through */ }
    throw e
  }
  /** Looks a `*.localhost` name up (once) and remembers whether EVERY address it gave is loopback; a lookup that fails or answers anything else leaves it refused. */
  async resolveLocalhost(target: string | URL): Promise<void> {
    let host: string
    try { host = new URL(String(target)).hostname.toLowerCase() } catch { return }
    if (!host.endsWith('.localhost') || this.resolved.has(host)) return
    try { const addrs = await this.resolver(host); this.resolved.set(host, addrs.length > 0 && addrs.every(isLoopbackAddress)) } catch { this.resolved.set(host, false) }
  }
  /**
   * fetch, after the check, hop by hop. The door sets `redirect: 'manual'` itself and follows a GET or HEAD redirect (at most three hops) only after checking the next URL against the
   * mode's list, so nothing is ever sent to a host the mode does not list, and the credentials of the first host are not carried to another origin. A caller's `redirect: 'error'`
   * and `'manual'` are honoured; any other method is returned as the 3xx it is. Nothing is sent when a check throws.
   */
  async fetch(adapter: string, input: string | URL | Request, init?: RequestInit): Promise<Response> {
    let url = input instanceof Request ? input.url : String(input)
    const mode = init?.redirect ?? (input instanceof Request ? input.redirect : 'follow')
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    let headers = init?.headers
    for (let hop = 0; ; hop++) {
      await this.resolveLocalhost(url)
      this.check(adapter, url)
      const res = await globalThis.fetch(input instanceof Request && hop === 0 ? input : url, { ...(init ?? {}), headers, redirect: 'manual' })
      const loc = res.headers.get('location')
      if (res.status < 300 || res.status >= 400 || !loc || mode === 'manual') return res
      if (mode === 'error') throw new TypeError('fetch failed: a redirect was received and redirect is set to error')
      if (method !== 'GET' && method !== 'HEAD') return res
      if (hop >= 3) throw new TypeError('fetch failed: too many redirects')
      const next = new URL(loc, url)
      if (next.origin !== new URL(url).origin) { const h = new Headers(headers); for (const k of [...h.keys()]) if (/authorization|cookie|token|key|secret/i.test(k)) h.delete(k); headers = h } // every credential-looking header, whatever a provider calls it
      await res.body?.cancel().catch(() => undefined)
      url = next.toString()
    }
  }
  /** A WebSocket, after the check. */
  webSocket(adapter: string, url: string | URL): WebSocket { this.check(adapter, url); return new WebSocket(url) }
  /** A child process, after the check that this adapter may run in this mode (a child makes its own connections, which this door cannot see: see the header). */
  spawn(adapter: ChildAdapter, file: string, args: readonly string[], options?: Omit<SpawnOptions, 'stdio'>): PipedChild
  spawn(adapter: ChildAdapter, file: string, args: readonly string[], options: Omit<SpawnOptions, 'stdio'> & { stdio: ['pipe', 'pipe', 'pipe'] }): PipedChild
  spawn(adapter: ChildAdapter, file: string, args: readonly string[], options: SpawnOptions): ChildProcess
  spawn(adapter: ChildAdapter, file: string, args: readonly string[], options: SpawnOptions = {}): ChildProcess | PipedChild {
    const mode = this.modeOf()
    if (!CHILD_ADAPTERS[adapter].modes.includes(mode)) {
      const e = new EgressRefused(adapter, `a child process (${file})`, mode, CHILD_ADAPTERS[adapter].why)
      try { this.sink(e) } catch { /* see above */ }
      throw e
    }
    return spawn(file, [...args], options)
  }
}
/** The child processes a process may start, by adapter: whether each is allowed in each mode, and why. */
export type ChildAdapter = 'local-tool' | 'claude-cli' | 'wallet-service' | 'chain-node'
export const CHILD_ADAPTERS: Record<ChildAdapter, { modes: readonly MoneyMode[]; why: string }> = {
  'local-tool': { modes: MODES, why: 'a local program that makes no network call (git, which, node scripts that read a file)' },
  'claude-cli': { modes: ['paper'], why: 'the command-line model client makes its own connections: only in paper, on a local installation (server/mode.ts cliModelAllowed)' },
  'wallet-service': { modes: MODES, why: 'the wallet service, which listens on loopback only' },
  'chain-node': { modes: MODES, why: 'the local chain node, on loopback only' },
}

/** The page's `connect-src` for a mode, from the same table: 'self' and the destinations flagged `browser`. */
export function connectSrc(mode: MoneyMode): string {
  const origins = table[mode].filter((d) => d.browser && d.host !== null).flatMap((d) => d.schemes.filter((sc) => sc === 'https' || sc === 'wss').map((sc) => `${sc}://${d.host}`))
  return ["'self'", ...origins].join(' ')
}

/** Each process says which mode it runs in, once, when it starts (the API, the engine, the supervisor and the wallet service): shared/egress-mode.ts. */
export { egressMode, setEgressMode }
const defaultSink = (e: EgressRefused): void => log('egress', 'warn', 'refused', { adapter: e.adapter, destination: e.destination, mode: e.mode })

/** The door every outbound call of this process passes through. */
export const egress = new Egress()
export const egressFetch = (adapter: string, input: string | URL | Request, init?: RequestInit): Promise<Response> => egress.fetch(adapter, input, init)
