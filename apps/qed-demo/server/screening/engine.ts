/**
 * The local sanctions-screening engine (R17, ADR-3 section 2: "a local engine over the official lists"). Pure: it parses the official list files it is given,
 * matches a name against them, and says how old its lists are. It makes no call and keeps no state; the two list adapters fetch
 * the files through the one transport and hand them here.
 *
 * Formats (read 10 Dec 2026):
 *   UK Sanctions List, CSV: https://www.gov.uk/government/publications/the-uk-sanctions-list and its format guide
 *     https://www.gov.uk/guidance/format-guide-for-the-uk-sanctions-list (field headings: Unique ID, Name 1 to Name 6 with Name 6 the surname or the whole
 *     name of an entity, Name type, Alias strength, D.O.B as dd/mm/yyyy possibly partial, Nationality(/ies), Regime Name, Individual/Entity/Ship, Last Updated)
 *   OFAC SDN, legacy CSV (sdn.csv: ent_num, SDN_Name, SDN_Type, Program, Title, Call_Sign, Vess_type, Tonnage, GRT, Vess_flag, Vess_owner, Remarks; alt.csv:
 *     ent_num, alt_num, alt_type, alt_name, alt_remarks; "-0-" is empty): OFAC's own format pages are client-rendered and refused a plain read, so these
 *     columns are NOT VERIFIED against OFAC's current schema. The parser is therefore strict: a row that is not of this shape refuses the whole file.
 * The EU and UN lists are parsed below, from the research note's element lists (docs/research/qed-research-intel/20261210-r17-sanctions-list-sources.md). Reuse terms: only the UK
 * list states a licence (OGL v3.0); OFAC states none, the EU a disclaimer, the UN restricts to personal use: needs legal review before live use. No real list content is ever
 * committed or kept in a fixture; a match shows only the list, the entry's own reference and the matched name.
 *
 * What a name check decides, and why it leans to the cautious side (a missed designation costs more than a reviewed false alarm):
 *   match           the name is the same as a listed name after normalisation AND either the listing is not a person, or the birth date agrees
 *   possible-match  a listed name is nearly the same, or is the same with no birth date to compare, or with a birth date that disagrees, or only a
 *                   low-quality alias; every possible match goes to a person to review
 *   clear           nothing within the threshold
 * A listed birth date that disagrees with the person's removes a merely similar name, never an identical one.
 */
import { createHash } from 'node:crypto'
import { CallFailure } from '../ports/common.ts'

export type ListId = 'uk' | 'ofac' | 'eu' | 'un'
export type EntryKind = 'individual' | 'entity' | 'ship' | 'other'
export interface ListedName { readonly text: string; /** a low-quality alias: it can only ever make a possible match */ readonly weak: boolean }
export interface ListEntry { readonly listId: ListId; readonly ref: string; readonly kind: EntryKind; readonly names: readonly ListedName[]; /** `YYYY-MM-DD`, or `YYYY` where only the year is known */ readonly dobs: readonly string[]; readonly regime: string | null }
export interface ListSet { readonly listId: ListId; readonly entries: readonly ListEntry[]; /** names the file and its content: `uk:<last updated>:<hash>` */ readonly version: string; readonly fetchedAt: number; /** the list's OWN newest date (UK Last Updated, UN dateGenerated, EU newest publication date); null where the format gives none (OFAC's legacy CSV) */ readonly publishedAt: number | null }
export interface ScreenHit { readonly listId: ListId; readonly entryRef: string; readonly matchedName: string; readonly basis: 'exact' | 'similar' | 'weak-alias'; readonly dob: 'agrees' | 'differs' | 'unknown'; readonly score: number }
export type Outcome = 'clear' | 'possible-match' | 'match'

export const MAX_FILE_BYTES = 40_000_000
/** How old a list may be before a screening refuses to answer (a stale list never says clear): the India rule asks for a daily check (IN-011), plus slack. */
export const DEFAULT_MAX_LIST_AGE_MS = 36 * 3_600_000
/** The longest a list's own newest date may trail the clock. A judgement, not a published rule: the UK list is changed in some months only a few times (NOT VERIFIED cadence). */
export const DEFAULT_MAX_PUBLISHED_AGE_MS = 30 * 86_400_000
/**
 * The limit on each list's own newest date, from the publisher's stated cadence (research note 20261210-r17-sanctions-list-sources.md): the EU's file is "daily" (4 days covers a
 * weekend); the UK and the UN publish on no schedule (the UN's page said "last updated 20 November" on 10 December) and get 14 days, with a cross-check of the publisher's own page
 * date (`publisherUpdated`: a page newer than the file refuses it) for a quiet stretch; OFAC updates on irregular days and its archive shows a 9-day gap, so 21 days (10 could
 * refuse every OFAC screening across a holiday). These are judgements, NOT VERIFIED against a year of files. A longer limit in a real gap is an operator override that is named,
 * reasoned, at most seven days and audited (local-port.ts); it never excuses a list QED could not read.
 */
const PUBLISHED_LIMIT_MS: Readonly<Record<ListId, number>> = { eu: 4 * 86_400_000, ofac: 21 * 86_400_000, uk: 14 * 86_400_000, un: 14 * 86_400_000 }
export const publishedLimitMs = (id: ListId): number => PUBLISHED_LIMIT_MS[id] ?? DEFAULT_MAX_PUBLISHED_AGE_MS
export const SIMILAR_THRESHOLD = 0.92

const refuse = (why: string): never => { throw new CallFailure('refused', `A sanctions list file was not read: ${why}.`) }

// ------------------------------------------------------------------------------------------------ CSV

