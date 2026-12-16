/** Interface primitives. Small on purpose: every screen is built from these and from plain HTML. */
import { ArrowLeft, Check, ChevronDown, ChevronRight, Clock, Eye, EyeOff, Minus, X } from 'lucide-react'
import { type AriaAttributes, type ButtonHTMLAttributes, type ComponentType, createContext, type ReactNode, type Ref, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { api, ApiError, fmt, navigate } from '../lib/core.ts'
import { entryFormat, entryText, parseEntry } from '../lib/money-entry.ts'
import { homeCurrency } from '../../shared/home-money.ts'
import { confirmWithPasskey } from '../lib/passkey.ts'
import { SOURCES, type SourceKind } from '../lib/sources.ts'
import { boardPlan, ordFor, readingOrder } from './board.ts'
import { type StickyPlan, stickyPlan, stickyTopAt } from './sticky.ts'
import { MARK_PROOF, MARK_RING } from './mark.ts'

export interface SessionInfo {
  authenticated: boolean; presentation?: boolean; /** What is true of this installation's prices (server/deployment.ts pricesStatement): the one source of every sentence that says where prices come from. */ prices?: { kind: 'real' | 'mixed' | 'generated'; words: string; at: string }; csrf?: string; stepUpFresh?: boolean; setup?: boolean; authMethod?: string; hasPasskey?: boolean; openRecoveries?: number
  /** R17 (ADR-1 decision 10): the installation's money mode as the server declares it, and the words beside money ("Paper money",
   *  "Test money"; null in live, where nothing says money is not real). The interface is told these and never guesses them. */
  moneyMode?: 'paper' | 'sandbox' | 'live'; moneyModeWords?: string | null
  /** R12: 'restricted' while every passkey of the account signs in only (after a recovery), with its request, if any. */
  authority?: 'full' | 'restricted' | 'none'; authorityRequest?: { id: string; effective_at: number } | null
  /** The authority of the passkey this session was opened with ('signin' after a recovery), or null for a password session. */
  passkeyAuthority?: 'full' | 'signin' | null
  /** How email and text messages leave QED: 'outbox' is the local test outbox (nothing is sent), 'none' no adapter. */
  delivery?: 'outbox' | 'none' | 'postmark'
  /** How long a recovery and a protection-lowering change wait on this installation; a test stack's shortened wait on payments to new payees, or null. */
  delays?: { recoveryMs: number; protectionMs: number; newPayeeHoldTestMs?: number | null }
  workspace?: { id: string; name: string; kind: string; role: string; policy: { signers: number; makerChecker: boolean } }
  workspaces?: { id: string; name: string; kind: string; role: string; members: number }[]
  user?: { id: string; handle: string; displayName: string; createdAt: number }
  profile?: { timeZone?: string; income: number; incomeDay: number; spending: number; line: number; personalLoanEmi: number; homeLoanEmi: number; emiDay: number; setup: boolean; newPayeeHoldAbove?: number; newPayeeHoldHours?: number }
  /** A change that loosens a protection, waiting out the protection delay (server/loosening.ts): what it sets, and what is in force until then. */
  profileChange?: ProfileChange | null
  stop?: { at: number; reason: string | null; protectiveContinues?: boolean } | null
  ai?: { provider: string; model: string; detail: string }
  engine?: { running: boolean; lastBeat: number | null; startedAt: number | null }
  defaults?: { opening: Record<string, number>; profile: Record<string, number> }
  /** R13 S7: the household's home currency (the rupee for a household that chose none) and the ones it may choose at set-up. */
  homeCurrency?: string; homeCurrencies?: { code: string; name: string }[]
  /** R15 D-197: what this household may use, from the server (server/features.ts); the screens keep no list of their own. */
  features?: { home: string; homeName: string; rupeeHome: boolean; closed: string[]; kinds: string[] | null; rupeeInstruments: boolean; usShares: boolean; ideas: boolean; lab: boolean }
  sessions?: { created_at: number; last_seen_at: number; ua: string | null; current: number }[]
  /** R14: which ordinary sign-ins this installation offers beside email and a password. google: false, true, or 'stand-in' (a test stack's local issuer). */
  /** earlierAddress (R17 G-DEPLOY): where QED was before its public address moved; passkeys made there still sign in here. */
  signIn?: { google: boolean | 'stand-in'; earlierAddress?: string }
  /** R14: the address the account was opened with and whether it is confirmed; canVerify false where no email can be sent. */
  email?: { address: string | null; verified: boolean; pending: boolean; canVerify: boolean; simulated: boolean }
  hasPassword?: boolean
  /** R14: unused saved recovery codes. None are made at sign-up; the screens lead to them at the right moment. */
  recoveryCodesLeft?: number
}
export interface ProfileChange { id: string; requestedAt: number; effectiveAt: number; after: Record<string, number | string>; before: Record<string, number | string> } // a figure, or (R17 G-SETUP) the home time zone's name
export const SessionCtx = createContext<{ session: SessionInfo; reload: () => Promise<void> }>({ session: { authenticated: false }, reload: async () => {} })
export const useSession = () => useContext(SessionCtx)

/** A check's result, drawn: a tick for passed, a cross for failed (the words beside it say which, for a screen reader). */
export const Mark = ({ pass }: { pass: boolean }) => <span className="mark" aria-hidden="true">{pass ? <Check /> : <X />}</span>

/** The way back to the page this one belongs to: a breadcrumb, not a label over the heading. */
export function Crumb({ to, children }: { to: string; children: ReactNode }) {
  return <nav className="crumb" aria-label="Breadcrumb"><Link to={to}><ArrowLeft aria-hidden="true" />{children}</Link></nav>
}

/**
 * The pages of one section (Protect, Activity) as tabs at the top of the page; the shell draws it once. Items marked
 * `more` sit behind a last "More" tab (R15: nine tabs ran past the edge of a phone): it opens a row of links under the
 * tabs, stays open while one of them is the page you are on, closes with Escape (focus returns to it) and moves no
 * focus when it opens. The links are ordinary links, so Back and the history behave as they do for any tab.
 */
export function SectionNav({ label, items, path }: { label: string; items: { to: string; label: string; on: (p: string) => boolean; more?: boolean }[]; path: string }) {
  const ref = useRef<HTMLElement>(null)
  const moreBtn = useRef<HTMLButtonElement>(null)
  const moreRef = useRef<HTMLElement>(null)
  const id = useId()
  const main = items.filter((i) => !i.more), more = items.filter((i) => i.more)
  const inMore = more.some((i) => i.on(path))
  const [open, setOpen] = useState(false)
  const shown = open || inMore
  // On a narrow screen the tabs scroll sideways: the current one is brought into view, and an edge with more tabs
  // beyond it fades (data-more), so it is plain that there are more. R17: the row "More" opens is a sideways row too
  // and follows the same rule (at 375 px its current tab, "Notifications", was cut off at the edge with no fade).
  useEffect(() => {
    const offs = [ref.current, moreRef.current].map((nav) => {
      if (!nav) return undefined
      const cur = nav.querySelector<HTMLElement>('[aria-current="page"]')
      if (cur && nav.scrollWidth > nav.clientWidth) {
        const left = cur.getBoundingClientRect().left - nav.getBoundingClientRect().left + nav.scrollLeft
        nav.scrollLeft = Math.max(0, left - (nav.clientWidth - cur.offsetWidth) / 2)
      }
      const edges = () => { nav.dataset.more = [nav.scrollLeft > 1 ? 'left' : '', nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1 ? 'right' : ''].join(' ').trim() }
      edges()
      nav.addEventListener('scroll', edges, { passive: true })
      window.addEventListener('resize', edges)
      return () => { nav.removeEventListener('scroll', edges); window.removeEventListener('resize', edges) }
    })
    return () => offs.forEach((off) => off?.())
  }, [path, shown])
  useEffect(() => { setOpen(false) }, [path])
  const tabs = <nav ref={ref} className="secnav" aria-label={label}>
    {main.map((i) => <Link key={i.to} to={i.to} current={i.on(path)}>{i.label}</Link>)}
    {more.length ? <button ref={moreBtn} type="button" className={`secnav-more-btn${inMore ? ' on' : ''}`} aria-expanded={shown} aria-controls={id} onClick={() => setOpen(!open)}>More<ChevronDown aria-hidden="true" /></button> : null}
  </nav>
  if (!more.length) return tabs
  return (
    <div className="secnav-wrap" onKeyDown={(e) => { if (e.key === 'Escape' && shown && !inMore) { setOpen(false); moreBtn.current?.focus() } }}>
      {tabs}
      <nav ref={moreRef} id={id} className="secnav-more" aria-label={`${label}, more`} hidden={!shown}>
        {more.map((i) => <Link key={i.to} to={i.to} current={i.on(path)}>{i.label}</Link>)}
      </nav>
    </div>
  )
}

/**
 * A link inside the interface: drawn as an <a>, followed without reloading the page. The aria-* attributes a call site gives
 * reach the <a> (R17 SPECS-W fault 2: they were dropped, so Home's "Not you?" link lost its name "Not you? Open Security");
 * a name given that way must still contain the link's visible text (WCAG 2.5.3; src/ui/link.test.ts checks every call site).
 */
export function Link({ to, children, className, current, ...aria }: { to: string; children: ReactNode; className?: string; current?: boolean } & AriaAttributes) {
  return <a href={to} className={className} {...aria} aria-current={current ? 'page' : aria['aria-current']} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); navigate(to) }}>{children}</a>
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement>; tone?: 'fill' | 'quiet' | 'void' | 'void-fill'; small?: boolean; busy?: boolean }
export function Btn({ tone, small, busy, className, children, disabled, onClick, ...rest }: BtnProps) {
  const cls = ['btn', tone === 'fill' ? 'fill' : tone === 'quiet' ? 'quiet' : tone === 'void' ? 'void' : tone === 'void-fill' ? 'void fill' : '', small ? 'sm' : '', busy ? 'busy' : '', className ?? ''].filter(Boolean).join(' ')
  // While its action runs, a button stays focusable and stops acting. Disabling it would take focus away from under
  // the keyboard, and the approval sheet that opens next could not then give focus back to it when it closes.
  return <button type="button" {...rest} className={cls} disabled={disabled} aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={busy ? (e) => e.preventDefault() : onClick}>{children}</button>
}

