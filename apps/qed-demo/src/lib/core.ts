/**
 * The interface's data layer: one API client, one live event stream, a hook that keeps a resource current, a tiny
 * router and formatting. The server is the only source of truth; nothing here keeps money state of its own.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { inr as inrBase } from '../../shared/money.ts'
import { homeMoney, homeMoneyExact, homeMoneyWords, setHomeCurrencySource } from '../../shared/home-money.ts'
import { type Currency, isPaperCurrency } from '../../shared/currency.ts'
import { DEFAULT_ZONE, isZone, offsetMs, zonedInstant, zonedParts, zoneLabel } from '../../shared/zone.ts'

// ------------------------------------------------------------------------------------------------ API client

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly fields: Record<string, string>
  constructor(status: number, code: string, message: string, fields: Record<string, string> = {}) {
    super(message)
    this.status = status
    this.code = code
    this.fields = fields
  }
}

let csrf = ''
export const setCsrf = (t: string): void => { csrf = t }
const signedOutListeners = new Set<() => void>()
export const onSignedOut = (fn: () => void): (() => void) => { signedOutListeners.add(fn); return () => signedOutListeners.delete(fn) }

export async function api<T = Record<string, unknown>>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      method, credentials: 'same-origin',
      headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-QED-Client': 'web', 'X-QED-CSRF': csrf },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
    })
  } catch {
    throw new ApiError(0, 'unreachable', 'QED\'s service on this QED installation is not answering. Check that it is running, then try again.')
  }
  let json: unknown = null
  try { json = await res.json() } catch { /* an empty or non-JSON reply is handled below */ }
  if (!res.ok) {
    const e = (json as { error?: { code?: string; message?: string; fields?: Record<string, string> } } | null)?.error
    if (res.status === 401 && e?.code === 'signed_out') signedOutListeners.forEach((fn) => fn())
    throw new ApiError(res.status, e?.code ?? 'error', e?.message ?? `The request failed (${res.status}).`, e?.fields ?? {})
  }
  return json as T
}

// ------------------------------------------------------------------------------------------------ live events

type Listener = () => void
const topicVersion = new Map<string, number>()
const topicListeners = new Set<Listener>()
/** The latest streamed price per instrument and kind; `shownAt` is when this browser received it (its own clock, for the journey's last leg). */
const quotes = new Map<string, { price: string; sourceTs: number | null; recvTs: number; shownAt: number; provider?: string }>()
const quoteListeners = new Set<Listener>()
let quoteVersion = 0
let stream: EventSource | null = null
let streamState: 'off' | 'live' | 'retrying' = 'off'
const stateListeners = new Set<Listener>()

const TOPICS = ['action', 'run', 'program', 'notice', 'receipt', 'recon', 'bill', 'earn', 'dispute', 'stop', 'profile', 'engine', 'provider', 'nav', 'vault', 'workspace'] as const
function bump(topic: string): void {
  topicVersion.set(topic, (topicVersion.get(topic) ?? 0) + 1)
  topicListeners.forEach((l) => l())
}

export function startLive(): void {
  if (stream) return
  stream = new EventSource('/api/events')
  stream.addEventListener('hello', () => { streamState = 'live'; stateListeners.forEach((l) => l()); bump('reconnect') })
  for (const t of TOPICS) stream.addEventListener(t, () => bump(t))
  stream.addEventListener('beat', () => bump('beat'))
  stream.addEventListener('quotes', (ev) => {
    try {
      const d = JSON.parse((ev as MessageEvent<string>).data) as { q: [string, string, string, number | null, number, string?][] }
      for (const [id, type, price, sourceTs, recvTs, provider] of d.q) quotes.set(`${id}|${type}`, { price, sourceTs, recvTs, shownAt: Date.now(), provider })
      quoteVersion++
      quoteListeners.forEach((l) => l())
    } catch { /* a malformed frame is ignored */ }
  })
  stream.onerror = () => { streamState = 'retrying'; stateListeners.forEach((l) => l()) }
}
export function stopLive(): void { stream?.close(); stream = null; streamState = 'off' }

export function useStreamState(): 'off' | 'live' | 'retrying' {
  return useSyncExternalStore((l) => { stateListeners.add(l); return () => stateListeners.delete(l) }, () => streamState)
}
/** The latest streamed price for an instrument, or undefined until one arrives on this connection. */
export function useQuote(id: string, type: string): { price: string; sourceTs: number | null; recvTs: number; shownAt: number; provider?: string } | undefined {
  useSyncExternalStore((l) => { quoteListeners.add(l); return () => quoteListeners.delete(l) }, () => quoteVersion)
  return quotes.get(`${id}|${type}`)
}