/** RFC 4180: quoted fields, doubled quotes, line breaks inside quotes. Refuses an unterminated quote. */
export function parseCsv(text: string): string[][] {
  if (text.length > MAX_FILE_BYTES) refuse('it is far larger than the lists are')
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++ } else quoted = false } else cell += c
    } else if (c === '"' && cell === '') quoted = true
    else if (c === ',') { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.length > 1 || row[0] !== '') rows.push(row); row = [] }
    else cell += c
  }
  if (quoted) refuse('a quoted field is not closed')
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row) }
  return rows
}

const sha = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 12)
const clean = (v: string | undefined): string => { const t = (v ?? '').trim(); return t === '-0-' ? '' : t }

// ------------------------------------------------------------------------------------------------ the two lists

const UK_NEEDED = ['Unique ID', 'Name 6', 'Name type', 'Individual, Entity, Ship']
function ukDate(v: string): string | null {
  const m = /^(\d{2}|\*\*)\/(\d{2}|\*\*)\/(\d{4})$/.exec(v.trim())
  if (!m) return null
  return m[1] !== '**' && m[2] !== '**' && m[1] !== '00' && m[2] !== '00' ? `${m[3]}-${m[2]}-${m[1]}` : m[3]!
}
/** A full dd/mm/yyyy that is a real calendar day, as `yyyy-mm-dd`; null for anything else (9/12/2026, 12/13/2026, 31/02/2026, ISO form). */
function realUkDate(v: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v.trim()); if (!m) return null
  const d = new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])))
  return d.getUTCFullYear() === Number(m[3]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[1]) ? `${m[3]}-${m[2]}-${m[1]}` : null
}
export function parseUkList(csv: string, fetchedAt: number): ListSet {
  const rows = parseCsv(csv)
  const h = rows.findIndex((r) => UK_NEEDED.every((n) => r.includes(n)))
  if (h < 0) refuse('it has none of the UK Sanctions List\'s documented field headings')
  const head = rows[h]!
  const col = (n: string): number => head.indexOf(n)
  const iId = col('Unique ID'), iType = col('Name type'), iStrength = col('Alias strength'), iKind = col('Individual, Entity, Ship'), iDob = col('D.O.B'), iRegime = col('Regime Name'), iUpd = col('Last Updated')
  const byId = new Map<string, { kind: EntryKind; names: ListedName[]; dobs: Set<string>; regime: string | null }>()
  let latest = ''
  for (const r of rows.slice(h + 1)) {
    if (r.length < head.length - 2) refuse('a row has far fewer fields than the heading')
    const id = clean(r[iId]); if (!id) continue
    const parts = [1, 2, 3, 4, 5, 6].map((n) => clean(r[col(`Name ${n}`)])).filter((x) => x.length > 0)
    if (parts.length === 0) continue
    const k = clean(r[iKind]).toLowerCase()
    const kind: EntryKind = k === 'individual' ? 'individual' : k === 'entity' ? 'entity' : k === 'ship' ? 'ship' : 'other'
    const e = byId.get(id) ?? { kind, names: [], dobs: new Set<string>(), regime: clean(r[iRegime]) || null }
    const alias = /alias/i.test(clean(r[iType])) && !/variation/i.test(clean(r[iType]))
    e.names.push({ text: parts.join(' '), weak: alias && /low/i.test(clean(r[iStrength])) })
    for (const d of clean(r[iDob]).split(/[;\n]/)) { const x = ukDate(d); if (x) e.dobs.add(x) }
    byId.set(id, e)
    const u = clean(r[iUpd])
    if (u !== '') { const iso = realUkDate(u); if (!iso) return refuse('a row\'s Last Updated is not a real dd/mm/yyyy date'); if (iso > latest) latest = iso }
  }
  if (byId.size === 0) refuse('it lists nobody')
  return { listId: 'uk', version: `uk:${latest || 'undated'}:${sha(csv)}`, fetchedAt, publishedAt: latest ? Date.parse(`${latest}T00:00:00Z`) : null, entries: [...byId].map(([ref, e]) => ({ listId: 'uk' as const, ref, kind: e.kind, names: e.names, dobs: [...e.dobs], regime: e.regime })) }
}

const OFAC_MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' }
function ofacDobs(remarks: string): string[] {
  const out: string[] = []
  for (const m of remarks.matchAll(/\bDOB ([^;]+)/g)) {
    const t = m[1]!.trim()
    const range = /^(?:circa )?(\d{4}) (?:to|-) (\d{4})$/i.exec(t)
    if (range) { out.push(`${range[1]}/${range[2]}`); continue }
    const full = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(t)
    if (full && OFAC_MONTHS[full[2]!.toLowerCase()]) { out.push(`${full[3]}-${OFAC_MONTHS[full[2]!.toLowerCase()]}-${full[1]!.padStart(2, '0')}`); continue }
    const year = /(\d{4})$/.exec(t); if (year) out.push(year[1]!)
  }
  return out
}
/** `publishedAt`: OFAC's legacy files carry no date, so the caller passes the date the publisher gives (the Last-Modified header); null leaves the list undated and the caller refuses it. */
export function parseOfacList(sdnCsv: string, altCsv: string, fetchedAt: number, publishedAt: number | null = null): ListSet {
  const sdn = parseCsv(sdnCsv), alt = altCsv.trim().length === 0 ? [] : parseCsv(altCsv)
  const entries = new Map<string, { kind: EntryKind; names: ListedName[]; dobs: string[]; regime: string | null }>()
  for (const r of sdn) {
    if (r.length !== 12) refuse(`an sdn.csv row has ${r.length} fields, not the 12 of the legacy format`)
    const ref = clean(r[0]); if (!/^\d{1,9}$/.test(ref)) refuse('an sdn.csv row has no entity number')
    const type = clean(r[2]).toLowerCase()
    const kind: EntryKind = type === 'individual' ? 'individual' : type === 'vessel' ? 'ship' : type === 'aircraft' ? 'other' : 'entity'
    entries.set(ref, { kind, names: [{ text: clean(r[1]).replace(',', ' '), weak: false }], dobs: ofacDobs(clean(r[11])), regime: clean(r[3]) || null })
  }
  for (const r of alt) {
    if (r.length !== 5) refuse(`an alt.csv row has ${r.length} fields, not the 5 of the legacy format`)
    const e = entries.get(clean(r[0])); const name = clean(r[3]).replace(',', ' ')
    if (e && name) e.names.push({ text: name, weak: /^(nka|fka)$/i.test(clean(r[2])) }) // a name once known as, or formerly: kept, but weaker
  }
  if (entries.size === 0) refuse('it lists nobody')
  return { listId: 'ofac', version: `ofac:${sha(sdnCsv + '\n--\n' + altCsv)}`, fetchedAt, publishedAt, entries: [...entries].map(([ref, e]) => ({ listId: 'ofac' as const, ref, ...e })) }
}