/**
 * Two columns that stack independently: each section keeps its column and sits under the one before it in that column,
 * whatever the heights, so no row leaves a hole beside a short neighbour. The document order stays the order of
 * importance (on Home: position, what needs you, what QED may do, what is coming, where the money is, what happened), and on a
 * narrow screen it is the reading order too.
 *
 * R14 layout rule L3 (board.ts): two cards whose feet nearly meet are made to meet, the two columns end together, and
 * a last card marked data-col="auto" closes the board across both columns when they are already level. A lengthened
 * card carries data-fill; its content stays at the top and its foot (.panel-foot) at the bottom (components.css).
 */
export function useMasonry() {
  const board = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = board.current
    if (!el) return undefined
    const UNIT = 4
    const apply = () => {
      // R14: laying the board out starts by taking every card back to its own height, and measuring forces the browser to
      // lay the page out in that state. The page is shorter for that moment, so the browser pulls a scrolled page up to
      // the new end (Home jumped to its top, with a twitch, on every refresh). The position is put back once the
      // board has its heights again.
      const keep = window.scrollY
      try { settle() } finally { if (window.scrollY !== keep) window.scrollTo({ top: keep, behavior: 'instant' }) }
    }
    const settle = () => {
      const on = getComputedStyle(el).display === 'grid'
      const cards = Array.from(el.children) as HTMLElement[]
      // back to each card's own height first: a card lengthened on the last pass must not be measured at that length.
      // An auto card keeps the column it was last given while it is measured (its height depends on the column's
      // width); if this pass moves it, its size changes and the observer lays the board out once more.
      for (const c of cards) { c.style.gridRowEnd = ''; c.style.minHeight = ''; c.removeAttribute('data-fill'); if (!on && c.dataset.col === 'auto') c.style.gridColumn = '' }
      // R15 (focus order, WCAG 2.4.3): every card has its place in the order of importance (data-ord, taken from the order
      // React drew them in; a card that arrives later takes the place before the card it was drawn in front of). The board
      // is planned in that order. On one column that is also the DOM order; on two columns the DOM is put in reading order:
      // the left column top to bottom and then the right, down to each card that spans both columns, so that Tab goes where a
      // sighted person reads. No tabindex is used.
      const ords = cards.filter((c) => c.dataset.ord !== undefined).map((c) => Number(c.dataset.ord))
      for (const c of cards) {
        if (c.dataset.ord !== undefined) continue
        let n = c.nextElementSibling as HTMLElement | null
        while (n && n.dataset.ord === undefined) n = n.nextElementSibling as HTMLElement | null
        const ord = ordFor(ords, n ? Number(n.dataset.ord) : null)
        ords.push(ord); c.dataset.ord = String(ord)
      }
      const imp = [...cards].sort((x, y) => Number(x.dataset.ord) - Number(y.dataset.ord))
      const lay = (want: HTMLElement[]) => {
        // While the keyboard's focus is inside a card that is out of place nothing is moved at all: moving the others around
        // it would change the document again and again (each move is seen by the observer below, which lays the board out
        // once more). The board is put in order when the focus leaves (focusout below).
        if (want.some((c, i) => el.children[i] !== c && c.contains(document.activeElement))) return
        want.forEach((c, i) => {
          const at = el.children[i]
          if (at === c) return
          if (c.contains(document.activeElement)) return // never take a card from under the keyboard's focus
          el.insertBefore(c, at ?? null)
        })
      }
      if (!on) { lay(imp); return }
      const gaps = imp.map((c) => parseFloat(getComputedStyle(c).marginBottom || '0'))
      const plan = boardPlan(imp.map((c, k) => ({
        col: c.dataset.col === 'auto' ? 'auto' : c.dataset.col === '2' ? 2 : c.dataset.col === '1' ? 1 : null,
        span: Math.max(1, Math.ceil((c.getBoundingClientRect().height + gaps[k]!) / UNIT)),
      })), { snap: 72 / UNIT, level: 168 / UNIT })
      // a card across both columns stays between the cards planned above and below it (readingOrder, board.ts): the grid places
      // rows by document order, so moving it to the end of the document would draw it at the foot of the page
      lay(readingOrder(plan.map((p) => p.col)).map((k) => imp[k]!))
      imp.forEach((c, k) => {
        const p = plan[k]!
        c.style.gridRowEnd = `span ${p.span}`
        if (c.dataset.col === 'auto') c.style.gridColumn = p.col === 'both' ? '1 / -1' : String(p.col ?? 1)
        // A lengthened card, and one that ends level with it, is given its length as a least height. Every card keeps
        // its own height otherwise (never stretched to its rows): a card that grows later, when its figures arrive or
        // a disclosure in it opens, then changes size, is seen by the observer below and the board is laid out again.
        if (p.filled || p.level) c.style.minHeight = `${p.span * UNIT - gaps[k]!}px`
        if (p.filled) c.setAttribute('data-fill', '')
      })
    }
    // R17 round 3 (WebKit): the pass the observer asks for runs in the next animation frame, once. Run inside the observer's own
    // callback it changed the size of the very cards it watches, and the browser reported "ResizeObserver loop completed with
    // undelivered notifications" as a page error on every Home it drew.
    const later = oncePerFrame(apply)
    const ro = new ResizeObserver(later.ask)
    const watch = () => { for (const c of Array.from(el.children)) ro.observe(c) }
    watch()
    ro.observe(el)
    // a card that arrives later without this screen drawing again (a part loaded on its own, such as Home's holdings by
    // currency) is watched from then on: unwatched, it grew once its figures arrived and ran over what follows the board
    const mo = new MutationObserver(() => { watch(); apply() })
    mo.observe(el, { childList: true })
    // a disclosure closing inside a lengthened card does not change the card's size, so it is listened for
    el.addEventListener('toggle', apply, true)
    // a card that was kept where it was because it held the focus is put in its place once the focus has left it
    const let_go = () => { requestAnimationFrame(apply) }
    el.addEventListener('focusout', let_go)
    apply()
    return () => { ro.disconnect(); mo.disconnect(); later.cancel(); el.removeEventListener('toggle', apply, true); el.removeEventListener('focusout', let_go) }
  })
  return board
}

