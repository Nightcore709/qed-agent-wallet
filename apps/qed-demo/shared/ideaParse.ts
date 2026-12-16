/**
 * Reading an investment idea written in plain words (R13, the Grow journey's first step), by fixed rules, not a
 * model: "₹50,000 into the Nifty 50 index fund", "a monthly SIP of ₹5,000 in the flexi cap fund", "buy bitcoin",
 * "move idle cash to a liquid fund", and (R15) a request for an allocation: "I want to invest 10000Rs. Make the best
 * allocation strategy for me across 3 securities. I want to invest for 1yr and my risk appetite is high."
 *
 * Every field is typed and keeps the words it came from: the amount and its currency, how many securities, the horizon,
 * the risk appetite, once or every month, the market. What the words leave open, or say twice in two ways, becomes a
 * question; nothing that matters is guessed. A count ("3 securities"), a duration ("1yr"), a percentage, a date, a year
 * or a number in a fund's name is never an amount. A risk appetite never names an instrument, and nothing does unless
 * the person named it. A request for a strategy is research: the result is a reading, never an order.
 *
 * R15 fault this replaces: the old amount pattern needed a word boundary after the digits, so "10000Rs" (currency after
 * the number, no space) did not match; the scan moved on and took the 3 of "3 securities" as ₹3. No instrument was named,
 * so the page asked "Into what?" with every listed instrument, Bitcoin first; horizon and risk had no field and were lost.
 */

import { minorUnit } from './currency.ts'
import { decimalToMinor } from './fixed.ts'

export interface IdeaInstrument { id: string; name: string; kind: string; category?: string }
export interface IdeaPlan {
  /** buy: put money into an investment; park: move idle cash into a liquid fund; allocate: split a sum across several (research only) */
  action: 'buy' | 'park' | 'allocate'
  instrumentId: string | null
  /** paise; null until the owner says */
  amount: number | null
  cadence: 'once' | 'monthly' | null
  /** allocate only: how many securities the sum is split across */
  count?: number | null
}
export interface Question { key: 'instrument' | 'amount' | 'cadence' | 'count'; text: string; choices?: { value: string; label: string }[] }
export interface IdeaReading { plan: IdeaPlan; heard: string[]; questions: Question[]; refusal: string | null; intent: IdeaIntent }

/** A field read from the words, with the words it came from ("" when the field is implied, never when it is guessed). */
export interface Typed<T> { value: T; words: string }
export type IdeaCurrency = 'INR' | 'USD' | 'CNH' | 'CNY' | 'HKD' | 'JPY' | 'EUR' | 'GBP'
export type RiskAppetite = 'low' | 'moderate' | 'high'
export interface IdeaIntent {
  /** single: one investment; allocation: a sum split across several */
  kind: 'single' | 'allocation'
  /** a request for a strategy, an allocation or advice: research, never an order */
  research: boolean
  /** in the currency's minor units (paise for rupees); null when none is readable or two disagree */
  amount: Typed<number> | null
  /** the currency as written; null when none was written (an idea is in rupees) or when it is ambiguous ("¥") */
  currency: Typed<IdeaCurrency> | null
  count: Typed<number> | null
  /** months */
  horizon: Typed<number> | null
  risk: Typed<RiskAppetite> | null
  cadence: Typed<'once' | 'monthly'> | null
  market: Typed<string> | null
  /** the investments the words name, by id (only ones offered) */
  named: string[]
  /** two instructions that disagree, in words; each is asked about */
  conflicts: string[]
  /** why this cannot be read as an idea here (a sale, borrowing, another currency, something not offered); null otherwise */
  stop: string | null
}

