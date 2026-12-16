/**
 * No payment data to a model provider (R17 RISK lane, RR-7.10), in EVERY mode (today's production runs paper money with real people's data). India's rule is that payment-system data is
 * stored only in India and that bank outsourcing contracts keep it there (research row IN-080, sources S06 and S03, read by the compliance lane on 10 Dec 2026; "needs legal review",
 * LQ-21). A model whose servers are elsewhere is sent none: no payee's name or payment address, no account, card or phone number, no e-mail.
 *
 * REVERSIBLE PLACEHOLDERS (round 2). Nothing is taken away from Ask. Each payment datum is replaced by a placeholder such as [PAYEE_1] or [ADDRESS_1] BEFORE anything leaves; the map of
 * placeholders to what they stood for lives in memory for that one request (a `Masker`), is never stored, logged or sent, and is dropped when the request ends. What the model answers is mapped
 * BACK on the server, so a draft that names [ADDRESS_1] comes back with the owner's real address and goes through the normal approval sheet, where the person sees the real address before signing.
 * A placeholder the model INVENTS (one not in the map) is refused: the answer is not used.
 *
 *   - NFKC first: full-width digits and look-alike letters become ordinary ones before matching.
 *   - Known strings (the household's payee names, handles, accounts, banks, history payees) are matched on word boundaries, so "Ravi Kumarasamy" is not half-masked, and wherever they stand,
 *     titles and memos included.
 *   - Patterns catch what is not known yet: an address typed by the owner, an e-mail, a phone, an IBAN, a card or account number.
 *   - What is STORED of a call is what was SENT (the masked text), not the owner's words: server/ai.ts keeps the masked `sent` record.
 */
import type { Db } from '../core.ts'

const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\b/g
/** A payment address (UPI style): name@handle with no dot after it. Runs after e-mail. */
const HANDLE = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._-]{2,}@[A-Za-z][A-Za-z0-9-]{1,}\b/g
const IBAN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g
const PHONE = /(?<![\w.])\+\d[\d ()-]{8,16}\d\b|(?<![\w.])\b[6-9]\d{9}\b/g
// R17 round I: a full stop after the number ends a sentence and is not a decimal part; only ".digit" is (I-SPECFIX's finding)
const LONG_NUMBER = /(?<![\w.])\d(?:[ -]?\d){8,18}(?!\w|\.\d)/g
const TOKEN = /\[(?:PAYEE|ADDRESS|ACCOUNT|BANK|EMAIL|PHONE|CARD)_\d+\]/g
/** The shape of QED's own payee tokens (server/conversation.ts tokensFor, server/ai.ts bookToken); only those a request names are set aside. */
const OWN_TOKEN = /(?<![\p{L}\p{N}])(?:vault[ -])?payee[ -][0-9a-f]{6}(?![\p{L}\p{N}])/giu
/** Placeholders QED's own instructions to the model use as examples of a shape (server/ask-kinds.ts): not anybody's data. */
const PLACEHOLDERS: ReadonlySet<string> = new Set(['name@bank'])

const luhn = (digits: string): boolean => { let s = 0, alt = false; for (let i = digits.length - 1; i >= 0; i--) { let d = digits.charCodeAt(i) - 48; if (alt) { d *= 2; if (d > 9) d -= 9 } s += d; alt = !alt } return s % 10 === 0 }
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Scripts written with no spaces between words: a name in them has no letter boundary to find (王小芳 inside 付给王小芳多少钱). */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u
const startsUnspaced = (s: string): boolean => UNSPACED.test(s.slice(0, 1)), endsUnspaced = (s: string): boolean => UNSPACED.test([...s].pop() ?? '')
/** A known string as a whole word, except at an edge written in an unspaced script, where it is matched wherever it stands (over-masking there is the safe error). */
const knownRe = (from: string): RegExp => new RegExp(`${startsUnspaced(from) ? '' : '(?<![\\p{L}\\p{N}])'}${escapeRe(from)}${endsUnspaced(from) ? '' : '(?![\\p{L}\\p{N}])'}`, 'giu')

