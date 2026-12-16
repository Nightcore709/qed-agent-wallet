/**
 * Recordings of real test-environment replies (R17, ADR-3 section 8 and amendment A5). When a conformance run happens against a provider's REAL test
 * environment (the owner's key is in ~/.qed/r17-sandbox.env), its replies are recorded so that the simulator can be compared with them. A recorded reply
 * NEVER enters the repository. This module is the gate every recording passes:
 *
 *   1. an ALLOW-LIST of the fields each port's schema names: a reply is rebuilt from those fields only; anything else (a token, an address, a name, a
 *      provider's internal id) is not removed by hand, it is never copied;
 *   2. a SECRET SCAN over what is left (and over every string value): keys, tokens, private-key blocks, email addresses, card and account numbers, phone
 *      numbers, and any configured secret's own value. A finding refuses the recording;
 *   3. the file is written OUTSIDE the repository only: a path inside it is refused, and server/recordings.test.ts scans the repository for a recording.
 */
import { TEST_MERCHANTS } from './ports/card.ts'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The field names each port's results carry (the fields of its types in server/ports/<port>.ts). Any other field is dropped. */
export const FIELD_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
  identity: ['checkId', 'redirectUrl', 'state', 'tier'],
  screening: ['screeningId', 'outcome', 'listsVersion', 'screenedAt', 'watchId'],
  'bank-link': ['consentId', 'redirectUrl', 'state', 'accountRef', 'institution', 'currency', 'available', 'asOf'],
  payments: ['paymentId', 'qedReference', 'state', 'rail', 'amount', 'instrument', 'exponent', 'minor', 'reason', 'match', 'accountRef'],
  mandate: ['mandateId', 'state', 'redirectUrl', 'debitId', 'noticeId', 'amount', 'instrument', 'exponent', 'minor'],
  'cross-border': ['quoteId', 'send', 'receive', 'fee', 'rate', 'expiresAt', 'paymentId', 'state', 'expectedValueDate', 'instrument', 'exponent', 'minor'],
  card: ['cardId', 'last4', 'state', 'kind', 'spendLimit', 'spendLimitPeriod', 'cardholderId', 'accountRef', 'authorisationId', 'amount', 'merchant', 'declineReason', 'at', 'challengeId', 'expiresAt', 'disputeId', 'reason', 'filedAt', 'resolution', 'tokenId', 'wallet', 'instrument', 'exponent', 'minor'],
  broker: ['orderId', 'state', 'fills', 'fillId', 'quantity', 'price', 'fee', 'at', 'reason', 'instrument', 'exponent', 'minor', 'noteId', 'issuedOn', 'costBasis'],
  exchange: ['quoteId', 'sell', 'buy', 'rate', 'referenceRate', 'spreadBps', 'fee', 'expiresAt', 'fillId', 'sold', 'bought', 'at', 'instrument', 'exponent', 'minor'],
  'market-data': ['provider', 'base', 'date', 'rates', 'attribution', 'text', 'url', 'price', 'sourceTime', 'status', 'condition'],
  escrow: ['escrowId', 'state', 'amount', 'instrument', 'exponent', 'minor'],
  'paid-services': ['service', 'price', 'quoteId', 'expiresAt', 'paymentId', 'state', 'receiptRef', 'instrument', 'exponent', 'minor'],
  'key-custody': ['keyRef', 'algorithm', 'publicKeyHex', 'signatureHex'],
  message: ['providerRef', 'qedReference', 'status'],
  statement: ['providerStatementId', 'account', 'from', 'to', 'opening', 'closing', 'lines', 'reference', 'qedReference', 'batchId', 'postedOn', 'valueDate', 'direction', 'amount', 'fee', 'instrument', 'exponent', 'minor'],
  'travel-rule': ['recordId', 'state'],
  calendar: ['day', 'name', 'at', 'zone'],
}