/** Which words name which investment. Order matters: the more specific first ("next 50" before "nifty 50"). */
const NAMES: { id: string; re: RegExp; words: string }[] = [
  { id: 'amfi:120684', re: /\bnifty\s*next\s*50\b|\bnext\s*50\b/i, words: 'the Nifty Next 50 index fund' },
  { id: 'amfi:120716', re: /\bnifty(\s*50|\s*fifty)?\b/i, words: 'the Nifty 50 index fund' },
  { id: 'amfi:122639', re: /\bflexi\s*-?\s*cap\b|\bparag\b|\bppfas\b|\bflexi\b/i, words: 'the flexi cap fund' },
  { id: 'amfi:148381', re: /\bs\s*&\s*p\s*500\b|\bs\s*and\s*p\b|\bus\s+(stocks?|shares|market|index)\b|\bamerican\s+(stocks?|shares|market)\b/i, words: 'the S&P 500 index fund' },
  { id: 'amfi:119788', re: /\bgold\b/i, words: 'the gold fund' },
  { id: 'amfi:118701', re: /\bliquid\s*fund\b|\bliquid\b/i, words: 'the liquid fund' },
  { id: 'amfi:119110', re: /\bovernight\b/i, words: 'the overnight fund' },
  { id: 'amfi:119771', re: /\barbitrage\b/i, words: 'the arbitrage fund' },
  { id: 'coindcx:BTCINR', re: /\bbitcoin\b|\bbtc\b/i, words: 'bitcoin' },
  { id: 'coindcx:ETHINR', re: /\bether(eum)?\b|\beth\b/i, words: 'ether' },
  { id: 'coindcx:USDTINR', re: /\btether\b|\busdt\b/i, words: 'tether (USDT)' },
]
/** Named things QED does not offer as an idea, and what it says. */
const NOT_OFFERED: { re: RegExp; says: (w: string) => string }[] = [
  { re: /\b(dogecoin|doge|solana|xrp|ripple|cardano|shiba(?: inu)?|litecoin|polygon|nfts?|memecoins?)\b/i, says: (w) => `QED does not offer ${w} here. The digital assets it lists are bitcoin, ether and tether, each named by you; nothing is chosen for you in their place.` },
  { re: /\b(tesla|apple|amazon|google|alphabet|microsoft|nvidia|netflix|meta platforms)\b/i, says: (w) => `${w[0]!.toUpperCase()}${w.slice(1)} is a US share, priced and bought in US dollars, and an idea here is worked out in rupees, so QED does not test it as one. US shares are bought from Grow's "Buy or sell by hand", in dollars.` }, // rupee-ok: an idea is worked out in rupees; this names the currency the words used or the one QED needs
  { re: /\b(real estate|property|land|plots?)\b/i, says: (w) => `QED does not offer ${w} here: it tests ideas for the funds, shares, bonds and digital assets it lists.` },
  { re: /\b(fixed deposits?|fds?|ppf|nps|recurring deposits?|insurance)\b/i, says: (w) => `QED does not offer ${/^fds?$/i.test(w) ? 'a fixed deposit' : w} as an idea here: it tests ideas for the funds, shares, bonds and digital assets it lists.` },
]
const UNIT: Record<string, number> = { k: 1e3, thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, l: 1e5, crore: 1e7, crores: 1e7, cr: 1e7, million: 1e6, mn: 1e6, hundred: 1e2 }
const WORD_N: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, eighteen: 18, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, half: 0.5 }
const NUMWORD = '(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|eighteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)'
const CCY: [RegExp, IdeaCurrency | '¥'][] = [
  [/^(₹|rs|rs\.|inr|rupees?)$/i, 'INR'], [/^(hk\$|hkd)$/i, 'HKD'], [/^(us\$|\$|usd|dollars?)$/i, 'USD'], [/^cnh$/i, 'CNH'],
  [/^(cny|rmb|yuan|renminbi)$/i, 'CNY'], [/^¥$/, '¥'], [/^(jpy|yen)$/i, 'JPY'], [/^(€|eur|euros?)$/i, 'EUR'], [/^(£|gbp|pounds?)$/i, 'GBP'],
]
const CCY_NAME: Record<IdeaCurrency, string> = { INR: 'Indian rupees', USD: 'US dollars', CNH: 'offshore Chinese yuan', CNY: 'Chinese yuan', HKD: 'Hong Kong dollars', JPY: 'Japanese yen', EUR: 'euros', GBP: 'pounds sterling' } // rupee-ok: an idea is worked out in rupees; this names the currency the words used or the one QED needs
/** The decimal places of the currency an amount is written in: the rupee's when none is named, and the rupee's for the ambiguous yen sign (no figure is acted on for it). */
const minorOf = (c: IdeaCurrency | '¥' | null): number => minorUnit(c === null || c === '¥' ? 'INR' : c)
const currencyOf = (w: string): IdeaCurrency | '¥' | null => CCY.find(([re]) => re.test(w.trim()))?.[1] ?? null