/**
 * Work asked for any number of times, run once in the next animation frame (R17 round 3, WebKit). Work a ResizeObserver asks for
 * that changes the size of what it watches is done here, a frame later, where it is an ordinary layout change observed in turn,
 * not inside the observer's delivery, where the browser reports a loop as a page error.
 */
export function oncePerFrame(work: () => void): { ask: () => void; cancel: () => void } {
  let frame = 0
  return {
    ask: () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; work() }) },
    cancel: () => { if (frame) cancelAnimationFrame(frame); frame = 0 },
  }
}

/**
 * The sticky side summary (R14 layout rule L2, sticky.ts): put the returned ref on the summary beside a longer column
 * and give it the class "sticky-side". It stays in view under the top bar while the column scrolls, starts level with
 * the column's top and ends level with its foot, whatever the window's height and wherever the page ends. A summary
 * taller than the room between the bars is not pinned. The stylesheet decides when the layout has two columns
 * (position: sticky); this only sets where the summary is pinned (--sticky-top). With scripts off it is a plain sticky
 * summary under the top bar.
 */
export function useStickySide<T extends HTMLElement = HTMLElement>() {
  // A callback ref held in state: a page that draws its summary only after its data arrives (Grow) mounted the hook while the summary was not there, and an
  // effect that read a ref once never attached, so the box stayed `position: sticky` whatever its height and its lower controls could be neither seen nor
  // reached (R15: the order ticket's own button under a tall column). The effect now runs when the element appears.
  const [el, setEl] = useState<T | null>(null)
  useLayoutEffect(() => {
    const col = el?.parentElement
    if (!el || !col) return undefined
    const root = document.documentElement
    let plan: StickyPlan = { mode: 'static' }
    let frame = 0
    const place = () => { frame = 0; const t = stickyTopAt(plan, window.scrollY); if (t !== null) el.style.setProperty('--sticky-top', `${t}px`) }
    const onScroll = () => { if (plan.mode === 'drift' && !frame) frame = requestAnimationFrame(place) }
    const measure = () => {
      el.removeAttribute('data-sticky')
      el.style.removeProperty('--sticky-top')
      if (getComputedStyle(el).position !== 'sticky') { plan = { mode: 'static' }; return }
      const px = (name: string) => parseFloat(getComputedStyle(root).getPropertyValue(name)) || 0
      const cs = getComputedStyle(col)
      const box = col.getBoundingClientRect()
      const padTop = parseFloat(cs.paddingTop) || 0, padBottom = parseFloat(cs.paddingBottom) || 0
      plan = stickyPlan({
        colTop: box.top + window.scrollY + padTop, colHeight: box.height - padTop - padBottom, height: el.getBoundingClientRect().height,
        viewport: window.innerHeight, scrollMax: Math.max(0, root.scrollHeight - window.innerHeight),
        top: (px('--bar-top') || 8) + 16, bottom: px('--bar-bottom') ? px('--bar-bottom') + 16 : 24,
      })
      el.setAttribute('data-sticky', plan.mode)
      place()
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el); ro.observe(col); ro.observe(document.body)
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', onScroll, { passive: true })
    measure()
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); window.removeEventListener('scroll', onScroll); if (frame) cancelAnimationFrame(frame) }
  }, [el])
  return setEl
}

