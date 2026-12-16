/**
 * Column (a US national bank with a developer API) behind the Pay-in and pay-out port, for the United States: ACH and, through Column's Realtime
 * transfers, FedNow (Column routes each transfer over FedNow or RTP itself). Chosen because it publishes its whole specification (an OpenAPI 3.1
 * document and Markdown pages), gives a self-serve sandbox on the same host with a `test_` key, and honours an idempotency key.
 *
 * Read 10 Dec 2026 (all on https://docs.column.com):
 *   Authentication  /markdown/working-with-the-api/authentication.md   Basic auth, empty user name, the key as password; keys `test_` (sandbox) and `live_`
 *   Idempotency     /markdown/working-with-the-api/idempotency.md      `Idempotency-Key` header on POST /transfers/ach and /transfers/realtime and others;
 *                                                                     the first result is returned for a repeat; "Column reserves the right to expire
 *                                                                     idempotency keys after 30 days"; 255 printable ASCII characters
 *   Errors          /markdown/working-with-the-api/errors.md           400 request or situational, 401, 403, 404, 408, 429 (back off and retry), 5xx; the body
 *                                                                     has type, code, message, documentation_url, details
 *   ACH             /markdown/ach/notifications-and-states.md and /markdown/ach/timing.md and openapi.json (POST /transfers/ach, GET /transfers/ach/{id};
 *                                                                     amount in cents, type CREDIT or DEBIT, entry_class_code CCD CTX CIE PPD TEL WEB,
 *                                                                     counterparty_id or an inline counterparty, `idempotency_key` echoed on the object)
 *   Realtime        /markdown/realtime.md and openapi.json (POST /transfers/realtime, GET /transfers/realtime/{id}; counterparty_id required; limit $10,000,000)
 *   Sandbox         /markdown/guides/sandbox-and-testing.md            same host as production; `/simulate/transfers/ach/settle`; `receiver_name` magic values
 *                                                                     (RETURN_NSF R01, RETURN_ACCOUNT_CLOSED R02, RETURN_STOP_PAYMENT R08, RETURN_UNAUTH R29)
 *   Webhooks        /markdown/working-with-the-api/events-and-webhooks.md  (see ./hook.ts)
 *
 * Lookup by QED's reference: Column has no filter for it, but every transfer object echoes the `idempotency_key` it was created with and the list calls
 * (GET /transfers/ach and /transfers/realtime: bank_account_id, created.gte, limit up to 100, starting_after, `has_more`) return the newest first. So the
 * lookup reads the newest transfers of the household's bank account since the idempotency window opened, up to LOOKUP_PAGES pages of 100 per rail, and
 * matches the echoed key. A scan that ends with more pages unread is a failed lookup (it throws), never a "definite not found".
 *
 * Statement: GET /bank-accounts/{id}/activities (openapi.json, "each line item is one posting to the account, as it would appear on a bank statement, with the
 * account's running balance after it": signed `amount`, `running_balance`, `settlement_date`, `transaction_id` = the transfer's id). A line's QED reference is the
 * `idempotency_key` of the transfer it names (read once per transfer); a rolled-up batch line (`tbat_`) has none and carries its batch id. Days are UTC days (the
 * endpoint filters by timestamp). More than STATEMENT_PAGES pages of 100 is a failed read, never a short statement.
 *
 * What it does NOT have, so its flags say so: no payee-name check; no
 * refund (an ACH reversal is for an erroneous entry, not a customer refund, and is not used); no statement call this lane could read as a stable shape
 * (the settlement reports are asynchronous files and are not used: the activities list is the statement). Test and live share ONE host: the key's prefix is the
 * proof of environment (ADR-1 A1), and a key of neither form is refused.
 */
import { CallFailure, isIdempotencyKey, type Abilities, type Keyed, type Party, type Resolved } from '../../ports/common.ts'
import type { Payment, PaymentRequest, PaymentsPort, Rail } from '../../ports/payments.ts'
import type { Statement, StatementLine, StatementPort } from '../../ports/statement.ts'
import { mapProviderState } from '../../ports/states.ts'
import { basic, fiatAmount, jsonCall, minorFor, optStr, str, refOfResult } from '../banking-support.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from '../types.ts'