const PRE = '(₹|rs\\.?|inr|hk\\$|us\\$|\\$|usd|hkd|cnh|cny|rmb|¥|jpy|eur|€|gbp|£)'
const POST = '(rs|inr|rupees?|usd|dollars?|hkd|cnh|cny|rmb|yuan|renminbi|yen|jpy|euros?|pounds?)' // rupee-ok: an idea is worked out in rupees; this names the currency the words used or the one QED needs
const NUM = '(\\d{1,3}(?:,\\d{2,3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)'
const UNITS = '(k|thousand|lakhs?|lacs?|l|crores?|cr|million|mn)'
const AMOUNT_RE = new RegExp(`(?<![\\p{L}\\d.,$₹¥€£])(?:${PRE}\\s*)?${NUM}(?:\\s*${UNITS})?(?:\\s*${POST})?(?![\\p{L}\\d])`, 'giu')
const HORIZON_RE = new RegExp(`(?:\\b(for|over|within|in|horizon of|holding period of|period of|hold(?:ing)? (?:it )?for)\\s+(?:about\\s+|around\\s+|the next\\s+)?)?\\b(\\d+(?:\\.\\d+)?|${NUMWORD}|half a)\\s*-?\\s*(yrs?|years?|months?|mths?|mos?)\\b`, 'gi')
const COUNT_RE = new RegExp(`\\b(\\d+|two|three|four|five|six|seven|eight|nine|ten)\\s+(?:(?:different|separate|distinct|good|best|indian|mutual|index|top|growth)\\s+)*(securities|security|stocks?|shares|funds?|schemes?|assets?|instruments?|investments?|holdings?|companies|names|etfs?|options|picks|baskets?)\\b`, 'gi')

/** Blank a match out, keeping every other character where it was. */
const blank = (s: string, re: RegExp): string => s.replace(re, (m) => ' '.repeat(m.length))
/** The text with everything that is a number but never an amount blanked: percentages, durations, counts, dates, years, numbers in names. */
function maskNonAmounts(t: string): string {
  let m = t
  m = blank(m, /\d+(?:\.\d+)?\s*(?:%|percent\b|per\s*cent\b)/gi)
  m = blank(m, /\b\d+(?:\.\d+)?\s*-?\s*(?:yrs?|years?|months?|mths?|mos?|weeks?|wks?|days?)\b/gi)
  m = blank(m, COUNT_RE)
  m = blank(m, /\btop\s+\d+\b/gi)
  // R15-FA-30: a day and a month, with the year that follows them, is a date ("on 15 March 2027" is not ₹2,027)
  m = blank(m, /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(?:,?\s*\d{4})?\b/gi)
  m = blank(m, /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?,?\s+(?:19|20)\d{2}\b/gi)
  m = blank(m, /\b(?:jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?\b(?:,?\s*\d{4})?/gi)
  m = blank(m, /\b\d{1,4}[/-]\d{1,2}[/-]\d{1,4}\b/g)
  m = blank(m, /\b\d+(?:st|nd|rd|th)\b/gi)
  // R15-FA-30: a range of years is a period ("from 2026 to 2030")
  m = blank(m, /\b(?:19|20)\d{2}\s*(?:to|till|until|through|and|-|–)\s*(?:19|20)\d{2}\b/gi)
  m = m.replace(/\b(in|by|since|until|till|from|before|after|year|fy|around|circa|of)\s+((?:19|20)\d{2})(?:-\d{2})?\b/gi, (all, p: string) => p + ' '.repeat(all.length - p.length))
  m = blank(m, /\bfy\s*\d{2,4}(?:-\d{2})?\b/gi)
  for (const n of NAMES) m = blank(m, new RegExp(n.re.source, 'gi'))
  return m
}

const WORD_UNIT: Record<string, number> = { hundred: 1e2, thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, crore: 1e7, crores: 1e7 }
const WTOK = '(?:a|an|and|half|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|lakhs?|lacs?|crores?)'
const WORD_RUN_RE = new RegExp(`\\b${WTOK}(?:[\\s-]+${WTOK})*\\b`, 'gi')
const SMALL: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 }
/** The value of a run of number words, read whole in the Indian way (crore, lakh, thousand, hundred, each at most once and in that
 *  order), or null when any word does not fit: never a partial reading. */