export interface Resource<T> { data: T | null; error: ApiError | null; loading: boolean; reload: () => void }
/**
 * Set from the moment a sign-out starts until a session signs in again: data loads are not sent meanwhile, so a refresh
 * an event scheduled just before is not refused (401) once the session has ended (R12 QA: the notices refresh went out
 * 2 ms after the sign-out and failed the journey).
 */
let signingOut = false
/**
 * A sign-out also drops what this page keeps of the account in memory (ASVS 5.0 V14.3.1): streamed prices and a question
 * handed to Ask (the CSRF token is still needed to send the sign-out, and the session read after it replaces it). The
 * server's answer asks the browser to clear its cache too (Clear-Site-Data).
 */
export const beginSignOut = (): void => { signingOut = true; quotes.clear(); quoteVersion++; handedQuestion = null }
export const endSignOut = (): void => { signingOut = false }
/**
 * The order a resource shows its answers in. Each request is numbered as it is sent. An answer with data is shown
 * unless a newer answer already is: a reload sent while an earlier request is still out (a live event, or the stream's
 * first hello, which reloads everything read before it) no longer throws that earlier answer away when it comes first,
 * and an older answer never replaces a newer one. A failure is shown only for the latest request: an earlier request's
 * failure says nothing about now. A new path forgets every request still out: their answers are for what is no longer
 * read. (R12, Protect on the phone profile: the stream's hello reloaded the page's seven reads while their answers were
 * on the way; only the reload's answers counted, and the page's single draw waited 0.5 s for them.)
 */
export function answerOrder(): { send: () => number; data: (n: number) => boolean; error: (n: number) => boolean; reset: () => void } {
  let sent = 0, shown = 0
  const take = (n: number): boolean => { if (n <= shown) return false; shown = n; return true }
  return { send: () => ++sent, data: take, error: (n) => n === sent && take(n), reset: () => { shown = sent } }
}
/**
 * Fetch a resource and keep it current: refetch when any of the named event topics fires (and on reconnect).
 * A failed refresh keeps showing the last good data and reports the error beside it.
 */
export function useData<T>(path: string | null, topics: readonly string[] = []): Resource<T> {
  const [state, setState] = useState<{ data: T | null; error: ApiError | null; loading: boolean }>({ data: null, error: null, loading: !!path })
  const order = useRef<ReturnType<typeof answerOrder> | null>(null)
  order.current ??= answerOrder()
  const load = useCallback(() => {
    if (!path || signingOut) return
    const o = order.current!
    const mine = o.send()
    api<T>('GET', path).then(
      (data) => { if (o.data(mine)) setState({ data, error: null, loading: false }) },
      (e: unknown) => { if (o.error(mine)) setState((s) => ({ data: s.data, error: e instanceof ApiError ? e : new ApiError(0, 'error', String(e)), loading: false })) },
    )
  }, [path])
  useEffect(() => { order.current!.reset(); setState((s) => ({ ...s, loading: !!path })); load() }, [load, path])
  const key = topics.join(',')
  useEffect(() => {
    if (!path) return
    const want = new Set([...key.split(',').filter(Boolean), 'reconnect'])
    let last = [...want].map((t) => topicVersion.get(t) ?? 0).join('.')
    let timer: ReturnType<typeof setTimeout> | null = null
    const l = () => {
      const now = [...want].map((t) => topicVersion.get(t) ?? 0).join('.')
      if (now === last) return
      last = now
      if (timer) clearTimeout(timer)
      timer = setTimeout(load, 250)
    }
    topicListeners.add(l)
    return () => { topicListeners.delete(l); if (timer) clearTimeout(timer) }
  }, [key, load, path])
  return { ...state, reload: load }
}

/** A clock that re-renders its user every `everyMs`, for ages and countdowns. */
export function useNow(everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), everyMs); return () => clearInterval(t) }, [everyMs])
  return now
}

// ------------------------------------------------------------------------------------------------ router

const routeListeners = new Set<Listener>()
/**
 * The page's content crosses to the next page in a short fade and rise (the browser's view transitions, where it has
 * them, and never under reduced motion). The shell around it does not move.
 */