// ------------------------------------------------------------------------------------------------ matching

/** The date the UK's publication page was last modified, from its JSON-LD (`"dateModified"`), or null. Read by a preflight job, which hands it over as the `publisherUpdated` setting. */
export function parseUkPublisherDate(html: string): number | null { const m = /"dateModified"\s*:\s*"([^"]+)"/.exec(html); const t = m ? Date.parse(m[1]!) : NaN; return Number.isFinite(t) ? t : null }
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
/** The date the UN's list page says it was last updated ("last updated on 20 November 2026"), or null. */
export function parseUnPublisherDate(html: string): number | null {
  const m = /last updated on (\d{1,2}) ([A-Za-z]+) (\d{4})/i.exec(html.replace(/<[^>]*>/g, ' '))
  const mo = m ? MONTHS.indexOf(m[2]!.toLowerCase()) : -1
  return m && mo >= 0 ? Date.UTC(Number(m[3]), mo, Number(m[1])) : null
}

/** Letters that Unicode decomposition does not split into a base letter and a mark: written out, not dropped. */
const FOLD: Record<string, string> = { 'ø': 'o', 'ł': 'l', 'đ': 'd', 'ð': 'd', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'þ': 'th', 'ħ': 'h', 'ı': 'i', 'ŧ': 't', 'ĸ': 'k', 'ŋ': 'n' }
export function fold(name: string): string {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[øłđðßæœþħıŧĸŋ]/g, (c) => FOLD[c]!)
}
export function tokens(name: string): string[] {
  return fold(name).replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((t) => t.length > 0)
}
/**
 * American Soundex as the U.S. National Archives states it (https://www.archives.gov/research/census/soundex, read 10 Dec 2026): the first letter, then a digit for each
 * following consonant by the Archives' guide, letters side by side with the same digit counted once, a vowel between two of the same digit coding the second, H and W
 * not separating them, padded with zeros to four characters. It lets "Mohammed" and "Muhammad" (both M530) meet. It is coarse: a phonetic meeting is only ever a
 * possible match for a person to review.
 */
export function soundex(word: string): string {
  const w = fold(word).replace(/[^a-z]/g, '')
  if (w.length === 0) return ''
  const code = (c: string): string => ('bfpv'.includes(c) ? '1' : 'cgjkqsxz'.includes(c) ? '2' : 'dt'.includes(c) ? '3' : c === 'l' ? '4' : 'mn'.includes(c) ? '5' : c === 'r' ? '6' : '')
  let out = w[0]!.toUpperCase(), last = code(w[0]!)
  for (const c of w.slice(1)) {
    if (c === 'h' || c === 'w') continue // they do not separate two letters of the same digit
    const d = code(c)
    if (d === '') { last = ''; continue } // a vowel (or y) does
    if (d !== last) out += d
    last = d
    if (out.length === 4) break
  }
  return out.padEnd(4, '0')
}
/**
 * Sound keys for a word of three letters or more: its first letters folded into a sound CLASS, then Soundex digits for the rest. A doubtful miss is a possible match, so the classes are
 * generous; each is taken from a published table:
 *   vowels            V   a hamza or alif carries any short vowel, so a name's first vowel varies in transliteration (Osama, Usama): LoC Arabic romanization table, alif "omit", vowels a, i, u
 *   c k q g (gh)      K   Arabic q and k and the g of Egyptian and Libyan speech meet in Latin spelling (Qaddafi, Gaddafi, Kadhafi): the same table, letters q, k, gh, kh
 *   kh h x hs         H   the table's kh and h; and Wade-Giles hs is pinyin x (hsi to xi, hsu to xu): LoC Chinese romanization table, "Correspondence of Wade-Giles to Pinyin"
 *   zh ch j           C   Wade-Giles chang is pinyin zhang and ch'ang is chang (same table); Arabic j sits beside them
 * Both tables were read on 10 Dec 2026 at https://www.loc.gov/catdir/cpso/romanization/arabic.pdf and .../chinese.pdf. "kh" and "j" belong to two classes, so they give two keys.
 */