function wordsValue(toks: string[]): number | null {
  let total = 0, cur = 0, last = Infinity
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i]!
    if (w === 'and') { if (toks[i + 1] === 'a' && toks[i + 2] === 'half' && cur > 0) { cur += 0.5; i += 2 } continue }
    if (w === 'half') { if ((toks[i + 1] === 'a' || toks[i + 1] === 'an') && cur === 0) { cur = 0.5; i++; continue } return null }
    if (w === 'a' || w === 'an') { if (cur !== 0) return null; cur = 1; continue }
    if (w === 'hundred') { if (!(cur > 0) || cur >= 100) return null; cur *= 100; continue }
    const u = WORD_UNIT[w]
    if (u) { if (!(cur > 0) || u >= last) return null; total += cur * u; last = u; cur = 0; continue }
    const n = SMALL[w]
    if (n === undefined) return null
    if (cur === 0 || cur % 100 === 0) cur += n
    else if (n < 10 && cur % 10 === 0 && cur % 100 >= 20) cur += n
    else return null
  }
  return total + cur
}

interface ReadAmount { minor: number; currency: IdeaCurrency | '¥' | null; words: string; currencyWords: string }
/** Every amount written in the text, in order, with the currency it was written in (null when none was). */
function amountsIn(text: string): ReadAmount[] {
  const t = text.replace(/\s+/g, ' ')
  const m = maskNonAmounts(t)
  const out: (ReadAmount & { at: number })[] = []
  for (const x of m.matchAll(AMOUNT_RE)) {
    const [, pre, num, unit, post] = x
    const n = Number(num!.replace(/,/g, '')) * (unit ? UNIT[unit.toLowerCase()] ?? 1 : 1)
    // a bare small number (no currency, no unit) is a count or an age far more often than money: not an amount
    if (!pre && !unit && !post && n < 100) continue
    const c1 = pre ? currencyOf(pre) : null, c2 = post ? currencyOf(post) : null
    if (!Number.isFinite(n) || n <= 0) continue
    const currency = c1 && c2 && c1 !== c2 ? '¥' : c1 ?? c2
    // R17: in the smallest units of the currency the words name (a yen is whole, a dinar has thousandths); no currency named is the rupee, as before
    const minor = Number(decimalToMinor(num!.replace(/,/g, ''), unit ? UNIT[unit.toLowerCase()] ?? 1 : 1, minorOf(currency)))
    if (!Number.isSafeInteger(minor)) continue
    out.push({ at: x.index!, minor, currency, words: t.slice(x.index!, x.index! + x[0].length).trim(), currencyWords: (pre ?? post ?? '').trim() })
  }
  // R15-FA-37, FA-38: a number in words is read whole ("ten thousand five hundred" is ₹10,500, never ₹10,000) or not at all, and it
  // is money only where the sentence makes it money: a currency beside it, or the object of invest, put, buy, spend and the like
  for (const x of m.matchAll(WORD_RUN_RE)) {
    const toks = x[0].toLowerCase().split(/[\s-]+/)
    while (toks.length && ['and', 'a', 'an'].includes(toks[toks.length - 1]!)) toks.pop()
    while (toks.length && toks[0] === 'and') toks.shift()
    if (!toks.some((w) => w in WORD_UNIT)) continue
    const n = wordsValue(toks)
    const lead = x[0].toLowerCase().indexOf(toks[0]!)
    const at = x.index! + Math.max(0, lead)
    const end = at + x[0].slice(Math.max(0, lead)).replace(/(?:[\s-]+(?:and|a|an))+$/i, '').length
    const before = t.slice(0, at), after = t.slice(end)
    if (/^\s*(?:percent|per\s*cent|%|times|thanks|ways|reasons|people|years?|months?|weeks?|days?|units?|funds?|stocks?|shares|securities)\b/i.test(after)) continue
    const pre = /(₹|\brs\.?|\binr|\brupees?)\s*$/i.exec(before), post = new RegExp(`^\\s*${POST}\\b`, 'i').exec(after)
    const verb = /\b(?:invest(?:ing|ed)?|put(?:ting)?|buy(?:ing)?|spend(?:ing)?|sav(?:e|ing)|park(?:ing)?|mov(?:e|ing)|allocat\w*|split(?:ting)?|add(?:ing)?|deposit(?:ing)?|transfer(?:ring)?|sip of|sum of|amount of|worth|have|with)\s+(?:(?:about|around|roughly|just|only|another|over|nearly|some|me|my)\s+)?$/i.test(before.replace(/(₹|\brs\.?|\binr|\brupees?)\s*$/i, ''))
    if (!pre && !post && !verb) continue
    if (n === null) { out.push({ at, minor: -1, currency: null, words: t.slice(at, end).trim(), currencyWords: '' }); continue }
    const cw = pre?.[1] ?? post?.[1] ?? ''
    out.push({ at, minor: Number(decimalToMinor(n, 1, minorOf(cw ? currencyOf(cw) : null))), currency: cw ? currencyOf(cw) : null, words: (pre ? pre[0].trim() + ' ' : '') + t.slice(at, end).trim() + (post ? post[0].replace(/^\s*/, ' ') : ''), currencyWords: cw })
  }
  return out.sort((a, b) => a.at - b.at).map(({ at: _at, ...r }) => r)
}

