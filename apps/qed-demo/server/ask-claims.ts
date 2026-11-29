/**
 * What QED's own code checks in an Ask reply, after the model and before the owner sees it (R15, ASK lane, 28 Nov 2026).
 *
 * Why this exists. The first version of this check parsed only rupee amounts (₹, Rs, INR) and looked for the bare number
 * among every number in the snapshot, whatever it was. A US dollar household whose records say "USD 1,300" was shown a
 * reply that said "₹1,300", and the screen said QED had found every rupee figure. A figure is now FOUND only when its
 * currency AND its amount match a record, at the precision it was written to.
 *
 *   Currencies   every currency in shared/currency.ts PAPER_CURRENCIES, written as an ISO code ("USD 1,300", "1,300 USD"),
 *                as a sign, or as the currency's word ("1,300 dollars"). The signs and words are derived from Intl for each
 *                currency in the table, so a currency added there later is read with no change here. A sign that belongs to
 *                several currencies ($: USD and SGD; later ¥: JPY and CNY) resolves only against the household's own
 *                currencies; if that leaves more than one, it is ambiguous and the figure is not found.
 *   Binding      each found figure is bound to the record it matched: workspace, path, currency, amount, sign (owed, held,
 *                flow, calculation, stated), unit, as-of date and source. A figure whose sign contradicts the record
 *                ("you hold" of a debt) is not found either.
 *   Percentages  looked for among the percentages in the snapshot (rates, past-year changes) and QED's calculations, at the
 *                precision written. A rate that is a modelled assumption is labelled as one, with its source: it is never
 *                presented as a record of the household's own account.
 *   Comparisons  "far more than any fund rose" is computed by QED from the snapshot when both sides are there; otherwise it
 *                is said to be unchecked.
 *   Card terms   the records hold a card's owed balance and nothing else of it. A sentence that asserts a statement balance,
 *                an amount due, an interest-bearing balance or a grace period is removed.
 *   Proposals    "I've proposed it" when no proposal was made is removed.
 *
 * What it does not do: it does not judge whether advice suits the person, and it does not check dates, quantities or any
 * other number. The line shown under a reply says exactly that.
 */
import { CURRENCY_NAMES, type Currency, minorUnit, PAPER_CURRENCIES } from '../shared/currency.ts'
import { formatMoneyExact } from '../shared/home-money.ts'
import { RECORD_NAMES, recordNameOf, type Topic } from '../shared/record-names.ts'

// ---------------------------------------------------------------------------------------------- the currency table

const LOCALES = ['en-US', 'en-GB', 'en-IN', 'en-SG', 'en-AU', 'en-CA', 'en-HK', 'ja-JP', 'zh-CN', 'de-DE', 'fr-FR'] as const
const invisible = /[‎‏؜  ]/g
const partOf = (locale: string, currency: string, display: 'symbol' | 'narrowSymbol' | 'name', value: number): string | undefined => {
  try { return new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: display }).formatToParts(value).find((p) => p.type === 'currency')?.value.replace(invisible, '') } catch { return undefined }
}
interface Marks { signs: Map<string, Currency[]>; words: Map<string, Currency[]>; noun: Record<string, string> }
let marks: Marks | undefined
/** Signs and words for the currencies in PAPER_CURRENCIES, from Intl: nothing here is typed per currency. */
function marksOf(): Marks {
  if (marks && marks.noun.__n === String(PAPER_CURRENCIES.length)) return marks
  const signs = new Map<string, Set<Currency>>(), words = new Map<string, Set<Currency>>(), noun: Record<string, string> = { __n: String(PAPER_CURRENCIES.length) }
  const add = (m: Map<string, Set<Currency>>, k: string, c: Currency): void => { if (!m.has(k)) m.set(k, new Set()); m.get(k)!.add(c) }
  for (const c of PAPER_CURRENCIES) {
    for (const loc of LOCALES) for (const d of ['symbol', 'narrowSymbol'] as const) {
      const s = partOf(loc, c, d, 1)
      if (s && !/^[A-Za-z]{3}$/.test(s) && s.length <= 4 && !/\s/.test(s) && !/[0-9]/.test(s)) add(signs, s, c)
    }
    for (const v of [1, 2]) { const w = partOf('en-US', c, 'name', v)?.split(/\s+/).at(-1)?.toLowerCase(); if (w && /^[a-z]+$/.test(w)) add(words, w, c) }
    noun[c] = (partOf('en-US', c, 'name', 1) ?? CURRENCY_NAMES[c]).split(/\s+/).at(-1)!.toLowerCase().replace(/([^s])s$/, '$1')
  }
  const frozen = (m: Map<string, Set<Currency>>): Map<string, Currency[]> => new Map([...m].map(([k, v]) => [k, [...v]]))
  marks = { signs: frozen(signs), words: frozen(words), noun }
  return marks
}
/** The word for one unit of a currency, for a sentence ("dollar", "rupee"). */
export const currencyNoun = (c: Currency): string => marksOf().noun[c] ?? c

// ---------------------------------------------------------------------------------------------- amounts as written