export function soundKeys(word: string): Set<string> {
  const w = fold(word).replace(/[^a-z]/g, '')
  const keys = new Set<string>()
  if (w.length < 3) return keys
  const rest = (n: number): string => {
    let out = '', last = ''
    const code = (c: string): string => ('bfpv'.includes(c) ? '1' : 'cgjkqsxz'.includes(c) ? '2' : 'dt'.includes(c) ? '3' : c === 'l' ? '4' : 'mn'.includes(c) ? '5' : c === 'r' ? '6' : '')
    for (const c of w.slice(n)) { if (c === 'h' || c === 'w') continue; const d = code(c); if (d === '') { last = ''; continue } if (d !== last) out += d; last = d; if (out.length === 3) break }
    return out
  }
  const add = (cls: string, n: number): void => { keys.add(cls + rest(n)) }
  const two = w.slice(0, 2), one = w[0]!
  if (two === 'kh') { add('K', 2); add('H', 2) }
  else if (two === 'gh') add('K', 2)
  else if (two === 'zh' || two === 'ch') add('C', 2)
  else if (two === 'hs') add('H', 2)
  else if ('aeiouy'.includes(one)) add('V', 1)
  else if ('ckqg'.includes(one)) add('K', 1)
  else if (one === 'j') { add('C', 1); add('K', 1) }
  else if (one === 'x' || one === 'h') add('H', 1)
  else add(one.toUpperCase(), 1)
  return keys
}
/**
 * Words that are not part of a name proper and are dropped on both sides before a second scoring: the Arabic definite article (al, el, ul: LoC Arabic romanization table, rule 17 "The
 * definite article", and its examples al-Miṣrī and Riḥlat Ibn Jubayr, read 10 Dec 2026) and the words of descent and kinship ibn, bin, bint, abu. Only the table's own `al` and `ibn`
 * are in its examples; el, ul, bin, bint and abu are NOT VERIFIED against it and kept because a miss costs more. A match through them is never "exact".
 */
export const ARTICLES: ReadonlySet<string> = new Set(['al', 'el', 'ul', 'ibn', 'bin', 'bint', 'abu'])
export const withoutArticles = (t: string[]): string[] => { const k = t.filter((w) => !ARTICLES.has(w)); return k.length > 0 ? k : t }

/** Words under three letters: only the same folded form, or a variant the tables above show (Wade-Giles hsu and pinyin xu; li, lee and lei, usage spellings with NO official table: NOT VERIFIED, kept because a miss costs more). */
const SHORT_VARIANTS: readonly (readonly string[])[] = [['xu', 'hsu', 'hsü'], ['xi', 'hsi'], ['li', 'lee', 'lei']]
const VARIANT_PAIRS = new Set(SHORT_VARIANTS.flatMap((g) => g.map(fold).flatMap((a) => g.map(fold).filter((b) => b !== a).map((b) => `${a}|${b}`))))
/** How well two words meet, 0 for not at all: the same word 1, a spelling slip by Jaro-Winkler from 0.9, a shared sound key 0.95; a word under three letters only by the variant list. */
export function wordMatch(a: string, b: string): number {
  if (a === b) return 1
  // an initial meets a word that starts with that letter
  if (a.length === 1 || b.length === 1) { const [i, w] = a.length === 1 ? [a, b] : [b, a]; return w.length > 1 && w.startsWith(i) ? 0.95 : 0 }
  if (a.length < 3 || b.length < 3) return VARIANT_PAIRS.has(`${a}|${b}`) ? 0.95 : 0
  const jw = jaroWinkler(a, b), ka = soundKeys(a)
  let sound = 0
  for (const k of soundKeys(b)) if (ka.has(k)) sound = 0.95
  return Math.max(jw >= 0.9 ? jw : 0, sound)
}

/** Jaro-Winkler similarity, 0 to 1. */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1
  if (a.length === 0 || b.length === 0) return 0
  const win = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1)
  const am = new Array<boolean>(a.length).fill(false), bm = new Array<boolean>(b.length).fill(false)
  let m = 0
  for (let i = 0; i < a.length; i++) for (let j = Math.max(0, i - win); j < Math.min(b.length, i + win + 1); j++) if (!bm[j] && a[i] === b[j]) { am[i] = bm[j] = true; m++; break }
  if (m === 0) return 0
  let t = 0, k = 0
  for (let i = 0; i < a.length; i++) if (am[i]) { while (!bm[k]) k++; if (a[i] !== b[k]) t++; k++ }
  const jaro = (m / a.length + m / b.length + (m - t / 2) / m) / 3
  let p = 0; while (p < 4 && a[p] === b[p]) p++
  return jaro + p * 0.1 * (1 - jaro)
}
/** The most words an optimal pairing is searched over (2^n states); a longer name pairs whole words first and the rest greedily. */
const MAX_OPTIMAL_WORDS = 10
/**
 * Pairs each word of `short` with a distinct word of `long` so that the total of their matches is the greatest, so that an initial can never take the word a whole
 * word needed ("A Ahmed" against "Ali Ahmed": A takes Ali, Ahmed takes Ahmed). A word paired at 0 is unmatched.
 */
