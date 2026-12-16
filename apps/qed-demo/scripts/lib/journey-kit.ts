/**
 * The helpers the journeys that drive QED's HTTP API on an isolated stack share (scripts/judge-journey.ts,
 * scripts/demo-record.ts): a client that keeps its own cookie and CSRF token, polling, the vault service's jobs, one
 * passkey-signed vault action, and the small text and hash helpers. Extracted unchanged from the judge journey so that
 * the second journey reuses them instead of copying them. A stack comes from browser/support/stack.ts startExtraStack.
 */
import { createHash } from 'node:crypto'
import { approve, authenticatorFor, signVault } from './passkey-client.ts'

export type J = Record<string, any>

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
export const ist = (ms: number): string => new Date(ms + 19_800_000).toISOString().replace('T', ' ').replace('Z', ' IST')
export const sha256 = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex')
/** Raw tINR units (hundredths) as rupees with two decimals. */
export const tinr = (raw: unknown): string => (Number(raw ?? 0) / 100).toFixed(2)
/** Raw tUSD units (millionths) as a plain decimal. */
export const tusd = (raw: unknown): string => (Number(raw ?? 0) / 1e6).toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
/** Raw tINR units as the decimal text the vault takes: 502n is "5.02". */
export const dec2 = (raw: bigint): string => `${raw / 100n}.${String(raw % 100n).padStart(2, '0')}`

/** A client of one stack's API: its own cookie and CSRF token, as a browser tab would keep them. */
export function makeClient(base: string) {
  let cookie = '', csrf = ''
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: J; headers: Headers }> => {
    const res = await fetch(base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}) })
    const set = res.headers.get('set-cookie')
    if (set) cookie = set.split(';')[0]!
    const json = (await res.json().catch(() => ({}))) as J
    if (typeof json.csrf === 'string') csrf = json.csrf
    return { status: res.status, json, headers: res.headers }
  }
  const ok = async (method: string, path: string, body?: unknown): Promise<J> => { const r = await call(method, path, body); if (r.status < 200 || r.status > 299) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`); return r.json }
  // the session cookie, read-only, for a script that opens the same session's pages in a browser
  return { call, ok, cookie: (): string => cookie }
}
export type Client = ReturnType<typeof makeClient>

export async function until<T>(what: () => Promise<T | null | undefined | false>, ms: number, every = 2000): Promise<T | null> {
  const end = Date.now() + ms
  for (;;) { const v = await what(); if (v) return v; if (Date.now() > end) return null; await sleep(every) }
}
/** A vault job, polled until it has finished (at most three minutes). */
export async function job(c: Client, id: string): Promise<J> {
  const j = await until(async () => { const x = await c.ok('GET', `/api/vault/jobs/${id}`); return x.status !== 'accepted' && x.status !== 'running' ? x : null }, 180_000, 500)
  if (!j) throw new Error(`vault job ${id} did not finish`)
  return j
}
/** Exact terms, the passkey's signature (over each digest the chain checks, or over the document), one execution. */
export async function act(c: Client, auth: ReturnType<typeof authenticatorFor>, kind: string, params: J = {}): Promise<{ job: J; proposal: J; approvalId: string; signed: number }> {
  const p = await c.ok('POST', '/api/vault/proposals', { kind, params })
  const digests = (p.sign as unknown[]).length
  if (digests) await signVault(c.ok, auth, String(p.approvalId), String(p.docHash))
  else await approve(c.ok, auth, String(p.approvalId), String(p.docHash))
  const a = await c.ok('POST', `/api/vault/proposals/${String(p.proposal.id)}/execute`, { approvalId: p.approvalId })
  return { job: await job(c, String(a.jobId)), proposal: p.proposal as J, approvalId: String(p.approvalId), signed: digests }
}
export const outcome = (j: J): string => `${String(j.status)}${j.result ? `: ${String(j.result.outcome)}` : ''}${j.error ? ` (${String(j.error).slice(0, 160)})` : ''}`