/**
 * `tokens`: QED's own payee tokens in this request ("Payee 941360", "payee-941360", the vault's book), digests and not payment data. Their digits never
 * join a number written after them: "Vault payee 941360 300" is a token and an amount, not one account number (R17 I-SPECFIX: such a token, about one in
 * sixteen, hid the amount from the model). A number after a token is still read, and masked, on its own.
 */
export interface Known { names: string[]; handles: string[]; accounts: string[]; banks: string[]; tokens?: string[] }

export interface Masker {
  /** The text with every payment datum replaced by a placeholder (after NFKC). The same datum is the same placeholder for the whole request. */
  mask(text: string): string
  /** The same structure with every string VALUE masked and every key left as it is (a payee named "Bank" must not rewrite the key bank). */
  maskValues<T>(value: T): T
  /** The value with every placeholder it holds put back, deep in objects and arrays, and inside a string that is itself JSON. */
  restore<T>(value: T): T
  /** Placeholders in the value that this request never made: a model that invents one has its answer refused. */
  invented(value: unknown): string[]
}

/** A masker for one request. Its map is in this closure and nowhere else. */
export function createMasker(known: Known): Masker {
  const toTok = new Map<string, string>(), toVal = new Map<string, string>(), count: Record<string, number> = {}
  const tok = (kind: string, value: string): string => {
    const key = `${kind}\u0000${value.toLowerCase()}`
    let t = toTok.get(key)
    if (!t) { count[kind] = (count[kind] ?? 0) + 1; t = `[${kind}_${count[kind]}]`; toTok.set(key, t); toVal.set(t, value) }
    return t
  }
  const swaps: [string, string][] = [...known.names.map((s): [string, string] => [s, 'PAYEE']), ...known.handles.map((s): [string, string] => [s, 'ADDRESS']), ...known.accounts.map((s): [string, string] => [s, 'ACCOUNT']), ...known.banks.map((s): [string, string] => [s, 'BANK'])]
    .map(([s, k]): [string, string] => [s.normalize('NFKC'), k]).sort((a, b) => b[0].length - a[0].length)
  const own = new Set((known.tokens ?? []).map((s) => s.normalize('NFKC').toLowerCase()))
  const mask = (text: string): string => {
    let t = text.normalize('NFKC')
    for (const [from, kind] of swaps) t = t.replace(knownRe(from), (m) => tok(kind, m))
    // this request's own tokens are set aside (a mark with no digit) while the patterns run, and put back after (Known.tokens)
    const kept: string[] = []
    if (own.size) t = t.replace(OWN_TOKEN, (m) => (own.has(m.toLowerCase()) && kept.length < 0xF00 ? `\uE000${String.fromCharCode(0xE100 + kept.push(m) - 1)}` : m))
    t = t.replace(EMAIL, (m) => (PLACEHOLDERS.has(m.toLowerCase()) ? m : tok('EMAIL', m)))
    t = t.replace(HANDLE, (m) => (PLACEHOLDERS.has(m.toLowerCase()) ? m : tok('ADDRESS', m)))
    t = t.replace(IBAN, (m) => (/\d/.test(m) && m.replace(/\s/g, '').length >= 15 ? tok('ACCOUNT', m) : m))
    t = t.replace(PHONE, (m) => tok('PHONE', m))
    t = t.replace(LONG_NUMBER, (m) => { const d = m.replace(/[ -]/g, ''); return d.length >= 9 ? tok(d.length >= 13 && d.length <= 19 && luhn(d) ? 'CARD' : 'ACCOUNT', m) : m })
    return kept.length ? t.replace(/\uE000([\uE100-\uEFFF])/g, (m, c: string) => kept[c.charCodeAt(0) - 0xE100] ?? m) : t
  }
  const maskValues = <T>(v: T): T => {
    if (typeof v === 'string') return mask(v) as T
    if (Array.isArray(v)) return v.map(maskValues) as T
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskValues(x)])) as T
    return v
  }
  const back = (s: string): string => s.replace(TOKEN, (m) => toVal.get(m) ?? m)
  const restore = <T>(v: T): T => {
    if (typeof v === 'string') {
      const s = v as string
      if (s.startsWith('{') || s.startsWith('[{') || s.startsWith('["')) { try { return JSON.stringify(restore(JSON.parse(s))) as T } catch { /* not JSON: restored as text */ } }
      return back(s) as T
    }
    if (Array.isArray(v)) return v.map(restore) as T
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, restore(x)])) as T
    return v
  }
  const invented = (v: unknown): string[] => {
    const out: string[] = []
    const walk = (x: unknown): void => {
      if (typeof x === 'string') { for (const m of x.match(TOKEN) ?? []) if (!toVal.has(m)) out.push(m); if (x.startsWith('{') || x.startsWith('[')) { try { walk(JSON.parse(x)) } catch { /* text */ } } }
      else if (Array.isArray(x)) x.forEach(walk)
      else if (x && typeof x === 'object') Object.values(x).forEach(walk)
    }
    walk(v)
    return [...new Set(out)]
  }
  return { mask, maskValues, restore, invented }
}