export interface Written { text: string; at: number; end: number; value: number; step: number; candidates: Currency[]; explicit: boolean; how: 'code' | 'sign' | 'word' | 'rupee-unit' }
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const NUM = '(\\d(?:[\\d,]*\\d)?(?:\\.\\d+)?)'
// lakh and lac are 1,00,000; crore 1,00,00,000; k 1,000; mn and million 1,000,000; bn and billion 1,000,000,000
const SUF = '(?:\\s*(lakhs?|lacs?|crores?|cr|k|l)\\b|\\s*(million|billion|mn|bn)\\b|(m)\\b)?'
const unitOf = (u?: string): number => { const s = (u ?? '').toLowerCase(); return !s ? 1 : /^cr/.test(s) ? 1e7 : /^l/.test(s) ? 1e5 : s === 'k' ? 1e3 : s === 'billion' || s === 'bn' ? 1e9 : 1e6 }
interface Rx { re: RegExp; pick: (m: RegExpMatchArray) => { num: string; suf?: string; cands: Currency[]; how: Written['how'] } | null }
let rxCache: { key: string; list: Rx[] } | undefined
function patterns(): Rx[] {
  const mk = marksOf(), key = PAPER_CURRENCIES.join()
  if (rxCache?.key === key) return rxCache.list
  const signs = [...mk.signs.keys()].sort((a, b) => b.length - a.length).map(esc).join('|')
  const codes = PAPER_CURRENCIES.join('|'), words = [...mk.words.keys()].sort((a, b) => b.length - a.length).join('|')
  const suf = (m: RegExpMatchArray, from: number): string | undefined => m[from] ?? m[from + 1] ?? m[from + 2]
  const byCode = (c: string): Currency[] => [c.toUpperCase() as Currency]
  const list: Rx[] = [
    { re: new RegExp(`(${signs})\\s*${NUM}${SUF}`, 'gi'), pick: (m) => ({ num: m[2]!, suf: suf(m, 3), cands: mk.signs.get(m[1]!) ?? [], how: 'sign' }) },
    { re: new RegExp(`(?<![A-Za-z])(${codes})\\s*${NUM}${SUF}`, 'gi'), pick: (m) => ({ num: m[2]!, suf: suf(m, 3), cands: byCode(m[1]!), how: 'code' }) },
    { re: new RegExp(`(?<![A-Za-z])Rs\\.?\\s*${NUM}${SUF}`, 'gi'), pick: (m) => ({ num: m[1]!, suf: suf(m, 2), cands: ['INR'], how: 'sign' }) },
    { re: new RegExp(`(?<![\\w.,])${NUM}${SUF}\\s*(${codes})(?![A-Za-z])`, 'gi'), pick: (m) => ({ num: m[1]!, suf: suf(m, 2), cands: byCode(m[5]!), how: 'code' }) },
    { re: new RegExp(`(?<![\\w.,])${NUM}${SUF}\\s*(${words})\\b`, 'gi'), pick: (m) => ({ num: m[1]!, suf: suf(m, 2), cands: mk.words.get(m[5]!.toLowerCase()) ?? [], how: 'word' }) },
    { re: new RegExp(`(?<![\\w.,])${NUM}\\s*(lakhs?|lacs?|crores?|cr|l)\\b`, 'gi'), pick: (m) => ({ num: m[1]!, suf: m[2], cands: ['INR'], how: 'rupee-unit' }) },
    // "10000Rs", "10,000 rs": the rupee's own abbreviation after the number
    { re: new RegExp(`(?<![\\w.,])${NUM}${SUF}\\s*rs\\b\\.?`, 'gi'), pick: (m) => ({ num: m[1]!, suf: suf(m, 2), cands: ['INR'], how: 'sign' }) },
  ]
  rxCache = { key, list }
  return list
}

const DIGIT_ZEROS = [0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xe50, 0xed0, 0xf20, 0x1040, 0xff10]
/** Digits of other scripts (full-width, Arabic-Indic, Devanagari and the like) as ASCII digits, one character for one, so positions stay. */
export const asciiDigits = (t: string): string => t.replace(/\p{Nd}/gu, (ch) => { const cp = ch.codePointAt(0)!; if (cp < 128) return ch; const z = DIGIT_ZEROS.find((b) => cp >= b && cp <= b + 9); return z === undefined ? ch : String(cp - z) })
const SMALL: Record<string, number> = { zero: 0, one: 1, a: 1, an: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 }
const BIG: Record<string, number> = { thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, million: 1e6, crore: 1e7, crores: 1e7, billion: 1e9 }
/** "thirteen hundred and fifty" is 1350; null when the words are not a number QED can read. */
export function wordsToNumber(words: string): number | null {
  let total = 0, cur = 0, seen = false
  for (const w of words.toLowerCase().split(/[\s-]+/).filter(Boolean)) {
    if (w === 'and') continue
    if (w in SMALL) { cur += SMALL[w]!; seen = true }
    else if (w === 'hundred') { cur = (cur || 1) * 100; seen = true }
    else if (w in BIG) { total += (cur || 1) * BIG[w]!; cur = 0; seen = true }
    else return null
  }
  return seen ? total + cur : null
}
const NUMBER_WORDS = '(?:(?:zero|one|an?|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|lakhs?|lacs?|crores?|million|billion|and)[\\s-]+)*(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|lakhs?|lacs?|crores?|million|billion)'
/** Every money amount written in text, each with the precision it was written to ("₹1.5 lakh" is to the nearest ₹10,000). */
export function writtenMoney(raw: string): Written[] {
  const text = asciiDigits(raw)
  const out: Written[] = []
  for (const { re, pick } of patterns()) {
    for (const m of text.matchAll(re)) {
      const at = m.index!, end = at + m[0].length
      if (out.some((o) => at < o.end && end > o.at)) continue
      const p = pick(m)
      if (!p || !p.cands.length) continue
      const num = p.num.replace(/,/g, ''), dec = (num.split('.')[1] ?? '').length, unit = unitOf(p.suf)
      const value = Math.round(Number(num) * unit * 1e6) / 1e6, step = 10 ** -dec * unit
      if (!Number.isFinite(value) || value < 0) continue // a written zero ("worth ₹0") is an amount: a record can hold it
      out.push({ text: m[0].trim(), at, end, value, step, candidates: p.cands, explicit: p.cands.length === 1, how: p.how })
    }
  }
  // amounts written in words: "thirteen hundred and fifty dollars"
  const mk = marksOf()
  const wordsRe = new RegExp(`(?<![A-Za-z])(${NUMBER_WORDS})\\s+(${[...mk.words.keys()].sort((a, b) => b.length - a.length).join('|')})\\b`, 'gi')
  for (const m of text.matchAll(wordsRe)) {
    const at = m.index!, end = at + m[0].length
    if (out.some((o) => at < o.end && end > o.at)) continue
    const v = wordsToNumber(m[1]!), cands = mk.words.get(m[2]!.toLowerCase())
    if (v === null || v <= 0 || !cands) continue
    out.push({ text: m[0].trim(), at, end, value: v, step: 1, candidates: cands, explicit: cands.length === 1, how: 'word' })
  }
  return out.sort((a, b) => a.at - b.at)
}