/**
 * An empty state that fills its card honestly (R14 layout rule L6): what this is, why there is nothing in it yet, and
 * the one next step. `fill` makes it take the height its card has left (the card must be a column: class "fills"), so a
 * card that is level with a taller neighbour is not a void with one line at its top. Never a figure of zero alone.
 */
export function EmptyState({ icon, title, children, action, fill, compact, across, as: H = 'h3' }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode; fill?: boolean; compact?: boolean
  /** In a panel as wide as the page: the words on the left and the next step on the right of one row (R14, Spend and Save); it stacks where the panel is narrow. */ across?: boolean; as?: 'h2' | 'h3' | 'h4' }) {
  return (
    <div className={['empty-state', 'guided', fill ? 'fill' : '', compact ? 'compact' : '', across ? 'across' : ''].filter(Boolean).join(' ')}>
      {icon ? <span className="glyph" aria-hidden="true">{icon}</span> : null}
      <div className="es-words"><H className="es-title">{title}</H>{children ? <p>{children}</p> : null}</div>
      {action ? <div className="es-act">{action}</div> : null}
    </div>
  )
}

/** Run an async action with busy and error state. The error is shown where the action was taken. */
export function useAction<A extends unknown[]>(fn: (...a: A) => Promise<unknown>): { run: (...a: A) => Promise<boolean>; busy: boolean; error: ApiError | null; clear: () => void } {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const ref = useRef(fn)
  ref.current = fn
  const running = useRef(false)
  const run = useCallback(async (...a: A) => {
    if (running.current) return false // one at a time, whatever the button looks like: a second press while it runs does nothing
    running.current = true
    setBusy(true); setError(null)
    try { await ref.current(...a); return true }
    catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'error', e instanceof Error ? e.message : String(e))); return false }
    finally { running.current = false; setBusy(false) }
  }, [])
  return { run, busy, error, clear: () => setError(null) }
}