function swapPage(): void {
  const tell = () => routeListeners.forEach((l) => l())
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown }
  // the transition's callback runs outside React's own work, so the new page can be drawn synchronously inside it
  if (doc.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) settleTransition(doc.startViewTransition(() => flushSync(tell)))
  else tell()
}
/** Reports an error the way an uncaught one is (the console and window.onerror), once; on an engine without reportError, from a timer. */
const reportOnce = (e: unknown): void => { if (typeof reportError === 'function') reportError(e); else setTimeout(() => { throw e }) }
/**
 * Every promise of a view transition answered (R17 round 3, Firefox). The browser skips the animation when another transition starts
 * or the page is hidden (a new page loading): `ready` then rejects, the page has changed all the same, and Firefox logged each one as
 * an uncaught error. `finished` and `updateCallbackDone` reject only when the update itself failed (MDN, ViewTransition, read 11 Dec
 * 2026), and `ready` with them: that failure is reported once, from `updateCallbackDone`, and never silenced.
 */
export function settleTransition(t: unknown, report: (e: unknown) => void = reportOnce): void {
  if (!t || typeof t !== 'object') return
  const { ready, finished, updateCallbackDone } = t as { ready?: Promise<unknown>; finished?: Promise<unknown>; updateCallbackDone?: Promise<unknown> }
  if (ready) Promise.resolve(ready).catch(() => undefined)
  if (finished) Promise.resolve(finished).catch(() => undefined)
  if (updateCallbackDone) Promise.resolve(updateCallbackDone).catch(report)
}
/**
 * A question typed into the Ask composer docked on another page, handed to the Ask page in memory. It never goes into
 * the address (browser history, logs and the Referer header would keep a person's question about their money).
 */
let handedQuestion: string | null = null
export function handAsk(question: string): void { handedQuestion = question; navigate('/ask') }
export function takeHandedAsk(): string | null { const q = handedQuestion; handedQuestion = null; return q }

/**
 * A link to another site, only if it is an https: address (ASVS 5.0 V1.2.2): a javascript:, data: or plain http: address,
 * from any source, is shown as text and never made a link.
 */
export function httpsOnly(url: unknown): string | undefined {
  try { const u = new URL(String(url)); return u.protocol === 'https:' ? u.href : undefined } catch { return undefined }
}

export function navigate(to: string, replace = false): void {
  const hash = to.includes('#') ? to.slice(to.indexOf('#') + 1) : ''
  if (to === location.pathname + location.search && !hash) return
  if (replace) history.replaceState(null, '', to); else history.pushState(null, '', to)
  swapPage()
  window.scrollTo(0, 0)
  focusArrival(hash, true)
}
/**
 * After any route change (a link, Back, Forward, a section shortcut) focus goes to the new page's main heading, or to the
 * element the address names (a "#section"), once it exists: a page may draw its heading only after its code or data
 * arrives, so it is looked for for up to three seconds. R15 (WCAG 2.4.3): this also runs on Back and Forward, where it
 * had not, and it never scrolls a restored page away from where the browser put it (preventScroll; only a forward
 * link to a section scrolls to it), never takes focus from a field the person has started typing in, and never lands
 * on the heading of the page just left (it waits for the new one, and accepts a same-heading page after 0.6 s).
 * A newer route change cancels an older wait.
 */