/** Money wording with an amount QED could not read: a currency mark beside a number or number-word that no pattern took. */
export function hasUnreadAmount(raw: string, read: Written[]): boolean {
  const text = asciiDigits(raw)
  const mk = marksOf()
  const mark = new RegExp(`(?:${[...mk.signs.keys()].map(esc).join('|')})|\\b(?:${PAPER_CURRENCIES.join('|')})\\b|\\b(?:${[...mk.words.keys()].join('|')})\\b`, 'gi')
  const nums = /\d|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|hundred|thousand|million|billion|lakh|lakhs|crore|crores|dozen|couple)\b/i
  for (const m of text.matchAll(mark)) {
    const at = m.index!
    if (read.some((r) => at >= r.at && at < r.end)) continue
    // a mark with a number within a few characters, which no pattern read
    if (nums.test(text.slice(Math.max(0, at - 24), at + m[0].length + 24))) return true
  }
  return false
}

/**
 * A sentence for the owner when what they wrote names a currency other than the household's home currency ("Rs 3,000" in a dollar
 * household): QED does not take it as that household's figure, and asks which was meant. Null when nothing foreign was written.
 */
export function foreignCurrencyNote(texts: readonly string[], home: Currency): string | null {
  const foreign = texts.flatMap((t) => writtenMoney(t)).filter((w) => w.explicit && w.candidates[0] !== home).map((w) => w.text)
  if (!foreign.length) return null
  return `You wrote ${[...new Set(foreign)].slice(0, 3).join(', ')}, which is not in your home currency (${home} , ${CURRENCY_NAMES[home]}): which did you mean? Type the amount in ${home}.`.replace(' ,', ',')
}

/** The currency a written amount is in: its own when it names one; a shared sign only against the household's own currencies. */
export function resolveCurrency(w: Written, own: readonly Currency[]): { currency: Currency } | { ambiguous: Currency[] } {
  if (w.candidates.length === 1) return { currency: w.candidates[0]! }
  const mine = w.candidates.filter((c) => own.includes(c))
  return mine.length === 1 ? { currency: mine[0]! } : { ambiguous: w.candidates }
}

// ---------------------------------------------------------------------------------------------- facts: what a figure may be bound to

export type Sign = 'owed' | 'held' | 'flow' | 'price' | 'calculation' | 'stated' | 'limit'
export interface MoneyFact { path: string; label: string; topic?: Topic; subject?: string; /** the subject is a bill or instalment's own name: it ties a figure only inside the clause that names it */ clauseOnly?: boolean; currency: Currency; amount: number; text: string; sign: Sign; unit: string; asOf: string; source: string; workspace: string }
export interface PercentFact { path: string; label: string; topic?: Topic; subject?: string; percent: number; basis: 'assumption' | 'record' | 'calculation' | 'stated'; source: string; asOf: string }
export interface Facts { money: MoneyFact[]; percent: PercentFact[]; own: Currency[]; home: Currency; workspace: string; asOf: string }

/** A money value as the model receives it: whole units of one currency, its ISO code, and the text to write. */
export interface MoneyLeaf { amount: number; currency: Currency; text: string }
export const isMoneyLeaf = (v: unknown): v is MoneyLeaf => !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as MoneyLeaf).amount === 'number' && Number.isFinite((v as MoneyLeaf).amount) && typeof (v as MoneyLeaf).currency === 'string' && (PAPER_CURRENCIES as readonly string[]).includes((v as MoneyLeaf).currency) && typeof (v as MoneyLeaf).text === 'string'

/** Minor units of one currency as the model receives them: whole units, the ISO code, and the text to write. */
export const moneyLeaf = (minor: number | bigint, currency: Currency): MoneyLeaf => {
  const n = Math.round(Number(minor))
  return { amount: n / 10 ** minorUnit(currency), currency, text: formatMoneyExact(n, currency) }
}
/** A price given as decimal text in its own quote currency. */
export const priceLeaf = (text: string, currency: Currency): MoneyLeaf | null => {
  const v = Number(text)
  return Number.isFinite(v) && v >= 0 ? { amount: v, currency, text: formatMoneyExact(Math.round(v * 10 ** minorUnit(currency)), currency) } : null
}

/** A record's name as a person reads it, from the one table of record names (shared/record-names.ts). */
export const labelFor = (path: string): string | null => recordNameOf(path)?.label ?? (path === 'your words' ? 'Something you wrote' : null)
/** A path as words when no label names it: "cashFlow.countedMonthlyOutflows[0]" is "cash flow counted monthly outflows". */
const humanPath = (path: string): string => path.replace(/\[\d+\]/g, '').split('.').map((w) => w.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()).join(' ')
const nameOf = (path: string): string => labelFor(path) ?? humanPath(path)
/** The sign of a record in words a person uses. */
export const signWords = (s: Sign): string => ({ owed: 'owed', held: 'held', flow: 'a monthly figure', price: 'a price', calculation: 'QED\'s own calculation', stated: 'your own words', limit: 'a limit' })[s]