/**
 * For a change the server makes only after a fresh passkey confirmation (because it weakens a protection), and without
 * one otherwise. The change is tried. If the server asks, its reason is shown with a button that confirms with the
 * passkey and tries again.
 */
export function useStepUpWhenAsked<A extends unknown[]>(fn: (...a: A) => Promise<unknown>): { run: (...a: A) => Promise<boolean>; busy: boolean; error: ApiError | null; field: ReactNode } {
  const [why, setWhy] = useState<string | null>(null)
  const [last, setLast] = useState<A | null>(null)
  const act = useAction(async (...a: A) => {
    setLast(a)
    try { await fn(...a); setWhy(null) }
    catch (e) { if (e instanceof ApiError && e.code === 'stepup_required') { setWhy(e.message); return } throw e }
  })
  const confirm = useAction(async () => { await confirmWithPasskey(); setWhy(null); if (last) await act.run(...last) })
  const field = why === null ? null : (
    <div className="stack" style={{ ['--gap' as string]: '8px' }}>
      <p className="small">{why}</p>
      <div><Btn tone="fill" busy={confirm.busy} onClick={() => void confirm.run()}>Confirm with your passkey</Btn></div>
      {confirm.error ? <Problem error={confirm.error} /> : null}
    </div>
  )
  return { run: act.run, busy: act.busy || confirm.busy, error: act.error, field }
}

export function Note({ tone, title, children }: { tone?: 'wait' | 'void' | 'ok' | 'qed'; title?: string; children?: ReactNode }) {
  // The title is the note's own first line, not a heading: a note can appear anywhere on a page, and a heading here would break the page's outline.
  return <div className={`note ${tone ?? ''}`} role={tone === 'void' ? 'alert' : undefined}>{title ? <p className="note-title">{title}</p> : null}{children}</div>
}
export function Problem({ error }: { error: ApiError | null | undefined }) {
  if (!error) return null
  return <Note tone="void" title={error.code === 'unreachable' ? 'QED is not answering' : undefined}>{error.message}</Note>
}
export const Loading = ({ what = 'Loading' }: { what?: string }) => <p className="loading-line" aria-busy="true">{what}…</p>
/**
 * QED's mark: a Q that ends in the square mathematicians draw when something is proved: QED moves your money only when
 * it can show why, and only as you agreed. The ring takes the ink and the square QED's tide (shell.css); it is always
 * drawn whole, never the square alone (src/ui/mark.ts).
 */
export const Logo = ({ className }: { className?: string }) => (
  <svg className={`logo${className ? ` ${className}` : ''}`} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
    <path className="logo-ring" fillRule="evenodd" d={MARK_RING} />
    <path className="logo-proof" d={MARK_PROOF} />
  </svg>
)
/**
 * The checked mark: QED's whole mark in one colour, the agent's tide (components.css), on whatever its independent checks
 * passed (a receipt, a signed instruction, a verified record). Never decoration. `live` marks a check that is re-run
 * while the page is open.
 */
export const Seal = ({ size, live, label }: { size?: 'lg' | 'xl'; live?: boolean; label?: string }) => (
  <span className={`seal ${size ?? ''} ${live ? 'live' : ''}`} {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
    <svg viewBox="0 0 32 32" focusable="false" fill="currentColor"><path fillRule="evenodd" d={MARK_RING} /><path d={MARK_PROOF} /></svg>
  </span>
)
/** QED's presence: the orb. `busy` turns its highlight while QED works on something for the person. */
export const Orb = ({ busy, size, label }: { busy?: boolean; size?: 'sm' | 'lg'; label?: string }) => (
  <span className={`orb ${size ?? ''} ${busy ? 'busy' : ''}`} {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })} />
)
const STAMP_ICON = { ok: Check, wait: Clock, void: X, you: Check, plain: Minus, info: Clock, qed: Check } as const
export const Stamp = ({ tone, children, big, sub }: { tone?: 'ok' | 'wait' | 'void' | 'you' | 'plain' | 'info'; children: ReactNode; big?: boolean; sub?: string }) => {
  // A status always carries its icon as well as its word (DESIGN.md P2): a stamp with no tone is a state in progress.
  const I = tone ? STAMP_ICON[tone] : Clock
  return <span className={`stamp ${tone ?? ''} ${big ? 'big' : ''}`}><I aria-hidden="true" />{children}{sub ? <small>{sub}</small> : null}</span>
}

const BASIS: Record<string, [string, string]> = {
  recorded: ['from your records', 'Read from your ledger and profile as they stand now.'],
  exact: ['exact', 'Fixed by what you are approving.'],
  live: ['live price', 'A price received from the market source moments ago. It moves.'],
  unrecorded: ['source not recorded', 'Where this price came from is not recorded, so it is not called a live price or a generated one.'],
  generated: ['generated here', 'A price generated on this installation, not received from a market. It moves.'],
  estimate: ['an estimate', 'Worked out from current prices and rules. The real figure can differ.'],
  modelled: ['modelled', 'From an assumption QED states, not from a published term.'],
  historical: ['past data', 'What happened in the past. It does not predict what will happen.'],
  limit: ['if limits hold', 'Worked out by assuming each holding falls by its limit and no further. Limits marked illustrative are not calibrated.'],
  rule: ['by rule', 'Set by the rules of the fund, rail or venue.'],
  reference: ['reference', 'A published reference rate: what a currency was worth by a benchmark. Nobody can trade at it.'],
}
/**
 * What kind of figure this is ("if limits hold", "exact"), with its explanation one press away: a button that shows the
 * explanation beside it, for keyboard and touch as well as a pointer (it was a hover title only, which neither reaches).
 */