function pairWords(short: string[], long: string[]): { sum: number; unmatched: string[]; used: Set<number> } {
  const m = short.map((w) => long.map((x) => wordMatch(w, x)))
  const n = long.length
  const at: number[] = new Array(short.length).fill(-1)
  if (n <= MAX_OPTIMAL_WORDS) {
    // best[i][mask]: the greatest total for short words i.. when the long words in mask are taken
    const best: Float64Array[] = Array.from({ length: short.length + 1 }, () => new Float64Array(1 << n).fill(-1))
    const solve = (i: number, mask: number): number => {
      if (i === short.length) return 0
      const hit = best[i]![mask]!; if (hit >= 0) return hit
      let b = solve(i + 1, mask) // this word stays unmatched
      for (let j = 0; j < n; j++) if (!(mask & (1 << j)) && m[i]![j]! > 0) b = Math.max(b, m[i]![j]! + solve(i + 1, mask | (1 << j)))
      best[i]![mask] = b
      return b
    }
    solve(0, 0)
    let mask = 0
    for (let i = 0; i < short.length; i++) {
      const here = solve(i, mask)
      for (let j = 0; j < n; j++) if (!(mask & (1 << j)) && m[i]![j]! > 0 && Math.abs(m[i]![j]! + solve(i + 1, mask | (1 << j)) - here) < 1e-9) { at[i] = j; mask |= 1 << j; break }
    }
  } else {
    const taken = new Set<number>()
    short.forEach((w, i) => { const j = long.findIndex((x, k) => x === w && !taken.has(k)); if (j >= 0) { at[i] = j; taken.add(j) } }) // whole words first
    short.forEach((_, i) => { if ((at[i] ?? -1) >= 0) return; let b = 0, bj = -1; long.forEach((_x, j) => { if (!taken.has(j) && m[i]![j]! > b) { b = m[i]![j]!; bj = j } }); if (bj >= 0) { at[i] = bj; taken.add(bj) } })
  }
  const used = new Set<number>(), unmatched: string[] = []; let sum = 0
  short.forEach((w, i) => { const j = at[i] ?? -1; if (j < 0) unmatched.push(w); else { used.add(j); sum += m[i]![j]! } })
  return { sum, unmatched, used }
}

/** How alike two names are, 0 to 1, with word order ignored; 1 only for the same words. */
export function nameScore(query: string[], listed: string[]): number {
  if (query.length === 0 || listed.length === 0) return 0
  const q = [...query].sort(), l = [...listed].sort()
  if (q.join(' ') === l.join(' ')) return 1
  if (q.join('') === l.join('')) return 0.99 // the same letters with the spaces elsewhere ("al hassan", "alhassan")
  // the words joined in their ORIGINAL order: "Kamil al-Zawir" and "Kamil Alzawir" are one string, "Abd al-Rahman Hassan" and "Abdulrahman Hassan" nearly so
  const jq = query.join(''), jl = listed.join('')
  if (jq === jl) return 0.99
  const ordered = Math.min(0.98, jaroWinkler(jq, jl))
  const sorted = jaroWinkler(q.join(' '), l.join(' '))
  // word by word: every word of the SHORTER name must find a partner in the longer one (extra words are no reason for clear)
  const [short, long] = q.length <= l.length ? [q, l] : [l, q]
  const { sum, unmatched, used } = pairWords(short, long)
  let words = 0
  if (short.length === 1) {
    // a one-word short side is a possible match when it meets ANY word of the longer name at 0.9 or better (an initial alone never carries it)
    const w = short[0]!
    const m = w.length >= 3 ? Math.max(0, ...long.map((x) => wordMatch(w, x))) : 0
    words = m >= 0.9 ? Math.min(0.93, m) : 0
  } else if (unmatched.length === 0) words = short.length === long.length ? sum / short.length : Math.min(0.93, sum / short.length)
  else if (unmatched.length === 1 && short.length === long.length) {
    // one word differs and one of the two is a short romanisation (Wu/Woo, Yu/Yue, Ng/Eng, Ho/He): forgiven, as a possible match, when every other word matched
    const left = long.filter((_, i) => !used.has(i))
    if (left.length === 1 && (unmatched[0]!.length < 3 || left[0]!.length < 3)) words = (sum + 0.9) / short.length
  }
  return Math.max(sorted, words, ordered)
}

/** A word that starts with an article ("alzawir") without it ("zawir"): the article stuck to the word is one more way a transliteration is written. */
const LEADING_ARTICLE = /^(?:al|el|ul)(?=[a-z]{3})/
/**
 * The other readings of a name's words that the article makes possible, each in the original order: with every article dropped; with every article stuck to the word after it
 * ("al zawir" as "alzawir"); and with an article stuck to the front of a word taken off it. A name with none of these has no other reading.
 */
export function articleReadings(t: string[]): string[][] {
  const has = t.some((w) => ARTICLES.has(w) || LEADING_ARTICLE.test(w))
  if (!has) return []
  const out: string[][] = [withoutArticles(t)]
  const stuck: string[] = []
  for (let i = 0; i < t.length; i++) { const w = t[i]!; if (ARTICLES.has(w) && i + 1 < t.length) { stuck.push(w + t[i + 1]!); i++ } else stuck.push(w) }
  out.push(stuck)
  out.push(t.map((w) => w.replace(LEADING_ARTICLE, '')))
  out.push(withoutArticles(t).map((w) => w.replace(LEADING_ARTICLE, '')))
  return out
}
/** The best score between any reading of one name and any reading of the other. A match found only through an article reading is capped below the exact line. */
export function readingsScore(a: string[], b: string[]): number {
  const base = nameScore(a, b)
  if (base >= 0.99) return base
  const ra = [a, ...articleReadings(a)], rb = [b, ...articleReadings(b)]
  if (ra.length === 1 && rb.length === 1) return base
  let best = base
  for (const x of ra) for (const y of rb) { if (x === a && y === b) continue; if (x.length > 0 && y.length > 0) best = Math.max(best, Math.min(0.95, nameScore(x, y))) }
  return best
}

/**
 * How the person's birth date stands to the listed ones. `differs` ONLY when the list gives full dates throughout and the person's full date is none of them: a listed
 * year, a range or a missing date, or a person's partial date, can never prove a difference. A range is `YYYY/YYYY`.
 */