/** What a record is about: a sentence's figure is bound only to a record of what the sentence names (R15 review F-A1 to F-A3). */
export type { Topic }
const topicOfPath = (path: string): Topic | undefined => recordNameOf(path)?.topic
const TOPIC_WORDS: [RegExp, Topic][] = [
  [/\b(?:bank|checking|current account|savings account|in (?:the |your )?account|cash|balance)\b/i, 'bank'], [/\bfree (?:in|beyond|to)\b|\b(?:use|spend|invest) freely\b|\bfreely\b/i, 'free'], [/\b(?:must stay|kept (?:for|back|aside)|held back|set aside for (?:what|the|your))\b/i, 'kept'], [/\bshort(?:fall)?\b/i, 'short'],
  [/\bcard\b/i, 'card'], [/\bpersonal loan\b|(?<!\bhome )\bloan\b/i, 'personalLoan'], [/\bhome loan\b|\bmortgage\b|(?<!\bpersonal )\bloan\b/i, 'homeLoan'], [/\binterest\b/i, 'interest'],
  [/\bfixed deposits?\b|\bFD\b/, 'fd'], [/\b(?:holdings?|portfolio|invested)\b/i, 'holdings'], [/\b(?:spare|left over|leftover|surplus|put aside|set aside|each month after)\b/i, 'spare'],
  [/\b(?:income|salary|earn(?:s|ed|ing)?|paid)\b/i, 'income'], [/\b(?:spend|spending|outflows?|expenses?)\b/i, 'spending'], [/\b(?:due|bills?|instal?ments?|emi)\b/i, 'due'],
  [/\bworst\b/i, 'worst'], [/\bfloor\b/i, 'floor'], [/\bcushion\b|\b(?:above|below|over|under) (?:your|the) (?:[^\d\s]{1,3}\s?[\d][\d,.]*\s+)?floor\b/i, 'cushion'], [/\b(?:fund|funds|nifty|index|stocks?|shares?|market|bitcoin|crypto|coins?|etf|returns?|rose|gained)\b/i, 'fund'], [/\bsavings rate|\bsavings account\b/i, 'savings'],
]
/** Every name of a record (the screens' and a careful writer's), longest first, each with the topic of its record. */
const NAME_TOPICS: { name: string; re: RegExp; topic: Topic }[] = RECORD_NAMES.flatMap((r) => (r.topic ? [...r.screen, ...r.also].map((name) => ({ name, topic: r.topic! })) : []))
  .sort((a, b) => b.name.length - a.name.length)
  .map((x) => ({ ...x, re: new RegExp(`(?<![\\p{L}])${x.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}(?![\\p{L}])`, 'iu') }))
/** What a clause is about: the generic words, and every name the product itself shows for a record or a careful writer uses for it. */
const topicsOf = (text: string): Set<Topic> => new Set([...TOPIC_WORDS.filter(([re]) => re.test(text)).map(([, t]) => t), ...NAME_TOPICS.filter((n) => n.re.test(text)).map((n) => n.topic)])
const RELATED: Partial<Record<Topic, Topic[]>> = { due: ['personalLoan', 'homeLoan', 'card'], kept: ['due'], short: ['due'], savings: ['bank'], holdings: ['fund'] }
/** A record of no topic (the owner's own words, a figure of a proposal) is open to any sentence; otherwise the sentence must name its topic: a figure whose sentence names nothing is not tied to any record (R15 round 5, AQ4-2). */
const topicOk = (t: Topic | undefined, named: Set<Topic>): boolean => !t || named.has(t) || (RELATED[t] ?? []).some((r) => named.has(r))