export function Basis({ kind }: { kind: string }) {
  const b = BASIS[kind] ?? [kind, '']
  const [open, setOpen] = useState(false)
  const id = useId()
  if (!b[1]) return <span className="basis">{b[0]}</span>
  return (
    <span className="basis-wrap">
      <button type="button" className="basis" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} onBlur={() => setOpen(false)} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}>{b[0]}</button>
      {open ? <span id={id} role="note" className="basis-pop">{b[1]}</span> : null}
    </span>
  )
}

/** A figure's source, beside the figure (R7-031): "Test chain" beside test tokens, so they never read as money. */
export function Src({ kind }: { kind: SourceKind }) {
  return <span className="src" data-source={kind} title={SOURCES[kind].says}>{SOURCES[kind].label}</span>
}
/**
 * Every source a money figure in QED can have, in the words of src/lib/sources.ts, behind one disclosure on About this
 * version (R16: it was a "Where these figures come from" footer under every page). The labels beside the figures
 * themselves (paper money, test chain, a price's age) stay where they are; this is only what each label means.
 */
export function Sources() {
  const kinds = Object.keys(SOURCES) as SourceKind[]
  return (
    <details className="source-note" data-source-note>
      <summary><span className="source-note-h">Sources</span></summary>
      <ul>{kinds.map((k) => <li key={k}><Src kind={k} /> <span>{SOURCES[k].says}</span></li>)}</ul>
    </details>
  )
}

/** Links to other pages, each a row: a glyph, its name and one line on what is there. The More page and the Business area use it. */
export function LinkRows({ rows }: { rows: [to: string, title: string, says: string, Glyph: ComponentType<{ 'aria-hidden'?: 'true' }>][] }) {
  return (
    <ul className="more-list">{rows.map(([to, t, d, I]) => <li key={to}><Link to={to} className="more-row"><span className="glyph"><I aria-hidden="true" /></span><span className="more-t"><strong>{t}</strong><span className="small muted">{d}</span></span><ChevronRight className="more-chev" aria-hidden="true" /></Link></li>)}</ul>
  )
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | undefined; children: (p: { id: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }) => ReactNode }) {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint ? <span className="hint" id={`${id}-h`}>{hint}</span> : null}
      {children({ id, ...(error ? { 'aria-invalid': true } : {}), ...(hint || error ? { 'aria-describedby': `${error ? `${id}-e ` : ''}${hint ? `${id}-h` : ''}`.trim() } : {}) })}
      {error ? <span className="err" id={`${id}-e`}>{error}</span> : null}
    </div>
  )
}

/**
 * A password, with a button that shows or hides it (sign-in, sign-up, and changing a password under Security). The
 * button is named after its field ("Show the new password"), so two in one form are told apart.
 */
export function PasswordField({ label = 'Password', value, onChange, show, onShow, autoComplete, error, hint }: { label?: string; value: string; onChange: (v: string) => void; show: boolean; onShow: (v: boolean) => void; autoComplete: string; error?: string; hint?: string }) {
  const what = label.toLowerCase()
  return (
    <Field label={label} hint={hint} error={error}>{(p) => (
      <div className="pw">
        <input {...p} className="input" type={show ? 'text' : 'password'} autoComplete={autoComplete} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="icon-btn" aria-label={show ? `Hide the ${what}` : `Show the ${what}`} aria-pressed={show} onClick={() => onShow(!show)}>{show ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}</button>
      </div>
    )}</Field>
  )
}

/**
 * Amount entry, the one money field of every screen (R14 layout rule L4, DESIGN.md). The value is a whole number of the
 * currency's own minor unit, or null; the text the person typed is kept until it parses.
 *
 * The sign before the digits, the grouping and the decimal places come from the currency (src/lib/money-entry.ts): the
 * household's home currency, or the one named in `currency` for an amount held in another (yen has no decimal places,
 * the Bahraini dinar three). Nothing here assumes the rupee: a dollar household's fields read "USD", never "₹".
 */
export function MoneyInput({ value, onChange, currency, ...p }: { value: number | null; /** R17 K-FIX: the second argument is what was typed, for a form that says why it cannot be read */ onChange: (minor: number | null, typed?: string) => void; currency?: string; id?: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string; 'aria-label'?: string; 'aria-required'?: boolean; placeholder?: string }) {
  // the home currency is read from the session's context on each draw, so a household that changes it at set-up sees every field follow
  const f = entryFormat(currency ?? homeCurrency())
  // Shown grouped (8,00,000 in rupees; 800,000 otherwise) when it is not being typed; typing keeps exactly what the person types.
  const [text, setText] = useState(value === null ? '' : entryText(value, f.currency))
  const last = useRef(value)
  const shownIn = useRef(f.currency)
  useEffect(() => {
    if (value !== last.current || shownIn.current !== f.currency) { last.current = value; shownIn.current = f.currency; setText(value === null ? '' : entryText(value, f.currency)) }
  }, [value, f.currency])
  return (
    <div className="money" data-sign={f.sign} data-sign-len={f.sign.length > 1 ? 'code' : 'one'} data-currency={f.currency}>
      <input className="input" inputMode={f.places === 0 ? 'numeric' : 'decimal'} autoComplete="off" {...p} value={text}
        onChange={(e) => { setText(e.target.value); const v = e.target.value.trim() === '' ? null : parseEntry(e.target.value, f.currency); last.current = v; onChange(v, e.target.value) }}
        onBlur={() => { if (last.current !== null) setText(entryText(last.current, f.currency)) }} />
    </div>
  )
}

