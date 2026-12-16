/**
 * What a script needs to act as a household through the public API: a session of its own (cookie and CSRF token), a
 * software authenticator that signs the exact terms of an approval, and the steps a household takes by hand (a payee, an
 * order, a payment, an instruction, a paper job, a step on the on-chain wallet). scripts/design-fixture.ts and
 * scripts/demo-seed.ts both build on it, so a step is written once.
 *
 * Nothing here weakens a rule: an approval is signed by a passkey over the exact terms (the software authenticator
 * answers as Touch ID would), a password session approves nothing, and nothing is written to a database directly.
 */
import type { SoftAuthenticator } from '../../server/softauthn.ts'
import { approve, signVault, stepUp } from './passkey-client.ts'

export type J = Record<string, any>
export type Ok = (method: string, path: string, body?: unknown) => Promise<J>
export type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; json: J }>

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
export const DAY = 86_400_000

/** One session: its own cookie and CSRF token. `call` answers every status; `ok` throws on anything but 2xx. */
export function makeSession(base: string, trace?: (line: string) => void): { call: Call; ok: Ok; cookie: () => string; csrf: () => string; forget(): void } {
  let cookie = '', csrf = ''
  const call: Call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}) })
    const set = res.headers.get('set-cookie')
    if (set) cookie = set.split(';')[0]!
    const json = (await res.json().catch(() => ({}))) as J
    if (typeof json.csrf === 'string') csrf = json.csrf
    trace?.(`${method} ${path} -> ${res.status}`)
    return { status: res.status, json }
  }
  const ok: Ok = async (method, path, body) => {
    const r = await call(method, path, body)
    if (r.status < 200 || r.status > 299) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`)
    return r.json
  }
  return { call, ok, cookie: () => cookie, csrf: () => csrf, forget: () => { cookie = ''; csrf = '' } }
}

/** A household as a script acts for it. */
export interface Actor {
  base: string
  call: Call
  ok: Ok
  auth: SoftAuthenticator
  /** Sign in with the passkey (a fresh session). */
  cookie(): string
  /** Prepare, approve with the passkey and send one action (payment, order). Returns the action's id. */
  byHand(what: J): Promise<string>
  /** Draft, approve and activate an instruction; returns its id. */
  instruction(kind: string, params: J, authority: J): Promise<string>
  /** Add a payee as a person would (the paper bank's name check answers first). */
  payee(name: string, handle: string, category: string): Promise<string>
  /** How much of an instrument the household holds (base units). */
  held(instrumentId: string): Promise<bigint>
  /** Open a paper job on terms read and accepted by their fingerprint. */
  openPaperJob(terms: J): Promise<J>
  /** A step on the on-chain wallet: propose, sign digest by digest (or approve), execute, wait; returns the finished job. */
  act(kind: string, params?: J): Promise<J>
  /** The same for any route that answers a proposal (the Earn chain steps). */
  signed(path: string, body?: J): Promise<J>
  stepUp(): Promise<void>
}

export function actorFor(base: string, auth: SoftAuthenticator, session: ReturnType<typeof makeSession>): Actor {
  const { call, ok } = session
  const a: Actor = {
    base, call, ok, auth, cookie: session.cookie,
    stepUp: () => stepUp(ok, auth),
    async byHand(what) {
      const p = await ok('POST', '/api/actions/preview', what)
      if (!p.approvalId) throw new Error(`no approval: ${JSON.stringify(p).slice(0, 200)}`)
      await approve(ok, auth, String(p.approvalId), String(p.docHash))
      const r = await ok('POST', '/api/actions', { approvalId: p.approvalId })
      return String(r.id ?? r.actionId ?? p.approvalId)
    },
    async instruction(kind, params, authority) {
      const d = await ok('POST', '/api/programs', { kind, params, authority })
      const ap = await ok('POST', `/api/programs/${String(d.programId)}/approval`, {})
      await approve(ok, auth, String(ap.approvalId), String(ap.docHash))
      await ok('POST', `/api/programs/${String(d.programId)}/activate`, { approvalId: ap.approvalId })
      return String(d.programId)
    },
    async payee(name, handle, category) {
      const first = await call('POST', '/api/payees', { name, handle, category })
      if (first.status === 200) return String(first.json.id)
      const said = first.json.error?.fields?.nameCheck
      if (first.status !== 409 || typeof said !== 'string') throw new Error(`POST /api/payees -> ${first.status} ${JSON.stringify(first.json).slice(0, 300)}`)
      return String((await ok('POST', '/api/payees', { name, handle, category, nameCheckAccepted: said })).id)
    },
    async held(instrumentId) {
      return BigInt(String(((await ok('GET', '/api/accounts')).accounts as J[]).find((x) => x.code === `pos:${instrumentId}`)?.raw ?? 0))
    },
    async openPaperJob(terms) {
      const read = await ok('POST', '/api/earn/terms/preview', terms)
      return ok('POST', '/api/earn/jobs', { ...terms, termsHash: read.hash, accept: { earner: true, client: true } })
    },
    async act(kind, params = {}) {
      const p = await ok('POST', '/api/vault/proposals', { kind, params })
      if ((p.sign as unknown[]).length) await signVault(ok, auth, String(p.approvalId), String(p.docHash))
      else await approve(ok, auth, String(p.approvalId), String(p.docHash))
      const x = await ok('POST', `/api/vault/proposals/${String(p.proposal.id)}/execute`, { approvalId: p.approvalId })
      for (let i = 0; i < 240; i++) { const j = await ok('GET', `/api/vault/jobs/${String(x.jobId)}`); if (j.status !== 'accepted' && j.status !== 'running') return j; await sleep(500) }
      throw new Error(`job ${String(x.jobId)} did not finish`)
    },
    async signed(path, body = {}) {
      const p = await ok('POST', path, body)
      if ((p.sign as unknown[]).length) await signVault(ok, auth, String(p.approvalId), String(p.docHash))
      else await approve(ok, auth, String(p.approvalId), String(p.docHash))
      const x = await ok('POST', `/api/vault/proposals/${String(p.proposal.id)}/execute`, { approvalId: p.approvalId })
      for (let i = 0; i < 240; i++) {
        const jb = await ok('GET', `/api/vault/jobs/${String(x.jobId)}`)
        if (jb.status !== 'accepted' && jb.status !== 'running') {
          if (jb.result?.outcome !== 'executed') throw new Error(`${path}: ${String(jb.status)} ${String(jb.result?.outcome ?? '')} ${String(jb.error ?? '')}`)
          return jb
        }
        await sleep(500)
      }
      throw new Error(`${path} did not finish`)
    },
  }
  return a
}