let arrival = 0
let stopArrival: (() => void) | null = null
function focusArrival(hash: string, scroll: boolean): void {
  stopArrival?.()
  const id = ++arrival
  const started = Date.now()
  const before = document.activeElement
  const left = document.querySelector('main h1')
  const typing = (): boolean => {
    const e = document.activeElement as HTMLElement | null
    return !!e && e !== before && e !== document.body && (e.isContentEditable || /^(input|textarea|select)$/i.test(e.tagName))
  }
  let landed = false
  let done = false
  // Watched until the person takes over (a key or a press) or a newer route change starts, up to 30 s, not for a fixed few
  // seconds: a page draws its heading once from nothing and again, as a new element, when its data comes (Protect answers
  // after five seconds on a slow link), and the second draw drops focus to the page. Focus then goes to the new heading, and
  // only then: nothing that holds focus is taken from it. (R15: after Back the watch ended at the first landing and a keyboard
  // user was left on nothing.)
  const mo = new MutationObserver(() => settle())
  const finish = (): void => { if (done) return; done = true; mo.disconnect(); clearInterval(poll); document.removeEventListener('keydown', finish, true); document.removeEventListener('pointerdown', finish, true); if (stopArrival === finish) stopArrival = null }
  const settle = (): void => {
    if (done) return
    if (id !== arrival || typing() || Date.now() - started > 30_000) { finish(); return }
    const e = document.activeElement
    const holding = !!e && e !== document.body && e.isConnected && !(landed && e === document.documentElement)
    if (landed && holding) return
    const target = hash ? document.getElementById(decodeURIComponent(hash)) : document.querySelector<HTMLElement>('main h1')
    const stale = !hash && !landed && target === left && left?.isConnected && Date.now() - started < 600
    if (!target || stale) return
    if (landed || !holding || e === before) {
      // the tabindex before the scroll: the bar's scroll margin (base.css) is read as it scrolls (R17, WCAG 2.4.11)
      if (!target.hasAttribute('tabindex')) target.tabIndex = -1
      if (hash && scroll && !landed) target.scrollIntoView({ block: 'start' })
      target.focus({ preventScroll: true })
      landed = true
    }
  }
  stopArrival = finish
  document.addEventListener('keydown', finish, true)
  document.addEventListener('pointerdown', finish, true)
  mo.observe(document.body, { childList: true, subtree: true })
  const poll = setInterval(settle, 120)
  requestAnimationFrame(settle)
}
if (typeof window !== 'undefined') window.addEventListener('popstate', () => { routeListeners.forEach((l) => l()); focusArrival(location.hash.slice(1), false) })
// R17: an address with a #part opened by hand (typed, a bookmark, a link opened in a new tab) lands on its part as the app's
// own links do: the browser's own landing comes before the page has drawn it, so only Save's goals landed (Home's #hz-h,
// opened fresh, stayed 763 px down with no focus). A reload keeps the place the browser restores, as Back and Forward do:
// focus only.
if (typeof window !== 'undefined' && location.hash.length > 1) {
  const how = (performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined)?.type
  focusArrival(location.hash.slice(1), how !== 'reload' && how !== 'back_forward')
}
export function useLocation(): { path: string; query: URLSearchParams } {
  const href = useSyncExternalStore((l) => { routeListeners.add(l); return () => routeListeners.delete(l) }, () => location.pathname + location.search)
  const [path = '/', search = ''] = href.split('?')
  return { path, query: new URLSearchParams(search) }
}
/** Match "/instructions/:id" against a path. Returns the parameters, or null. */
export function match(pattern: string, path: string): Record<string, string> | null {
  const pp = pattern.split('/').filter(Boolean), sp = path.split('/').filter(Boolean)
  if (pp.length !== sp.length) return null
  const out: Record<string, string> = {}
  for (let i = 0; i < pp.length; i++) {
    const p = pp[i]!, s = sp[i]!
    if (p.startsWith(':')) out[p.slice(1)] = decodeURIComponent(s)
    else if (p !== s) return null
  }
  return out
}

// ------------------------------------------------------------------------------------------------ formatting

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
// The household's zone (profile.timeZone, set at set-up; India when absent). The app sets it when the session loads, so every
// label below, and in Passbook and Activity, reads the same zone. Computed with Intl, never a fixed offset.
let displayZone = DEFAULT_ZONE
/** The household's home currency, from its session (R13 S7): every figure the interface writes reads in it; the rupee until a session says otherwise. */
let homeNow: Currency = 'INR'
setHomeCurrencySource(() => homeNow)
export const setHomeCurrency = (c: unknown): void => { homeNow = isPaperCurrency(c) ? c : 'INR' }
export const setDisplayZone = (zone?: string | null): void => { displayZone = isZone(zone) ? zone : DEFAULT_ZONE }
/**
 * R17 G-SETUP: this device's own zone, when the app has said it (App.tsx, at each session load); null until then, and in every test
 * that does not say it. When it is another than the household's, a day and a time (fmt.dayTime: what is scheduled, what waits) name
 * their zone, so a person travelling does not read the household's 10:00 as their own.
 */
