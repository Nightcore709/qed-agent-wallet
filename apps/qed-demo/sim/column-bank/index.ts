/**
 * The simulator of Column's documented subset that server/adapters/column uses (read 10 Dec 2026, the pages cited there):
 *   POST /counterparties                         routing_number and account_number required; answers a `cpty_` object
 *   POST /bank-accounts/{id}/account-numbers     answers an `acno_` object with account_number and routing_number; Idempotency-Key honoured
 *   POST /transfers/ach, GET /transfers/ach/{id}                CREDIT or DEBIT, cents, entry_class_code, counterparty_id or an inline counterparty,
 *                                                               Idempotency-Key honoured for 30 days, `idempotency_key` echoed; status INITIATED at first
 *   POST /transfers/realtime, GET /transfers/realtime/{id}      counterparty_id required; USD only; Idempotency-Key honoured; status `initiated`
 *   POST /transfers/ach/{id}/cancel, POST /transfers/realtime/{id}/cancel   only before submission (status INITIATED / initiated): the transfer is canceled and a credit's funds return; else 400 cancellation_not_allowed
 *   GET /transfers/ach, GET /transfers/realtime  bank_account_id, created.gte, limit (default 10, at most 100), starting_after; newest first; { transfers, has_more }
 *   GET /bank-accounts/{id}/activities   effective_at_gte, effective_at_lt (date-time), limit (at most 100), starting_after; newest first; { activity_line_items: [{ activity_line_item_id
 *                                        lent_, amount (signed), running_balance, settlement_date, transaction_id, type, description, currency_code }], has_more }; the simulator
 *                                        posts an outgoing credit when it is created, a debit when it settles, and the reverse when a credit is returned
 *   POST /simulate/transfers/ach/settle          settles every outgoing ACH not yet settled; a receiver_name magic value (RETURN_NSF R01, RETURN_ACCOUNT_CLOSED
 *                                                R02, RETURN_STOP_PAYMENT R08, RETURN_UNAUTH R29) is returned instead (when it returns is the simulator's own
 *                                                choice: Column documents the values, not the instant)
 *   Errors: 401 authentication_error for a key that is not `test_`; 400 validation_error; 400 transfer_error for an insufficient balance (Column documents the
 *   400 for it, not the code's text: `insufficient_balance` is this simulator's); 404 for an unknown id. A duplicate Idempotency-Key returns the first transfer.
 * An outgoing credit takes its amount from the account at once (documented); a debit adds nothing until it settles.
 * Faults (a timeout, a cut connection, a 5xx) are the host's. `webhookRequest` builds a delivery signed as Column documents.
 */
import { createHmac } from 'node:crypto'
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export const WINDOW_MS = 30 * 86_400_000
export const abilities: Abilities = {
  lookupByReference: true, idempotency: { supported: true, windowMs: WINDOW_MS }, refunds: false, partFills: false, webhooks: true, statements: true, retentionMs: null,
  source: [
    { url: 'https://docs.column.com/markdown/working-with-the-api/idempotency.md', readOn: '2026-12-10' },
    { url: 'https://docs.column.com/markdown/working-with-the-api/authentication.md', readOn: '2026-12-10' },
    { url: 'https://docs.column.com/markdown/ach/notifications-and-states.md', readOn: '2026-12-10' },
    { url: 'https://docs.column.com/markdown/realtime.md', readOn: '2026-12-10' },
    { url: 'https://docs.column.com/markdown/working-with-the-api/events-and-webhooks.md', readOn: '2026-12-10' },
    { url: 'https://docs.column.com/markdown/working-with-the-api/pagination.md', readOn: '2026-12-10' },
    { url: 'https://docs.column.com/openapi.json', readOn: '2026-12-10' },
  ],
}
export const SIM_KEY = 'test_simulator0000000000000001'
export const BANK_ACCOUNT = 'bacc_simulatedaccount1'
const RETURNS: Readonly<Record<string, string>> = { RETURN_NSF: 'R01', RETURN_ACCOUNT_CLOSED: 'R02', RETURN_STOP_PAYMENT: 'R08', RETURN_UNAUTH: 'R29' }

