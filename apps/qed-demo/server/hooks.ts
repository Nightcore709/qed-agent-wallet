/**
 * Webhooks: the path family `/hooks/<provider>` (R17, ADR-3 section 4 and amendment A3). A provider's webhook does not go through the JSON
 * dispatcher, which refuses what webhooks send (no Origin, no client header, non-JSON bodies) and parses the body before a signature could be
 * checked. The dispatcher hands a `/hooks/` request here after the host check and before the rule that refuses non-GET requests outside `/api/`
 * (server/api.ts, one place). This module then:
 *
 *   - keeps the RAW body (a size limit per provider) and checks the provider's documented scheme over those exact bytes, with ONE secret per mode:
 *     the installation's own mode's secret only. A webhook signed for another mode is refused as that, and says nothing different to the sender;
 *   - refuses a timestamp outside the tolerance (where the scheme carries one), and treats an event id seen before as a duplicate that changes nothing;
 *   - lets an event reach a household ONLY through the provider's object id that QED stored when it created the object (the outbox row's `provider_ref`,
 *     or the provider's own `owner` rule); an event naming an object QED did not create is recorded with no household and ignored;
 *   - is a HINT: nothing here posts money. The worker fetches the object again from the provider before any posting;
 *   - has its own rate limit, per provider (not the per-address throttle).
 *
 * The path family is on the fixed list of routes that need no session (server/no-session.ts), and nothing else is.
 */
import type { IncomingMessage } from 'node:http'
import { audit, type Db, newId } from './core.ts'
import { MODES, type MoneyMode } from './mode.ts'
import type { HookVerifier } from './adapters/types.ts'
import { HOOKS } from './adapters/hook-registry.generated.ts'

export interface HookAnswer { status: number; body: Record<string, unknown>; /** Close the connection once the answer is sent (the sender declared or sent more than the limit). */ close?: boolean }

/** Hooks per provider per minute before the answer is 429 (a provider retries those). */
export const HOOK_RATE_PER_MINUTE = 600
export const HOOK_SECRET_MIN_LENGTH = 16
/** Unsigned and failed requests one ADDRESS may make a minute before its connection is destroyed: separate from the provider's own limit, which only signed requests count against. */
export const HOOK_FAILED_PER_MINUTE = 30

/** `QED_HOOK_<PROVIDER>_<MODE>` (letters upper-cased, hyphens as underscores): the secret of this provider in this mode. A `_FILE` variant names a file that holds it. */
export const hookSecretName = (provider: string, mode: MoneyMode): string => `QED_HOOK_${provider.toUpperCase().replace(/-/g, '_')}_${mode.toUpperCase()}`

export interface HooksOptions {
  db: Db
  /** The mode THIS installation runs in: the only mode whose secret is accepted. */
  mode: MoneyMode
  env: Record<string, string | undefined>
  verifiers?: Readonly<Record<string, HookVerifier>>
  /** Reads a secret from a file named by `_FILE`; replaced in tests. */
  readFile?: (path: string) => string
  perMinute?: number
}

/** The body, up to `max` bytes. A stream that goes past it is DESTROYED, not drained: nothing more is read from that sender. */
const bodyOf = (req: IncomingMessage, max: number): Promise<Buffer | null> => new Promise((done) => {
  const chunks: Buffer[] = []; let n = 0; let over = false
  req.on('data', (c: Buffer) => { if (over) return; n += c.length; if (n > max) { over = true; chunks.length = 0; req.destroy(); done(null); return }; chunks.push(c) })
  req.on('end', () => { if (!over) done(Buffer.concat(chunks)) })
  req.on('error', () => done(null)); req.on('close', () => { if (!over) done(null) })
})