/**
 * The REQUEST fields each queued port may carry in an outbox row, each with a VALUE TYPE (R17 rounds 4 and 5). An outbox row is kept for good, so a field that is not named is
 * refused whatever it is called, and a named field takes only values of its type: a person field takes ONLY a `party:` reference; an identifier is checked by its format
 * (and is never a bare number, an e-mail or a phone number); a code or a free-text field is a closed LIST of values per port; an amount is an exact amount. A digit run of
 * six or more inside a list value or a code is refused by construction (a closed list holds no such value); an `id` is a provider-issued identifier of an object (an order, a payment), which may be digits, and carries no @ or space.
 */
export type FieldType = 'party' | 'amount' | 'id' | 'objectref' | 'account' | 'url' | 'date' | 'decimal' | 'currency' | 'hex' | 'hexcontext' | 'int' | 'bool' | 'instrument' | 'terms' | readonly string[]
const ROUTES = ['paper-usd-us', 'paper-eur-sepa', 'paper-gbp-uk', 'paper-aed-ae', 'paper-sgd-sg', 'paper-jpy-jp', 'paper-bhd-bh', 'paper-cny-cn', 'paper-cnh-hk', 'paper-hkd-hk'] as const
const SERVICES = ['sim-alpha', 'sim-beta'] as const
const rails = ['upi', 'imps', 'neft', 'rtgs', 'ach', 'fednow', 'faster-payments', 'sepa', 'sepa-instant'] as const
const PURPOSES = ['rent', 'salary', 'bill', 'family', 'tuition', 'savings', 'investment', 'insurance', 'loan', 'tax', 'gift', 'medical', 'travel', 'shopping', 'other'] as const
const REASONS = ['requested-by-customer', 'duplicate', 'error', 'fraud', 'lost-card', 'stolen-card', 'not-received', 'not-as-described', 'other'] as const
export const REQUEST_TYPES: Readonly<Record<string, Readonly<Record<string, FieldType>>>> = {
  identity: { personRef: 'party', tier: ['basic', 'document', 'document-and-liveness'], returnUrl: 'url', holder: 'party', consent: 'bool', reason: ['account-opening', 'periodic-review', 'income-verification'] },
  screening: { subject: 'party', subjectRef: 'party', lists: ['sanctions', 'pep', 'adverse-media'] },
  'bank-link': { personRef: 'party', scopes: ['accounts', 'balances', 'transactions'], validUntil: 'int', returnUrl: 'url', consentId: 'objectref', dataFrom: 'date', fetchesPerMonth: 'int', dataLifeMonths: 'int', batch: 'int' },
  payments: { rail: rails, amount: 'amount', payee: 'party', purpose: PURPOSES, valueDate: 'date', paymentId: 'objectref', reason: REASONS, personRef: 'party', currency: 'currency' },
  mandate: { payerRef: 'party', maxPerDebit: 'amount', frequency: ['daily', 'weekly', 'monthly', 'yearly', 'as-presented'], startsOn: 'date', endsOn: 'date', returnUrl: 'url', mandateId: 'objectref', amount: 'amount', debitOn: 'date', category: ['standard'], noticeId: 'objectref', terms: 'terms' },
  'cross-border': { account: 'account', send: 'amount', receiveCurrency: 'currency', route: ROUTES, quoteId: 'objectref', amount: 'amount', beneficiary: 'party', purposeCode: ['FAMILY', 'EDU', 'INVEST', 'GIFT', 'SALARY', 'RENT', 'TRAVEL', 'MEDICAL', 'OTHER'], paymentId: 'objectref', reason: REASONS },
  card: { personRef: 'party', details: 'party', detailsHash: 'hex', cardholderId: 'objectref', kind: ['virtual', 'physical'], spendLimit: 'amount', spendLimitPeriod: ['transaction', 'month', 'year', 'ever'], cardId: 'objectref', challengeId: 'objectref', tokenId: 'objectref', wallet: ['apple-pay', 'google-pay', 'samsung-pay'], authorisationId: 'objectref', amount: 'amount', merchant: TEST_MERCHANTS, reason: ['not-recognised', 'not-received', 'not-as-described', 'duplicate', 'wrong-amount', 'cancelled', 'refund-not-processed', 'other'], learnedOn: 'date', returnUrl: 'url' },
  broker: { amount: 'amount', instrument: 'instrument', side: ['buy', 'sell'], quantity: 'decimal', type: ['market', 'limit'], limit: 'amount', orderId: 'objectref', protectiveSale: 'bool', notional: 'amount', maxSlippageBps: 'int', expiresAt: 'int', account: 'account' },
  exchange: { sell: 'amount', buy: 'amount', buyCurrency: 'currency', quoteId: 'objectref', amount: 'amount' },
  escrow: { payerRef: 'party', payeeRef: 'party', amount: 'amount', releaseConditions: ['on-delivery', 'on-approval', 'on-date', 'on-both-signed'], escrowId: 'objectref', payerShare: 'amount', payeeShare: 'amount' },
  'paid-services': { quoteId: 'objectref', mandateRef: 'id', service: SERVICES, amount: 'amount' },
  'key-custody': { keyRef: ['owner-signing-1', 'agent-signing-1'], digestHex: 'hex', messageHex: 'hex', contextHex: 'hexcontext' },
  'travel-rule': { transferRef: 'id', amount: 'amount', originator: 'party', beneficiary: 'party', counterpartyProvider: ['sim-vasp'] },
}
/** The allow-list of names (the same table's keys). */
export const REQUEST_FIELDS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(Object.entries(REQUEST_TYPES).map(([p, t]) => [p, Object.keys(t)]))
const AMOUNT_PARTS = new Set(['instrument', 'exponent', 'minor'])
const PARTY = /^party:prt_[A-Za-z0-9]{8,64}$/ // the form savePartyRecord generates
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{3,63}$/
const URL_RE = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~\/-]*)?$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const DECIMAL = /^\d{1,12}(\.\d{1,8})?$/
/** Whether the text holds a run of 13 to 19 digits that passes the Luhn check: a card number. */
export function luhnRun(v: string): boolean {
  for (const m of v.matchAll(/\d{13,19}/g)) { let s = 0, alt = false; for (let i = m[0].length - 1; i >= 0; i--) { let d = m[0].charCodeAt(i) - 48; if (alt) { d *= 2; if (d > 9) d -= 9 }; s += d; alt = !alt } if (s % 10 === 0) return true }
  return false
}
/** Where the request is checked against QED's own records: a `party:` must be this household's record, an `objectref` a provider reference this household's calls recorded. */
export interface RecordContext { db: { get<T>(sql: string, ...p: (string | number | null)[]): T | undefined }; userId: string; provider: string }
/** A value's problem for its type, or null. */
function valueProblem(type: FieldType, v: unknown): string | null {
  if (Array.isArray(type)) return typeof v === 'string' && (type as readonly string[]).includes(v) ? null : `a value from the closed list (${(type as readonly string[]).slice(0, 4).join(', ')}...)`
  switch (type) {
    case 'party': return typeof v === 'string' && PARTY.test(v) ? null : 'a `party:` reference to a deletable record, never a name or a number'
    case 'id': case 'objectref': return typeof v === 'string' && ID.test(v) && /\d/.test(v) && !/^\d{1,12}$/.test(v) && !luhnRun(v) ? null : 'an identifier of a provider\'s own object (letters, digits and _ . : -, no @ and no spaces; it holds at least one digit, so a word or a name is none; an all-digit id is at least 13 digits and never a Luhn-valid run of 13 to 19 digits, which is a card number)'
    // A provider's account id (R17, review of 12 Dec): a UUID, or an id that starts with a letter and has no digit run of 10 or more, or a plain number of at most 9 digits (a Wise profile id is one).
    // Never a longer all-digit run: that is how a bank account number would reach a permanent row.
    case 'account': return typeof v === 'string' && (UUID.test(v) || (/^[A-Za-z][A-Za-z0-9_.:-]{1,63}$/.test(v) && !/\d{10,}/.test(v)) || /^[1-9]\d{0,8}$/.test(v)) ? null : 'a provider account id: a UUID, an id that starts with a letter, or a number of at most nine digits, never a longer run of digits'
    case 'url': return typeof v === 'string' && URL_RE.test(v) ? null : 'a plain address without a query, a credential or a fragment'
    case 'date': return typeof v === 'string' && DATE.test(v) ? null : 'a date, YYYY-MM-DD'
    case 'decimal': return typeof v === 'string' && DECIMAL.test(v) ? null : 'an exact decimal as text'
    case 'currency': return typeof v === 'string' && /^[A-Z]{3}$/.test(v) ? null : 'a three-letter currency code'
    case 'hex': return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? null : 'a 64-digit hex digest'
    // A custody signature context (FIPS 204, RFC 10073): a fixed protocol label of 0 to 255 bytes, hex. The message that is signed is a 64-digit digest ('hex'), never raw text.
    case 'hexcontext': return typeof v === 'string' && v.length <= 510 && /^(?:[0-9a-f]{2})*$/.test(v) ? null : 'a hex context string of at most 255 bytes'
    case 'instrument': return typeof v === 'string' && /^[A-Za-z][A-Za-z0-9:._-]{0,39}$/.test(v) && !/\d{9,}/.test(v) ? null : 'an instrument id'
    case 'int': return Number.isSafeInteger(v) ? null : 'a whole number'
    case 'bool': return typeof v === 'boolean' ? null : 'true or false'
    case 'terms': {   // the Mandate port's own record of what the owner signed: an amount, two dates, a frequency; nothing else
      const o = v as Record<string, unknown> | null, a = o?.maxPerDebit as Record<string, unknown> | undefined
      const ok = typeof o === 'object' && o !== null && Object.keys(o).sort().join() === 'endsOn,frequency,maxPerDebit,startsOn'
        && typeof a === 'object' && a !== null && Object.keys(a).sort().join() === 'exponent,instrument,minor' && typeof a.minor === 'string' && /^-?\d+$/.test(a.minor) && typeof a.instrument === 'string' && Number.isSafeInteger(a.exponent)
        && typeof o.startsOn === 'string' && DATE.test(o.startsOn) && (o.endsOn === null || (typeof o.endsOn === 'string' && DATE.test(o.endsOn)))
        && ['daily', 'weekly', 'monthly', 'yearly', 'as-presented'].includes(o.frequency as string)
      return ok ? null : 'the terms the owner signed: a maximum amount, a start date, an end date or null, and a frequency'
    }
    case 'amount': return null // checked structurally below
    default: return 'a value of a known type'
  }
}
/** The first request field that is not on the port's list, or whose value is not of its type; null when the request is clean. */
export function requestFieldProblem(port: string, request: unknown, ctx?: RecordContext): string | null {
  const types = REQUEST_TYPES[port]
  if (!types) return `the ${port} port has no request allow-list: nothing of its requests may be kept in an outbox row`
  const walk = (v: unknown, path: string, top: boolean): string | null => {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return top ? 'a request is an object' : null
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const t = types[k]
      if (t === undefined) return `the request field "${path}${k}" is not on the ${port} port's allow-list: an outbox row is kept for good, so it carries only the fields the port names`
      const items = Array.isArray(x) ? x : [x]
      for (const item of items) {
        if (item === null) continue // an absent optional value (a date not set)
        if (t === 'amount') { const o = item as Record<string, unknown>; if (typeof item !== 'object' || Object.keys(o).sort().join() !== 'exponent,instrument,minor' || !Object.keys(o).every((q) => AMOUNT_PARTS.has(q)) || typeof o.minor !== 'string' || !/^-?\d+$/.test(o.minor) || typeof o.instrument !== 'string') return `the request field "${path}${k}" must be an exact amount`; continue }
        const bad = valueProblem(t, item)
        if (bad) return `the request field "${path}${k}" must be ${bad}`
        if (ctx && t === 'party' && !ctx.db.get('SELECT 1 FROM party_records WHERE id = ? AND user_id = ? AND deleted_at IS NULL', String(item).slice('party:'.length), ctx.userId)) return `the request field "${path}${k}" names a record that does not exist for this household: save the person's record first (savePartyRecord)`
        if (ctx && t === 'objectref' && !ctx.db.get('SELECT 1 FROM outbox WHERE user_id = ? AND provider = ? AND provider_ref = ?', ctx.userId, ctx.provider, String(item))) return `the request field "${path}${k}" names an object QED has no record of at ${ctx.provider}: a reference is one QED's own calls recorded`
      }
    }
    return null
  }
  return walk(request, '', true)
}

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json }