const NONE: Known = { names: [], handles: [], accounts: [], banks: [] }
/** The patterns only, with no household known: for a text with no household (and the tests). */
export const maskPaymentData = (text: string): string => createMasker(NONE).mask(text)

/** Everything of the household's own that is payment data: payees, payees abroad (with account and bank), history payees. Read from the tables, not from a list. */
export function knownPaymentData(db: Db, userId: string): Known {
  const clean = (rows: { val: string | null }[]): string[] => rows.map((r) => r.val ?? '').filter((x) => x.length > 2 || (x.length >= 2 && UNSPACED.test(x))) // a two-character Chinese name is a whole name
  return {
    names: [...clean(db.all<{ val: string | null }>('SELECT name val FROM payees WHERE user_id = ?', userId)), ...clean(db.all<{ val: string | null }>('SELECT name val FROM xb_payees WHERE user_id = ?', userId)), ...clean(db.all<{ val: string | null }>('SELECT payee val FROM spending_history WHERE user_id = ?', userId))],
    handles: clean(db.all<{ val: string | null }>('SELECT handle val FROM payees WHERE user_id = ?', userId)),
    accounts: clean(db.all<{ val: string | null }>('SELECT account val FROM xb_payees WHERE user_id = ?', userId)),
    banks: clean(db.all<{ val: string | null }>('SELECT bank val FROM xb_payees WHERE user_id = ?', userId)),
  }
}

/** What is still in `text` that must not be: each known string found (case-insensitive, NFKC) and each pattern hit, named by kind. Empty means clean. */
export function leaksIn(text: string, known: Known): string[] {
  const found: string[] = []
  const t = text.normalize('NFKC'), lower = t.toLowerCase()
  for (const [kind, list] of Object.entries(known)) for (const s of list) if (lower.includes(s.normalize('NFKC').toLowerCase())) found.push(`${kind}: ${s}`)
  for (const [kind, re] of [['email', EMAIL], ['handle', HANDLE], ['iban', IBAN], ['phone', PHONE]] as const) { re.lastIndex = 0; for (const m of t.match(re) ?? []) if (!PLACEHOLDERS.has(m.toLowerCase())) found.push(`${kind}: ${m}`) }
  LONG_NUMBER.lastIndex = 0
  for (const m of t.match(LONG_NUMBER) ?? []) { const d = m.replace(/[ -]/g, ''); if (d.length >= 9) found.push(`number: ${m}`) }
  return found
}