function dobRelation(personDob: string | null, dobs: readonly string[]): 'agrees' | 'differs' | 'unknown' {
  if (!personDob || dobs.length === 0) return 'unknown'
  const year = Number(personDob.slice(0, 4))
  const agrees = dobs.some((d) => {
    const r = /^(\d{4})\/(\d{4})$/.exec(d)
    if (r) return year >= Number(r[1]) && year <= Number(r[2])
    return d.length === 4 ? d === personDob.slice(0, 4) : d === personDob || (personDob.length === 4 && d.startsWith(personDob))
  })
  if (agrees) return 'agrees'
  return personDob.length === 10 && dobs.every((d) => d.length === 10) ? 'differs' : 'unknown'
}

export interface Subject { readonly name: string; /** `YYYY-MM-DD` or null */ readonly dateOfBirth: string | null }
export function screenName(sets: readonly ListSet[], s: Subject): { outcome: Outcome; hits: ScreenHit[] } {
  // a letter outside the Latin alphabet (Cyrillic, CJK, Arabic script ...) cannot be read here: it fails closed, it is never silently dropped and answered "clear"
  if (/\p{L}/u.test(fold(s.name).replace(/[a-z]/g, ''))) throw new CallFailure('refused', 'This name is in a script the local engine cannot read: nothing was checked, and it is not clear.')
  const q = tokens(s.name)
  if (q.join('').length < 2) throw new CallFailure('refused', 'A name to screen needs at least two letters: nothing was checked.')
  if (s.dateOfBirth !== null && !/^\d{4}(-\d{2}-\d{2})?$/.test(s.dateOfBirth)) throw new CallFailure('refused', 'A birth date is YYYY-MM-DD: nothing was checked.')
  const hits: ScreenHit[] = []
  let rank = 0
  for (const set of sets) for (const e of set.entries) {
    let best: { name: ListedName; score: number } | null = null
    for (const n of e.names) {
      const lt = tokens(n.text)
      // the other readings (articles dropped, stuck on, taken off) are tried on both sides; what they find is never "exact" (capped below the exact line)
      const score = readingsScore(q, lt)
      if (!best || score > best.score) best = { name: n, score }
    }
    if (!best || best.score < SIMILAR_THRESHOLD) continue
    const exact = best.score >= 0.99
    const dob = dobRelation(s.dateOfBirth, e.dobs)
    if (!exact && dob === 'differs') continue // a similar name with a listed birth date that is not the person's is not a hit
    let r: number
    if (best.name.weak) r = 1
    else if (exact) r = e.kind !== 'individual' || dob === 'agrees' ? 2 : 1
    else r = 1
    rank = Math.max(rank, r)
    hits.push({ listId: set.listId, entryRef: e.ref, matchedName: best.name.text, basis: best.name.weak ? 'weak-alias' : exact ? 'exact' : 'similar', dob, score: Math.round(best.score * 1000) / 1000 })
  }
  hits.sort((a, b) => b.score - a.score || a.entryRef.localeCompare(b.entryRef))
  return { outcome: rank === 2 ? 'match' : rank === 1 ? 'possible-match' : 'clear', hits: hits.slice(0, 20) }
}

/**
 * A list never says clear when it is stale in either sense (ADR-1 A5: stale lists stop outgoing payments): QED last read it too long ago, or the list's OWN newest
 * date is older than the limit (an old file served as new). A format with no date of its own is held to the first only.
 */
export function assertFresh(sets: readonly ListSet[], now: number, maxAgeMs: number = DEFAULT_MAX_LIST_AGE_MS, maxPublishedAgeMs?: number): void {
  if (sets.length === 0) throw new CallFailure('refused', 'No sanctions list is loaded: nothing was screened.')
  for (const s of sets) {
    if (!Number.isFinite(s.fetchedAt) || now - s.fetchedAt > maxAgeMs) throw new CallFailure('refused', `The ${s.listId} sanctions list was last read more than ${Math.round(maxAgeMs / 3_600_000)} hours ago: a stale list does not screen.`)
    // a list with no readable date of its own, or one dated in the future, cannot be shown to be current: it never screens
    if (s.publishedAt === null || !Number.isFinite(s.publishedAt)) throw new CallFailure('refused', `The ${s.listId} sanctions list has no readable date of its own: its own newest date is unknown, so it does not screen.`)
    if (s.publishedAt > now + FUTURE_SKEW_MS) throw new CallFailure('refused', `The ${s.listId} sanctions list's own newest date is in the future: its own newest date cannot be right, so it does not screen.`)
    const lim = maxPublishedAgeMs ?? publishedLimitMs(s.listId)
    if (now - s.publishedAt > lim) throw new CallFailure('refused', `The ${s.listId} sanctions list's own newest date is more than ${Math.round(lim / 86_400_000)} days old: an old file does not screen.`)
  }
}
/** How far ahead of the clock a list's own date may be (clock skew between the publisher and this machine). */
const FUTURE_SKEW_MS = 3_600_000

export type CombinedOutcome = Outcome | 'pending'
const ORDER: Record<CombinedOutcome, number> = { clear: 0, pending: 1, 'possible-match': 2, match: 3 }
/** Several lists screened separately make one answer: the worst outcome (pending sits above clear: an unanswered screening is never clear), every hit, every version. An outcome not in the table is refused. */
export function combineOutcomes(results: readonly { outcome: CombinedOutcome; hits: readonly ScreenHit[]; listsVersion: string }[]): { outcome: CombinedOutcome; hits: ScreenHit[]; listsVersion: string } {
  if (results.length === 0) throw new CallFailure('refused', 'There is nothing to combine: no screening was made, and that is not clear.')
  let outcome: CombinedOutcome = 'clear'
  for (const r of results) {
    if (!Object.hasOwn(ORDER, r.outcome)) throw new CallFailure('refused', `A screening outcome QED does not know ("${String(r.outcome).slice(0, 30)}") cannot be combined.`)
    if (ORDER[r.outcome] > ORDER[outcome]) outcome = r.outcome
  }
  return { outcome, hits: results.flatMap((r) => r.hits), listsVersion: results.map((r) => r.listsVersion).join(';') }
}

