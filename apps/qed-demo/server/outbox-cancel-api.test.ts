/**
 * The cancel route, driven through the real API (review round 3): `POST /api/approvals/:id/cancel` withdraws an UNSENT call (the row moves to cancelled), and says
 * 409 `too_late` once the call is being sent, in doubt or accepted, instead of answering ok and changing nothing. Rows are written to the database the API serves,
 * as a flow would leave them; the request is an ordinary signed-in request with the interface's own header and csrf token.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { openHousehold } from './household.ts'
import { post } from './ledger.ts'

const PORT = 14517
const url = `http://127.0.0.1:${PORT}`
const dir = mkdtempSync(join(tmpdir(), 'qed-cancel-api-'))
let api: ReturnType<typeof startApi>
let cookie = '', csrf = '', userId = ''
beforeAll(async () => {
  api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT) }))
  const r = await fetch(`${url}/api/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-qed-client': 'web' }, body: JSON.stringify({ email: 'cancel@example.in', password: 'a long enough pass phrase', displayName: 'Cancel Person' }) })
  const j = await r.json() as { csrf: string; userId: string }
  csrf = j.csrf; userId = j.userId
  cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  if (!api.ctx.db.get('SELECT 1 FROM accounts WHERE user_id = ?', userId)) openHousehold(api.ctx.db, userId, { bank: 100_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 } as never, {}, 1)
}, 30_000)
afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })

let n = 0
function call(state: string): string {
  const db = api.ctx.db, id = `apr_cancel${++n}`
  db.run("INSERT INTO approvals (id, user_id, purpose, subject, document, doc_hash, nonce, created_at, expires_at, confirmed_at, consumed_at, method) VALUES (?, ?, 'action', ?, '{}', 'h', 'n', 1, 9999999999999, 1, 1, 'passkey')", id, userId, `action:${id}`)
  const entry = post(db, { userId, ts: 1, kind: 'spend', ref: `payout:${id}`, memo: 'payout', lines: [{ account: 'clear:pay', amount: 500n }, { account: 'eq:opening', amount: -500n }] }).id
  db.run(`INSERT INTO outbox (id, user_id, port, provider, operation, idempotency_key, request_json, request_hash, authority, direction, lane, approval_id, ledger_entry_id, written_mode, state, next_attempt_at, created_at, updated_at)
          VALUES (?, ?, 'payments', 'testpay', 'payout', ?, '{}', 'h', 'approval', 'raising', 'normal', ?, ?, 'paper', 'pending', 1, 1, 1)`, `obx_${id}`, userId, `qed.${id}`, id, entry)
  if (state !== 'pending') {
    // the legal path there: pending -> sending, then on to the state asked for
    db.run("UPDATE outbox SET state = 'sending', claimed_by = 'w', claimed_at = 5 WHERE id = ?", `obx_${id}`)
    if (state !== 'sending') db.run('UPDATE outbox SET state = ? WHERE id = ?', state, `obx_${id}`)
  }
  return id
}
const cancel = async (id: string) => { const r = await fetch(`${url}/api/approvals/${id}/cancel`, { method: 'POST', headers: { cookie, 'x-qed-csrf': csrf, 'content-type': 'application/json' }, body: '{}' }); return { status: r.status, json: (await r.json()) as { ok?: boolean; cancelled?: string; error?: { code: string; message: string } } } }
const reversed = (id: string): boolean => !!api.ctx.db.get('SELECT 1 FROM entries WHERE user_id = ? AND ref = ?', userId, `reverse:payout:${id}`)
const stateOf = (id: string): string => api.ctx.db.get<{ state: string }>('SELECT state FROM outbox WHERE id = ?', `obx_${id}`)!.state

describe('POST /api/approvals/:id/cancel on an approval that paid for a call', () => {
  it('an unsent call is withdrawn: the row moves to cancelled, and the answer says a call was cancelled', async () => {
    const id = call('pending')
    expect(await cancel(id)).toMatchObject({ status: 200, json: { ok: true, cancelled: 'call' } })
    expect(stateOf(id)).toBe('cancelled')
    expect(reversed(id)).toBe(true) // the ledger entry written with the call is reversed in the same transaction
    const net = api.ctx.db.all<{ t: string }>('SELECT p.amount_text AS t FROM postings p JOIN entries e ON e.id = p.entry_id WHERE e.user_id = ? AND (e.ref = ? OR e.ref = ?)', userId, `payout:${id}`, `reverse:payout:${id}`).reduce((a, x) => a + BigInt(x.t), 0n)
    expect(net).toBe(0n)
  })
  it('once the call is sending, in doubt or accepted it is too late: 409 too_late, said plainly, and nothing changes', async () => {
    for (const state of ['sending', 'in_doubt', 'accepted']) {
      const id = call(state)
      const r = await cancel(id)
      expect(r.status, state).toBe(409)
      expect(r.json.error, state).toMatchObject({ code: 'too_late', message: expect.stringMatching(/too late/i) })
      expect(stateOf(id), state).toBe(state)
      expect(reversed(id), state).toBe(false) // nothing is reversed for a call that may be at the provider
    }
  })
  it('an approval that paid for nothing is cancelled as before', async () => {
    const db = api.ctx.db
    db.run("INSERT INTO approvals (id, user_id, purpose, subject, document, doc_hash, nonce, created_at, expires_at) VALUES ('apr_open1', ?, 'action', 'action:o', '{}', 'h', 'n', 1, 9999999999999)", userId)
    expect(await cancel('apr_open1')).toMatchObject({ status: 200, json: { ok: true } })
    expect(db.get<{ c: number | null }>("SELECT cancelled_at c FROM approvals WHERE id = 'apr_open1'")!.c).toBeGreaterThan(0)
  })
  it('another household\'s approval is not found (the route is the owner\'s own)', async () => {
    api.ctx.db.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_other', 'other', 'O', 'x', 1)")
    api.ctx.db.run("INSERT INTO approvals (id, user_id, purpose, subject, document, doc_hash, nonce, created_at, expires_at) VALUES ('apr_theirs', 'usr_other', 'action', 'action:t', '{}', 'h', 'n', 1, 9999999999999)")
    expect((await cancel('apr_theirs')).status).toBe(404)
  })
})