/** R17: an amount is divided by ITS currency's own smallest unit (a yen is whole, a dinar has thousandths), as amountsIn stored it. */
export const fmtMinor = (minor: number, c: IdeaCurrency | null): string => { const v = (minor / 10 ** minorOf(c)).toLocaleString('en-IN'); return c === 'INR' || c === null ? `₹${v}` : `${c} ${v}` }

/** The amount in rupees written in the text, or null when none is readable, it is in another currency, or two amounts disagree. */
export function amountOf(text: string): number | null {
  const read = amountsIn(text)
  if (read.some((x) => x.minor < 0)) return null
  const a = distinct(read)
  return a.length === 1 && (a[0]!.currency === null || a[0]!.currency === 'INR') ? a[0]!.minor : null
}
function distinct(a: ReadAmount[]): ReadAmount[] {
  const seen = new Map<string, ReadAmount>()
  for (const x of a) { const k = `${x.currency === null ? 'INR' : x.currency}:${x.minor}`; if (!seen.has(k)) seen.set(k, x) }
  return [...seen.values()]
}

function numberOf(w: string): number | null {
  const s = w.toLowerCase()
  if (s === 'half a') return 0.5
  if (/^\d/.test(s)) return Number(s)
  return WORD_N[s] ?? null
}
const months = (n: number, unit: string): number => (/^(y|yr|yrs|year|years)$/i.test(unit) ? Math.round(n * 12) : Math.round(n))

const LEVERAGE = /\b(borrow|borrowing|loan|leverage[d]?|margin|futures?|f\s*&\s*o|derivatives?|(?:call|put)\s+options?|options?\s+(?:trading|contracts?)|short[- ]?sell(?:ing)?|go(?:ing)? short|shorting)\b/i
const SELL = /\b(sell|redeem|exit|cash out|withdraw)\b/i
const ALLOCATION_WORDS = /\b(allocat\w*|portfolio|diversif\w*|split|basket|strategy|spread (?:it |the money |this )?(?:across|between|over \d+ (?:securities|funds|stocks)))\b/i
const RESEARCH_WORDS = /\b(best|recommend\w*|suggest\w*|advi[cs]e|should i|strategy|allocat\w*|plan for me)\b/i