// ------------------------------------------------------------------------------------------------ the UN and EU lists (XML)

const unxml = (t: string): string => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim()
const MAX_DEPTH = 24, MAX_ENTRIES = 500_000

/**
 * A one-pass XML reader: it walks the file once, never searching ahead for a closing tag, so a file of unclosed tags costs time in proportion to its length and no more. It accepts
 * elements, attributes in double quotes, text and the `<?xml ?>` line; it refuses a document type, an entity, a comment, a CDATA section, a stray "<", a close tag that is not the
 * open one, nesting past 24 levels, and a file that ends with a tag open. Text is handed over with the element it sits in.
 */
function walkXml(xml: string, on: { open(name: string, attrs: string, stack: readonly string[]): void; text(t: string, stack: readonly string[]): void; close(name: string, stack: readonly string[]): void }): void {
  if (xml.length > MAX_FILE_BYTES) refuse('it is far larger than the lists are')
  if (/<!DOCTYPE|<!ENTITY|<!--|<!\[CDATA\[|<\?xml-stylesheet/i.test(xml.slice(0, 2000)) || xml.includes('<!')) refuse('it declares a document type, an entity, a comment or a CDATA section')
  const TAG = /<(\/?)([A-Za-z][A-Za-z0-9_:.-]*)((?:\s+[A-Za-z_:][A-Za-z0-9_:.-]*="[^"<>]*")*)\s*(\/?)>/y
  const DECL = /<\?xml[^<>]*\?>/y
  const stack: string[] = []
  let at = 0
  while (at < xml.length) {
    const lt = xml.indexOf('<', at)
    if (lt < 0) { if (xml.slice(at).trim() !== '') refuse('it has text outside any element'); break }
    if (lt > at) { const t = xml.slice(at, lt); if (stack.length > 0 && t.trim() !== '') on.text(t, stack) }
    DECL.lastIndex = lt
    if (DECL.test(xml)) { at = DECL.lastIndex; continue }
    TAG.lastIndex = lt
    const m = TAG.exec(xml)
    if (!m) refuse('it holds a tag that is not well formed')
    const [, closing, name, attrs, selfClosing] = m!
    if (closing) {
      if (stack.pop() !== name) refuse('a close tag does not match its open tag')
      on.close(name!, stack)
    } else {
      if (stack.length >= MAX_DEPTH) refuse('it is nested too deeply')
      stack.push(name!)
      on.open(name!, attrs!, stack)
      if (selfClosing) { stack.pop(); on.close(name!, stack) }
    }
    at = TAG.lastIndex
  }
  if (stack.length > 0) refuse('an element is not closed')
}
const ATTR = /(?:^|\s)([A-Za-z_:][A-Za-z0-9_:.-]*)="([^"]*)"/g
const attrOf = (attrs: string, n: string): string | null => { for (const m of attrs.matchAll(ATTR)) if (m[1] === n) return unxml(m[2]!); return null }

/**
 * UN consolidated list, XML: the elements of https://scsanctions.un.org/sc-sanctions.xsd as the research note read them (individuals: FIRST_NAME to FOURTH_NAME,
 * INDIVIDUAL_ALIAS, INDIVIDUAL_DATE_OF_BIRTH; entities: FIRST_NAME, ENTITY_ALIAS). A birth date is a full date only when its TYPE_OF_DATE is EXACT; "APPROXIMATELY" or any
 * other type keeps its year only, so it can never prove a difference.
 */
export function parseUnList(xml: string, fetchedAt: number): ListSet {
  const entries: ListEntry[] = []
  let published = NaN, sawRoot = false
  let rec: { kind: EntryKind; ref: string | null; dataId: string | null; own: string[]; names: ListedName[]; dobs: string[]; regime: string | null } | null = null
  let alias: { quality: string; name: string | null } | null = null
  let dob: Record<string, string> | null = null
  walkXml(xml, {
    open(name, attrs, stack) {
      if (stack.length === 1) { if (name !== 'CONSOLIDATED_LIST') refuse('it is not a CONSOLIDATED_LIST document'); sawRoot = true; published = Date.parse(attrOf(attrs, 'dateGenerated') ?? '') }
      else if (name === 'INDIVIDUAL' || name === 'ENTITY') { if (entries.length >= MAX_ENTRIES) refuse('it lists far more than the lists do'); rec = { kind: name === 'INDIVIDUAL' ? 'individual' : 'entity', ref: null, dataId: null, own: [], names: [], dobs: [], regime: null } }
      else if (rec && (name === 'INDIVIDUAL_ALIAS' || name === 'ENTITY_ALIAS')) alias = { quality: '', name: null }
      else if (rec && name === 'INDIVIDUAL_DATE_OF_BIRTH') dob = {}
    },
    text(t, stack) {
      if (!rec) return
      const leaf = stack[stack.length - 1]!, v = unxml(t)
      if (alias && leaf === 'ALIAS_NAME') alias.name = v
      else if (alias && leaf === 'QUALITY') alias.quality = v
      else if (dob) dob[leaf] = v
      else if (stack[stack.length - 2] === (rec.kind === 'individual' ? 'INDIVIDUAL' : 'ENTITY')) {
        if (['FIRST_NAME', 'SECOND_NAME', 'THIRD_NAME', 'FOURTH_NAME'].includes(leaf)) rec.own.push(v)
        else if (leaf === 'REFERENCE_NUMBER') rec.ref = v
        else if (leaf === 'DATAID') rec.dataId = v
        else if (leaf === 'UN_LIST_TYPE') rec.regime = v
      }
    },
    close(name) {
      if (rec && alias && (name === 'INDIVIDUAL_ALIAS' || name === 'ENTITY_ALIAS')) { if (alias.name) rec.names.push({ text: alias.name, weak: /^low$/i.test(alias.quality) }); alias = null }
      else if (rec && dob && name === 'INDIVIDUAL_DATE_OF_BIRTH') {
        const { DATE: date, YEAR: year, FROM_YEAR: from, TO_YEAR: to, TYPE_OF_DATE: type } = dob
        if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) rec.dobs.push(/^exact$/i.test(type ?? '') ? date : date.slice(0, 4))
        else if (from && to && /^\d{4}$/.test(from) && /^\d{4}$/.test(to)) rec.dobs.push(`${from}/${to}`)
        else if (year && /^\d{4}$/.test(year)) rec.dobs.push(year)
        dob = null
      } else if (rec && (name === 'INDIVIDUAL' || name === 'ENTITY')) {
        const ref = rec.ref ?? rec.dataId
        if (!ref) refuse(`a ${name} has no reference number`)
        if (rec.own.length === 0) refuse(`a ${name} has no name`)
        entries.push({ listId: 'un', ref: ref!, kind: rec.kind, names: [{ text: rec.own.join(' '), weak: false }, ...rec.names], dobs: rec.dobs, regime: rec.regime })
        rec = null
      }
    },
  })
  if (!sawRoot) refuse('it is not a CONSOLIDATED_LIST document')
  if (entries.length === 0) refuse('it lists nobody')
  return { listId: 'un', entries, version: `un:${Number.isFinite(published) ? new Date(published).toISOString().slice(0, 10) : 'undated'}:${sha(xml)}`, fetchedAt, publishedAt: Number.isFinite(published) ? published : null }
}