export const COLUMN_HOST = 'https://api.column.com'
export const COLUMN_IDEMPOTENCY_WINDOW_MS = 30 * 86_400_000
/** The key the simulator accepts when the caller gives none (paper mode and tests). */
export const COLUMN_SIM_KEY = 'test_simulator0000000000000001'

export const abilities: Abilities = {
  lookupByReference: true, idempotency: { supported: true, windowMs: COLUMN_IDEMPOTENCY_WINDOW_MS }, refunds: false, partFills: false, webhooks: true, statements: true, retentionMs: null,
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
/** The newest transfers read, per rail, when looking one up by QED's key: more than this and the answer is "could not be asked", never "not found". */
export const LOOKUP_PAGES = 5
/** The most pages of 100 activities one statement reads. */
export const STATEMENT_PAGES = 20

export function proveCredential(secret: string): 'test' | 'live' | 'unknown' {
  if (/^test_[A-Za-z0-9]{16,}$/.test(secret)) return 'test'
  if (/^live_[A-Za-z0-9]{16,}$/.test(secret)) return 'live'
  return 'unknown'
}

/** Column's ACH states as the states of QED's payment machine. A state not named here is `unknown` with an alert. */
export const ACH_STATES: Readonly<Record<string, string>> = {
  INITIATED: 'created', PRE_REVIEW: 'created', HOLD: 'created', SCHEDULED: 'created', MANUAL_REVIEW: 'created', MANUAL_REVIEW_APPROVED: 'created',
  PENDING_SUBMISSION: 'submitted', SUBMITTED: 'submitted', SETTLED: 'settled', COMPLETED: 'settled', CANCELED: 'failed', RETURNED: 'returned', PENDING_RETURN: 'returned',
}
export const REALTIME_STATES: Readonly<Record<string, string>> = {
  pre_review: 'created', hold: 'created', initiated: 'created', manual_review: 'created', manual_review_approved: 'created',
  pending: 'submitted', accepted: 'settled', completed: 'settled', canceled: 'failed', rejected: 'failed', blocked: 'failed', manual_review_rejected: 'failed',
}

const ROUTING = /^\d{9}$/, ACCOUNT = /^\d{4,17}$/
const COUNTERPARTY = /^cpty_[A-Za-z0-9]+$/

export function createColumn(ctx: AdapterContext): AdapterInstance {
  const key = ctx.secret ?? COLUMN_SIM_KEY
  const headers = (k?: string): Record<string, string> => ({ authorization: basic('', key), accept: 'application/json', 'content-type': 'application/json', ...(k ? { 'idempotency-key': k } : {}) })
  const bankAccountId = (): string => { const b = ctx.settings.bankAccountId; if (!b || !/^bacc_[A-Za-z0-9]+$/.test(b)) throw new CallFailure('refused', 'No Column bank account is set for this household.'); return b }
  const call = (method: string, path: string, body?: unknown, k?: string) => jsonCall(ctx.transport, 'Column', `${ctx.baseUrl}${path}`, { method, headers: headers(k), ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

  const toPayment = (o: Record<string, unknown>, rail: Rail): Payment => {
    const raw = str(o, 'status', 'Column')
    const m = mapProviderState('payment', rail === 'ach' ? ACH_STATES : REALTIME_STATES, rail === 'ach' ? raw : raw.toLowerCase())
    const amt = o.amount, cur = o.currency_code
    if (typeof amt !== 'number' || !Number.isSafeInteger(amt) || typeof cur !== 'string') throw new CallFailure('in-doubt', 'Column\'s transfer has no exact amount: it may have acted.')
    const reason = optStr(o, 'rejection_code_description') ?? (Array.isArray(o.return_details) && o.return_details.length ? 'returned by the receiving bank' : null)
    return { paymentId: str(o, 'id', 'Column'), qedReference: optStr(o, 'idempotency_key') ?? '', state: m.state as Payment['state'], rail, amount: fiatAmount(cur, amt), reason }
  }
  const counterparty = (p: Party): { id: string } | { inline: Record<string, unknown> } => {
    if (COUNTERPARTY.test(p.accountRef)) return { id: p.accountRef }
    const [routing, account, ...rest] = p.accountRef.split(':')
    if (rest.length || !routing || !account || !ROUTING.test(routing) || !ACCOUNT.test(account)) throw new CallFailure('refused', 'A US payee is a Column counterparty id, or "<9-digit routing number>:<account number>".')
    return { inline: { routing_number: routing, account_number: account, account_type: 'checking', name: p.name.slice(0, 127) } }
  }
  const sendAch = async (req: Keyed<Resolved<PaymentRequest>>, type: 'CREDIT' | 'DEBIT'): Promise<Payment> => {
    if (req.rail !== 'ach') throw new CallFailure('refused', `Column's ${type === 'CREDIT' ? 'payout' : 'collection'} here is an ACH transfer; ${req.rail} is not offered for it.`)
    const cp = counterparty(req.payee)
    const body: Record<string, unknown> = {
      bank_account_id: bankAccountId(), amount: minorFor(req.amount, 'USD'), currency_code: 'USD', type, entry_class_code: type === 'CREDIT' ? 'PPD' : 'WEB',
      description: req.idempotencyKey, receiver_name: req.payee.name.slice(0, 22),
      ...('id' in cp ? { counterparty_id: cp.id } : { counterparty: cp.inline }), ...(req.valueDate ? { effective_date: req.valueDate } : {}),
    }
    return toPayment((await call('POST', '/transfers/ach', body, req.idempotencyKey)).body, 'ach')
  }
  const port: PaymentsPort = {
    payout: async (req) => {
      if (req.rail === 'ach') return sendAch(req, 'CREDIT')
      if (req.rail !== 'fednow') throw new CallFailure('refused', `Column offers ACH and FedNow here; ${req.rail} is not offered.`)
      const amount = minorFor(req.amount, 'USD')
      const cp = counterparty(req.payee)
      let id: string
      if ('id' in cp) id = cp.id
      else id = str((await call('POST', '/counterparties', cp.inline)).body, 'id', 'Column')   // a counterparty record holds no money; Column lists no idempotency for it
      return toPayment((await call('POST', '/transfers/realtime', { bank_account_id: bankAccountId(), counterparty_id: id, amount, currency_code: 'USD', description: req.idempotencyKey }, req.idempotencyKey)).body, 'fednow')
    },
    // Refused until both exist (US-017, Nacha WEB debit rules: https://www.nacha.org/rules/supplementing-fraud-detection-standards-web-debits): a stored, signed authorisation
    // for the debit and a validation of the account before first use. Neither is built, so an ACH debit of a person's account is never made from a typed routing number.
    collect: async () => { throw new CallFailure('refused', 'An ACH debit needs a stored authorisation and a validated account first (US-017): neither exists yet, so no collection is made.') },
    async cancel(req) {   // documented: an ACH can be cancelled "any time between your API call and its submission to the Federal Reserve"; a realtime transfer has its own cancel
      const id = req.paymentId
      const path = /^acht_[A-Za-z0-9]+$/.test(id) ? `/transfers/ach/${id}/cancel` : /^rttr_[A-Za-z0-9]+$/.test(id) ? `/transfers/realtime/${id}/cancel` : null
      if (!path) throw new CallFailure('refused', 'That is not a Column transfer id.')
      await call('POST', path, undefined, req.idempotencyKey)
      return port.getPayment(id)
    },
    refund: async () => { throw new CallFailure('refused', 'Column has no customer refund call here: a refund is a new payout, approved as one.') },
    createVirtualAccount: async (req) => {
      if (req.currency !== 'USD') throw new CallFailure('refused', 'Column account numbers are US dollar account numbers.')
      const o = (await call('POST', `/bank-accounts/${bankAccountId()}/account-numbers`, { description: req.idempotencyKey.slice(0, 255) }, req.idempotencyKey)).body
      const n = str(o, 'account_number', 'Column')
      return { accountRef: str(o, 'id', 'Column'), displayNumber: `${'•'.repeat(Math.max(0, n.length - 4))}${n.slice(-4)}` }
    },
    checkPayeeName: async () => ({ match: 'unavailable', registeredName: null }),
    getPayment: async (id) => {
      if (/^acht_[A-Za-z0-9]+$/.test(id)) return toPayment((await call('GET', `/transfers/ach/${id}`)).body, 'ach')
      if (/^rttr_[A-Za-z0-9]+$/.test(id)) return toPayment((await call('GET', `/transfers/realtime/${id}`)).body, 'fednow')
      throw new CallFailure('refused', 'That is not a Column transfer id.')
    },
    lookupByReference: async (ref) => { const f = await find(ref); return f ? (f.outcome as Payment) : null },
  }
  /** Newest first, since the window opened; the transfer carrying QED's key, or null when ALL of it was read and none does. */
  async function find(key: string): Promise<{ providerRef: string; outcome: unknown } | null> {
    const since = new Date(ctx.now() - COLUMN_IDEMPOTENCY_WINDOW_MS).toISOString().replace(/\.\d+Z$/, 'Z')
    for (const [path, rail] of [['/transfers/ach', 'ach'], ['/transfers/realtime', 'fednow']] as const) {
      let after: string | null = null
      for (let page = 0; ; page++) {
        const q = new URLSearchParams({ bank_account_id: bankAccountId(), 'created.gte': since, limit: '100' })
        if (after) q.set('starting_after', after)
        const b = (await call('GET', `${path}?${q}`)).body
        const list = b.transfers
        if (!Array.isArray(list) || typeof b.has_more !== 'boolean') throw new CallFailure('in-doubt', 'Column\'s list was not the documented shape.')
        for (const t of list) if (typeof t === 'object' && t !== null && (t as Record<string, unknown>).idempotency_key === key) { const p = toPayment(t as Record<string, unknown>, rail); return { providerRef: p.paymentId, outcome: p } }
        if (!b.has_more) break
        if (page + 1 >= LOOKUP_PAGES || list.length === 0) throw new CallFailure('in-doubt', 'Column has more recent transfers than one lookup reads: it cannot say the transfer is absent.')
        after = str(list[list.length - 1] as Record<string, unknown>, 'id', 'Column')
      }
    }
    return null
  }
  const DAY = /^\d{4}-\d{2}-\d{2}$/
  const nextDay = (d: string): string => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
  const statement: StatementPort = {
    async fetchStatement(q) {
      if (!DAY.test(q.from) || !DAY.test(q.to) || q.from > q.to) throw new CallFailure('refused', 'A statement is two dates, from not after to.')
      if (q.account !== bankAccountId()) throw new CallFailure('refused', 'That is not this household\'s Column bank account.')
      const gte = `${q.from}T00:00:00Z`, lt = `${nextDay(q.to)}T00:00:00Z`
      type Item = { id: string; amount: number; running: number; at: string; tx: string | null; type: string; description: string }
      const items: Item[] = []
      let after: string | null = null
      for (let page = 0; ; page++) {
        const qs = new URLSearchParams({ effective_at_gte: gte, effective_at_lt: lt, limit: '100' }); if (after) qs.set('starting_after', after)
        const b = (await call('GET', `/bank-accounts/${q.account}/activities?${qs}`)).body
        const list = b.activity_line_items
        if (!Array.isArray(list) || typeof b.has_more !== 'boolean') throw new CallFailure('in-doubt', 'Column\'s activities were not the documented shape.')
        for (const x of list as Record<string, unknown>[]) {
          if (!Number.isSafeInteger(x.amount) || !Number.isSafeInteger(x.running_balance) || typeof x.settlement_date !== 'string') throw new CallFailure('in-doubt', 'A Column activity has no exact amount or date.')
          if (x.currency_code !== undefined && x.currency_code !== 'USD') throw new CallFailure('refused', 'This statement is in US dollars only.')
          items.push({ id: str(x, 'activity_line_item_id', 'Column'), amount: x.amount as number, running: x.running_balance as number, at: x.settlement_date, tx: optStr(x, 'transaction_id'), type: optStr(x, 'type') ?? '', description: (optStr(x, 'description') ?? '').slice(0, 200) })
        }
        if (!b.has_more) break
        if (page + 1 >= STATEMENT_PAGES || list.length === 0) throw new CallFailure('in-doubt', 'The statement has more lines than one read takes: it is not given short.')
        after = items[items.length - 1]!.id
      }
      items.reverse()   // oldest first
      let opening: number
      if (items.length) opening = items[0]!.running - items[0]!.amount
      else {
        // no line in the range: the balance AFTER the last posting before it. A well-formed answer with NO earlier posting is an account that never had one (zero); anything
        // else that is not an exact balance is a refusal, never an opening at zero.
        const b = (await call('GET', `/bank-accounts/${q.account}/activities?${new URLSearchParams({ effective_at_lt: gte, limit: '1' })}`)).body
        if (!Array.isArray(b.activity_line_items) || typeof b.has_more !== 'boolean') throw new CallFailure('in-doubt', 'Column\'s earlier balance was not in the documented shape: no opening balance is guessed.')
        const prev = b.activity_line_items[0] as Record<string, unknown> | undefined
        if (prev === undefined) opening = 0
        else if (Number.isSafeInteger(prev.running_balance)) opening = prev.running_balance as number
        else throw new CallFailure('in-doubt', 'Column\'s earlier balance is not an exact number: no opening balance is guessed.')
      }
      /** What each of our own transfers is: its QED key and whether it is one of OUR outgoing credits. A line that undoes one is a RETURN. */
      const refs = new Map<string, { key: string | null; outCredit: boolean }>()
      const detail = async (tx: string | null): Promise<{ key: string | null; outCredit: boolean }> => {
        if (!tx) return { key: null, outCredit: false }
        const have = refs.get(tx); if (have) return have
        const path = tx.startsWith('acht_') ? `/transfers/ach/${tx}` : tx.startsWith('rttr_') ? `/transfers/realtime/${tx}` : null
        let d = { key: null as string | null, outCredit: false }
        if (path) { const o = (await call('GET', path)).body; const k0 = optStr(o, 'idempotency_key'); d = { key: k0 && isIdempotencyKey(k0) ? k0 : null, outCredit: o.is_incoming === false && (path.includes('/realtime/') || o.type === 'CREDIT') } }
        refs.set(tx, d); return d
      }
      const lines: StatementLine[] = []
      for (const it of items) {
        if (it.amount === 0) continue
        const day = it.at.slice(0, 10), d = await detail(it.tx)
        // A credit back on one of our own outgoing credits is a RETURN (or a reversal): it is NOT the payout, so it carries no QED key (a matcher that finds a payout by its key
        // must never find the payout in its return). The key stays in the words, for a person.
        const isReturn = d.outCredit && it.amount > 0
        lines.push({ reference: it.tx ?? it.id, qedReference: isReturn ? null : d.key, batchId: it.tx?.startsWith('tbat_') ? it.tx : null, postedOn: day, valueDate: day, direction: it.amount > 0 ? 'in' : 'out', amount: fiatAmount('USD', Math.abs(it.amount)), fee: null, description: isReturn ? `Return of ${d.key ?? it.tx}` : it.description })
      }
      const closing = items.length ? items[items.length - 1]!.running : opening
      return { providerStatementId: `column:${q.account}:${q.from}:${q.to}`, account: q.account, from: q.from, to: q.to, opening: fiatAmount('USD', opening), closing: fiatAmount('USD', closing), lines } satisfies Statement
    },
  }
  return {
    ports: { payments: port, statement },
    refOf: refOfResult,
    async lookup(portId, operation, k) {
      if (portId !== 'payments' || (operation !== 'payout' && operation !== 'collect')) throw new CallFailure('refused', `Column cannot be asked for a ${operation}.`)
      return find(k)
    },
  }
}

export const adapter: AdapterModule = {
  id: 'column-bank', name: 'Column (US bank: ACH and FedNow)', ports: ['payments', 'statement'], abilities, proveCredential,
  flavours: {
    simulator: { path: '/column-bank' },
    'test-environment': { baseUrl: COLUMN_HOST, hosts: ['api.column.com'], credential: 'required' },
    live: { baseUrl: COLUMN_HOST, hosts: ['api.column.com'], credential: 'required' },
  },
  create: createColumn,
}