let deviceZoneNow: string | null = null
export const setDeviceZone = (zone?: string | null): void => { deviceZoneNow = isZone(zone) ? (zone === 'Asia/Calcutta' ? DEFAULT_ZONE : zone) : null }
export const deviceZoneDiffers = (): boolean => deviceZoneNow !== null && deviceZoneNow !== displayZone
export const getDisplayZone = (): string => displayZone
/** "India Standard Time" for India, as the files have always said; otherwise the zone's name. */
export const zoneName = (): string => (displayZone === DEFAULT_ZONE ? 'India Standard Time' : displayZone)
/** "IST" for India, otherwise the zone's name: for a column heading, where one label serves a whole table. */
export const zoneHead = (): string => (displayZone === DEFAULT_ZONE ? 'IST' : displayZone)
/** The local date of an instant in the household's zone, "2026-07-02". */
export const zoneDay = (ms: number): string => zonedParts(ms, displayZone).date
/** The local weekday of an instant, 0 for Sunday. */
export const zoneWeekday = (ms: number): number => zonedParts(ms, displayZone).weekday
/** R17 D-c: the zone's short name at an instant, as it follows a time ("IST", "GMT", "BST"): the same name fmt.at writes. */
export const zoneShort = (ms: number): string => zoneLabel(ms, displayZone)
/** R17 D-c: the instant of a date and a time typed in a form, read in the household's zone (a bill's due time). */
export const zoneInstant = (date: string, hm: string): number => zonedInstant(date, hm, displayZone)
/** R17 D-c: the last minute of a date in the household's zone (an authority's last day ends at 23:59 there). */
export const zoneEndOfDay = (date: string): number => zonedInstant(date, '23:59', displayZone)
/** R17 D-c: "Thursday 2 July", the household's day, for a greeting. */
export const zoneLongDay = (ms: number): string => new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: displayZone }).format(ms).replace(',', '')
/** R17 D-c: "Thu 2 Jul", a near day in the household's zone. */
export const zoneShortDay = (ms: number): string => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: displayZone }).format(ms).replace(',', '')
/** R17 D-c: the hour of the day in the household's zone, 0 to 23. */
export const zoneHour = (ms: number): number => zonedParts(ms, displayZone).minutes / 60 | 0
/** "2026-07-02T00:30:00.000+01:00": an instant written with its zone's offset at that instant, as the files do. */
export const zoneIso = (ms: number): string => {
  const off = offsetMs(ms, displayZone), a = Math.abs(off)
  const sign = off < 0 ? '-' : '+'
  return `${new Date(ms + off).toISOString().slice(0, -1)}${sign}${String(Math.floor(a / 3_600_000)).padStart(2, '0')}:${String(Math.floor((a % 3_600_000) / 60_000)).padStart(2, '0')}`
}
const parts = (ms: number) => { const d = new Date(ms + offsetMs(ms, displayZone)); return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes(), ss: d.getUTCSeconds() } }
const p2 = (n: number) => String(n).padStart(2, '0')
/**
 * R17 review: a figure stays on one line with its currency code. "−USD 16,900.00" broke after "−USD" on Home at 320 px. The shared
 * formatter writes a plain space after the code because the server's text and signed documents are written with it (changing it
 * there would change every new document's bytes); where the interface draws a figure, the code and the digits are joined by a
 * no-break space instead.
 */
export const keepFigure = (s: string): string => s.replace(/\b([A-Z]{3}) (?=\d)/g, '$1\u00a0')