const EU_KNOWN = new Set(['export', 'sanctionEntity', 'remark', 'regulation', 'subjectType', 'nameAlias', 'citizenship', 'birthdate'])
/**
 * EU consolidated list, XML 1.1, from the instance file's elements as the research note read them (its XSD sits behind EU Login and was not read): `export` (generationDate),
 * `sanctionEntity` (logicalId), `regulation` (programme), `subjectType` (code), `nameAlias` (strong), `citizenship`, `birthdate`. The list's date is the file's own `generationDate`
 * (the note read it on the root), NOT a regulation's date. NOT VERIFIED: the attribute that holds a name (`wholeName` here). The whole file is refused on any element not listed,
 * so a real file with more in it refuses until those elements are read.
 */
export function parseEuList(xml: string, fetchedAt: number): ListSet {
  const entries: ListEntry[] = []
  let published = NaN, sawRoot = false
  let ent: { ref: string; names: ListedName[]; dobs: string[]; code: string | null; regime: string | null } | null = null
  walkXml(xml, {
    open(name, attrs, stack) {
      if (!EU_KNOWN.has(name)) refuse(`it holds an element QED does not know ("${name.slice(0, 40)}")`)
      if (stack.length === 1) { if (name !== 'export') refuse('it is not an EU "export" document'); sawRoot = true; published = Date.parse(attrOf(attrs, 'generationDate') ?? '') }
      else if (name === 'sanctionEntity') {
        if (entries.length >= MAX_ENTRIES) refuse('it lists far more than the lists do')
        const ref = attrOf(attrs, 'logicalId'); if (!ref) refuse('a sanctionEntity has no logicalId')
        ent = { ref: ref!, names: [], dobs: [], code: null, regime: null }
      } else if (ent && name === 'nameAlias') {
        const n = attrOf(attrs, 'wholeName'); if (n === null) refuse('a nameAlias has no name attribute QED knows')
        if (n) ent.names.push({ text: n, weak: attrOf(attrs, 'strong') === 'false' })
      } else if (ent && name === 'subjectType') ent.code = attrOf(attrs, 'code')
      else if (ent && name === 'regulation') ent.regime ??= attrOf(attrs, 'programme')
      else if (ent && name === 'birthdate') { const d = attrOf(attrs, 'birthdate'), y = attrOf(attrs, 'year'); if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) ent.dobs.push(d); else if (y && /^\d{4}$/.test(y)) ent.dobs.push(y) }
    },
    text() { /* remark text and the like: never kept */ },
    close(name) {
      if (ent && name === 'sanctionEntity') {
        if (ent.names.length === 0) refuse('a sanctionEntity has no name')
        entries.push({ listId: 'eu', ref: ent.ref, kind: ent.code === 'person' ? 'individual' : ent.code === 'enterprise' ? 'entity' : 'other', names: ent.names, dobs: ent.dobs, regime: ent.regime })
        ent = null
      }
    },
  })
  if (!sawRoot) refuse('it is not an EU "export" document')
  if (entries.length === 0) refuse('it lists nobody')
  return { listId: 'eu', entries, version: `eu:${Number.isFinite(published) ? new Date(published).toISOString().slice(0, 10) : 'undated'}:${sha(xml)}`, fetchedAt, publishedAt: Number.isFinite(published) ? published : null }
}