export function createHooks(o: HooksOptions) {
  const verifiers = o.verifiers ?? HOOKS
  const perMinute = o.perMinute ?? HOOK_RATE_PER_MINUTE
  const windows = new Map<string, { start: number; n: number }>()
  const read = o.readFile ?? ((p: string): string => { throw new Error(`no reader for ${p}`) })

  function secretFor(provider: string, mode: MoneyMode): string | null {
    const name = hookSecretName(provider, mode)
    const direct = o.env[name]?.trim()
    const file = o.env[`${name}_FILE`]?.trim()
    let v = direct || null
    if (!v && file) { try { v = read(file).trim() } catch { v = null } }
    return v && v.length >= HOOK_SECRET_MIN_LENGTH ? v : null
  }
  const failures = new Map<string, { start: number; n: number }>()
  const failedTooOften = (ip: string, now: number): boolean => { const w = failures.get(ip); return !!w && now - w.start < 60_000 && w.n >= HOOK_FAILED_PER_MINUTE }
  const noteFailure = (ip: string, now: number): void => { const w = failures.get(ip); if (!w || now - w.start >= 60_000) failures.set(ip, { start: now, n: 1 }); else w.n++; if (failures.size > 5000) failures.clear() }
  const limited = (provider: string, now: number): boolean => {
    const w = windows.get(provider)
    if (!w || now - w.start >= 60_000) { windows.set(provider, { start: now, n: 1 }); return false }
    return ++w.n > perMinute
  }
  // Refusals are COUNTED, not logged one by one (an unauthenticated sender must not be able to write rows): one audit line a minute at most, with the counts.
  const counts = new Map<string, number>(); let flushedAt = 0
  const refuse = (provider: string, reason: string, now: number, _ip: string): void => {
    const k = `${provider}|${reason}`; counts.set(k, (counts.get(k) ?? 0) + 1); noteFailure(_ip, now)
    if (now - flushedAt >= 60_000) {
      flushedAt = now
      const summary = Object.fromEntries(counts); counts.clear()
      try { audit(o.db, now, null, 'hooks', 'hook.refusals', null, summary) } catch { /* the refusal is the answer; the log must not fail it */ }
    }
  }

  return {
    /** The providers whose webhooks this installation accepts: a verifier is registered AND a secret for this mode is set. */
    /** Refusals counted since the last audit line, by `provider|reason`. */
    pendingRefusals: (): Record<string, number> => Object.fromEntries(counts),
    accepting: (): string[] => Object.keys(verifiers).filter((p) => secretFor(p, o.mode) !== null),
    async handle(req: IncomingMessage, pathname: string, ip: string, now: number): Promise<HookAnswer> {
      const m = /^\/hooks\/([a-z][a-z0-9-]{0,40})$/.exec(pathname)
      const provider = m?.[1]
      const verifier = provider ? verifiers[provider] : undefined
      // a path that is not a registered provider's, or a provider with no secret for this mode, is not there at all
      if (!provider || !verifier) return { status: 404, body: { error: { code: 'not_found', message: 'There is nothing at that address.' } } }
      const secret = secretFor(provider, o.mode)
      if (!secret) return { status: 404, body: { error: { code: 'not_found', message: 'There is nothing at that address.' } } }
      if (req.method !== 'POST') return { status: 405, body: { error: { code: 'method', message: 'Not allowed.' } } }
      // an address that keeps sending what fails is cut off by itself, and never counts against the provider's limit (which signed requests alone use)
      if (failedTooOften(ip, now)) return { status: 429, body: { error: { code: 'too_many', message: 'Too many refused requests from this address.' } }, close: true }
      const headers: Record<string, string | undefined> = {}
      for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v
      // 1. the headers alone: the credential or the signature header, before any byte of the body is read
      const early = verifier.checkHeaders(headers, secret)
      if (early !== 'ok') {
        const other = early === 'bad-signature' ? MODES.filter((x) => x !== o.mode).find((x) => { const s = secretFor(provider, x); return s !== null && verifier.checkHeaders(headers, s) === 'ok' }) : undefined
        refuse(provider, other ? `signed for ${other} mode, refused in ${o.mode}` : early, now, ip)
        return { status: 401, body: { error: { code: 'unauthorised', message: 'Not accepted.' } } }
      }
      // 2. the declared length, then the stream itself, which is destroyed if it goes past the limit
      const declared = Number(headers['content-length'] ?? 0)
      if (!Number.isFinite(declared) || declared > verifier.maxBytes) { refuse(provider, 'too-large', now, ip); return { status: 413, body: { error: { code: 'too_large', message: 'Too large.' } }, close: true } }
      const raw = await bodyOf(req, verifier.maxBytes)
      if (raw === null) { refuse(provider, 'too-large', now, ip); return { status: 413, body: { error: { code: 'too_large', message: 'Too large.' } }, close: true } }
      let r = verifier.verify({ rawBody: raw, headers, secret, now })
      if (!r.ok && r.reason === 'bad-signature') {
        // signed with another mode's secret? Said in the log only; the sender is told the same thing as for any wrong signature.
        const other = MODES.filter((x) => x !== o.mode).find((x) => { const s = secretFor(provider, x); return s !== null && verifier.verify({ rawBody: raw, headers, secret: s, now }).ok })
        refuse(provider, other ? `signed for ${other} mode, refused in ${o.mode}` : 'bad-signature', now, ip)
        return { status: 401, body: { error: { code: 'unauthorised', message: 'Not accepted.' } } }
      }
      if (!r.ok) {
        refuse(provider, r.reason, now, ip)
        return r.reason === 'unsigned' || r.reason === 'bad-signature' ? { status: 401, body: { error: { code: 'unauthorised', message: 'Not accepted.' } } } : { status: 400, body: { error: { code: r.reason, message: 'Not accepted.' } } }
      }
      // the provider's own limit counts a request only now, after its signature passed: a flood of unsigned ones cannot starve a real event
      if (limited(provider, now)) return { status: 429, body: { error: { code: 'too_many', message: 'Too many events for this provider. Try again shortly.' } } }
      const ev = r.event
      if (verifier.toleranceMs !== null && ev.eventTime !== null && Math.abs(now - ev.eventTime) > verifier.toleranceMs) { refuse(provider, 'stale', now, ip); return { status: 400, body: { error: { code: 'stale', message: 'Not accepted.' } } } }
      return o.db.tx(() => {
        if (o.db.get('SELECT 1 FROM webhook_events WHERE provider = ? AND event_id = ?', provider, ev.eventId)) return { status: 200, body: { ok: true, duplicate: true } }
        // the household comes from the object QED created, never from anything the event says
        const owner = ev.objectRef === null ? null : verifier.owner ? verifier.owner(o.db, ev.objectRef) : o.db.get<{ user_id: string }>('SELECT user_id FROM outbox WHERE provider = ? AND provider_ref = ?', provider, ev.objectRef)?.user_id ?? null
        o.db.run('INSERT INTO webhook_events (id, provider, event_id, received_at, event_time, kind, object_ref, user_id, outcome, hint_json, received_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          newId('whk', now), provider, ev.eventId, now, ev.eventTime, ev.kind.slice(0, 80), ev.objectRef?.slice(0, 200) ?? null, owner, owner ? 'hint' : 'ignored-unknown-object', JSON.stringify(ev.hint), o.mode)
        return { status: 200, body: { ok: true } }
      })
    },
  }
}