type Obj = Record<string, unknown>
export interface ColumnSim extends SimProvider {
  /** The one sandbox key this simulator accepts (a `test_` key, as Column's sandbox keys are). */
  key: string
  /** Cents on the bank account. */
  balance: number
  transfers: Obj[]
  activities: Obj[]
  counterparties: Obj[]
  now: () => number
  /** The simulated bank moves a realtime transfer on: initiated, pending, accepted, completed. */
  advanceRealtime(id: string, to: 'pending' | 'accepted' | 'completed' | 'rejected'): void
  /** What Column would POST to a webhook endpoint with this secret. */
  webhookRequest(event: { id: string; type: string; data: Obj }, secret: string): { headers: Record<string, string>; body: string }
}

const json = (status: number, o: unknown): SimResponse => ({ status, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(o) })
const err = (status: number, type: string, code: string, message: string): SimResponse => json(status, { type, code, message, documentation_url: 'https://docs.column.com/markdown/working-with-the-api/errors.md', details: null })

export function simulator(o: { now?: () => number } = {}): ColumnSim {
  let n = 0
  const idem = new Map<string, { at: number; id: string }>()
  const id = (p: string): string => `${p}_${(++n).toString(36).padStart(4, '0')}simulated${n}`
  const iso = (t: number): string => new Date(t).toISOString().replace(/\.\d+Z$/, 'Z')
  const post = (amount: number, tx: string, type: string, description: string): void => { s.activities.push({ activity_line_item_id: id('lent'), amount, running_balance: s.balance, settlement_date: iso(s.now()), transaction_id: tx, type, description, currency_code: 'USD', bank_account_id: BANK_ACCOUNT }) }
  const s: ColumnSim = {
    id: 'column-bank', abilities, key: SIM_KEY, balance: 0, transfers: [], activities: [], counterparties: [], now: o.now ?? Date.now,
    reset() { s.balance = 0; s.transfers.length = 0; s.activities.length = 0; s.counterparties.length = 0; idem.clear(); n = 0 },
    advanceRealtime(tid, to) { const t = s.transfers.find((x) => x.id === tid); if (t) { t.status = to; t.updated_at = iso(s.now()) } },
    webhookRequest: (event, secret) => { const body = JSON.stringify({ id: event.id, created_at: iso(s.now()), type: event.type, data: event.data }); return { headers: { 'column-signature': createHmac('sha256', secret).update(body).digest('hex'), 'content-type': 'application/json', 'webhook-endpoint-id': 'wbhk_simulated' }, body } },
    handle(req: SimRequest): SimResponse {
      const auth = req.headers.authorization
      const pw = auth?.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString('utf8') : ''
      if (pw !== `:${s.key}`) return err(401, 'authentication_error', 'invalid_api_key', 'No valid API key provided.')
      let b: Obj = {}
      if (req.method === 'POST' && req.body.length) { try { const x = JSON.parse(req.body.toString('utf8')) as unknown; if (typeof x !== 'object' || x === null || Array.isArray(x)) throw new Error('shape'); b = x as Obj } catch { return err(400, 'validation_error', 'invalid_json', 'The request body is not valid JSON.') } }
      const bad = (what: string): SimResponse => err(400, 'validation_error', 'invalid_parameter', `Invalid ${what}.`)
      const m = req.method, p = req.path
      const key = typeof req.headers['idempotency-key'] === 'string' ? (req.headers['idempotency-key'] as string) : null
      if (key !== null && !/^[\x20-\x7e]{1,255}$/.test(key)) return bad('Idempotency-Key')
      const replay = (): SimResponse | null => {
        if (key === null) return null
        const have = idem.get(`${m} ${p} ${key}`)
        if (!have || s.now() - have.at > WINDOW_MS) return null
        return json(200, s.transfers.find((t) => t.id === have.id) ?? {})
      }
      const remember = (tid: string): void => { if (key !== null) idem.set(`${m} ${p} ${key}`, { at: s.now(), id: tid }) }
      const cp = (c: Obj | undefined): { ok: Obj } | { bad: SimResponse } => {
        if (c === undefined) return { bad: bad('counterparty') }
        if (typeof c.routing_number !== 'string' || !/^\d{9}$/.test(c.routing_number) || typeof c.account_number !== 'string' || !/^\d{4,17}$/.test(c.account_number)) return { bad: bad('counterparty routing or account number') }
        const o2: Obj = { id: id('cpty'), routing_number: c.routing_number, account_number: c.account_number, name: typeof c.name === 'string' ? c.name : null, created_at: iso(s.now()) }
        s.counterparties.push(o2); return { ok: o2 }
      }
      if (m === 'POST' && p === '/counterparties') { const r = cp(b); return 'bad' in r ? r.bad : json(200, r.ok) }
      if (m === 'POST' && /^\/bank-accounts\/bacc_[A-Za-z0-9]+\/account-numbers$/.test(p)) {
        const bank = p.split('/')[2]!
        if (bank !== BANK_ACCOUNT) return err(404, 'bank_account_error', 'bank_account_not_found', 'Bank account does not exist on this platform.')
        const have = replay(); if (have) return have
        const t: Obj = { id: id('acno'), bank_account_id: bank, account_number: String(100000000000 + n * 7919).slice(0, 12), routing_number: '121145349', description: b.description ?? null, created_at: iso(s.now()) }
        s.transfers.push(t); remember(String(t.id)); return json(200, t)
      }
      const create = (kind: 'ach' | 'realtime'): SimResponse => {
        const have = replay(); if (have) return have
        if (b.bank_account_id !== BANK_ACCOUNT) return err(404, 'bank_account_error', 'bank_account_not_found', 'Bank account does not exist on this platform.')
        if (!Number.isSafeInteger(b.amount) || (b.amount as number) <= 0) return bad('amount')
        if (b.currency_code !== 'USD') return err(400, 'validation_error', 'currency_not_supported', 'Currency is not supported.')
        let cpty: Obj | undefined
        if (typeof b.counterparty_id === 'string') { cpty = s.counterparties.find((c) => c.id === b.counterparty_id); if (!cpty) return err(404, 'transfer_error', 'counterparty_not_found', 'Counterparty does not exist.') }
        else if (kind === 'ach' && b.counterparty !== undefined) { const r = cp(b.counterparty as Obj); if ('bad' in r) return r.bad; cpty = r.ok }
        else return bad('counterparty')
        const amount = b.amount as number
        const type = kind === 'ach' ? b.type : 'CREDIT'
        if (kind === 'ach' && type !== 'CREDIT' && type !== 'DEBIT') return bad('type')
        if (kind === 'ach' && !['CCD', 'CTX', 'CIE', 'PPD', 'TEL', 'WEB'].includes(String(b.entry_class_code))) return bad('entry_class_code')
        if (type === 'CREDIT') { if (s.balance < amount) return err(400, 'transfer_error', 'insufficient_balance', 'The bank account has an insufficient balance.'); s.balance -= amount }
        const t: Obj = kind === 'ach'
          ? { id: id('acht'), bank_account_id: b.bank_account_id, counterparty_id: cpty.id, amount, currency_code: 'USD', type, entry_class_code: b.entry_class_code, description: b.description ?? null, receiver_name: b.receiver_name ?? null, effective_on: b.effective_date ?? null, is_incoming: false, status: 'INITIATED', idempotency_key: key, return_details: [], created_at: iso(s.now()), initiated_at: iso(s.now()) }
          : { id: id('rttr'), bank_account_id: b.bank_account_id, counterparty_id: cpty.id, amount, currency_code: 'USD', description: b.description ?? null, is_incoming: false, status: 'initiated', idempotency_key: key, created_at: iso(s.now()), initiated_at: iso(s.now()) }
        s.transfers.push(t); remember(String(t.id)); if (type === 'CREDIT') post(-amount, String(t.id), kind === 'ach' ? 'ACH' : 'Realtime', `${kind === 'ach' ? 'ACH' : 'Realtime'} credit`); return json(200, t)
      }
      if (m === 'POST' && p === '/transfers/ach') return create('ach')
      if (m === 'POST' && p === '/transfers/realtime') return create('realtime')
      if (m === 'GET' && (p === '/transfers/ach' || p === '/transfers/realtime')) {
        const want = p === '/transfers/ach' ? 'acht_' : 'rttr_'
        const limit = req.query.has('limit') ? Number(req.query.get('limit')) : 10
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) return bad('limit')
        if (req.query.get('bank_account_id') !== BANK_ACCOUNT && req.query.has('bank_account_id')) return err(404, 'bank_account_error', 'bank_account_not_found', 'Bank account does not exist on this platform.')
        const gte = req.query.has('created.gte') ? Date.parse(req.query.get('created.gte')!) : null
        if (gte !== null && !Number.isFinite(gte)) return bad('created.gte')
        const all = s.transfers.filter((t) => String(t.id).startsWith(want) && (gte === null || Date.parse(String(t.created_at)) >= gte)).reverse()
        const after = req.query.get('starting_after')
        let from = 0
        if (after) { const i = all.findIndex((t) => t.id === after); if (i < 0) return bad('starting_after'); from = i + 1 }
        const page = all.slice(from, from + limit)
        return json(200, { transfers: page, has_more: from + limit < all.length })
      }
      const act = /^\/bank-accounts\/(bacc_[A-Za-z0-9]+)\/activities$/.exec(p)
      if (m === 'GET' && act) {
        if (act[1] !== BANK_ACCOUNT) return err(404, 'bank_account_error', 'bank_account_not_found', 'Bank account does not exist on this platform.')
        const limit = req.query.has('limit') ? Number(req.query.get('limit')) : 10
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) return bad('limit')
        const t = (k: string): number | null => (req.query.has(k) ? Date.parse(req.query.get(k)!) : null)
        const [gte, gt, lt, lte] = [t('effective_at_gte'), t('effective_at_gt'), t('effective_at_lt'), t('effective_at_lte')]
        if ([gte, gt, lt, lte].some((x) => x !== null && !Number.isFinite(x)) || (gte !== null && gt !== null) || (lt !== null && lte !== null)) return bad('effective_at')
        const all = s.activities.filter((a) => { const at = Date.parse(String(a.settlement_date)); return (gte === null || at >= gte) && (gt === null || at > gt) && (lt === null || at < lt) && (lte === null || at <= lte) }).reverse()
        const after = req.query.get('starting_after'); let from = 0
        if (after) { const i = all.findIndex((a) => a.activity_line_item_id === after); if (i < 0) return bad('starting_after'); from = i + 1 }
        return json(200, { activity_line_items: all.slice(from, from + limit), has_more: from + limit < all.length })
      }
      const can = /^\/transfers\/(ach|realtime)\/((?:acht|rttr)_[A-Za-z0-9]+)\/cancel$/.exec(p)
      if (m === 'POST' && can) {
        const t = s.transfers.find((x) => x.id === can[2]); if (!t) return err(404, 'transfer_error', 'transfer_not_found', 'Transfer does not exist.')
        if (t.status !== 'INITIATED' && t.status !== 'initiated') return err(400, 'transfer_error', 'cancellation_not_allowed', 'Your request to cancel an outgoing transfer is invalid.')
        t.status = can[1] === 'ach' ? 'CANCELED' : 'canceled'
        if (t.type === 'CREDIT' || can[1] === 'realtime') { s.balance += t.amount as number; post(t.amount as number, String(t.id), can[1] === 'ach' ? 'ACH' : 'Realtime', 'Transfer canceled') }
        return json(200, t)
      }
      const one = /^\/transfers\/(ach|realtime)\/((?:acht|rttr)_[A-Za-z0-9]+)$/.exec(p)
      if (m === 'GET' && one) { const t = s.transfers.find((x) => x.id === one[2]); return t ? json(200, t) : err(404, 'transfer_error', 'transfer_not_found', 'Transfer does not exist.') }
      if (m === 'POST' && p === '/simulate/transfers/ach/settle') {
        let k = 0
        for (const t of s.transfers) {
          if (!String(t.id).startsWith('acht_') || t.is_incoming || ['SETTLED', 'RETURNED', 'CANCELED'].includes(String(t.status))) continue
          const code = RETURNS[String(t.receiver_name)]
          if (code) { t.status = 'RETURNED'; t.return_details = [{ return_code: code }]; if (t.type === 'CREDIT') { s.balance += t.amount as number; post(t.amount as number, String(t.id), 'ACH', 'ACH return') } } else { t.status = 'SETTLED'; if (t.type === 'DEBIT') { s.balance += t.amount as number; post(t.amount as number, String(t.id), 'ACH', 'ACH debit settled') } }
          k++
        }
        return json(200, { settled: k })
      }
      if (m === 'POST' && p === '/simulate/receive-wire') { s.balance += Number(b.amount) || 0; post(Number(b.amount) || 0, id('wire'), 'Wire', 'Incoming wire'); return json(200, { ok: true }) }
      return err(404, 'validation_error', 'not_found', 'Not found.')
    },
  }
  return s
}
