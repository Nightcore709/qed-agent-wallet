/**
 * R17 DOCV review M1: GET /api/approvals/:id and GET /api/approvals/open serve a request this build cannot read as
 * `unreadable: true` with NO document field. Over HTTP against the real API server on a scratch database.
 *
 *   npx vitest run server/approvals-get.r17-docv.test.ts --maxWorkers=1
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { freePort, RUN } from './r15-review-ports.ts'
import { startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { authenticatorFor, signIn } from '../scripts/lib/passkey-client.ts'
import { sha } from './document-versions.r17-docv.fixtures.ts'
import { exampleSetup } from './household.ts' // R17 G-SETUP: set-up takes every field

type J = Record<string, any>
const PORT = await freePort()
const PW = 'a long enough pass phrase for the reviewer'

describe('GET /api/approvals/:id', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-docv-get-'))
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT) })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  function client() {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}) })
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const json = (await res.json().catch(() => ({}))) as J
      if (typeof json.csrf === 'string') csrf = json.csrf
      return { status: res.status, json }
    }
    return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json } }
  }

  it('a readable request is served with its document; the same row rewritten to a version this build cannot read is served as unreadable, with none', async () => {
    const first = client(), key = authenticatorFor(PORT), handle = `docv-${RUN}`
    await first.ok('POST', '/api/auth/signup', { handle, password: PW, displayName: 'Docv' })
    const b = await first.ok('POST', '/api/security/passkeys/begin')
    await first.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: key.create(b.options) })
    const pk = client(); await signIn(pk.ok, key)
    await pk.ok('POST', '/api/household', exampleSetup('INR', { opening: { bank: 90_000_000 }, profile: { income: 18_000_000 } }))
    const payee = await pk.ok('POST', '/api/payees', { name: 'Corner Shop', handle: `shop.${handle}@upi`, category: 'other', nameCheckAccepted: 'unknown' })
    api.ctx.db.run('UPDATE payees SET created_at = ? WHERE id = ?', Date.now() - 30 * 86_400_000, String(payee.id))
    const pv = await pk.ok('POST', '/api/actions/preview', { kind: 'payment', purpose: 'spend', payeeId: String(payee.id), amount: 50_000 })
    const good = await pk.ok('GET', `/api/approvals/${pv.approvalId}`)
    expect(good.unreadable).toBeUndefined()
    expect(typeof good.document).toBe('string')
    expect(good.docHash).toBe(pv.docHash)
    // a database writer rewrites it to a version this build does not read (harness write, labelled)
    const text = JSON.stringify({ ...JSON.parse(good.document as string), v: 4 }) // R17 EXCHANGE: the writer writes a complete format 3 now; 4 is a version this build does not read
    api.ctx.db.run('UPDATE approvals SET document = ?, doc_hash = ? WHERE id = ?', text, sha(text), String(pv.approvalId))
    const bad = await pk.ok('GET', `/api/approvals/${pv.approvalId}`)
    expect(bad.unreadable).toBe(true)
    expect(String(bad.reason)).toContain('It cannot be signed or run here.')
    expect(bad.subject).toBe('A request this version of QED cannot read')
    for (const field of ['document', 'docHash', 'purpose', 'prepared', 'renewable', 'requiresStepUp']) expect(field in bad, field).toBe(false)
    expect(Object.keys(bad).sort()).toEqual(['canSign', 'cancelledAt', 'confirmedAt', 'consumedAt', 'createdAt', 'expiresAt', 'id', 'reason', 'serverNow', 'subject', 'unreadable', 'why'])
  }, 60_000)
})