export function Sheet({ open, title, onClose, children, foot }: { open: boolean; title: string; onClose: () => void; children: ReactNode; foot?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const opener = useRef<Element | null>(null)
  // the elements around the control that opened the sheet, nearest first: after an approval that control is often
  // gone (its card re-rendered, or replaced once the data reloads), and focus then goes to the nearest of these
  const around = useRef<Element[]>([])
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) {
      opener.current = document.activeElement
      around.current = []
      for (let e = opener.current?.parentElement ?? null; e && e !== document.body; e = e.parentElement) around.current.push(e)
      d.showModal()
    }
    if (!open && d.open) d.close()
    // The browser gives focus back to whatever had it when the sheet opened. If that was lost, put it back by hand, or,
    // when that control no longer exists, on the nearest part of the page that does (its heading, or the part itself),
    // so that closing a sheet never leaves a keyboard user at the top of the page (R12 task comparison, WCAG 2.4.3).
    if (!open && opener.current) {
      const o = opener.current as HTMLElement, near = around.current
      opener.current = null
      const lost = () => document.activeElement === document.body || document.activeElement === null
      const land = () => {
        if (!lost()) return
        if (o.isConnected && o !== document.body) { o.focus(); return }
        const part = near.find((e) => e.isConnected) as HTMLElement | undefined
        if (!part) return
        const target = part.querySelector<HTMLElement>('h2, h3') ?? part
        if (!target.matches('a, button, input, select, textarea, [tabindex]')) target.setAttribute('tabindex', '-1')
        target.focus()
      }
      land()
      // the outcome often arrives a moment later, replacing what had focus: look again once it has
      window.setTimeout(land, 700)
    }
  }, [open])
  const hid = useId()
  return (
    // The dialog's "close" event is queued when it closes. If the sheet is opened again before that event arrives (a quick
    // Enter right after closing), the stale event must not close the new one: it is honoured only while the dialog is shut.
    <dialog ref={ref} className="sheet" aria-labelledby={hid} onClose={() => { if (!ref.current?.open) onClose() }} onClick={(e) => { if (e.target === ref.current) onClose() }}>
      {open ? <>
        <div className="sheet-head"><h2 id={hid}>{title}</h2><button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><X aria-hidden="true" /></button></div>
        <div className="sheet-body stack">{children}</div>
        {foot ? <div className="sheet-foot">{foot}</div> : null}
      </> : null}
    </dialog>
  )
}

/**
 * The money bar (DESIGN.md M14): the parts of one sum at true scale, in a fixed order, on one track. Each part has one
 * material: free to use solid and brightest; kept for what is due hatched; committed (held for orders and payments on hold) slate; this
 * payment (Spend) bronze; taken from what is kept, red; short, a dashed hollow (money that is not there). Parts are
 * told apart by lightness and pattern as well as hue, and stand 3:1 or more against the panel. A gap of the panel
 * separates them, so no part needs an outline, and nothing glows.
 *
 * What QED may move is a span, not a part: a tide line with end ticks under the right end of the part it may come from
 * (the free part), as wide as the most it may move. A part with a value under the bar's resolution is drawn 4 px wide
 * so it can be seen; the figures beside the bar are exact. The bar is one image with a sentence that says all of it
 * (`label`); its key, when shown, is that sentence's visible form and is hidden from a screen reader.
 */
export type PartTone = 'free' | 'kept' | 'held' | 'pay' | 'over' | 'short'
export interface BarPart { tone: PartTone; value: number; reach?: number }
export interface BarKey { tone?: PartTone | 'reach'; text: ReactNode }
export function MoneyBar({ parts, label, keys, className }: { parts: BarPart[]; label: string; keys?: BarKey[]; className?: string }) {
  const shown = parts.filter((p) => p.value > 0)
  const reach = shown.some((p) => (p.reach ?? 0) > 0)
  return (
    <div className={`mbar${reach ? ' has-reach' : ''}${className ? ` ${className}` : ''}`}>
      <div className="mbar-row" role="img" aria-label={label}>
        {shown.length === 0 ? <span className="mbar-part none" /> : shown.map((p, i) => (
          <span key={`${p.tone}-${i}`} className={`mbar-part ${p.tone}`} style={{ flexGrow: p.value }}>
            {p.reach && p.reach > 0 ? <span className="mbar-reach" style={{ width: `${Math.min(100, (p.reach / p.value) * 100).toFixed(3)}%` }} /> : null}
          </span>
        ))}
      </div>
      {keys?.length ? <p className="mbar-key" aria-hidden="true">{keys.map((k, i) => <span key={i}>{k.tone ? <Swatch tone={k.tone} /> : null}<span>{k.text}</span></span>)}</p> : null}
    </div>
  )
}
/** A part's material, small, beside the words that name it (a tile's label, a term, a key). */
export const Swatch = ({ tone }: { tone: PartTone | 'reach' }) => <i className={`mbar-sw ${tone}`} aria-hidden="true" />