/** Every field of what the text asks for, each with its words; a pure function of the text and what QED offers. */
export function readIntent(text: string, investable?: IdeaInstrument[]): IdeaIntent {
  const t = text.trim().replace(/\s+/g, ' ')
  const offered = investable ? new Set(investable.map((i) => i.id)) : null
  const conflicts: string[] = []

  // the investments named, most specific first, each name taken out before the next is looked for
  const named: string[] = []
  let rest = t
  for (const n of NAMES) {
    if (offered && !offered.has(n.id)) continue
    if (n.re.test(rest)) { named.push(n.id); rest = rest.replace(new RegExp(n.re.source, 'gi'), ' ') }
  }

  // the horizon: "for 1yr", "12 months", "for a year" ("a year" on its own is how often, not how long)
  const horizons: Typed<number>[] = []
  for (const x of t.matchAll(HORIZON_RE)) {
    const prep = x[1], w = x[2]!, n = numberOf(w)
    if (n === null || (!/^\d/.test(w) && !prep && w.toLowerCase() !== 'half a')) continue
    const mo = months(n, x[3]!)
    if (mo > 0 && mo <= 600) horizons.push({ value: mo, words: t.slice(x.index! + (prep ? x[0].indexOf(w, prep.length) : 0), x.index! + x[0].length).trim() })
  }
  const hz = [...new Map(horizons.map((h) => [h.value, h])).values()]
  if (hz.length > 1) conflicts.push(`You wrote two horizons, ${hz.map((h) => `“${h.words}”`).join(' and ')}.`)
  const horizon = hz.length === 1 ? hz[0]! : null
  const noHorizon = blank(t, HORIZON_RE)

  // how many securities
  const counts: Typed<number>[] = []
  // read with every fund's name blanked, so "Nifty 50 index fund" is not fifty funds
  let unnamed = t
  for (const n of NAMES) unnamed = blank(unnamed, new RegExp(n.re.source, 'gi'))
  for (const x of unnamed.matchAll(COUNT_RE)) {
    // "5 shares of SPY" is a quantity of one security, not a number of securities (R15-FA-40)
    if (/^(shares?|units?|stocks?)$/i.test(x[2]!) && /^\s+of\b/i.test(unnamed.slice(x.index! + x[0].length))) continue
    const n = numberOf(x[1]!); if (n !== null && n >= 1 && n <= 50) counts.push({ value: n, words: x[0].trim() }) }
  const cs = [...new Map(counts.map((c) => [c.value, c])).values()]
  if (cs.length > 1) conflicts.push(`You wrote ${cs.map((c) => `“${c.words}”`).join(' and ')}.`)
  const count = cs.length === 1 ? cs[0]! : null

  // the risk appetite: said back, never used to choose anything
  const risks: Typed<RiskAppetite>[] = []
  const level = (w: string): RiskAppetite => (/high|aggressive/i.test(w) ? 'high' : /low|conservative|cautious|safe/i.test(w) ? 'low' : 'moderate')
  for (const x of t.matchAll(/\brisk(?:\s+(?:appetite|tolerance|profile|level|taking|capacity))?\s*(?:is\s+|of\s+|:\s*|=\s*)?(?:very\s+|quite\s+|fairly\s+)?(high|low|medium|moderate)\b/gi)) risks.push({ value: level(x[1]!), words: x[0].trim() })
  for (const x of t.matchAll(/\b(?:very\s+)?(high|low|medium|moderate)[\s-]+risk\b/gi)) risks.push({ value: level(x[1]!), words: x[0].trim() })
  for (const x of t.matchAll(/\b(?:very\s+)?(aggressive|conservative|cautious)\b/gi)) risks.push({ value: level(x[1]!), words: x[0].trim() })
  const rv = [...new Set(risks.map((r) => r.value))]
  if (rv.length > 1) conflicts.push(`You wrote two risk appetites, ${[...new Map(risks.map((r) => [r.value, r])).values()].map((r) => `“${r.words}”`).join(' and ')}.`)
  const risk = rv.length === 1 ? risks[0]! : null

  // once or every month, read with the horizon taken out ("for a month" is how long)
  const monthlyW = /\b(sip|monthly|every month|each month|a month|per month|month by month)\b/i.exec(noHorizon)
  const onceW = /\b(at once|(?<!\b(?:not|than)\s(?:just\s|only\s)?)(?:just\s+this\s+|just\s+|only\s+)?once(?!\s+(?:a|an|per|every|each|in\s+(?:a|an|every|each)|i|we|you|he|she|they|it|the|my|our|your|his|her|their|this|that|these|those)\b)|one[- ]time|one[- ]off|lump[- ]?sum|single (?:payment|investment|sum|purchase|order))\b/i.exec(t) // read in the words as written, so what follows "once" is seen: "once a month", "once a week", "once I am paid" and "not just once" are not one run; "at once" keeps its own words (when, not how often)
  const nowW = /\b(today|right now|now)\b/i.exec(noHorizon)
  let cadence: Typed<'once' | 'monthly'> | null = null
  if (monthlyW && onceW) conflicts.push(`You wrote both “${onceW[0]}” and “${monthlyW[0]}”.`)
  else if (monthlyW) cadence = { value: 'monthly', words: monthlyW[0] }
  else if (onceW ?? nowW) cadence = { value: 'once', words: (onceW ?? nowW)![0] }

  // the amount and its currency
  const read = amountsIn(t)
  const unreadable = read.find((a) => a.minor < 0)
  const all = distinct(read.filter((a) => a.minor >= 0))
  if (unreadable) conflicts.push(`QED could not read “${unreadable.words}” as an exact amount; write it in figures.`)
  let amount: Typed<number> | null = null, currency: Typed<IdeaCurrency> | null = null
  let ambiguous = false
  if (all.length > 1) conflicts.push(`You wrote ${all.map((a) => fmtMinor(a.minor, a.currency === '¥' ? null : a.currency)).join(' and ')}.`)
  else if (all.length === 1 && !unreadable) {
    const a = all[0]!
    amount = { value: a.minor, words: a.words }
    if (a.currency === '¥') ambiguous = true
    else if (a.currency) currency = { value: a.currency, words: a.currencyWords }
  }

  const market = /\b(india|indian|nse|bse)\b/i.exec(t) ? { value: 'India', words: /\b(india|indian|nse|bse)\b/i.exec(t)![0] }
    : /\b(us market|us stocks|us shares|american|nasdaq|nyse|wall street)\b/i.exec(t) ? { value: 'United States', words: /\b(us market|us stocks|us shares|american|nasdaq|nyse|wall street)\b/i.exec(t)![0] }
      : /\b(china|chinese|hong kong|hk)\b/i.exec(t) ? { value: 'China and Hong Kong', words: /\b(china|chinese|hong kong|hk)\b/i.exec(t)![0] } : null

  const kind: IdeaIntent['kind'] = count?.value === 1 ? 'single' : (count && count.value >= 2) || (ALLOCATION_WORDS.test(t) && named.length !== 1) ? 'allocation' : 'single'
  if (kind === 'allocation' && !cadence && !conflicts.some((c) => /both/.test(c))) cadence = { value: 'once', words: '' }

  // what stops the reading: a sale, borrowing, another currency, something QED does not offer
  let stop: string | null = null
  if (LEVERAGE.test(t)) stop = 'QED does not borrow, use leverage or trade derivatives for you: what you could lose would not be limited to what you put in.'
  else if (SELL.test(t)) stop = 'This journey tests ideas for putting money in. To sell or redeem, use "Buy or sell" on Grow; QED shows the estimate before you approve.'
  else {
    for (const n of NOT_OFFERED) { const x = n.re.exec(t); if (x) { stop = n.says(x[0].toLowerCase()); break } }
    if (!stop && ambiguous) stop = `“¥” is written for both the Chinese yuan and the Japanese yen. Which did you mean? Write CNY, CNH or JPY, or the amount in rupees: an idea here is worked out in rupees.` // rupee-ok: an idea is worked out in rupees; this names the currency the words used or the one QED needs
    if (!stop && currency && currency.value !== 'INR') {
      const c = currency.value
      stop = `You wrote ${amount!.words} (${CCY_NAME[c]}, ${c}). An idea here is worked out in rupees, and QED does not convert it for you: write the amount in rupees. ${c === 'USD' ? 'US shares are bought in US dollars from Grow\'s "Buy or sell by hand".' : c === 'CNH' || c === 'CNY' || c === 'HKD' ? 'China and Hong Kong shares are bought in their own currency on Grow\'s China and Hong Kong page.' : 'QED holds no investments in that currency.'}` // rupee-ok: an idea is worked out in rupees; this names the currency the words used or the one QED needs
    }
  }
  return { kind, research: kind === 'allocation' || RESEARCH_WORDS.test(t), amount, currency, count, horizon, risk, cadence, market, named, conflicts, stop }
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
/** "3" as "three", up to ten. */
export const countWords = (n: number): string => NUMBER_WORDS[n] ?? String(n)
/** A horizon in months, in words: "one year", "18 months". */
export const horizonWords = (mo: number): string => (mo % 12 === 0 ? `${countWords(mo / 12)} year${mo === 12 ? '' : 's'}` : `${countWords(mo)} month${mo === 1 ? '' : 's'}`)
export const RISK_WORDS: Record<RiskAppetite, string> = { low: 'low risk', moderate: 'moderate risk', high: 'high risk' }

export function readIdea(text: string, investable: IdeaInstrument[]): IdeaReading {
  const t = text.trim().replace(/\s+/g, ' ')
  const heard: string[] = []
  const intent = readIntent(t, investable)
  const none = (refusal: string): IdeaReading => ({ plan: { action: 'buy', instrumentId: null, amount: null, cadence: null }, heard, questions: [], refusal, intent })
  if (!t) return none('Write an idea, or pick one.')
  if (intent.stop) return none(intent.stop)
  const rupees = intent.amount && (!intent.currency || intent.currency.value === 'INR') ? intent.amount.value : null
  const amountConflict = intent.conflicts.find((c) => /^You wrote ₹/.test(c) && / and /.test(c)) ? distinct(amountsIn(t)).filter((a) => a.currency === null || a.currency === 'INR') : []
  const amountQ = (fallback: string): Question => amountConflict.length > 1
    ? { key: 'amount', text: `You wrote ${amountConflict.map((a) => fmtMinor(a.minor, null)).join(' and ')}: which one?`, choices: amountConflict.map((a) => ({ value: String(a.minor), label: fmtMinor(a.minor, null) })) }
    : { key: 'amount', text: fallback }
  const cadenceConflict = intent.conflicts.find((c) => c.startsWith('You wrote both'))
  const cadenceQ: Question = { key: 'cadence', text: cadenceConflict ? `${cadenceConflict} Once, or every month?` : 'Once, or every month?', choices: [{ value: 'once', label: 'Once' }, { value: 'monthly', label: 'Every month' }] }
  const cadence = intent.cadence?.value ?? null

  if (intent.kind === 'allocation') {
    const count = intent.count?.value ?? null
    if (rupees !== null) heard.push(`₹${(rupees / 100).toLocaleString('en-IN')}`)
    if (count !== null) heard.push(`across ${countWords(count)} securities`)
    if (intent.horizon) heard.push(`for ${horizonWords(intent.horizon.value)}`)
    if (intent.risk) heard.push(`${RISK_WORDS[intent.risk.value]} appetite`)
    if (cadence) heard.push(cadence === 'monthly' ? 'every month' : 'once')
    const questions: Question[] = []
    if (rupees === null) questions.push(amountQ(cadence === 'monthly' ? 'How much each month, in rupees?' : 'How much in all, in rupees?')) // rupee-ok: an idea is worked out in rupees; this names the currency the words used or the one QED needs
    if (count === null) questions.push({ key: 'count', text: intent.conflicts.find((c) => /securities|funds|stocks/.test(c)) ? `${intent.conflicts.find((c) => /securities|funds|stocks/.test(c))} Across how many securities?` : 'Across how many securities?', choices: [2, 3, 4].map((n) => ({ value: String(n), label: `${countWords(n)[0]!.toUpperCase()}${countWords(n).slice(1)}` })) })
    if (!cadence) questions.push(cadenceQ)
    return { plan: { action: 'allocate', instrumentId: null, amount: rupees, cadence, count }, heard, questions, refusal: null, intent }
  }

  const park = /\b(idle|spare|extra|surplus)\s+(cash|money)\b|\bpark\b|\bsweep\b/i.test(t)
  let instrumentId: string | null = intent.named[0] ?? null
  const first = NAMES.find((n) => n.id === instrumentId)
  if (first) heard.push(first.words)
  // "index fund" alone names two funds here: ask which, rather than choosing one
  const indexOnly = !instrumentId && /\bindex\s*fund\b/i.test(t)
  if (park && !instrumentId && investable.some((i) => i.id === 'amfi:118701')) { instrumentId = 'amfi:118701'; heard.push('the liquid fund') }
  if (rupees !== null) heard.push(`₹${(rupees / 100).toLocaleString('en-IN')}`)
  const cad: IdeaPlan['cadence'] = cadence ?? (park && !cadenceConflict ? 'once' : null)
  if (cad) heard.push(cad === 'monthly' ? 'every month' : 'once')
  if (intent.horizon) heard.push(`for ${horizonWords(intent.horizon.value)}`)
  if (intent.risk) heard.push(`${RISK_WORDS[intent.risk.value]} appetite`)
  const questions: Question[] = []
  const choicesOf = (filter: (i: IdeaInstrument) => boolean) => investable.filter(filter).map((i) => ({ value: i.id, label: i.name.replace(/ \(.*\)$/, '') }))
  if (!instrumentId) questions.push({ key: 'instrument', text: indexOnly ? 'Which index fund?' : 'Into what?', choices: indexOnly ? choicesOf((i) => i.category === 'index') : choicesOf(() => true) })
  // idle cash is what is free; how much of it to move is the owner's choice (the server offers the figures)
  if (rupees === null) questions.push(amountQ(park ? 'How much of your free money?' : cad === 'monthly' ? 'How much each month?' : 'How much?'))
  if (!cad) questions.push(cadenceQ)
  return { plan: { action: park ? 'park' : 'buy', instrumentId, amount: rupees, cadence: cad }, heard, questions, refusal: null, intent }
}

/** The ideas offered to pick, as a person would write them. */
export const PICKS = [
  '₹50,000 into the Nifty 50 index fund',
  'A monthly SIP of ₹5,000 in the flexi cap fund',
  'Buy ₹2,000 of bitcoin',
  'Move idle cash to a liquid fund',
] as const
