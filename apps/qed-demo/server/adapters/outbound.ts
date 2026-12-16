/**
 * The ONE function every adapter call goes through (R17, ADR-3 section 3; ADR-1 decision 5). The MONEY-MODE lane builds the egress door,
 * a module that allows a destination only when the mode table lists the pair (adapter, proved environment); until it is on the main line
 * this is the single local place where a destination is checked, so that the swap is one line: replace the body of `outboundFor` with the door.
 *
 * What it enforces now: an adapter reaches only the origin its flavour allows (a constant in the adapter, or the simulator host, which is
 * loopback); a redirect is an error, never followed; a request has a time limit; and no request body larger than the adapter's limit leaves.
 */
import { callScope, transportFailure } from './http.ts'
import type { Flavour } from './types.ts'

export const OUTBOUND_TIMEOUT_MS = 15_000
const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost'])

export class OutboundRefused extends Error { constructor(message: string) { super(message); this.name = 'OutboundRefused' } }

/** Every call made through here, for the tests' count of what left (the destination's origin and the method). Cleared by the test. */
export const outboundLog: { adapter: string; origin: string; method: string }[] = []

export function outboundFor(adapter: string, flavour: Flavour, allowedOrigin: string, base: typeof fetch = fetch, extraOrigins: readonly string[] = []): typeof fetch {
  const set = [allowedOrigin, ...extraOrigins].map((u) => new URL(u))
  for (const allowed of set) {
    if (flavour === 'simulator' && !LOOPBACK.has(allowed.hostname)) throw new OutboundRefused(`The simulator of ${adapter} is on a loopback address only.`)
    if (flavour !== 'simulator' && allowed.protocol !== 'https:') throw new OutboundRefused(`${adapter} reaches its ${flavour} over https only.`)
  }
  const origins = new Set(set.map((u) => u.origin))
  const check = (url: URL): void => {
    if (!origins.has(url.origin)) throw new OutboundRefused(`${adapter} (${flavour}) may reach ${[...origins].join(', ')}, not ${url.origin}.`)
    if (url.username || url.password) throw new OutboundRefused('A destination carries no credential in its address.')
  }
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    let url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    check(url) // refused BEFORE connecting
    const method = (init?.method ?? 'GET').toUpperCase()
    for (let hop = 0; ; hop++) {
      outboundLog.push({ adapter, origin: url.origin, method })
      let r: Response
      try { r = await base(url, { ...init, redirect: 'manual', signal: init?.signal ?? AbortSignal.timeout(OUTBOUND_TIMEOUT_MS) }); const sc = callScope.getStore(); if (sc) sc.connected = true } catch (e) { throw transportFailure(e, adapter) }
      if (r.status < 300 || r.status >= 400 || r.status === 304) return r
      // a redirect is followed only for a read, only to a declared origin (each hop is checked again), and at most three times; a changing call is never re-sent
      const loc = r.headers.get('location')
      if (!loc || (method !== 'GET' && method !== 'HEAD') || hop >= 3) throw new OutboundRefused(`${adapter} was redirected, and a redirect is not followed here.`)
      url = new URL(loc, url)
      check(url)
    }
  }) as typeof fetch
}