export const WHO: Record<string, [string, string]> = { you: ['You', 'by-you'], qed: ['QED', 'by-qed'], bank: ['Your bank', 'muted'], employer: ['Your employer', 'muted'], client: ['Paper client', 'muted'], rail: ['The payment rail', 'muted'], payee: ['The payee', 'muted'], 'fund house': ['The fund house', 'muted'] }

/**
 * One vocabulary for where an action stands, in the order it moves (R11, the owner's list: proposed, awaiting approval,
 * submitted, pending, completed, rejected, failed). "Refused" is always QED's own guard saying no before anything was
 * sent; "Rejected" is the bank, rail or venue saying no after it was sent. STATUS_GLOSSARY says each one in a sentence.
 */
const STATE_WORDS: Record<string, [string, 'ok' | 'wait' | 'void' | 'plain' | undefined]> = {
  planned: ['Being checked', undefined], awaiting_approval: ['Awaiting your approval', 'wait'], held: ['On hold', 'wait'], submitting: ['Submitted', undefined], working: ['Pending', undefined], done: ['Completed', 'ok'], partial: ['Partly completed', 'wait'],
  rejected: ['Rejected by the venue', 'void'], failed: ['Failed', 'void'], cancelled: ['Cancelled', 'plain'], expired: ['Expired', 'plain'], blocked: ['Refused by QED\'s checks', 'void'],
  due: ['Starting', undefined], objection_window: ['Announced', 'wait'], executing: ['Running', undefined], skipped: ['Nothing to do', 'plain'], missed: ['Missed', 'void'],
  active: ['In force', 'ok'], paused: ['Paused', 'wait'], draft: ['Draft', 'plain'], completed: ['Ended', 'plain'], revoked: ['Revoked', 'void'],
}
/**
 * How an action ended. When the venue's own record does not agree with the ledger, the outcome is not shown as a plain
 * "done": the money moved, and the books disagree about it, and both are said in one stamp.
 */
/** A finished action whose venue or rail record differs from the ledger is never shown as done (R7-095). */
export const needsAttention = (state: string, recon?: string | null): boolean => recon === 'break' && (state === 'done' || state === 'partial')
export const NEEDS_ATTENTION = 'Needs attention: the venue\'s record differs'
export function StateStamp({ state, recon }: { state: string; recon?: string | null }) {
  const s = STATE_WORDS[state] ?? [state, undefined]
  if (needsAttention(state, recon)) return <Stamp tone="void">{NEEDS_ATTENTION}</Stamp>
  return <Stamp tone={s[1]}>{s[0]}</Stamp>
}
export const stateWord = (state: string): string => (STATE_WORDS[state] ?? [state])[0]
/** Each status word in one sentence, in the order an action moves; shown where actions are listed (Activity). */
export const STATUS_GLOSSARY: [string, string][] = [
  ['Proposed', 'QED or Ask has drafted it for you to look at. Nothing is checked, signed or sent until you take it up.'],
  ['Being checked', 'QED\'s checks are running on it. Nothing has been sent.'],
  ['Awaiting your approval', 'It passed the checks and waits for your passkey. Nothing moves unless you approve it.'],
  ['On hold', 'You approved it, and it waits a stated time before it is sent: a large first-day payment to a new payee. Its money is set aside, and you can cancel it until then.'],
  ['Submitted', 'Sent to the bank, rail, venue or chain; no answer yet.'],
  ['Pending', 'Accepted there and not finished yet, such as a NEFT batch or an order resting at the venue.'],
  ['Completed', 'Finished, with its receipt kept. Partly completed: only part was done; the rest did not happen.'],
  ['Refused by QED\'s checks', 'One of QED\'s own checks said no before anything was sent. Nothing moved.'],
  ['Rejected by the venue', 'The bank, rail or venue said no after it was sent. Money it held comes back.'],
  ['Failed', 'Something went wrong while it was being done. The record says what, and what moved.'],
  ['Cancelled or expired', 'Stopped by you or by its own time limit before it was done.'],
  ['Needs attention', 'It finished, but the venue\'s own record differs from QED\'s books. Never shown as completed.'],
]

/**
 * Tables that stack into labelled rows on a phone (R15, UX-B). A table marked `stack-table` shows, at phone width, each row
 * as a block with every cell labelled by its column's heading (components.css), so nothing is clipped past the edge or has
 * to be scrolled sideways. The labels are read from the table's own header cells and kept up to date as the page redraws,
 * so no screen has to repeat them; a screen reader still reads an ordinary table.
 */
export function useStackedTables(path: string): void {
  useEffect(() => {
    const label = (): void => {
      for (const t of Array.from(document.querySelectorAll<HTMLTableElement>('table.stack-table'))) {
        const heads = Array.from(t.querySelectorAll('thead tr:last-child > th')).map((h) => (h.textContent ?? '').trim())
        for (const tr of Array.from(t.querySelectorAll('tbody tr'))) {
          Array.from(tr.children).forEach((c, i) => { const h = heads[i] ?? ''; if (h && c.getAttribute('data-label') !== h) c.setAttribute('data-label', h) })
        }
      }
    }
    label()
    const mo = new MutationObserver(label)
    mo.observe(document.getElementById('content') ?? document.body, { childList: true, subtree: true })
    return () => mo.disconnect()
  }, [path])
}