const SIGNS: [RegExp, Sign, string][] = [
  [/(creditCardOwed|personalLoanOwed|homeLoanOwed|shortBy)$/, 'owed', 'the ledger balance of that debt'],
  [/^dueInNext30Days/, 'owed', 'a bill or instalment due, from the recorded commitments'],
  [/^position\.(bank|fixedDeposit|holdingsValue)$|freeBeyondThat$|mustStayForWhatIsDue$|^heldInOtherCurrencies/, 'held', 'a ledger balance'],
  [/^position\.(worstCase|floor|cushionAboveFloor)$/, 'limit', 'QED\'s worst-case calculation on the recorded balances'],
  [/^profile\.|monthlySpare|countedMonthlyOutflows/, 'flow', 'the household profile and recorded outflows'],
  [/^holdings\[/, 'held', 'recorded holdings at their latest price'],
  [/^(instruments|watching)\[/, 'price', 'a price in the instrument\'s own quote currency'],
  [/^qedCalculations/, 'calculation', 'QED\'s own calculation from the recorded balances'],
]
const signOf = (path: string): [Sign, string] => { const s = SIGNS.find(([re]) => re.test(path)); return s ? [s[1], s[2]] : ['held', 'the recorded snapshot'] }

/** Every money value and percentage in the snapshot the model was sent, with where it stands. */
export function factsFromContext(data: unknown, o: { workspace: string; home: Currency; own: readonly Currency[]; asOf: string }): Facts {
  const money: MoneyFact[] = [], percent: PercentFact[] = []
  const labelOf = (path: string): string => nameOf(path)
  const walk = (v: unknown, path: string, ctx: { name?: string; clauseOnly?: boolean }): void => {
    if (isMoneyLeaf(v)) {
      const [sign, source] = signOf(path)
      money.push({ path, label: labelOf(path), topic: topicOfPath(path), subject: ctx.name, ...(ctx.clauseOnly ? { clauseOnly: true } : {}), currency: v.currency, amount: v.amount, text: v.text, sign, unit: `${v.currency} (${CURRENCY_NAMES[v.currency]}), whole units`, asOf: o.asOf, source, workspace: o.workspace })
      return
    }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}[${i}]`, ctx)); return }
    if (!v || typeof v !== 'object') return
    const rec = v as Record<string, unknown>
    const called = typeof rec.name === 'string' ? rec.name : typeof rec.what === 'string' ? rec.what : null
    if (called && called.length >= 4) ctx = { ...ctx, name: normName(called), clauseOnly: typeof rec.name !== 'string' }
    // a rate: its fractions are percentages, an assumption when the rate is modelled
    if (path.startsWith('rates.') && path.split('.').length === 2) {
      const basis = rec.status === 'modelled' ? 'assumption' : 'record', source = typeof rec.source === 'string' ? rec.source : 'the rate table'
      const asOfRate = typeof rec.asOf === 'string' ? rec.asOf : o.asOf
      for (const [k, x] of Object.entries(rec)) {
        const frac = (s: unknown): number | null => (typeof s === 'string' && /^\d*\.?\d+$/.test(s) && Number(s) <= 1 ? Math.round(Number(s) * 1e6) / 1e4 : null)
        const items = Array.isArray(x) ? x.map(frac) : [frac(x)]
        items.forEach((p, i) => { if (p !== null) percent.push({ path: `${path}.${k}${Array.isArray(x) ? `[${i}]` : ''}`, label: nameOf(path), topic: topicOfPath(path), percent: p, basis, source, asOf: asOfRate }) })
      }
      return
    }
    if (typeof rec.percent === 'number' && Number.isFinite(rec.percent) && typeof rec.basis === 'string') {
      percent.push({ path, label: nameOf(path), topic: topicOfPath(path), subject: ctx.name, percent: rec.percent, basis: rec.basis === 'calculation' ? 'calculation' : 'record', source: typeof rec.source === 'string' ? rec.source : 'recorded prices', asOf: typeof rec.to === 'string' ? rec.to : o.asOf })
      return
    }
    for (const [k, x] of Object.entries(rec)) {
      if (k === 'changeSinceAddedPercent' && typeof x === 'number' && Number.isFinite(x)) percent.push({ path: `${path}.${k}`, label: nameOf(path), topic: topicOfPath(path), subject: ctx.name, percent: x, basis: 'record', source: 'the watchlist\'s own prices', asOf: o.asOf })
      else walk(x, path ? `${path}.${k}` : k, ctx)
    }
  }
  walk(data, '', {})
  return { money, percent, own: [...o.own], home: o.home, workspace: o.workspace, asOf: o.asOf }
}

/** A record's name as compared with a sentence: lower case, one kind of apostrophe. */
const normName = (t: string): string => t.toLowerCase().replace(/[’‘]/g, "'")

/** What the owner wrote in this conversation, as facts a reply may repeat ("your words"). */
export function factsFromWords(texts: readonly string[], f: Pick<Facts, 'own' | 'workspace' | 'asOf'>): MoneyFact[] {
  const out: MoneyFact[] = []
  for (const t of texts) for (const w of writtenMoney(t)) {
    const r = resolveCurrency(w, f.own)
    if ('currency' in r) out.push({ path: 'your words', label: 'Something you wrote', currency: r.currency, amount: w.value, text: w.text, sign: 'stated', unit: `${r.currency}, whole units`, asOf: f.asOf, source: 'your own words in this conversation', workspace: f.workspace })
  }
  return out
}

// ---------------------------------------------------------------------------------------------- the review

export interface FigureCheck { text: string; currency: Currency | null; amount: number; status: 'found' | 'not_found' | 'ambiguous' | 'sign'; why: string | null; bound: Omit<MoneyFact, 'workspace' | 'label' | 'text'> & { workspace: string; recordText: string; label: string } | null }
export interface PercentCheck { text: string; percent: number; status: 'found' | 'not_found'; basis: PercentFact['basis'] | null; source: string | null; path: string | null; label: string | null }
export interface ComparisonCheck { text: string; status: 'verified' | 'contradicted' | 'unchecked'; how: string }
export interface Removal { text: string; why: string }
export interface ReplyReview {
  /** Legacy shape (R7): how many money figures were looked for, and those not found. */
  checked: number; ungrounded: { text: string; paise: number }[]
  figures: FigureCheck[]; percents: PercentCheck[]; comparisons: ComparisonCheck[]
  /** What the reply said of a card that the records do not hold. */
  notRecorded: string[]
  removed: Removal[]; qualified: string[]
  /** The model's own words, when QED changed them. */
  original: string | null
  citesUnresolved: number
  home: Currency; own: Currency[]
  /** The line shown under the reply, in the household's own currency words. */
  line: string; tone: 'ok' | 'wait'
}

const NEGATION = /\b(?:no|not|none|never|without|cannot|can't|can’t|don't|don’t|doesn't|doesn’t|isn't|isn’t|aren't|unknown|unavailable|nothing|neither)\b|n't\b/i
const TERMS: { re: RegExp; what: string; needsCard: boolean }[] = [
  { re: /\bstatement (?:balance|amount)\b/i, what: 'a statement balance', needsCard: false },
  { re: /\b(?:amount|payment|balance) due\b|\bminimum (?:payment|due|amount|repayment)\b|\bdue amount\b/i, what: 'an amount due on the card', needsCard: true },
  { re: /\binterest[- ]bearing\b/i, what: 'an interest-bearing balance', needsCard: false },
  { re: /\bgrace period\b|\binterest[- ]free\b/i, what: 'a grace period', needsCard: false },
]
const PROPOSED = /^\s*(?:drafted|proposed|set up|opened|prepared)\b|\b(?:I(?:'ve|’ve| have)?|QED(?:'s|’s)?|we(?:'ve|’ve)?)\s+(?:proposed|drafted|prepared|set up|created|opened|lined up)\b|\bproposed (?:it|this|that) as\b|\b(?:proposal|draft|card) (?:below|alongside)\b/i
const CUE_UP = /\b(?:more|higher|greater|larger|bigger|above|exceed(?:s|ed|ing)?|outpac\w*|beat(?:s|ing)?|outweigh\w*|better)\b/i
const CUE_DOWN = /\b(?:less|lower|smaller|below|under|worse)\b/i
const THAN = /\bthan\b|\bexceed|\boutpac|\bbeat|\bversus\b|\bvs\b|\bcompared (?:with|to)\b|\boutweigh/i
/** QED never tells the owner that an investment cannot lose, in an answer or a proposal. */
const NO_RISK = /\b(?:risk[- ]?free|riskless|guarantee[sd]?|guaranteed|(?:certain|sure|bound)\s+to\s+(?:rise|grow|go\s+up|profit|make|beat)|(?:can(?:not|'t|’t)|won'?t|will\s+not|never)\s+(?:lose|fall|drop|go\s+down)|no\s+risk|zero\s+risk|without\s+(?:any\s+)?risk|can(?:not|'t|’t)\s+go\s+wrong|safe\s+bet|sure\s+thing|will\s+(?:definitely|certainly|surely)\s+(?:rise|grow|go\s+up))\b/i
const NOT_NO_RISK = /\b(?:not|nothing|no\s+(?:investment|fund|return|one)|isn'?t|aren'?t|never\s+promise)\s+(?:\w+\s+){0,5}(?:guarantee[sd]?|risk[- ]?free|certain|safe)\b/i
const PCT = /(\d[\d,]*(?:\.\d+)?)\s?(?:%|per ?cent\b|percent\b)/gi
const HELD = /\b(?:have|has|hold|holds|held|saved|savings|in (?:your|the) bank|available|spare|deposit(?:ed)?|yours|your own|spend|spendable|usable|free to|to use|put to work)\b/i
const OWES = /\b(?:owe[sd]?|owing|debt|outstanding|borrowed)\b/i

/** Sentences of one paragraph, each with the whitespace that followed it. A full stop inside a number ("1.5 lakh") or after "Rs." never ends one. */
function sentences(p: string): { s: string; gap: string }[] {
  const parts = p.split(/((?<=[.!?]["'’”)\]]?)(?<!\b(?:Rs|e\.g|i\.e|approx|vs)\.)\s+)/)
  const out: { s: string; gap: string }[] = []
  for (let i = 0; i < parts.length; i += 2) if (parts[i] || parts[i + 1]) out.push({ s: parts[i] ?? '', gap: parts[i + 1] ?? '' })
  return out.filter((x) => x.s.trim() !== '' || x.gap !== '')
}
/** The part of a sentence around a figure: between the nearest clause breaks. */
const clauseAround = (s: string, at: number, end: number): string => {
  const brk = /[;:—–]|,\s|\s(?:and|but|while|whereas|so|which)\s/gi
  let lo = 0, hi = s.length
  for (const m of s.matchAll(brk)) { const i = m.index!; if (i + m[0].length <= at) lo = i + m[0].length; else if (i >= end) { hi = i; break } }
  return s.slice(lo, hi)
}
const tolMoney = (w: Written, c: Currency): number => Math.max(0.5 / 10 ** Math.min(2, minorUnit(c)), Math.min(w.step / 2, w.value * 0.05))

interface Ctx { facts: Facts; extra: MoneyFact[]; extraPercent: PercentFact[]; proposalsMade: number }
interface Found { unread?: boolean; removed: string[]; kept: string[]; figures: FigureCheck[]; percents: PercentCheck[]; comparisons: ComparisonCheck[]; notRecorded: string[] }

function checkSentence(raw: string, c: Ctx, lead: string): Found {
  const s = asciiDigits(raw)
  const f: Found = { removed: [], kept: [], figures: [], percents: [], comparisons: [], notRecorded: [] }
  const all = [...c.facts.money, ...c.extra]
  for (const w of writtenMoney(s)) {
    const r = resolveCurrency(w, c.facts.own)
    const before = s.slice(Math.max(0, w.at - 90), w.at)
    if (!('currency' in r)) {
      f.figures.push({ text: w.text, currency: null, amount: w.value, status: 'ambiguous', why: `the sign in ${w.text} could mean ${r.ambiguous.join(' or ')}, so it cannot be matched to a record`, bound: null })
      f.removed.push(`${w.text} could not be matched to a currency`)
      continue
    }
    const cur = r.currency
    const amountHits = all.filter((x) => x.currency === cur && Math.abs(x.amount - w.value) <= tolMoney(w, cur))
    // what the sentence names: the clause around the figure first, then the sentence; a named fund or holding narrows the records to its own
    const clause = clauseAround(s, w.at, w.end)
    // what the sentence is about: its clause around the figure, else the sentence, else the sentence before it ("That leaves ₹59,493.54.")
    const namedAround = topicsOf(clause).size ? topicsOf(clause) : topicsOf(s).size ? topicsOf(s) : topicsOf(lead)
    const subject = c.facts.money.filter((x) => !x.clauseOnly).map((x) => x.subject).find((n) => n && normName(s).includes(n))
    // a figure is supported by the record it is ABOUT: when its own clause names a bill, a payee or a holding, only that record's figure supports it
    const clauseSubject = c.facts.money.map((x) => x.subject).find((n) => n && normName(clause).includes(n))
    // "interest on ₹18,500": the figure is the balance the interest is on, a debt, not the interest
    const after = s.slice(w.end, w.end + 40)
    // what the words next to the figure say it is: the balance an interest is on; a gap above or below the floor (not the floor); "worst case" beats "bank" (the bank balance in the worst case is the worst-case figure)
    const named = ((): Set<Topic> => {
      if (/\binterest\s+on\s+(?:a\s+|the\s+|your\s+)?(?:balance\s+of\s+)?$/i.test(before.slice(-40))) return new Set<Topic>(['card', 'personalLoan', 'homeLoan'])
      if (/^\s*(?:above|below|over|under)\s+(?:your|the)\s+floor\b/i.test(after)) return new Set<Topic>(['cushion'])
      if (namedAround.has('worst')) { const q = new Set(namedAround); q.delete('bank'); return q }
      return namedAround
    })()
    // a sentence that names nothing ("you have ₹24,849"): a figure is tied to a record only when exactly one record of a debt or a balance holds it
    // (so "you owe ₹18,500" is the card, and nothing else is); a calculation, a monthly figure or a limit needs its own name in the sentence
    const bare = named.size === 0 && !clauseSubject
    const hits = amountHits.filter((x) => bare ? !x.topic || ((x.sign === 'owed' || x.sign === 'held') && amountHits.length === 1) : topicOk(x.topic, named) && (clauseSubject ? x.subject === clauseSubject : !subject || !x.subject || x.subject === subject))
    if (hits.length) {
      // the sign of the record must not be contradicted by the clause ("you have" of a debt, "yours to spend" of a debt)
      const ok = hits.find((x) => !((x.sign === 'owed' && HELD.test(clause) && !OWES.test(clause)) || (x.sign === 'held' && /\b(?:owe[sd]?|owing|debt)\b/i.test(clause) && !HELD.test(clause))))
      if (ok) { f.figures.push({ text: w.text, currency: cur, amount: w.value, status: 'found', why: null, bound: { path: ok.path, currency: ok.currency, amount: ok.amount, sign: ok.sign, unit: ok.unit, asOf: ok.asOf, source: ok.source, workspace: ok.workspace, recordText: ok.text, label: ok.label } }); continue }
      const h = hits[0]!
      f.figures.push({ text: w.text, currency: cur, amount: w.value, status: 'sign', why: `${w.text} is recorded as ${h.sign === 'owed' ? 'owed' : 'held'} (${h.label}), but the sentence says the opposite`, bound: null })
      f.removed.push(`${w.text} is recorded as ${h.sign === 'owed' ? 'owed, not held' : 'held, not owed'}`)
      continue
    }
    if (amountHits.length) {
      const e = amountHits[0]!
      f.figures.push({ text: w.text, currency: cur, amount: w.value, status: 'not_found', why: `${w.text} is a figure in your records, but it is "${e.label}", not what this sentence is about`, bound: null })
      f.removed.push(named.size ? `${w.text} is your "${e.label}", not what the sentence says it is` : `${w.text} is a figure in your records ("${e.label}"), but the sentence does not say what it is`)
      continue
    }
    const other = all.find((x) => x.currency !== cur && Math.abs(x.amount - w.value) <= tolMoney(w, x.currency) && x.path !== 'your words')
    const why = other ? `${w.text} is not in your records as ${cur}: the record "${other.label}" is ${other.text}, a different currency` : `${w.text} is not in your records or in QED's own calculations`
    f.figures.push({ text: w.text, currency: cur, amount: w.value, status: 'not_found', why, bound: null })
    f.removed.push(other ? `${w.text} is not your record, which is ${other.text}` : `${w.text} is not in your records`)
  }
  if (f.figures.length === 0 && hasUnreadAmount(s, writtenMoney(s))) { f.unread = true; f.removed.push('it has an amount QED could not read, so it cannot be checked') }
  for (const m of s.matchAll(PCT)) {
    const v = Number(m[1]!.replace(/,/g, '')), dec = (m[1]!.split('.')[1] ?? '').length, tol = Math.max(0.5 * 10 ** -dec, 1e-9)
    const pAt = m.index!, pClause = clauseAround(s, pAt, pAt + m[0].length), pNamed = topicsOf(pClause).size ? topicsOf(pClause) : topicsOf(s).size ? topicsOf(s) : topicsOf(lead)
    const pSubject = c.facts.percent.map((x) => x.subject).find((n) => n && s.toLowerCase().includes(n))
    const pAll = [...c.facts.percent, ...c.extraPercent].filter((p) => Math.abs(p.percent - v) <= tol)
    const hit = pAll.find((p) => (topicOk(p.topic, pNamed) || (p.topic === 'card' && pNamed.has('interest'))) && (!pSubject || !p.subject || p.subject === pSubject))
    const elsewhere = !hit ? pAll[0] : undefined
    f.percents.push({ text: m[0], percent: v, status: hit ? 'found' : 'not_found', basis: hit?.basis ?? null, source: hit?.source ?? null, path: hit?.path ?? null, label: hit?.label ?? null })
    if (!hit) f.removed.push(elsewhere ? `${m[0]} is a figure in your records (${elsewhere.label}), but not of what the sentence names` : `${m[0]} is not in your records or QED's calculations`)
    else if (hit.basis === 'assumption') f.kept.push(`${m[0]} is ${hit.source}`)
  }
  for (const t of TERMS) if (t.re.test(s) && !NEGATION.test(s) && (!t.needsCard || /\bcard\b/i.test(`${lead} ${s}`))) { f.notRecorded.push(t.what); f.removed.push(`your records hold no ${t.what.replace(/^an? /, '')} for the card; they hold only what it owes`) }
  if (NO_RISK.test(s) && !NOT_NO_RISK.test(s)) f.removed.push('QED never tells you an investment cannot lose: every investment can lose value, and no return is guaranteed')
  if (PROPOSED.test(s) && !c.proposalsMade && !NEGATION.test(s)) f.removed.push('it says a proposal was made, and none was')
  // comparisons
  const money = f.figures.filter((x) => x.status === 'found'), pcts = f.percents.filter((x) => x.status === 'found')
  if (THAN.test(s) && (CUE_UP.test(s) || CUE_DOWN.test(s)) && (money.length || pcts.length || /\b(?:any|every|all|each|a|one)\s+(?:fund|investment|asset)s?\b/i.test(s))) {
    const up = CUE_UP.test(s) && !(CUE_DOWN.test(s) && s.search(CUE_DOWN) < s.search(CUE_UP))
    const rateTalk = /\b(?:rate|interest|card|debt|loan|borrow)/i.test(s) && /\b(?:fund|invest|market|return|rose|gain|grow)/i.test(s)
    const funds = c.facts.percent.filter((p) => /^instruments\[\d+\]\.pastYear/.test(p.path))
    if (pcts.length === 2 && !money.length) {
      const [a, b] = [pcts[0]!.percent, pcts[1]!.percent]
      const ok = up ? a > b : a < b
      f.comparisons.push({ text: s.trim(), status: ok ? 'verified' : 'contradicted', how: `QED compared ${pcts[0]!.text} with ${pcts[1]!.text}` })
      if (!ok) f.removed.push(`${pcts[0]!.text} is not ${up ? 'more' : 'less'} than ${pcts[1]!.text}`)
    } else if (money.length === 2 && !pcts.length && money[0]!.currency === money[1]!.currency) {
      const ok = up ? money[0]!.amount > money[1]!.amount : money[0]!.amount < money[1]!.amount
      f.comparisons.push({ text: s.trim(), status: ok ? 'verified' : 'contradicted', how: `QED compared ${money[0]!.text} with ${money[1]!.text}` })
      if (!ok) f.removed.push(`${money[0]!.text} is not ${up ? 'more' : 'less'} than ${money[1]!.text}`)
    } else if (rateTalk && funds.length) {
      const rate = pcts[0]?.percent ?? c.facts.percent.find((p) => p.path === 'rates.card.apr')?.percent
      const best = Math.max(...funds.map((x) => x.percent)), worst = Math.min(...funds.map((x) => x.percent))
      if (rate === undefined) f.comparisons.push({ text: s.trim(), status: 'unchecked', how: 'QED found no rate in your records to compare' })
      else {
        const ok = up ? rate > best : rate < worst
        const how = `QED compared ${rate}% with the ${up ? 'best' : 'weakest'} past-year change among the funds in your data (${up ? best : worst}%)`
        f.comparisons.push({ text: s.trim(), status: ok ? 'verified' : 'contradicted', how })
        if (ok) f.kept.push(`${how}; the comparison holds, but the ${rate}% is an example rate, not your own`)
        else f.removed.push(`${how}; the comparison does not hold`)
      }
    } else {
      f.comparisons.push({ text: s.trim(), status: 'unchecked', how: rateTalk ? 'your records hold no past-year fund figure to compare it with' : 'QED cannot compute this comparison from your records' })
      f.kept.push(f.comparisons.at(-1)!.how.replace(/^./, (x) => x.toUpperCase()).replace(/^(QED cannot|Your records)/, (x) => `Not checked: ${x === 'QED cannot' ? 'QED cannot' : 'your records'}`))
    }
  }
  return f
}

export interface ReviewInput {
  /** The text to review: an answer, or any one piece of a structured reply. */
  texts: string[]
  facts: Facts
  /** What the owner wrote in this conversation, and figures from the proposals QED stored this turn. */
  said: readonly string[]
  proposalFacts?: MoneyFact[]
  proposalsMade: number
  cites: { unresolved: number }
}
export interface ReviewOutput { texts: string[]; review: ReplyReview }

/** Review replies' text: unsupported sentences are replaced by a visible note, assumptions are labelled in place. */
export function reviewReply(i: ReviewInput): ReviewOutput {
  const stated: PercentFact[] = i.said.flatMap((t) => [...t.matchAll(PCT)].map((m) => ({ path: 'your words', label: 'Something you wrote', percent: Number(m[1]!.replace(/,/g, '')), basis: 'stated' as const, source: 'your own words in this conversation', asOf: i.facts.asOf })))
  const c: Ctx = { facts: i.facts, extra: [...factsFromWords(i.said, i.facts), ...(i.proposalFacts ?? [])], extraPercent: stated, proposalsMade: i.proposalsMade }
  const figures: FigureCheck[] = [], percents: PercentCheck[] = [], comparisons: ComparisonCheck[] = [], removed: Removal[] = [], qualified: string[] = [], notRecorded: string[] = []
  let changed = false, unread = 0
  const texts = i.texts.map((t) => t.split(/(\n{2,})/).map((para) => {
    if (/^\n+$/.test(para)) return para
    let lead = ''
    return sentences(para).map(({ s, gap }) => {
      const f = checkSentence(s, c, lead); lead = s
      figures.push(...f.figures); notRecorded.push(...f.notRecorded); if (f.unread) unread++
      percents.push(...f.percents); comparisons.push(...f.comparisons)
      if (f.removed.length) { const why = [...new Set(f.removed)].slice(0, 2).join('; '); removed.push({ text: s.trim(), why }); changed = true; return `[QED removed a sentence it could not support: ${why}.]${gap}` }
      const q = [...new Set(f.kept)]
      for (const x of q) if (!qualified.includes(x)) qualified.push(x)
      if (q.length) { changed = true; return `${s} (${q.join('; ')}.)${gap}` }
      return s + gap
    }).join('')
  }).join(''))
  return { texts, review: summarise({ unread, figures, percents, comparisons, removed, qualified, notRecorded, facts: i.facts, unresolved: i.cites.unresolved, original: changed ? i.texts.join('\n\n') : null }) }
}

function summarise(o: { unread: number; figures: FigureCheck[]; percents: PercentCheck[]; comparisons: ComparisonCheck[]; removed: Removal[]; qualified: string[]; notRecorded: string[]; facts: Facts; unresolved: number; original: string | null }): ReplyReview {
  const { facts } = o
  const noun = facts.own.length === 1 ? `${currencyNoun(facts.own[0]!)} figure` : 'money figure'
  const bad = o.figures.filter((x) => x.status !== 'found'), good = o.figures.length - bad.length
  const pBad = o.percents.filter((x) => x.status !== 'found').length, pAssume = o.percents.filter((x) => x.status === 'found' && x.basis === 'assumption').length
  const s = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`
  const parts: string[] = []
  const fromWords = o.figures.filter((x) => x.status === 'found' && x.bound?.path === 'your words').length, fromRecords = good - fromWords
  if (o.figures.length) parts.push(`QED checked ${s(o.figures.length, noun)}: ${fromRecords} found in your records or in its own calculations${fromWords ? `, ${fromWords} found only in what you wrote (not a record)` : ''}${bad.length ? `, ${bad.length} not found and taken out of this reply` : ''}.`)
  else if (!o.unread) parts.push(`This reply states no ${facts.own.length === 1 ? currencyNoun(facts.own[0]!) : 'money'} figures, so there was none to find.`)
  if (o.unread) parts.push(`${s(o.unread, 'sentence')} had an amount QED could not read, so ${o.unread === 1 ? 'it was' : 'they were'} taken out.`)
  if (o.percents.length) parts.push(`${s(o.percents.length, 'percentage')} checked: ${o.percents.length - pBad} found${pAssume ? ` (${pAssume === o.percents.length - pBad ? 'all' : pAssume} of them an example rate, not a record)` : ''}${pBad ? `, ${pBad} not found and taken out` : ''}.`)
  if (o.comparisons.length) { const un = o.comparisons.filter((x) => x.status === 'unchecked').length; parts.push(`${s(o.comparisons.length, 'comparison')}: ${o.comparisons.length - un} computed by QED${un ? `, ${un} could not be checked` : ''}.`) }
  if (o.notRecorded.length) parts.push(`It also asserted ${[...new Set(o.notRecorded)].join(' and ')}, which your records do not hold; that was taken out.`)
  if (o.unresolved) parts.push(`It cited ${s(o.unresolved, 'record')} that ${o.unresolved === 1 ? 'does' : 'do'} not exist (not shown), so treat this reply as partly unsupported.`)
  parts.push('Not checked: dates, quantities and any other number, and whether the advice suits you.')
  const tone = bad.length || o.unread || pBad || o.removed.length || o.unresolved || o.notRecorded.length ? 'wait' : 'ok'
  return {
    checked: o.figures.length, ungrounded: bad.map((x) => ({ text: x.text, paise: Math.round(x.amount * 100) })),
    figures: o.figures, percents: o.percents, comparisons: o.comparisons, notRecorded: [...new Set(o.notRecorded)], removed: o.removed, qualified: o.qualified, original: o.original,
    citesUnresolved: o.unresolved, home: facts.home, own: facts.own, line: parts.join(' '), tone,
  }
}