/** All times are shown in the household's zone (India's unless the household set another). */
export const fmt = {
  /** The rupee, named: the rupee-only features (the chain's test rupees, the rupee desk, Indian tax and securities). */
  inr: (paise: number, paiseShown = false): string => inrBase(paise, { paise: paiseShown }),
  money: (paise: number, paiseShown = false): string => keepFigure(homeMoney(paise, undefined, { paise: paiseShown })),
  signed: (paise: number, paiseShown = true): string => keepFigure(homeMoney(paise, undefined, { paise: paiseShown, sign: 'always' })),
  /** A limit, exactly: whole units when the sum is whole, the currency's own decimals when it is not, never rounded (R17 review). */
  exact: (minor: number): string => keepFigure(homeMoneyExact(minor)),
  /** A sum in words in the household's own currency (R17 DF-2): the rupee's words for a rupee household, never for another. Empty when it cannot be said. */
  words: (minor: number): string => homeMoneyWords(minor),
  day: (ms: number): string => { const p = parts(ms); return `${p.d} ${MONTHS[p.m]}` },
  dayYear: (ms: number): string => { const p = parts(ms); return `${p.d} ${MONTHS[p.m]} ${p.y}` },
  time: (ms: number, seconds = false): string => { const p = parts(ms); return `${p2(p.hh)}:${p2(p.mm)}${seconds ? `:${p2(p.ss)}` : ''}` },
  dayTime: (ms: number): string => `${fmt.day(ms)}, ${fmt.time(ms)}${deviceZoneDiffers() ? ` ${zoneShort(ms)}` : ''}`,
  /** R17 D-c: the day and the minute with the zone named: "2 Jul, 00:30 BST". */
  dayTimeZone: (ms: number): string => `${fmt.day(ms)}, ${fmt.time(ms)} ${zoneShort(ms)}`,
  /** R17 D-c: a time with the zone named: "00:30 BST", "05:00:00 IST". */
  timeZone: (ms: number, seconds = false): string => `${fmt.time(ms, seconds)} ${zoneShort(ms)}`,
  /** The date with its year, the minute and the zone: "18 Nov 2026, 11:00 IST". */
  at: (ms: number): string => `${fmt.dayYear(ms)}, ${fmt.time(ms)} ${zoneLabel(ms, displayZone)}`,
  full: (ms: number): string => `${fmt.dayYear(ms)}, ${fmt.time(ms, true)} ${zoneLabel(ms, displayZone)}`,
  /** "in 42 minutes", "3 hours ago". */
  rel: (ms: number, now: number): string => {
    const diff = ms - now, a = Math.abs(diff)
    const unit = a < 60_000 ? `${Math.max(1, Math.round(a / 1000))} second` : a < 3_600_000 ? `${Math.round(a / 60_000)} minute` : a < 172_800_000 ? `${Math.round(a / 3_600_000)} hour` : `${Math.round(a / 86_400_000)} day`
    const text = /^1 /.test(unit) ? unit : `${unit}s`
    return diff >= 0 ? `in ${text}` : `${text} ago`
  },
  age: (ms: number): string => (ms < 1500 ? 'just now' : ms < 60_000 ? `${Math.round(ms / 1000)} s ago` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min ago` : ms < 172_800_000 ? `${Math.round(ms / 3_600_000)} h ago` : `${Math.round(ms / 86_400_000)} days ago`),
  price: (s: string | null | undefined, dp = 2): string => (s == null ? 'no price' : Number(s).toLocaleString('en-IN', { maximumFractionDigits: dp })),
  pct: (x: number, dp = 1): string => `${(x * 100).toFixed(dp)}%`,
  hash: (h: string | null | undefined): string => (h ? `${h.slice(0, 8)} ${h.slice(8, 16)}` : ''),
  /** A time to the millisecond, for records where the order of events matters. */
  precise: (ms: number): string => `${fmt.dayYear(ms)}, ${fmt.time(ms, true)}.${String(((ms % 1000) + 1000) % 1000).padStart(3, '0')} ${zoneLabel(ms, displayZone)}`,
  /** "2026-11-20" as "20 Nov 2026". */
  isoDay: (d: string | null | undefined): string => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d ?? ''); return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : d ?? '' },
  /** A price in the currency it is quoted in: rupees the Indian way, dollars the American way. */
  quoted: (price: string | number | null | undefined, quote: string, dp = 2): string => {
    if (price == null || price === '') return 'no price'
    const n = Number(price)
    if (quote === 'INR') return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: dp })}`
    if (quote === 'USD') return `$${n.toLocaleString('en-US', { maximumFractionDigits: dp })}`
    return `${n.toLocaleString('en-US', { maximumFractionDigits: dp })} ${quote}`
  },
}

const SOURCES: Record<string, string> = { coindcx: 'CoinDCX', binance: 'Binance', coinbase: 'Coinbase', amfi: 'AMFI', frankfurter: 'the ECB, through Frankfurter', nyfed: 'the New York Fed', mfapi: 'mfapi.in', test: 'a test fixture', 'synthetic-markets': 'synthetic prices generated on this QED installation (not market data)', synthetic: 'synthetic values generated on this QED installation (presentation mode)' }
/** The name of a data source as a person would say it. */
export const sourceName = (id: string | null | undefined): string => (id ? SOURCES[id] ?? id : 'an unnamed source')

/** Rupees typed by a person ("1,50,000" or "2500.50") to paise, or null when it is not an amount. */
export function rupeesToPaise(text: string): number | null {
  const s = text.replace(/[₹,\s]/g, '')
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null
  const [r, p = ''] = s.split('.')
  const v = Number(r) * 100 + Number(p.padEnd(2, '0'))
  return Number.isSafeInteger(v) ? v : null
}
export const paiseToRupees = (p: number): string => (p % 100 === 0 ? String(p / 100) : (p / 100).toFixed(2))