/** The reply rebuilt from the port's allow-listed fields, at any depth. A field that is not on the list is not copied. */
export function allowListed(port: string, reply: unknown): Json {
  const allowed = FIELD_ALLOWLIST[port]
  if (!allowed) throw new Error(`There is no allow-list for the ${port} port: nothing of its replies may be recorded.`)
  const keep = new Set(allowed)
  const walk = (v: unknown): Json => {
    if (Array.isArray(v)) return v.map(walk)
    if (typeof v === 'bigint') return v.toString()
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => keep.has(k) || /^[A-Z]{3}$/.test(k) && port === 'market-data').map(([k, x]) => [k, walk(x)]))
    return (v === undefined ? null : v) as Json
  }
  return walk(reply)
}

const PATTERNS: [string, RegExp][] = [
  ['a private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['a bearer or basic credential', /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/],
  ['a provider secret key', /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/],
  ['a cloud access key id', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['a signed token (JWT)', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/],
  ['an email address', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ['a server token (a UUID or a long hex string)', /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{40,}\b/i],
  ['an IBAN', /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/],
  ['a phone number', /(?<![\w.])\+\d[\d ()-]{8,14}\d(?![\w.])/],
  ['a long base64 string', /\b[A-Za-z0-9+/]{40,}={0,2}\b/],
]
const luhn = (digits: string): boolean => { let s = 0, alt = false; for (let i = digits.length - 1; i >= 0; i--) { let d = digits.charCodeAt(i) - 48; if (alt) { d *= 2; if (d > 9) d -= 9 }; s += d; alt = !alt } return s % 10 === 0 }

/** What a scan finds in text: the names of the patterns it matched (never the matched text itself), and any card-number-shaped run that passes the Luhn check. */
export function secretScan(text: string, secrets: readonly string[] = []): string[] {
  const found: string[] = []
  for (const [name, re] of PATTERNS) if (re.test(text)) found.push(name)
  for (const m of text.matchAll(/(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g)) if (luhn(m[0].replace(/[ -]/g, ''))) { found.push('a card number'); break }
  for (const s of secrets) if (s.length >= 6 && text.includes(s)) { found.push('a configured secret\'s own value'); break }
  return found
}

export class RecordingRefused extends Error { constructor(message: string) { super(message); this.name = 'RecordingRefused' } }
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

/** The recording of one reply, ready to write: allow-listed, scanned. Throws RecordingRefused with the pattern names (never the values). */
export function prepareRecording(o: { port: string; method: string; reply: unknown; secrets?: readonly string[]; recordedOn: string }): string {
  const body = allowListed(o.port, o.reply)
  const text = JSON.stringify({ qedRecording: 1, port: o.port, method: o.method, recordedOn: o.recordedOn, reply: body }, null, 2)
  const found = secretScan(text, o.secrets ?? [])
  if (found.length) throw new RecordingRefused(`The reply holds ${found.join(', ')} and is not recorded.`)
  return text
}

/** Write it, outside the repository only. `dir` must exist or be creatable and must not be inside the repository (links resolved). */
export function writeRecording(dir: string, name: string, text: string, repoRoot: string = REPO_ROOT): string {
  if (!/^[a-z0-9][a-z0-9._-]{0,80}\.json$/.test(name)) throw new RecordingRefused('A recording\'s name is lower-case letters, digits, dots, hyphens and underscores, ending .json.')
  mkdirSync(dir, { recursive: true })
  const real = realpathSync(dir)
  const root = realpathSync(repoRoot)
  if (real === root || real.startsWith(root + sep)) throw new RecordingRefused('A recorded reply from a real test environment is kept outside the repository: this folder is inside it.')
  const file = join(real, name)
  writeFileSync(file, text, { mode: 0o600 })
  return file
}
