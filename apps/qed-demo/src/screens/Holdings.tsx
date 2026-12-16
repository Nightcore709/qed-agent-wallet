/**
 * Grow: what you own and what a sale would fetch now (the price buyers offer, or the latest published NAV), how far
 * each holding could fall if its limit holds, and where that leaves your worst case against your floor; the price
 * record of anything traded or watched here; and buying and selling by hand, where an indicative price, a priced
 * estimate and a fill are three different things, each with its source and time, and the ticket says what is and is
 * not guaranteed. Design system "Meridian" (DESIGN.md M4, M6, M11).
 *
 * The page is a command grid: what the investments are worth beside the room above the floor; then each holding as one
 * card on one grid (the table's columns on a wide screen, the same rows on a phone), its figures right-aligned in
 * tabular figures and its four actions in one place under them; then the price record across the page; then the ticket
 * and its fills beside the market's prices; then the deposits and debts, and the dollar reserve on the chain. Value and
 * risk use one language everywhere: lit is what would be left if a limit held, hatched is what the limit could take,
 * QED's bracket is the room a purchase may use.
 *
 * R12 (the owner: simpler explanations, aligned cards, a phone layout designed for the phone): the sentences that
 * restated a bar's figures became the bar's own key, with each figure once; the tiles under the lead figure became that
 * key; the floor's sentence became the subtraction it describes. Performance (M11): this module draws the head, the
 * figures and the controls; the price record (PriceRecord.tsx with the chart) and the blockchain wallet's section are
 * fetched as their own chunks once those are drawn, and nothing here imports another screen.
 *
 * R15 (GROW): the page is four parts, chosen by `?tab=` (Portfolio by default, Trade, Research, Automate; an older address with
 * ?buy=, ?sell= or #ticket opens Trade). Portfolio: worth, the room above the floor, where it is held, each holding, benchmark,
 * deposits and debts. Trade: the ticket, fills, prices (each table says what kind of price it is) and the price record. Research:
 * the entries to Test an idea, Portfolio research and China and Hong Kong, the ideas so far, the watchlist. Automate: regular
 * investing and its kin, written in the instruction composer, which returns here (?from=). Nothing here replaces authorisation:
 * every order is approved with the passkey and checked by the server.
 *
 * Live prices change in place and never move a column: every table here has a fixed layout with a reserved width for
 * each figure, every price is written at its venue's own step with the same number of decimals each time, and a
 * change shows as a small mark of its direction in space kept for it. Nothing here is a forecast; the only figures
 * worked out here are differences, sums and shares of the server's own (a change since bought, a total, a share), and
 * the average price paid for a holding (what its open lots cost, buying costs included, over its quantity).
 */
import { deskOpen, kindOpen, marketOpen, useFeatures } from '../ui/closed.tsx'
import { composePath } from '../lib/flows.ts'
import { ChartLine, ChevronRight, TrendingDown, Clock, FilePlus2, FlaskConical, Globe2, Scale, Shield } from 'lucide-react'
import { Fragment, lazy, type ReactNode, type RefObject, Suspense, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { calibrated } from '../lib/limits.ts'
import { journeyWords } from '../../shared/latency.ts'
import { orderCurrency, orderMoney } from '../lib/order-money.ts'
import { api, fmt, keepFigure, navigate, sourceName, useData, useLocation, useNow, useQuote } from '../lib/core.ts'
import { waitingClause } from '../lib/waiting.ts'
import { ActionDoc, ApprovalSheet, type PendingApproval } from '../ui/instrument.tsx'
import { Paise } from '../ui/charts.tsx'
import { Basis, Btn, EmptyState, Field, Link, MoneyInput, Note, Problem, SectionNav, Stamp, StateStamp, needsAttention, useAction, useSession } from '../ui/kit.tsx'
import { Suggest, SubmitRefusal, useRefusalFocus } from '../ui/form-check.tsx'
import { useMoneyWords } from '../ui/money-mode.tsx'
import { Fold } from '../ui/enforced.tsx'
import { Skel, useHashTarget } from '../ui/page.tsx'
import { Watching } from './Watching.tsx'
import { SecurityCash, UsHolding, UsSummary, useSecurityReturns, useUsReturns } from './UsReturns.tsx'
import { ChinaHkScreen } from './ChinaHk.tsx'
import { againstBook, bookSubject, isGenerated, pricedOn } from '../lib/book-words.ts'
import { carry } from '../lib/return-to.ts'
import { atomsText, dailyWord, deskStatus, fromOf, isoDayOf, isUnits, MINUS, pctText, placesOf, quantityText, show, tickerOf, unitsWord } from '../ui/prices.ts'
import { useMedia } from '../ui/viewport.ts'
import { dayOf, dayText, istDay } from '../../shared/day-text.ts'
import { fundLine } from '../lib/fund-stages.ts'
import { navThenAllotted, OUT_OF_ORDER } from '../lib/nav-order.ts'
import { capacityLine, type CapacityAnswer } from '../lib/order-capacity.ts'
import { usSheetStates, usStamp } from '../lib/us-order-state.ts'
import { MarketDataAttribution } from '../ui/attribution.tsx'
import { EXAMPLE_APPROVES, inExample } from '../ui/example-exit.tsx'
import type { IdeaSummary } from '../../shared/ideaTypes.ts'
import type { ActionPreview, ActionView, Annual, DayChangeTotal, Holding, Home, Market, MarketInstrument, Quote } from '../lib/types.ts'

// the price record and its chart, and the blockchain wallet's section: their own chunks, asked for once the figures and
// controls above them are drawn (R12 perf, the phone profile)
const PriceRecord = lazy(() => import('./PriceRecord.tsx').then((m) => ({ default: m.PriceRecord })))
const WalletGrowSection = lazy(() => import('./WalletInline.tsx').then((m) => ({ default: m.WalletGrowSection })))
const GrowCompare = lazy(() => import('./GrowCompare.tsx').then((m) => ({ default: m.GrowCompare })))

const signedInr = (paise: number, paiseShown = true): string => (paise === 0 ? fmt.inr(0, paiseShown) : `${paise > 0 ? '+' : MINUS}${fmt.inr(Math.abs(paise), paiseShown)}`)
const signedPct = (x: number): string => (Math.abs(x) < 0.00005 ? '0.00%' : `${x > 0 ? '+' : MINUS}${(Math.abs(x) * 100).toFixed(2)}%`)
/**
 * R17 K-FIX (QA-H18 F7): a holding card's gain or loss, shown on the card itself at a phone's width (it was only inside "Details and
 * actions"): the same figure as the card's "Since bought", in the household's own currency; null when the card has none to show.
 */
export function cardGain(gain: number | null, cost: number, hidden: boolean): { text: string; tone: 'gain' | 'loss' | '' } | null {
  if (hidden || gain === null) return null
  return { text: `${signedInr(gain)}${cost > 0 ? ` (${signedPct(gain / cost)})` : ''} since bought`, tone: gain < 0 ? 'loss' : gain > 0 ? 'gain' : '' }
}

/**
 * A streamed price, updated in place. The figure does not flash, count or change colour (DESIGN.md, motion). When it
 * changes, a small mark beside it says which way, appearing once; its space is always kept, so nothing moves.
 */
function LivePrice({ inst, type, q }: { inst: MarketInstrument; type: string; q: Quote | undefined }) {
  const live = useQuote(inst.id, type)
  const price = live?.price ?? q?.price
  const last = useRef(price)
  const [tick, setTick] = useState<{ dir: 'up' | 'down'; n: number } | null>(null)
  useEffect(() => {
    const a = Number(last.current), b = Number(price)
    if (last.current !== undefined && price !== undefined && Number.isFinite(a) && Number.isFinite(b) && a !== b) setTick((t) => ({ dir: b > a ? 'up' : 'down', n: (t?.n ?? 0) + 1 }))
    last.current = price
  }, [price])
  return (
    <span className="px">
      <svg key={tick?.n ?? 0} className={`px-dir ${tick?.dir ?? ''}`} viewBox="0 0 8 8" aria-hidden="true">{tick ? <path d={tick.dir === 'up' ? 'M1.5 5.5L4 2.5L6.5 5.5' : 'M1.5 2.5L4 5.5L6.5 2.5'} /> : null}</svg>
      <span className="px-v">{price ? show(inst, price) : 'none yet'}</span>
    </span>
  )
}
/**
 * How old a price is, in words, and whether it can still be used. A published value says which day it is for ("NAV
 * for Mon 23 Nov"), with "stale" once the server says so; `short` gives the day alone, for a column headed by it.
 */
function Heard({ inst, type, q, now, short }: { inst: MarketInstrument; type: string; q: Quote | undefined; now: number; short?: boolean }) {
  const live = useQuote(inst.id, type)
  const recv = live?.recvTs ?? q?.recvTs
  if (!recv) return <span className="muted">Nothing received yet</span>
  if (q?.precision === 'day') {
    // "NAV for Mon 23 Nov": the year only when it is not this year's, as every other day on the page is written
    const day = q.sourceTs ? dayText(isoDayOf(q.sourceTs), istDay(now)) : 'an unknown day'
    return <span className={q.stale ? 'void' : 'muted'}>{short ? day : `${dailyWord(type)} for ${day}`}{q.stale ? '; stale' : ''}</span>
  }
  const age = now - recv
  // where freshness matters, the price's journey too: the source's delay to QED, and QED's to this screen (GL6)
  const journey = journeyWords({ sourceTs: live?.sourceTs ?? q?.sourceTs ?? null, recvTs: recv }, live?.shownAt)
  return <span className={age > 30_000 ? 'void' : 'muted'} title={journey}>{fmt.age(age)}{age > 30_000 ? '; stale, not usable to trade' : ''}<span className="sr-only"> {journey}</span></span>
}

// ------------------------------------------------------------------------------------------------ what the investments are worth

/**
 * The holdings at one scale: what would be left if each fell by its limit (lit), what those falls would take
 * (hatched), and a mark at what was paid. Its key (below it) carries the same figures; this says them to a screen reader.
 */
function ValueBar({ now, worst, paid }: { now: number; worst: number; paid: number }) {
  const top = Math.max(1, now, paid)
  const pc = (v: number) => `${((Math.max(0, v) / top) * 100).toFixed(3)}%`
  const fall = Math.max(0, now - worst)
  const label = `Worth ${fmt.money(now, true)} now: ${fmt.money(worst, true)} would be left if each holding fell by its limit, and the limits could take ${fmt.money(fall, true)}.${paid > 0 ? ` You paid ${fmt.money(paid, true)}.` : ''}`
  return (
    <div className="gr-vbar" role="img" aria-label={label}>
      {worst > 0 ? <span className="keep" style={{ width: pc(worst) }} /> : null}
      {fall > 0 ? <span className="fall" style={{ left: pc(worst), width: `max(3px, ${pc(fall)})` }} /> : null}
      {paid > 0 ? <span className="paid" style={{ left: pc(paid) }} /> : null}
    </div>
  )
}

/** Today's change in all holdings, from the server's own figure (past movement, not a forecast). Absent when the server sends none; partial, and naming what is left out, when it says so. */
function TodayTotal({ d, n }: { d: DayChangeTotal | undefined; n: number }) {
  if (!d || d.amount === null) return null // no figure: nothing is shown rather than a zero
  const tone = d.amount < 0 ? 'loss' : d.amount > 0 ? 'gain' : ''
  const whole = d.counted + d.leftOut.length
  return (
    <span className={`gr-chg gr-chg-today ${tone}`} title="Since each holding's earlier price or NAV, before charges">
      {fmt.signed(d.amount, true)} today{!d.complete ? <span className="gr-chg-pct"> ({d.counted} of {whole || n} holdings)</span> : null}
    </span>
  )
}

/** One holding's change today, with the price or NAV it is measured from; nothing when the server has no figure. */
function TodayLine({ h, now }: { h: Holding; now: number }) {
  const d = h.dayChange
  if (!d || d.amount === null || !d.basis) return null
  const since = d.basis.rule === 'nav-of-the-day-before' && d.basis.navDate ? `since the NAV of ${dayText(d.basis.navDate, istDay(now))}` : `since the price at ${fmt.time(d.basis.at)}`
  return <span className="sub gr-today-h">Today <b className={`gr-n ${d.amount < 0 ? 'loss' : d.amount > 0 ? 'gain' : ''}`}>{fmt.signed(d.amount, true)}</b>, {since}</span>
}

/** The lead panel: what the investments would fetch now, the change since bought, and what their limits would leave. */
function Worth({ home }: { home: Home }) {
  const modeWords = useMoneyWords() // R17 (ADR-1): the money mode's words, from the session; none in live
  const o = home.overview, w = o.worst
  const sales = useSecurityReturns(o.inTransit > 0) // an exchange sale's money waiting for its settlement day (R17 J-FIX-B)
  const priced = o.holdings.filter((h) => h.value !== null)
  const costed = priced.filter((h) => !h.costHidden) // a holding priced by a source this installation may not display is left out of what was paid and the change, never counted as zero
  const paid = costed.reduce((s, h) => s + h.cost, 0)
  const gain = costed.reduce((s, h) => s + (h.value ?? 0) - h.cost, 0)
  const fall = Math.max(0, w.holdingsValue - w.holdingsWorst)
  const n = o.holdings.length
  const f = useFeatures()
  return (
    <section className={`panel gr-worth${n === 0 ? ' fills' : ''}`} aria-labelledby="pos-h">
      <div className="gr-lead-head">
        <h2 id="pos-h">Your investments, worth now</h2>
        <span className="gr-asof">{n === 0 ? 'Nothing held' : `${n} holding${n === 1 ? '' : 's'}`}, at the prices of {fmt.time(o.asOf, true)}</span>
      </div>
      <p className="gr-hero" data-resolve=""><Paise paise={o.holdingsValue} /></p>
      <p className="gr-hero-sub">
        <TodayTotal d={o.dayChange} n={n} />
        {priced.length && paid > 0 ? <span className={`gr-chg ${gain < 0 ? 'loss' : gain > 0 ? 'gain' : ''}`}>{signedInr(gain)}<span className="gr-chg-pct"> ({signedPct(gain / paid)})</span> since bought</span> : null}
      </p>
      {n === 0 ? <>
        {/* R17 review (item 7): the one next step is one this household can take; the desk is offered only where it takes orders (deskOpen),
            and a household that can buy nothing here is sent to what is open to it, a goal in its own currency */}
        <EmptyState compact title="You hold no investments yet" action={<>{f.rupeeInstruments || f.usShares ? <Link to="/holdings?tab=trade#ticket" className="btn fill">{f.rupeeInstruments ? 'Buy or sell' : 'Buy a US share'}</Link> : deskOpen(f) ? <Link to="/holdings?market=china-hk" className="btn fill">China and Hong Kong</Link> : <Link to={composePath('goal')} className="btn fill">Save toward a goal</Link>}{f.ideas ? <Link to="/holdings/idea" className="btn">Test an idea first</Link> : null}</>}>
          {f.rupeeInstruments || f.usShares || deskOpen(f) ? 'Whatever you buy is listed here, with what it would fetch now.' : `Buying here works in rupees, and your home currency is ${f.homeName}. Saving toward a goal works in your own currency.`}{modeWords ? ` ${modeWords}: nothing here is real.` : ''}
        </EmptyState>
      </> : null}
      {w.holdingsValue > 0 ? <details className="gr-parts gr-worth-more"><summary>How it adds up</summary>
        <ValueBar now={w.holdingsValue} worst={w.holdingsWorst} paid={paid} />
        <dl className="gr-legend">
          <div><dt><i className="gr-sw keep" aria-hidden="true" /><Basis kind="limit" /></dt><dd>{fmt.inr(w.holdingsWorst, true)}</dd></div>
          <div><dt><i className="gr-sw fall" aria-hidden="true" /><span>The limits could take <span className="gr-legend-pct">{pctText(fall / w.holdingsValue)}</span></span></dt><dd>{fmt.inr(fall, true)}</dd></div>
          {paid > 0 ? <div><dt><i className="gr-sw paid" aria-hidden="true" />You paid, costs included</dt><dd>{fmt.inr(paid, true)}</dd></div> : null}
        </dl>
      </details> : null}
      {o.inTransit > 0 ? <p className="gr-transit"><Clock aria-hidden="true" /><span><b>{fmt.inr(o.inTransit, true)}</b> more is {transitWords(home, Number(sales?.unsettled?.paise ?? 0))}</span></p> : null}
    </section>
  )
}

/** What a holding is, for the allocation: one line per kind of thing held, never a finer split than the household can read. */
const kindGroup = (h: Holding): string => (h.quoteCurrency === 'USD' ? 'US shares and ETFs' : h.kind === 'mutual_fund' ? 'Mutual funds' : h.kind === 'crypto_spot' ? 'Digital assets' : h.kind === 'tbill' || h.kind === 'gsec' ? 'Government bills and bonds' : 'Shares and ETFs')

/** Allocation: each kind's share of what the holdings are worth now, by the server's own values (a share is a sum over a sum, nothing more). */
function Allocation({ holdings }: { holdings: Holding[] }) {
  const priced = holdings.filter((h) => h.value !== null && h.value > 0)
  const total = priced.reduce((s, h) => s + (h.value ?? 0), 0)
  if (total <= 0) return null
  const by = (key: (h: Holding) => string) => {
    const m = new Map<string, number>()
    for (const h of priced) m.set(key(h), (m.get(key(h)) ?? 0) + (h.value ?? 0))
    return [...m.entries()].sort((a, b) => b[1] - a[1])
  }
  const lists: [string, [string, number][]][] = []
  const kinds = by(kindGroup)
  if (kinds.length > 1) lists.push(['By kind', kinds])
  const markets = by((h) => (h.quoteCurrency === 'USD' ? 'US' : 'India'))
  if (markets.length > 1) lists.push(['By market', markets])
  if (lists.length === 0) {
    const each = [...priced].sort((a, b) => (b.value ?? 0) - (a.value ?? 0)).map((h): [string, number] => [h.name, h.value ?? 0])
    const top = each.slice(0, 5), rest = each.slice(5).reduce((x, [, v]) => x + v, 0)
    lists.push(['By holding', rest > 0 ? [...top, ['Others', rest]] : top])
  }
  return (
    <div className="gr-alloc">
      <h2 id="alloc-h" className="gr-alloc-h">Where it is held</h2>
      {lists.map(([title, rows]) => (
        <div key={title} className="gr-alloc-set">
          {lists.length > 1 ? <p className="gr-alloc-t">{title}</p> : null}
          <div className="gr-stack" role="img" aria-label={`${title}: ${rows.map(([k, v]) => `${k} ${pctText(v / total)}`).join(', ')}`}>{rows.map(([k, v], i) => <i key={k} className={`t${Math.min(i, 4)}`} style={{ width: `${((v / total) * 100).toFixed(2)}%` }} />)}</div>
          <ul className="gr-alloc-leg" aria-label={title}>{rows.map(([k, v], i) => <li key={k}><i className={`gr-sw t${Math.min(i, 4)}`} aria-hidden="true" /><span className="gr-alloc-k">{k}</span><span className="gr-n gr-alloc-v">{pctText(v / total)}</span></li>)}</ul>
        </div>))}
    </div>
  )
}

/**
 * What the money on its way is (overview.inTransit): with the fund house, waiting for units for a purchase or for the bank for units
 * redeemed, while fund orders explain it. R17 J-FIX-B (review item 1): it also holds an exchange sale's money waiting for its settlement
 * day (`salePaise`, GET /api/grow/returns) and a non-rupee home's own-currency sale money; with either, or with no fund order to explain
 * it, the words are true of all of it.
 */
export function transitWords(home: Home, salePaise: number): string {
  const funds = home.inFlight.filter((a) => a.instrument?.kind === 'mutual_fund')
  const buying = funds.some((a) => a.params.side !== 'sell'), redeemed = funds.some((a) => a.params.side === 'sell' && typeof a.result.allottedAt === 'number')
  if (salePaise > 0 || (!buying && !redeemed)) return 'on its way to or from your investments: not yet units, or not yet in your bank.'
  if (buying && redeemed) return 'with the fund house, waiting for units, or from units redeemed and on its way to your bank: not valued until it is units or reaches your bank.'
  if (redeemed) return 'with the fund house, from units redeemed, on its way to your bank on its payout day.'
  return 'with the fund house, waiting for units: not valued until they are allotted.'
}

/**
 * The worst case against the floor on one rule from nothing: lit is what would be left if every holding fell by its
 * limit at once, hatched is what those falls would take, the mark is the floor, and QED's bracket is the room between
 * the floor and the worst case, which is all a purchase may use before QED refuses it. Drawn from the server's
 * valuation (`overview.worst`); the subtraction under it carries the same figures.
 */
function FloorBound({ worst, fall, floor }: { worst: number; fall: number; floor: number }) {
  const today = worst + Math.max(0, fall)
  const lo = Math.min(0, worst), hi = Math.max(today, floor, 1) * 1.03
  const at = (v: number) => (v - lo) / (hi - lo)
  const pc = (v: number) => `${(at(v) * 100).toFixed(3)}%` // a position on the rule
  const len = (v: number) => `${((Math.max(0, v) / (hi - lo)) * 100).toFixed(3)}%` // a length along it
  // a label stays inside the rule: centred on its mark, or held to the end it is near
  const place = (f: number): 'start' | 'mid' | 'end' => (f < 0.14 ? 'start' : f > 0.86 ? 'end' : 'mid')
  const below = worst < floor
  const base = Math.max(0, worst)
  return (
    <div className="gr-rule" aria-hidden="true">
      <div className="gr-rule-top"><span className={`gr-rule-lab ${place(at(worst))}`} style={{ left: pc(worst) }}>Worst case</span></div>
      <div className="gr-rule-bar">
        {worst > 0 ? <span className={`keep ${below ? 'below' : ''}`} style={{ left: pc(0), width: len(worst) }} /> : null}
        {fall > 0 ? <span className="fall" style={{ left: pc(base), width: `max(2px, ${len(fall)})` }} /> : null}
        {below ? <span className="short" style={{ left: pc(base), width: len(floor - base) }} /> : <span className="room" style={{ left: pc(floor), width: len(worst - floor) }} />}
        <span className="floor" style={{ left: pc(floor) }} />
      </div>
      <div className="gr-rule-foot">
        {at(floor) > 0.3 ? <span className="gr-rule-lab start" style={{ left: '0%' }}>{lo < 0 ? fmt.money(lo) : fmt.money(0)}</span> : null}
        <span className={`gr-rule-lab ${place(at(floor))}`} style={{ left: pc(floor) }}>Your floor</span>
      </div>
    </div>
  )
}

/** The room above the floor: the figure, the rule, the subtraction it comes from, and how the worst case adds up. */
function Floor({ home }: { home: Home }) {
  const w = home.overview.worst
  const fall = Math.max(0, w.holdingsValue - w.holdingsWorst)
  const above = w.cushion >= 0
  const shown = w.parts.filter((p) => p.amount !== 0 || p.label === 'Bank account')
  return (
    <section className="panel gr-floor" aria-labelledby="floor-h">
      <div className="gr-lead-head">
        <h2 id="floor-h"><i className={`gr-sw ${above ? 'room' : 'short'}`} aria-hidden="true" />{above ? 'Room above your floor' : 'Below your floor'}</h2>
        <span className="gr-asof">Checked before every purchase</span>
      </div>
      <p className={`gr-lead ${above ? '' : 'loss'}`} data-resolve="">{above ? null : MINUS}<Paise paise={Math.abs(w.cushion)} /></p>
      <p className="gr-lead-sub">{above ? 'How far your worst case can still fall before it reaches your floor.' : 'QED refuses any purchase that would lower your worst case further.'}</p>
      <FloorBound worst={w.gHat} fall={fall} floor={w.line} />
      {!w.valid ? <Note tone="void" title="This figure cannot be relied on right now">{w.invalidReasons.join('. ')}. While that lasts QED refuses purchases that depend on it.</Note> : null}
      <details className="gr-parts">
        <summary>How it adds up</summary>
      {/* the subtraction as rows; the operators are said as words to a screen reader */}
      <dl className="gr-eq">
        <div><dt><i className="gr-sw keep" aria-hidden="true" />Your worst case</dt><dd>{fmt.money(w.gHat, true)}</dd></div>
        <div><dt><span className="gr-op" aria-hidden="true">{MINUS}</span><span className="sr">minus </span>Your floor</dt><dd>{fmt.money(w.line, true)}</dd></div>
        <div className="sum"><dt><span className="gr-op" aria-hidden="true">=</span><span className="sr">equals </span>{above ? 'Above your floor' : 'Below your floor'}</dt><dd className={above ? '' : 'loss'}>{above ? '' : MINUS}{fmt.money(Math.abs(w.cushion), true)}</dd></div>
      </dl>
      <p className="gr-floor-what"><b>Worst case:</b> your bank, deposits and holdings at their limits, less the card and what is due in 30 days{waitingClause(w, (m) => fmt.money(m, true)) ? `; it ${waitingClause(w, (m) => fmt.money(m, true))}` : ''}.</p>
        <table className="ledger fixed gr-parts-t">
          <caption className="sr">Your worst case, part by part</caption>
          <colgroup><col /><col className="c-sum" /></colgroup>
          <tbody>{shown.map((p) => <tr key={p.label}><th scope="row">{p.label}<span className="sub">{p.note}</span></th><td className="num">{p.amount < 0 ? `${MINUS}${fmt.money(-p.amount, true)}` : fmt.money(p.amount, true)}</td></tr>)}</tbody>
          <tfoot><tr><th scope="row">Your worst case</th><td className="num">{fmt.money(w.gHat, true)}</td></tr></tfoot>
        </table>
        <p className="gr-parts-foot"><Link to="/safeguards#floor">The worst case, line by line, and your floor<ChevronRight aria-hidden="true" /></Link></p>
      </details>
    </section>
  )
}

// ------------------------------------------------------------------------------------------------ what you hold

/** What a holding's limit could take, drawn as a share of its value now: lit is what would be left, hatched the fall. */
function RiskBar({ value, worst }: { value: number | null; worst: number | null }) {
  const keep = value && value > 0 && worst !== null ? Math.max(0, Math.min(1, worst / value)) : null
  return (
    <span className={`gr-risk ${keep === null ? 'none' : ''}`} aria-hidden="true">
      {keep === null ? null : <><i className="keep" style={{ width: `${(keep * 100).toFixed(2)}%` }} /><i className="fall" style={{ width: `${((1 - keep) * 100).toFixed(2)}%` }} /></>}
    </span>
  )
}

/**
 * How a holding's limit was set, one press away (the same button and note as the page's other definitions): a limit
 * measured from past prices says how, in the server's words; an illustrative one says it is not measured. Neither is a
 * worst case.
 */
function LimitWords({ h }: { h: Holding }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const cal = calibrated(h.limitStatus)
  return (
    <span className="basis-wrap gr-limit-words">
      <button type="button" className={`basis ${cal ? '' : 'gr-illus'}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} onBlur={() => setOpen(false)} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}>{cal ? 'measured from past prices' : 'illustrative, not calibrated'}</button>
      {open ? <span id={id} role="note" className="basis-pop">{cal ? `Not a worst case: a larger fall has happened. ${h.limitNote.replace(/^./, (c) => c.toUpperCase())}.` : 'An illustration, not measured from past prices. Your worst case counts it, so that figure is illustrative too.'}</span> : null}
    </span>
  )
}

/** A holding's four actions, in one place and one order on every holding and at every width. */
function HoldingActions({ h, inst, onChart }: { h: Holding; inst: MarketInstrument | undefined; onChart: (id: string) => void }) {
  const back = carry({ to: '/holdings?tab=portfolio' }, false)
  const protect = kindOpen('exit', useFeatures()) // R17 DF-7: offered only where the household may write that kind
  return (
    <div className="gr-h-acts" role="group" aria-label={`Act on ${h.name}`}>
      <Link className="btn sm" to={`/holdings?tab=trade&buy=${h.instrumentId}#ticket`}>Buy more<span className="sr"> {h.name}</span></Link>
      <Link className="btn sm" to={`/holdings?tab=trade&sell=${h.instrumentId}#ticket`}>{h.kind === 'mutual_fund' ? 'Redeem' : 'Sell'}<span className="sr"> {h.name}</span></Link>
      {inst ? <button type="button" className="btn sm" onClick={() => onChart(h.instrumentId)}><ChartLine aria-hidden="true" />Price history<span className="sr">: {h.name}</span></button> : null}
      {protect ? <Link className="btn sm" to={`/instructions/new?kind=exit${back}`}><Shield aria-hidden="true" />Protect it<span className="sr"> with an instruction that sells {h.name} if its price falls</span></Link> : null}
    </div>
  )
}

/** One holding's figures, worked out once for the table and the cards. */
/**
 * A holding quoted in US dollars (R14): what it is worth and cost in dollars, and the rupee figure beside it as a TRANSLATION at the
 * reference rate, with its source. The rate is a published reference, not a price anyone can trade at.
 */
const usdText = (v: number | null | undefined): string => (v === null || v === undefined ? 'no price' : `${v < 0 ? MINUS : ''}$${(Math.abs(Math.round(v)) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
/**
 * What was paid for a holding. A US share was paid for in dollars, so that is the figure; its rupee translation, when there is one, is
 * labelled with its rate. The rate in force when it was paid is not stored (the cost is translated afresh), so it says so.
 */
function paidText(h: Holding): string {
  if (h.costHidden) return h.costHidden
  if (h.quoteCurrency !== 'USD') return fmt.inr(h.cost, true)
  const inr = h.translation?.rate ? ` (about ${fmt.inr(h.cost, true)} at today's reference rate of ₹${h.translation.rate})` : ''
  return `${usdText(h.nativeCost)}${inr}`
}
function UsdNote({ h }: { h: Holding }) {
  if (h.quoteCurrency !== 'USD') return null
  const t = h.translation
  const usd = usdText
  return (
    <span className="sub gr-usd">
      {h.usPrice ? <><b>{h.usPrice.label}</b> ({h.usPrice.source}; exchange {h.usPrice.exchange}). {h.usPrice.text} <MarketDataAttribution attribution={h.usPrice.attribution} />{' '}</> : null}
      {usd(h.nativeValue)} in US dollars{h.nativeCost ? `, paid ${usd(h.nativeCost)}` : ''}.{' '}
      {t?.rate ? <>Translated at ₹{t.rate} to the dollar ({t.label ?? 'reference'} rate: {t.source}). A reference rate is not a price anyone can trade at.</> : h.why ? <>Not valued in rupees: {h.why}.</> : <>Held in US dollars; no translation is needed.</>}
    </span>
  )
}

function viewOf(h: Holding, inst: MarketInstrument | undefined, now: number) {
  const gain = h.value === null || h.costHidden ? null : h.value - h.cost
  const type = h.priceType ?? (h.kind === 'mutual_fund' ? 'nav' : 'bid')
  const daily = inst?.quotes[type]?.precision === 'day'
  const qty = `${quantityText(h.qty, placesOf(h.kind, inst, h.baseScale))} ${unitsWord(h.kind, h.asset)}`
  const price = inst ? <LivePrice inst={inst} type={type} q={inst.quotes[type]} /> : <span>No price</span>
  // a live price says whose price it is and how old; a published one, the day it is for
  const priceWhat = inst ? (daily ? <Heard inst={inst} type={type} q={inst.quotes[type]} now={now} /> : <>{inst.venue === 'paper-us-exchange' ? (inst.quotes[type]?.provider === 'finnhub' ? 'Observed price, buyers offer, ' : 'Synthetic price, buyers offer, ') : 'Buyers offer, '}<Heard inst={inst} type={type} q={inst.quotes[type]} now={now} /><MarketDataAttribution provider={inst.quotes[type]?.provider} /></>) : null
  const worst = h.worst === null ? 'Unknown' : fmt.inr(h.worst, true)
  const share = h.value && h.value > 0 && h.worst !== null ? (h.value - h.worst) / h.value : h.limit
  return { gain, qty, price, priceWhat, worst, share, held: h.held !== '0' ? `${h.held} held by an order in progress` : null, bought: boughtLine(h, inst, now) }
}

// ------------------------------------------------------------------------------------------------ what it was bought at, and why it changed

/** A day as one word on the page ("Tue 24 Nov" never breaks across lines). */
const Day = ({ children }: { children: string }) => <span className="gr-nb">{children}</span>
/** "from Mon 2 Nov to Wed 25 Nov", or "on Wed 25 Nov" when it is one day. */
const between = (a: number, b: number, now: number): ReactNode => (istDay(a) === istDay(b) ? <>on <Day>{dayOf(a, now)}</Day></> : <>from <Day>{dayOf(a, now)}</Day> to <Day>{dayOf(b, now)}</Day></>)
/** A price a holding was bought at, as its prices are written on this page; a fund's NAV to four places. */
const atPrice = (inst: MarketInstrument | undefined, price: string): string => (inst ? show(inst, price) : `₹${price}`)
const perUnit = (h: Holding): string => (h.kind === 'mutual_fund' || isUnits(h.kind) ? 'a unit' : `per ${h.asset}`)

/**
 * What a holding was bought at (R12 task comparison, T4-b), from its open purchases: one purchase says its price, its NAV
 * day and the day its units were allotted ("Bought at ₹178.6000 a unit, the NAV for Tue 24 Nov; allotted Wed 25 Nov");
 * several say the average over the units held, and each is one press away (Each purchase). The two days are only ever
 * shown in the order they happen (R13): a record that puts the allotment first has it left out, and says so.
 */
export function boughtLine(h: Holding, inst: MarketInstrument | undefined, now: number): ReactNode {
  const s = h.story
  if (!s?.boughtAt || !s.purchases.length) return null
  const fund = h.kind === 'mutual_fund'
  const price = atPrice(inst, s.boughtAt.price)
  if (s.purchases.length === 1) {
    const p = s.purchases[0]!
    if (!fund) return <>Bought at {price} {perUnit(h)}, <Day>{dayOf(p.at, now)}</Day></>
    // R13: the NAV's day, then the allotment day, only ever in that order (src/lib/nav-order.ts)
    const d = navThenAllotted(p.navDate, p.at, now)
    return <>Bought at {price} a unit, the NAV for <Day>{d.nav ?? 'its day'}</Day>; {d.allotted ? <>allotted <Day>{d.allotted}</Day></> : OUT_OF_ORDER}</>
  }
  const inOrder = !fund || s.purchases.every((p) => navThenAllotted(p.navDate, p.at, now).inOrder)
  return <>Bought at {price} {perUnit(h)} on average, in {s.purchases.length} purchases{inOrder ? <> {fund ? 'allotted ' : ''}{between(s.boughtAt.first, s.boughtAt.last, now)}</> : <>; {OUT_OF_ORDER} for one of them</>}</>
}

/** Why there is an annual rate or not, and its method, in words. */
export function annualWords(an: Annual): { figure: string | null; says: string } {
  const method = 'money-weighted: an XIRR, the yearly rate at which the money you put in and took out, on the days it moved, would grow to what it is worth today'
  if (an.rate !== null) return { figure: `${signedPct(an.rate)} a year`, says: `${method[0]!.toUpperCase()}${method.slice(1)}. A record of what happened, not a forecast.` }
  switch (an.reason) {
    case 'young': return { figure: null, says: `Not shown until you have held it for a year (${an.heldDays} day${an.heldDays === 1 ? '' : 's'} so far): over a shorter time a yearly rate is mostly a few days' price movement multiplied up. When shown, it is ${method}.` }
    case 'several': return { figure: null, says: 'Not shown: more than one yearly rate fits the money that went in and out, so none can be called its rate.' }
    case 'none': case 'one-sided': return { figure: null, says: 'Not shown: no yearly rate fits the money that went in and out.' }
    case 'no-price': return { figure: null, says: 'Not shown until it has a price.' }
    case 'foreign': return { figure: null, says: 'Not shown for a holding in US dollars: its purchases and its value are in dollars, and its yearly rate, in dollars, is under "Returns" on the holding, where it is shown once a full year has passed.' }
    default: return { figure: null, says: 'Not shown: this holding\'s records do not add up, so no figure is worked out from them.' }
  }
}

/**
 * Why a holding changed (R12 task comparison, T4-c): since it was first bought, three lines from the ledger that add up
 * exactly to its change in value, from nothing to what it is worth now (server/performance.ts): the money put in less
 * the money taken out, the price movement on the units while they were held, and the costs. Then the annual rate, with
 * its method named, or why it is not shown. And, with several purchases, each one: its day, units, price and cost.
 */
export function HoldingStory({ h, inst, now }: { h: Holding; inst: MarketInstrument | undefined; now: number }) {
  const s = h.story
  if (!s) return null
  if (s.hidden) return <p className="small muted gr-story-hidden">{s.hidden}. The quantity and the date stay; no purchase price, cost, change or yearly rate is worked out from it.</p>
  const w = s.why, fund = h.kind === 'mutual_fund'
  const an = annualWords(s.annual)
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  const costParts = w ? [
    w.stamp ? `stamp duty ${fmt.inr(w.stamp, true)}` : '',
    w.fees ? `${fund ? 'exit load' : 'venue fees'} ${fmt.inr(w.fees, true)}` : '',
    w.taxes ? `tax deducted at source ${fmt.inr(w.taxes, true)}, which counts toward your income tax` : '',
    w.rounding ? `${w.rounding > 0 ? 'rounding' : 'rounding in your favour'} ${fmt.inr(Math.abs(w.rounding), true)}${fund ? ' (units are allotted in thousandths, money in paise)' : ' (money in paise)'}` : '',
  ].filter(Boolean) : []
  const several = s.purchases.length > 1
  return (
    <div className="gr-story">
      <details className="gr-why">
        <summary>Why it changed<span className="sr">: {h.name}</span></summary>
        {w ? <>
          <p className="gr-why-since">Since you first bought it, <Day>{dayOf(w.since, now)}</Day>: from nothing to {fmt.inr(w.change, true)} now.{w.sells ? ` These lines count the units you ${fund ? 'redeemed' : 'sold'} too, while you held them; "Since bought" counts only the units you still hold.` : ''}</p>
          <dl className="gr-why-lines">
            <div><dt>{w.takenOut ? 'Money you put in, less money taken out' : 'Money you put in'}<span className="sub">{fmt.inr(w.added, true)} in {plural(w.buys, 'purchase', 'purchases')}{w.takenOut ? `; ${fmt.inr(w.takenOut, true)} taken out in ${plural(w.sells, fund ? 'redemption' : 'sale', fund ? 'redemptions' : 'sales')}` : ''}</span></dt><dd className="gr-n">{signedInr(w.flows)}</dd></div>
            <div><dt>Price movement on the units you held<span className="sub">{fund ? 'Each change in the NAV' : 'Each change in the price'}, on what you held at the time</span></dt><dd className={`gr-n ${w.movement < 0 ? 'loss' : w.movement > 0 ? 'gain' : ''}`}>{signedInr(w.movement)}</dd></div>
            <div><dt>Costs: fees, stamp duty and taxes<span className="sub">{costParts.length ? `${costParts.join('; ')}.` : 'None.'}</span></dt><dd className="gr-n">{w.costs ? `${MINUS}${fmt.inr(w.costs, true)}` : fmt.inr(0, true)}</dd></div>
            <div className="sum"><dt><span className="sr">Adding up to the </span>Change in value</dt><dd className="gr-n">{signedInr(w.change)}</dd></div>
          </dl>
          <p className="gr-why-rate">{an.figure ? <><b className="gr-n">{an.figure}</b><span className="sr">. </span> </> : <b>Annual rate. </b>}{an.says}</p>
        </> : <p className="gr-why-since">{s.annual.reason === 'no-price' ? 'Worked out once it has a price.' : 'Not worked out: this holding\'s records do not add up, so no figure is drawn from them.'}</p>}
      </details>
      {several ? (
        <details className="gr-lots">
          <summary>Each purchase ({s.purchases.length})<span className="sr">: {h.name}</span></summary>
          <ol className="gr-lot-list">{s.purchases.map((p, i) => {
            const held = quantityText(atomsText(p.held, h.baseScale), placesOf(h.kind, inst, h.baseScale)), bought = quantityText(atomsText(p.bought, h.baseScale), placesOf(h.kind, inst, h.baseScale))
            return (
              <li key={`${p.at}-${p.price}-${i}`}>
                <span className="gr-lot-what">{(() => {
                  const d = fund ? navThenAllotted(p.navDate, p.at, now) : null
                  const lead = d && !d.inOrder ? `NAV for ${d.nav}` : `${dayOf(p.at, now)}${fund ? '' : `, ${fmt.time(p.at)}`}`
                  return <><b>{lead}</b> {held}{p.held !== p.bought ? ` of ${bought}` : ''} {fund ? 'units' : h.asset} at {atPrice(inst, p.price)}{d?.inOrder && d.nav ? `, the NAV for ${d.nav}` : ''}{d && !d.inOrder ? `; ${OUT_OF_ORDER}` : ''}</>
                })()}</span>
                <span className="gr-lot-cost gr-n">{fmt.inr(p.cost, true)}<span className="sr"> paid for the units still held, costs included</span></span>
              </li>
            )
          })}</ol>
          <p className="gr-lot-foot">What each cost, costs included, for the units you still hold; together {fmt.inr(h.cost, true)}.</p>
        </details>
      ) : null}
    </div>
  )
}

/**
 * The room the holdings table needs, in rem: its five figure columns (grow.css, `.gr-hold thead`: 15 + 9 + 9.5 + 9 + 10.5)
 * and 5.75 for the holding's name. With the browser's own 16 px text that is 940 px of panel, which a 1,100 px window gives.
 */
const TABLE_REM = 58.75

/**
 * Whether the element the returned ref is put on has at least `rem` root ems of room inside its padding, followed as it
 * resizes; the root's size is read each time, so the reader's text size counts (its change moves the panel's height, which
 * the observer sees). Null until first measured, before the first paint (and where there is no ResizeObserver).
 */
function useRoomFor(rem: number): [RefObject<HTMLElement | null>, boolean | null] {
  const ref = useRef<HTMLElement | null>(null)
  const [fits, setFits] = useState<boolean | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const read = (): void => {
      const st = getComputedStyle(el)
      const px = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
      setFits(el.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight) >= rem * px)
    }
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [rem])
  return [ref, fits]
}

/** A holding's change today, as the table's Today column and the card's Today line both say it: the figure, or a dash with
 * the reason there is none (read aloud, and shown on hover). */
function DayFigure({ h }: { h: Holding }) {
  const d = h.dayChange
  if (d && d.amount !== null) return <span className={`gr-n ${d.amount < 0 ? 'loss' : d.amount > 0 ? 'gain' : ''}`}>{fmt.signed(d.amount, true)}</span>
  const why = d?.why ?? 'No earlier price on record'
  return <span className="muted" title={why}>{'\u2013'}<span className="sr"> {why}</span></span>
}

/** Whether a holding's price is a generated one, which the table and the card both mark Simulated. */
const heldPriceGenerated = (h: Holding, inst: MarketInstrument | undefined): boolean => !!inst && isGenerated(inst.quotes[h.priceType ?? 'bid']?.provider ?? inst.provider)

/**
 * The holdings on one grid. Where its panel has room (TABLE_REM), a ruled table: what it is (and how much), the price with
 * its source and age, its value and its share of the total, the change since bought, the change today, and the limit
 * drawn as a bar on one scale, so bars line up with their rows and with each other; each holding's actions in one row
 * under its figures. Narrower, or with larger text, the same holdings as cards on one grid: the name and the value on one
 * baseline (the value under the name when a word of the name would not fit beside it), the code, the quantity and the
 * share; then the price, the changes since bought and today, the value if limits hold and the limit as rows with their
 * figures right-aligned, then the four actions in two even rows.
 */
function Holdings({ home, market, now, onChart }: { home: Home; market: Market; now: number; onChart: (id: string) => void }) {
  const o = home.overview
  // the table only where its own panel holds it (TABLE_REM, in the reader's text size), whatever the window, the page's
  // 1,320 px cap or the text size; elsewhere the same holdings as cards (WCAG 1.4.4, 1.4.10). Until the panel is first
  // measured (before it is painted), the window's width in em is the guess.
  const [panel, roomy] = useRoomFor(TABLE_REM)
  const guess = useMedia('(min-width: 68.75em)')
  const wide = roomy ?? guess
  const [openId, setOpenId] = useState<string | null>(null) // one holding's detail open at a time
  const ur = useUsReturns(o.holdings.some((h) => h.quoteCurrency === 'USD'))
  const ir = useSecurityReturns(o.inTransit > 0 || o.holdings.some((h) => h.kind === 'equity' || h.kind === 'etf' || h.kind === 'tbill' || h.kind === 'gsec')) // R17 J-FIX-B: a sale's money waits after a whole holding is sold too
  const instOf = (id: string): MarketInstrument | undefined => market.instruments.find((i) => i.id === id)
  const priced = o.holdings.filter((h) => h.value !== null)
  const total = priced.reduce((s, h) => s + (h.value ?? 0), 0)
  const totalWorst = priced.reduce((s, h) => s + (h.worst ?? 0), 0)
  const costedAll = priced.filter((h) => !h.costHidden)
  const totalGain = costedAll.reduce((s, h) => s + (h.value ?? 0) - h.cost, 0)
  const totalPaid = costedAll.reduce((s, h) => s + h.cost, 0)
  const limitBar = (value: number | null, worst: number | null, share: number) => <span className="gr-lim-line"><RiskBar value={value} worst={worst} /><span className="gr-n">{pctText(share)}</span></span>
  return (
    <section ref={panel} className="panel gr-hold-panel" aria-labelledby="h-own">
      {o.holdings.length ? <div className="panel-head"><h2 id="h-own">What you hold</h2><p>Worth {fmt.money(o.holdingsValue, true)} now</p></div> : <h2 id="h-own" className="sr">Funds in progress</h2>}
      {o.holdings.length === 0 ? null : wide ? (
        <><UsSummary data={ur} /><SecurityCash data={ir} />
        <table className="ledger fixed gr-hold">
          <caption className="sr">Your holdings: each with its quantity, the price with its source and age, the value now, the change since bought, the value if it fell by its limit, and the limit; each holding's actions follow its row</caption>
          <thead><tr>
            <th scope="col" className="c-name">Holding</th>
            <th scope="col" className="num c-px">Price</th>
            <th scope="col" className="num c-val">Value now</th>
            <th scope="col" className="num c-chg">Since bought</th>
            <th scope="col" className="num c-worst">Today</th>
            <th scope="col" className="num c-lim">Could fall</th>
          </tr></thead>
          <tbody>{o.holdings.flatMap((h) => {
            const inst = instOf(h.instrumentId)
            const v = viewOf(h, inst, now)
            return [
              <tr key={h.instrumentId} className={`gr-h-row${openId === h.instrumentId ? ' open' : ''}`}>
                <th scope="row" className="c-name"><button type="button" className="gr-h-toggle" aria-expanded={openId === h.instrumentId} aria-controls={`hd-${h.instrumentId}`} onClick={() => setOpenId(openId === h.instrumentId ? null : h.instrumentId)}><ChevronRight aria-hidden="true" /><span className="gr-h-name">{h.name}<span className="sr">: details and actions</span></span></button><span className="sub">{tickerOf({ id: h.instrumentId, kind: h.kind })} · {v.qty}</span></th>
                <td className="num c-px"><span className="gr-n">{v.price}</span>{heldPriceGenerated(h, inst) ? <Stamp tone="info">Simulated</Stamp> : null}</td>
                <td className="num c-val"><span className="gr-n gr-val">{h.value === null ? 'No price' : fmt.inr(h.value, true)}</span>{h.value !== null && total > 0 ? <span className="sub">{pctText(h.value / total)}</span> : null}</td>
                <td className="num c-chg">{h.costHidden ? <span className="small muted">{h.costHidden}</span> : v.gain === null ? <span className="muted" title="No price yet">{'\u2013'}</span> : <><span className={`gr-n ${v.gain < 0 ? 'loss' : 'gain'}`}>{signedInr(v.gain)}</span><span className="sub">{h.cost > 0 ? signedPct(v.gain / h.cost) : ''}</span></>}</td>
                <td className="num c-worst"><DayFigure h={h} /></td>
                <td className="num c-lim">{limitBar(h.value, h.worst, v.share)}</td>
              </tr>,
              openId === h.instrumentId ? <tr key={`${h.instrumentId}-act`} className="gr-h-act" id={`hd-${h.instrumentId}`}><td colSpan={6}>
                <p className="sub gr-h-facts">{v.priceWhat}{v.bought ? <> · {v.bought}</> : null}{v.held ? <> · {v.held}</> : null} · <LimitWords h={h} /></p>
                <UsdNote h={h} /><UsHolding data={ur} id={h.instrumentId} name={h.name} /><UsHolding data={ir} id={h.instrumentId} name={h.name} /><HoldingStory h={h} inst={inst} now={now} /><HoldingActions h={h} inst={inst} onChart={onChart} /></td></tr> : null,
            ]
          })}</tbody>
          {o.holdings.length > 1 ? (
            <tfoot><tr>
              <th scope="row" className="c-name">All holdings</th>
              <td className="c-px" />
              <td className="num c-val"><span className="gr-n gr-val">{fmt.inr(total, true)}</span></td>
              <td className="num c-chg"><span className={`gr-n ${totalGain < 0 ? 'loss' : 'gain'}`}>{signedInr(totalGain)}</span>{totalPaid > 0 ? <span className="sub">{signedPct(totalGain / totalPaid)} on {fmt.inr(totalPaid, true)}</span> : null}</td>
              <td className="num c-worst">{o.dayChange && o.dayChange.amount !== null ? <span className={`gr-n ${o.dayChange.amount < 0 ? 'loss' : o.dayChange.amount > 0 ? 'gain' : ''}`}>{fmt.signed(o.dayChange.amount, true)}</span> : null}</td>
              <td className="num c-lim">{limitBar(total, totalWorst, total > 0 ? (total - totalWorst) / total : 0)}</td>
            </tr></tfoot>
          ) : null}
        </table></>
      ) : (
        <><UsSummary data={ur} /><SecurityCash data={ir} />
        <ul className="gr-cards">{o.holdings.map((h) => {
          const inst = instOf(h.instrumentId)
          const v = viewOf(h, inst, now)
          return (
            <li key={h.instrumentId} className="gr-card">
              <div className="gr-card-top">
                <h3 className="gr-card-name">{h.name}</h3>
                <p className="gr-card-v">{h.value === null ? 'No price' : fmt.inr(h.value, true)}<span className="sr"> worth now</span></p>
                <p className="sub gr-card-code">{tickerOf({ id: h.instrumentId, kind: h.kind })} · {v.qty}{h.value !== null && total > 0 ? <> · {pctText(h.value / total)} of what you hold</> : null}</p>
                {(() => { const g = cardGain(v.gain, h.cost, !!h.costHidden); return g ? <p className={`gr-card-gain ${g.tone}`}>{g.text}</p> : null })()}
                <UsdNote h={h} />
              </div>
              <details className="gr-card-more"><summary>Details and actions<span className="sr">: {h.name}</span></summary>
              <dl className="gr-card-facts">
                <div><dt>Price</dt><dd><span className="gr-n">{v.price}</span>{heldPriceGenerated(h, inst) ? <Stamp tone="info">Simulated</Stamp> : null}<span className="sub">{v.priceWhat}</span></dd></div>
                {/* what it was bought at, its NAV day and its allotment (T4-b): R16 folded the card and dropped this line; it is the row's on a computer */}
                <div><dt>Since bought</dt><dd>{h.costHidden ? <span className="small muted">{h.costHidden}</span> : v.gain === null ? <span className="gr-n">Not valued yet</span> : <span className={`gr-n ${v.gain < 0 ? 'loss' : 'gain'}`}>{signedInr(v.gain)}{h.cost > 0 ? ` (${signedPct(v.gain / h.cost)})` : ''}</span>}<span className="sub">on {paidText(h)} paid, costs included</span>{v.bought ? <span className="sub gr-bought">{v.bought}</span> : null}<TodayLine h={h} now={now} /></dd></div>
                <div><dt>Today</dt><dd><DayFigure h={h} /></dd></div>
                <div><dt>If limits hold</dt><dd><span className="gr-n">{v.worst}</span></dd></div>
                <div><dt>Could fall</dt><dd>{limitBar(h.value, h.worst, v.share)}<span className="sub"><LimitWords h={h} /></span></dd></div>
              </dl>
              {v.held ? <p className="sub gr-card-held">{v.held}</p> : null}
              <UsHolding data={ur} id={h.instrumentId} name={h.name} /><UsHolding data={ir} id={h.instrumentId} name={h.name} />
              <HoldingStory h={h} inst={inst} now={now} />
              <HoldingActions h={h} inst={inst} onChart={onChart} />
              </details>
            </li>
          )
        })}</ul></>
      )}
      {o.inTransit - Number(ir?.unsettled?.paise ?? 0) > 0 || home.inFlight.some((a) => a.instrument?.kind === 'mutual_fund') ? <FundsWaiting home={home} now={now} securitiesPaise={Number(ir?.unsettled?.paise ?? 0)} /> : null}
    </section>
  )
}

/**
 * Money with a fund house and not yet units, and units redeemed and not yet paid: each order with where it stands, in
 * the registrar's own states (with the registrar, money received with its day, redeemed) and when its units or money come.
 */
function FundsWaiting({ home, now, securitiesPaise = 0 }: { home: Home; now: number; securitiesPaise?: number }) {
  const waiting = home.inFlight.filter((a) => a.instrument?.kind === 'mutual_fund' && a.state !== 'planned' && a.state !== 'awaiting_approval')
  return (
    <details className="gr-waiting" id="funds-waiting">
      <summary className="gr-waiting-h"><Clock aria-hidden="true" /><span>{home.overview.inTransit - securitiesPaise > 0 ? <><b>{fmt.inr(home.overview.inTransit - securitiesPaise, true)}</b> is with the fund house</> : 'Fund orders in progress'}: {waiting.length} order{waiting.length === 1 ? '' : 's'}</span></summary>
      <ul>{waiting.map((a) => <li key={a.id}><Link to={`/record/${a.id}`}>{keepFigure(a.what)}</Link>: {fundLine(a, now)}</li>)}</ul>
    </details>
  )
}

// ------------------------------------------------------------------------------------------------ the ticket

/** What a ticket promises, for the kind of order it is: what the venue is held to, and what nobody can promise. */
function promiseOf(fund: boolean, side: 'buy' | 'sell', type: 'market' | 'limit' | 'stop', slip: number, cutoff: string, security = false, indian = false): { yes: string; no: string } {
  if (security && type === 'limit' && indian) return { yes: 'It fills only at your price or better, at the price shown at each attempt, in parts of up to ₹50,000 of value; every charge is inside the amount you enter. Cancel it any time.', no: 'That it fills at all, or all of it: it waits for your price, and for the exchange to be open, until the time you chose or until you cancel it. The prices are generated on this installation.' }
  if (security && type === 'limit') return { yes: 'It fills only at your price or better, at the price shown then, whole or not at all; a commission is inside the amount.', no: 'That it fills at all: it waits for your price, and for the exchange to be open, until the time you chose or until you cancel it.' }
  if (security) return { yes: `It fills at the price shown when it is sent, in whole lots, with every cost inside the amount you enter${side === 'buy' ? '' : ' (a sale pays out less its costs)'}, or it is refused.`, no: `The price, which moves; that the market is open (out of hours it is refused, not held); and that ${side === 'sell' ? 'the money arrives at once: it reaches your bank the next business day' : 'it is not a loss: the price can fall the moment after'}.` }
  const pc = `${(slip / 100).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`
  const budget = side === 'buy' ? ` A buy never spends more than you enter, ${fund ? 'stamp duty' : 'fee'} included.` : ''
  if (fund) return { yes: `The NAV for its own day, whatever that NAV is.${budget}`, no: `That NAV, and so how many units ${side === 'buy' ? 'you get' : 'you are paid for'}: it is published after the ${cutoff} India time cut-off.` }
  if (type === 'limit') return { yes: `It fills only at your price or better.${budget}`, no: 'That it fills at all: what does not fill waits for your price until the time you chose, or until you cancel it.' }
  if (type === 'stop') return { yes: `Nothing is sold until buyers offer your level or less; then it fills only within ${pc} of the best price, and the rest is cancelled.`, no: 'The price it sells at, or that it fills.' }
  return { yes: `It fills only within ${pc} of the best price when it is sent; what cannot fill inside that is cancelled.${budget}`, no: 'The prices shown here or in the estimate, or that all of it fills.' }
}

/** Whether an open sheet is stuck on a price that can no longer be used: its estimate lapsed, or the engine refused it because the price is not fresh. */
export function stalePrice(pv: { refusal?: string; quote?: { validUntil: number | null } | null }, now: number): boolean {
  const lapsed = !!pv.quote && pv.quote.validUntil !== null && pv.quote.validUntil - now <= 0
  return lapsed || (!!pv.refusal && /price|older|stale|fresh/i.test(pv.refusal))
}

/** The markets a ticket can be written in, in the order their prices are listed: every instrument belongs to one. */
type MarketKey = 'funds' | 'shares' | 'us' | 'crypto' | 'bills'
const MARKET_NAMES: [MarketKey, string][] = [['funds', 'Mutual funds'], ['shares', 'Shares and ETFs'], ['us', 'US shares and ETFs'], ['crypto', 'Digital assets'], ['bills', 'Bills and bonds']]
const marketOf = (i: MarketInstrument): MarketKey => (i.venue === 'paper-us-exchange' ? 'us' : i.kind === 'mutual_fund' ? 'funds' : i.kind === 'crypto_spot' ? 'crypto' : i.kind === 'tbill' || i.kind === 'gsec' ? 'bills' : 'shares')
/**
 * Whether the price an instrument shows was generated on this installation, never market data: the installation's mode, the
 * server's own record of the source (lib/book-words.ts), every quote marked synthetic, or an Indian paper desk (always generated).
 */
const simulatedPrice = (i: MarketInstrument, type: string, presentation: boolean): boolean => presentation || isGenerated(i.quotes[type]?.provider ?? i.provider)
  || (isUnits(i.kind) && i.venue !== 'paper-us-exchange') || (Object.values(i.quotes).length > 0 && Object.values(i.quotes).every((q) => q.synthetic === true))
/** What an order costs, in one line beside the button: every kind keeps a buy's costs inside the amount entered, and takes a sale's from what it pays (promiseOf says the same at length). */
const costLine = (side: 'buy' | 'sell'): string => (side === 'buy' ? 'Inside the amount you enter. The estimate lists each one.' : 'Taken from what the sale pays. The estimate lists each one.')
/** What it risks, and what cannot be undone, in one line: a price that moves, and an order that cannot be recalled once it is sent or filled. */
const riskLine = (side: 'buy' | 'sell', type: 'market' | 'limit' | 'stop', fund: boolean): string =>
  `${side === 'buy' ? `Its ${fund ? 'NAV' : 'price'} can fall after you buy.` : fund ? 'Its NAV can change before your units are redeemed.' : 'Its price can move before it fills.'} ${type === 'market' ? 'Once sent, the order cannot be recalled.' : 'What has filled cannot be undone.'}`

/**
 * The ticket (R17): what the person decides on the left (the market, the name with its price and how fresh it is, buy or sell,
 * how much), and on the right the most that can go in, what it costs, what it risks and the one button. Everything else is one
 * disclosure. The market narrows the names listed to its own (some forty names stood in one list); every other name stays a
 * choice of the same field, unlisted, so an address, a link or a script that asks for a name puts it on the ticket, and the
 * market follows the name. Nothing here approves anything: the estimate is signed with the passkey in the sheet, and the
 * server checks the order again when it is sent.
 */
const UNSAID = { type: 'Choose how to place the order', stands: 'Choose how long it stands', untilDate: 'Enter the date it stands until', untilTime: 'Enter the time it stands until' } as const
function Ticket({ market, home, onDone, preset, id, onId, presentation }: { market: Market; home: Home; onDone: (actionId: string) => void; preset: { id?: string; side?: string }; id: string; onId: (id: string) => void; presentation: boolean }) {
  const now = useNow(1000)
  const rupeeHome = useFeatures().rupeeHome
  const example = inExample(useSession().session) // R17 H-DEMO5 (N-01): the example approves with one tap, never a passkey
  const tradable = market.instruments.filter((i) => i.tradable)
  const [side, setSide] = useState<'buy' | 'sell'>(preset.side === 'sell' ? 'sell' : 'buy')
  // R17 G-FORMS (W-24): the ticket offered ₹1,000 (or USD 1,000) that nobody typed; how much is the person's own figure
  const [amount, setAmount] = useState<number | null>(null)
  const [qty, setQty] = useState('')
  const [all, setAll] = useState(false)
  // R17 H-FIX (G-FORMS2 item 4): how to place the order, how long it stands and until when start empty; QED's usual stands beside each
  const [type, setType] = useState<'' | 'market' | 'limit' | 'stop'>('')
  const [price, setPrice] = useState('')
  const [slip, setSlip] = useState(100)
  const [stands, setStands] = useState<'' | 'gtc' | 'day' | 'until'>('')
  const [untilDate, setUntilDate] = useState('')
  const [untilTime, setUntilTime] = useState('')
  const [pv, setPv] = useState<(PendingApproval & ActionPreview) | null>(null)
  const inst = tradable.find((i) => i.id === id)
  const fund = inst?.kind === 'mutual_fund'
  const security = !!inst && isUnits(inst.kind)
  // a US share or ETF: stated and paid in US dollars, market or limit, New York hours (server/us-order.ts)
  const us = inst?.venue === 'paper-us-exchange'
  // a share, ETF, bill or bond on an Indian paper desk: market or limit, India time (server/owner.ts securityOrder)
  const indian = security && !us
  const zoneName = us ? 'New York' : 'India'
  const desk = inst && security ? deskStatus(inst, now) : null
  const held = home.overview.holdings.find((h) => h.instrumentId === id)
  const w = home.overview.worst
  const mkt = inst ? marketOf(inst) : null
  const markets = MARKET_NAMES.filter(([k]) => tradable.some((i) => marketOf(i) === k))
  const pick = (next: string): void => { setType(''); onId(next) }
  const preview = useAction(async () => {
    const body: Record<string, unknown> = { kind: 'order', instrumentId: id, side }
    if (side === 'buy') body.amount = amount ?? 0
    else if (all) body.sellAll = true
    else body.qty = qty.trim()
    if (us) { body.type = type === 'limit' ? 'limit' : 'market'; if (type === 'limit') { body.limitPrice = price.replace(/[,\s]/g, ''); body.validity = stands; if (stands === 'until') { body.untilDate = untilDate; body.untilTime = untilTime } } }
    else if (indian) { body.type = type === 'limit' ? 'limit' : 'market'; if (type === 'limit') { body.limitPrice = price.replace(/[,\s]/g, ''); body.validity = stands; if (stands === 'until') { body.untilDate = untilDate; body.untilTime = untilTime } } }
    else if (!fund) { body.type = type; body.maxSlippageBps = slip; if (type === 'limit') { body.limitPrice = price.replace(/[,\s]/g, ''); body.validity = stands; if (stands === 'until') { body.untilDate = untilDate; body.untilTime = untilTime } } if (type === 'stop') body.stopPrice = price.replace(/[,\s]/g, '') }
    setPv(await api<PendingApproval & ActionPreview>('POST', '/api/actions/preview', body))
  })
  // the largest order the engine would accept for this instrument now, with the check that binds (server/capacity.ts): the same checks as the sheet
  const capRes = useData<CapacityAnswer>(inst ? `/api/capacity?instrumentId=${encodeURIComponent(id)}&side=${side}` : null, ['action', 'nav', 'provider'])
  const cap = capacityLine(capRes, id, side, !!inst)
  const f = preview.error?.fields ?? {}
  // a press without a figure says why beside the field and by the button, and focus moves to the field (WCAG 2.2 3.3.1)
  const [formRef, refuse] = useRefusalFocus<HTMLFormElement>()
  const [unsaid, setUnsaid] = useState<'amount' | 'qty' | 'type' | 'stands' | 'untilDate' | 'untilTime' | null>(null)
  useEffect(() => { setUnsaid(null) }, [amount, qty, all, side, id, type, stands, untilDate, untilTime])
  const submit = (): void => {
    if (side === 'buy' && amount === null) { setUnsaid('amount'); refuse(); return }
    if (side === 'sell' && !all && !qty.trim()) { setUnsaid('qty'); refuse(); return }
    if (!fund && type === '') { setUnsaid('type'); refuse(); return }
    if (!fund && type === 'limit' && stands === '') { setUnsaid('stands'); refuse(); return }
    if (!fund && type === 'limit' && stands === 'until' && !untilDate) { setUnsaid('untilDate'); refuse(); return }
    if (!fund && type === 'limit' && stands === 'until' && !untilTime) { setUnsaid('untilTime'); refuse(); return }
    void preview.run()
  }
  const ty = type === '' ? 'market' : type // what the sentences below describe until a way is chosen
  const promise = promiseOf(!!fund, side, ty, slip, String(inst?.meta.cutoff ?? '15:00'), security, indian)
  const ptype = fund ? 'nav' : 'bid'
  return (
    <form ref={formRef} noValidate className="ticket" aria-labelledby="h-ticket" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <div className="tk-form">
        <div className="form-grid fields tk-what">
          <Field label="Market">{(p) => (
            <select {...p} className="input" value={mkt ?? ''} onChange={(e) => { const first = tradable.find((i) => marketOf(i) === e.target.value); if (first) pick(first.id) }}>
              {markets.map(([k, name]) => <option key={k} value={k}>{name}</option>)}
            </select>)}</Field>
          <Field label="What" error={f.instrumentId}>{(p) => (
            <select {...p} className="input" value={inst ? id : ''} onChange={(e) => pick(e.target.value)}>
              {tradable.filter((i) => mkt === null || marketOf(i) === mkt).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              {/* The other markets' names stay choices of this field, unlisted: a choice made by value (a browser test, a script)
                  still lands, and the market follows the name. Each market's are a hidden group, the name in the option's label,
                  so a browser that cannot hide a group (Safari) lists them under their market's name instead. */}
              {markets.filter(([k]) => k !== mkt).map(([k, name]) => <optgroup key={k} label={name} hidden>{tradable.filter((i) => marketOf(i) === k).map((i) => <option key={i.id} value={i.id} label={i.name} />)}</optgroup>)}
            </select>)}</Field>
        </div>
        {/* a phone's select cuts a long fund name short and cannot wrap it: the whole name is written under it (the select itself announces it) */}
        {inst && inst.name.length > 28 ? <p className="tk-full small muted" aria-hidden="true">{inst.name}</p> : null}
        {inst ? (
          <div className="tk-now">
            <dl className="ticket-quote">
              {fund ? <><div><dt>Latest NAV</dt><dd><LivePrice inst={inst} type="nav" q={inst.quotes.nav} /></dd></div><div className="age"><dt className="sr">Published</dt><dd><Heard inst={inst} type="nav" q={inst.quotes.nav} now={now} /></dd></div></>
                : <><div><dt>Buyers offer</dt><dd><LivePrice inst={inst} type="bid" q={inst.quotes.bid} /></dd></div><div><dt>Sellers ask</dt><dd><LivePrice inst={inst} type="ask" q={inst.quotes.ask} /></dd></div><div className="age"><dt className="sr">Heard</dt><dd><Heard inst={inst} type="bid" q={inst.quotes.bid} now={now} /></dd></div></>}
            </dl>
            {/* generated or market data, said beside the price; then the one thing about this price that bears on the order */}
            <p className="tk-stage"><KindStamp simulated={simulatedPrice(inst, ptype, presentation)} what={fund ? 'NAV' : 'quotes'} /><span>{fund ? 'Your order gets the NAV for its own day.' : security ? `${desk!.open ? 'The market is open' : 'The market is closed'}: it trades ${desk!.hours}.` : 'Indicative: not reserved for you.'}</span></p>
          </div>
        ) : null}
        <div className="field"><span className="legend">Do</span><div className="seg ticket-side" role="group" aria-label="Buy or sell">
          <button type="button" aria-pressed={side === 'buy'} onClick={() => { setSide('buy'); if (type === 'stop') setType('') }}>Buy</button>
          <button type="button" aria-pressed={side === 'sell'} onClick={() => setSide('sell')}>{fund ? 'Redeem' : 'Sell'}</button></div></div>
        {side === 'buy'
          ? <Field label={us ? 'With how much, in US dollars' : 'With how much'} hint={us ? (rupeeHome ? 'From your US-dollar balance, never from rupees. Whole shares only.' : 'Whole shares only.') : undefined} error={f.amount ?? (unsaid === 'amount' ? 'Enter how much to buy.' : undefined)}>{(p) => <MoneyInput {...p} currency={us ? 'USD' : undefined} value={amount} onChange={setAmount} />}</Field>
          : <div className="form-grid">
              <Field label={fund || security ? (inst?.kind === 'equity' || us ? 'How many shares' : 'How many units') : `How much ${inst?.base ?? ''}`} hint={held ? `You hold ${held.qty}${held.held !== '0' ? `, of which ${held.held} is reserved` : ''}.` : 'You hold none of this.'} error={f.qty ?? (unsaid === 'qty' ? 'Enter how much to sell, or choose to sell all of it.' : undefined)}>{(p) => <input {...p} className="input" inputMode="decimal" value={all ? '' : qty} disabled={all} onChange={(e) => setQty(e.target.value)} />}</Field>
              <label className="check ticket-all"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Everything free to sell</label>
            </div>}
        {us || indian ? <div className="form-grid">
          <Field label="How" error={unsaid === 'type' ? 'Choose how to place it.' : undefined} hint={us ? (type === 'limit' ? 'At your price or better: it rests until it fills or ends.' : 'Now is refused while the exchange is shut.') : undefined}>{(p) => <><select {...p} className="input" value={type === 'limit' ? 'limit' : type === 'market' ? 'market' : ''} onChange={(e) => setType(e.target.value as '' | 'market' | 'limit')}><option value="">Choose how</option><option value="market">{us ? 'Now, at the price shown' : 'Now, at the prices on the book'}</option><option value="limit">Only at my price or better</option></select>{type !== 'market' ? <Suggest what="QED's usual way to place an order" onUse={() => setType('market')}>QED suggests now, at the price shown.</Suggest> : null}</>}</Field>
          {type === 'limit' ? <Field label={us ? 'My price, in US dollars' : 'My price, in rupees'} error={f.limitPrice}>{(p) => <input {...p} className="input" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />}</Field> : null}
          {type === 'limit' ? <Field label="How long it stands" hint={`${zoneName} time. When the time comes, what has not filled is cancelled and what was set aside for it is free again.`} error={f.validity ?? (unsaid === 'stands' ? 'Choose how long it stands.' : undefined)}>{(p) => <><select {...p} className="input" value={stands} onChange={(e) => setStands(e.target.value as '' | 'gtc' | 'day' | 'until')}><option value="">Choose how long</option><option value="gtc">Until I cancel it</option><option value="day">{us ? "Until the close of the exchange's day" : "Until the close of today's session"}</option><option value="until">Until a date and time I choose</option></select>{stands !== 'gtc' ? <Suggest what="QED's usual time an order stands" onUse={() => setStands('gtc')}>QED suggests until I cancel it.</Suggest> : null}</>}</Field> : null}
          {type === 'limit' && stands === 'until' ? <>
            <Field label={`Stands until this date, ${zoneName} time`} hint="Within 90 days from now." error={f.untilDate ?? (unsaid === 'untilDate' ? 'Enter the date.' : undefined)}>{(p) => <input {...p} className="input" type="date" value={untilDate} onChange={(e) => setUntilDate(e.target.value)} />}</Field>
            <Field label={`At this time, ${zoneName} time`} error={unsaid === 'untilTime' ? 'Enter the time.' : undefined}>{(p) => <><input {...p} className="input" type="time" value={untilTime} onChange={(e) => setUntilTime(e.target.value)} />{untilTime !== '15:00' ? <Suggest what="QED's usual time of day" onUse={() => setUntilTime('15:00')}>QED suggests 15:00.</Suggest> : null}</>}</Field>
          </> : null}
        </div> : null}
        {!fund && !security ? <div className="form-grid">
          <Field label="How" error={unsaid === 'type' ? 'Choose how to place it.' : undefined}>{(p) => <><select {...p} className="input" value={type} onChange={(e) => setType(e.target.value as '' | 'market' | 'limit' | 'stop')}><option value="">Choose how</option><option value="market">Now, at the prices on the book</option><option value="limit">Only at my price or better</option>{side === 'sell' ? <option value="stop">Later, if the price falls to a level</option> : null}</select>{type !== 'market' ? <Suggest what="QED's usual way to place an order" onUse={() => setType('market')}>QED suggests now, at the prices on the book.</Suggest> : null}</>}</Field>
          {type === 'limit' || type === 'stop' ? <Field label={type === 'limit' ? 'My price, in rupees' : 'Sell when buyers offer this or less'} error={f.limitPrice ?? f.stopPrice}>{(p) => <input {...p} className="input" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />}</Field> : null}
          {type === 'limit' ? <Field label="How long it stands" hint="When the time comes, what has not filled is cancelled and the money or holding set aside for it is free again. What filled stays." error={f.validity ?? (unsaid === 'stands' ? 'Choose how long it stands.' : undefined)}>{(p) => <><select {...p} className="input" value={stands} onChange={(e) => setStands(e.target.value as '' | 'gtc' | 'day' | 'until')}><option value="">Choose how long</option><option value="gtc">Until I cancel it</option><option value="day">Until the end of today, India time</option><option value="until">Until a date and time I choose</option></select>{stands !== 'gtc' ? <Suggest what="QED's usual time an order stands" onUse={() => setStands('gtc')}>QED suggests until I cancel it.</Suggest> : null}</>}</Field> : null}
          {type === 'limit' && stands === 'until' ? <>
            <Field label="Stands until this date, India time" hint="Within 90 days from now." error={f.untilDate ?? (unsaid === 'untilDate' ? 'Enter the date.' : undefined)}>{(p) => <input {...p} className="input" type="date" value={untilDate} onChange={(e) => setUntilDate(e.target.value)} />}</Field>
            <Field label="At this time, India time" error={unsaid === 'untilTime' ? 'Enter the time.' : undefined}>{(p) => <><input {...p} className="input" type="time" value={untilTime} onChange={(e) => setUntilTime(e.target.value)} />{untilTime !== '15:00' ? <Suggest what="QED's usual time of day" onUse={() => setUntilTime('15:00')}>QED suggests 15:00.</Suggest> : null}</>}</Field>
          </> : null}
          {type !== 'limit' ? <Field label="Worst price to accept" hint="Away from the best price at that moment. What cannot fill inside it is cancelled.">{(p) => <select {...p} className="input" value={slip} onChange={(e) => setSlip(Number(e.target.value))}><option value={10}>0.1%</option><option value={50}>0.5%</option><option value={100}>1%</option><option value={200}>2%</option><option value={500}>5%</option></select>}</Field> : null}
        </div> : null}
        {us && rupeeHome ? <p className="small muted ticket-us">US dollars come from a quoted conversion of rupees: <Link to="/save">change rupees into dollars</Link> first.</p> : null}
      </div>
      <div className="tk-sum">
        <dl className="tk-terms">
          {cap.kind === 'none' ? null : <div><dt>Most</dt><dd>{cap.kind === 'answer' ? <p className="tk-cap" data-testid="capacity" role="status">{cap.text}{cap.homeText ? <span className="muted"> {cap.homeText}</span> : null}</p> : <p className="muted tk-cap" data-testid="capacity-pending" role="status">{cap.text}</p>}</dd></div>}
          <div><dt>Costs</dt><dd>{costLine(side)}</dd></div>
          <div><dt>Risk</dt><dd>{riskLine(side, ty, !!fund)}</dd></div>
        </dl>
        {preview.error && Object.keys(f).length === 0 ? <Problem error={preview.error} /> : null}
        <SubmitRefusal>{unsaid === 'amount' || unsaid === 'qty' ? `Nothing was sent. Enter how much to ${unsaid === 'amount' ? 'buy' : 'sell'}: the field is marked above.` : unsaid ? `Nothing was sent. ${UNSAID[unsaid]}: the field is marked above.` : ''}</SubmitRefusal>
          <div className="tk-go"><Btn tone="fill" type="submit" busy={preview.busy}>See what this would do</Btn><span className="small muted">{example ? `Nothing is sent until you approve the estimate. ${EXAMPLE_APPROVES}` : 'Nothing is sent until you approve the estimate with your passkey.'}</span></div>
        {/* everything else about this order, one press away: what limits it, what the venue is held to, and where the price comes from */}
        <details className="tk-more"><summary>What limits it, and what is guaranteed</summary>
          {side === 'buy' ? <p className="small muted ticket-floor"><i className={`gr-sw ${w.cushion >= 0 ? 'room' : 'short'}`} aria-hidden="true" /><span>{w.cushion >= 0 ? <>QED refuses a purchase that would take your worst case below your floor: {fmt.money(w.cushion, true)} of room now{waitingClause(w, (m) => fmt.money(m, true)) ? ` (your worst case ${waitingClause(w, (m) => fmt.money(m, true))})` : ''}. The estimate shows the room after this order.</> : <>Your worst case is {fmt.money(-w.cushion, true)} below your floor, so QED refuses a purchase that lowers it further.</>}</span></p> : null}
          <dl className="tk-promise">
            <div><dt>Guaranteed</dt><dd>{promise.yes}</dd></div>
            <div><dt>Not guaranteed</dt><dd>{promise.no}</dd></div>
            {inst ? <div><dt>This price</dt><dd>{fund ? `From ${fromOf(inst, 'nav')}. Your order gets the NAV for its own day.` : security ? `From ${fromOf(inst, 'bid')}. One price a side, not reserved for you${us ? '; holidays follow the NYSE calendar checked on 26 Nov 2026 (see the order sheet); the commission is inside the amount' : '; trading holidays: see the order sheet'}.` : `${bookSubject(inst.quotes.bid?.provider ?? inst.provider)}, not reserved for you.`}{us && rupeeHome ? ' The conversion into dollars shows its spread and fee and counts toward the remittance limit; buying a share does not count again.' : ''}</dd></div> : null}
          </dl>
        </details>
      </div>
      <ApprovalSheet approval={pv} title={pv?.refusal ? 'This order cannot be sent' : 'Approve this order'} action="Approve and send" blockedWhy={pv?.refusal} onClose={() => setPv(null)}
        onApproved={async (approvalId) => { const a = await api<{ id: string }>('POST', '/api/actions', { approvalId }); setPv(null); onDone(a.id) }}>
        {pv ? <><ActionDoc refused={!!pv.refusal} summary={pv.summary} lines={pv.lines} warnings={pv.refusal ? [] : pv.warnings} worst={pv.refusal ? undefined : pv.worst} states={us ? usSheetStates(side, type === 'limit' ? 'limit' : 'market') : undefined} attribution={pv.attribution} />{pv.quote ? <QuoteAge q={pv.quote} refused={!!pv.refusal} /> : null}
          {/* a sheet whose price has gone stale, or whose estimate has lapsed, offers one control: it builds the estimate again, at current prices, and shows the new figures. Nothing is re-quoted by itself, and approval waits until the new figures are on the screen. */}
          {stalePrice(pv, now) ? <p><Btn small busy={preview.busy} onClick={() => void preview.run()}>Get a current price</Btn></p> : null}</> : null}
      </ApprovalSheet>
    </form>
  )
}

/**
 * The owner's own orders, newest first: what filled, at what time, and what is still waiting. A fill is the venue's answer, not
 * an estimate; each opens its record with the fills and the book they met. R17: the latest three, and every order still
 * resting at a price however old (it holds money or units aside and can be cancelled here); the rest are in Activity.
 */
function Fills() {
  const act = useData<{ actions: ActionView[] }>('/api/activity?limit=40', ['action'])
  const mine = (act.data?.actions ?? []).filter((a) => a.kind === 'order' && a.origin === 'owner')
  const resting = (a: ActionView): boolean => a.params.type === 'limit' && ['working', 'submitting'].includes(a.state)
  const orders = mine.filter((a, i) => i < 3 || resting(a))
  return (
    <section className="panel gr-fills" id="fills" aria-labelledby="fills-h">
      <div className="panel-head"><h2 id="fills-h">Your orders</h2>{mine.length ? <Link to="/activity?kind=order">All orders</Link> : null}</div>
      {!act.data ? (act.error ? <Problem error={act.error} /> : <Skel h={64} r={14} />) : orders.length === 0 ? <p className="small muted">No orders yet.</p> : (
        <table className="ledger gr-orders">
          <caption className="sr">Your latest orders</caption>
          <thead><tr><th scope="col">When</th><th scope="col">Order</th><th scope="col" className="num">Filled</th><th scope="col">State</th></tr></thead>
          <tbody>{orders.map((a) => {
            const unit = a.instrument ? unitsWord(a.instrument.kind, a.instrument.baseAsset) : ''
            const filled = Number(a.result.filledQty ?? 0) > 0
            const qty = atomsText(String(a.result.filledQty ?? '0'), a.instrument?.baseScale ?? 0)
            const cur = orderCurrency(a)
            const amount = Number(a.result.filledAmount ?? 0)
            const at = a.times.executed ?? a.times.finished ?? a.times.created ?? null
            return (
              <Fragment key={a.id}>
              <tr>
                <td className="gr-o-when">{at ? <>{fmt.day(at)}<span className="sub">{fmt.time(at, true)}</span></> : <span className="muted">{'–'}</span>}</td>
                <td className="gr-o-what"><Link to={`/record/${a.id}`}>{keepFigure(a.what)}</Link></td>
                <td className="num gr-o-fill">{filled ? <><b className="gr-n">{qty} {unit}</b><span className="sub">{cur ? orderMoney(cur, amount) : fmt.inr(amount, true)}</span></> : <span className="muted">{'–'}</span>}</td>
                <td className="gr-o-state">{usStamp(a) && !needsAttention(a.state, a.reconState) ? <Stamp tone={usStamp(a)!.tone}>{usStamp(a)!.word}</Stamp> : <StateStamp state={a.state} recon={a.reconState} />}</td>
              </tr>
              {resting(a) ? <tr className="gr-o-rest"><td colSpan={4}><RestingOrder a={a} onChanged={act.reload} /></td></tr> : null}
              </Fragment>
            )
          })}</tbody>
        </table>
      )}
    </section>
  )
}

/**
 * An order resting at the owner's price (R15): what has filled, what still rests, what is set aside for it, why it has not filled
 * yet, and a Cancel control. Cancelling needs no approval: it only frees what was set aside. Nothing here is computed by the screen:
 * every figure is the engine's own record (the action's result and its open reservation).
 */
function RestingOrder({ a, onChanged }: { a: ActionView; onChanged: () => void }) {
  const cancel = useAction(async () => { await api('POST', `/api/actions/${a.id}/cancel`); onChanged() })
  if (a.kind !== 'order' || a.params.type !== 'limit' || !['working', 'submitting'].includes(a.state) || !a.instrument) return null
  const buy = a.params.side !== 'sell', cur = orderCurrency(a)
  const asideMoney = a.setAside != null && buy ? orderMoney(cur, Number(a.setAside)) : null
  const asideUnits = a.setAside != null && !buy ? `${atomsText(a.setAside, a.instrument.baseScale)} ${unitsWord(a.instrument.kind, a.instrument.baseAsset)}` : null
  const note = typeof a.result.venueNote === 'string' ? a.result.venueNote : null
  const filled = Number(a.result.filledQty ?? 0) > 0
  return (
    <div className="tk-resting" role="group" aria-label={`Resting order: ${a.what}`}>
      <p className="small"><b>Resting at {`${cur ? '$' : '₹'}${Number(a.params.limitPrice ?? 0).toLocaleString(cur ? 'en-US' : 'en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`} or better.</b> {filled ? `${buy ? 'Bought' : 'Sold'} so far: ${atomsText(String(a.result.filledQty ?? '0'), a.instrument.baseScale)} ${unitsWord(a.instrument.kind, a.instrument.baseAsset)}. ` : 'Nothing has filled yet. '}{asideMoney ? `${asideMoney} is set aside for what is left.` : asideUnits ? `${asideUnits} is set aside for what is left.` : 'Nothing more is set aside.'}</p>
      {note ? <p className="small muted">{note}</p> : null}
      <div className="tk-resting-act"><Btn small tone="void" busy={cancel.busy} onClick={() => void cancel.run()}>Cancel what is left<span className="sr"> of {a.what}</span></Btn></div>
      {cancel.error ? <Problem error={cancel.error} /> : null}
    </div>
  )
}

/** When an estimate was priced and from where, and how long it holds (R7-094); signing is refused once it has lapsed. */
function QuoteAge({ q, refused }: { q: NonNullable<ActionPreview['quote']>; refused?: boolean }) {
  const now = useNow(1000)
  const left = q.validUntil === null ? null : q.validUntil - now
  if (refused) return <p className="small muted">{pricedOn(q.source)} at {fmt.time(q.at, true)}.</p>
  return <>
    <p className={`small ${left !== null && left <= 0 ? 'void' : 'muted'}`} role="status">{pricedOn(q.source)} at {fmt.time(q.at, true)}. {q.indicative ? 'Indicative: several members must sign, so it fills only within its price bound, or not at all.' : left !== null && left > 0 ? `This estimate holds for ${Math.ceil(left / 1000)} more seconds; after that it cannot be signed.` : 'This estimate has lapsed: close this and see what it would do again, at current prices.'}</p>
    <p className="small muted">An estimate, not a fill: the order is checked again against prices and your balance when it is sent, and the fill is the venue's own price and time, shown on its record.</p>
  </>
}

// ------------------------------------------------------------------------------------------------ the page

/** R15 CNHK: Grow's China and Hong Kong market sits beside India and the US, at /holdings?market=china-hk. */
export function HoldingsScreen() {
  return useLocation().query.get('market') === 'china-hk' ? <ChinaHkScreen /> : <GrowMain />
}

// ------------------------------------------------------------------------------------------------ the four parts (R15 GROW)

type Tab = 'portfolio' | 'trade' | 'research' | 'automate'
const TABS: { tab: Tab; label: string; to: string }[] = [
  { tab: 'portfolio', label: 'Portfolio', to: '/holdings' },
  { tab: 'trade', label: 'Trade', to: '/holdings?tab=trade' },
  { tab: 'research', label: 'Research', to: '/holdings?tab=research' },
  { tab: 'automate', label: 'Invest regularly', to: '/holdings?tab=automate' },
]
/** Which part a person is in: the one named, else the one an older address points at (a buy or sell, or a place on the page). */
function tabOf(q: URLSearchParams): Tab {
  const t = q.get('tab')
  if (t === 'trade' || t === 'research' || t === 'automate' || t === 'portfolio') return t
  if (q.get('buy') || q.get('sell')) return 'trade'
  const h = typeof location === 'undefined' ? '' : location.hash.slice(1)
  if (['ticket', 'chart', 'us-shares', 'prices', 'fills'].includes(h)) return 'trade'
  if (h === 'watching') return 'research'
  return 'portfolio'
}

/**
 * Prices on this page are of four kinds, and each says which it is: market data (read from a public source), a quote (what an
 * order here fills at), a reference (shown for context, never traded) and a simulated value (generated on this installation, for
 * practice). A list of prices is a list of quotes for what it names: it is not a comparison of venues.
 */
function PriceKey() {
  return (
    <dl className="gr-key" aria-label="Kinds of price on this page">
      <div><dt>Market data</dt><dd>Read from a public source</dd></div>
      <div><dt>Quote</dt><dd>What an order here fills at</dd></div>
      <div><dt>Reference</dt><dd>For context; not traded</dd></div>
      <div><dt>Simulated</dt><dd>Generated here, for practice</dd></div>
    </dl>
  )
}
/** A table's own kind, in the same words as the key. */
const KindStamp = ({ simulated, what }: { simulated: boolean; what: 'quotes' | 'NAV' }) => (simulated ? <Stamp tone="info">Simulated {what}</Stamp> : <Stamp tone="ok">{what === 'NAV' ? 'Published NAV' : 'Market quotes'}</Stamp>)

function GrowMain() {
  const modeWords = useMoneyWords() // R17 (ADR-1): the money mode's words, from the session; none in live
  const presentation = !!useSession().session.presentation
  const features = useFeatures()
  const now = useNow(1000)
  const { query } = useLocation()
  const tab = tabOf(query)
  const home = useData<Home>('/api/home', ['action', 'nav', 'profile'])
  const market = useData<Market>('/api/market', ['provider', 'nav'])
  const preset = query.get('sell') ? { id: query.get('sell')!, side: 'sell' } : query.get('buy') ? { id: query.get('buy')!, side: 'buy' } : {}
  const [chart, setChart] = useState<string | null>(preset.id ?? null)
  // "Price history" on a holding: the name it asked for, kept until Trade has opened that history and brought it into view
  const toChart = useRef<string | null>(null)
  const [perfView, setPerf] = useState<'bench' | 'history'>('bench')
  useHashTarget(!!(home.data && market.data))
  useEffect(() => {
    if (tab !== 'trade' || !toChart.current) return
    toChart.current = null
    // the history is its own chunk: it is brought into view once it has drawn, or its line if it has not yet
    const t = setTimeout(() => (document.getElementById('chart') ?? document.querySelector('.gr-fold'))?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }), 120)
    return () => clearTimeout(t)
  })
  // the head (title, sentence, the four parts) is drawn before any data arrives; only the parts that show data wait for it
  const head = (
    <>
      <header className="page-head gr-head">
        <div><h1>Grow.<span className="dim"> Your investments, in one place.</span></h1><p>{modeWords ? `${modeWords}. ` : ''}Every order needs your approval.</p></div>
        {features.rupeeHome ? null : <p className="small muted gr-closed" data-testid="grow-closed">Indian funds, shares, digital assets, testing an idea, investing regularly and the lab work in rupees only; your home currency is {features.homeName}.</p>}
      </header>
      {/* R17 DF-7: a part this household cannot use is not offered as a tab (the session's features): Trade needs a market open to it, Invest regularly the kind */}
      <SectionNav label="Parts of Grow" path={tab} items={TABS.filter((t) => (t.tab === 'trade' ? features.rupeeInstruments || features.usShares : t.tab === 'automate' ? kindOpen('invest', features) : true)).map((t) => ({ to: t.to, label: t.label, on: (p: string) => p === t.tab }))} />
    </>
  )
  if (!home.data || !market.data) return <div className="gr-page">{head}{home.error || market.error ? <Problem error={home.error ?? market.error} /> : <GrowSkeleton />}</div>
  const o = home.data.overview
  // D-257: only the markets open to this household are listed, priced or charted; a rupee household is unchanged
  const m = { ...market.data, instruments: market.data.instruments.filter((i) => marketOpen(i, features)) }
  const charted = chart ?? o.holdings[0]?.instrumentId ?? (features.rupeeInstruments ? 'coindcx:BTCINR' : m.instruments.find((i) => i.tradable)?.id ?? null)
  const openChart = (id: string) => { setChart(id); toChart.current = id; navigate('/holdings?tab=trade#chart') }
  const waitingFunds = o.inTransit > 0 || home.data.inFlight.some((a) => a.instrument?.kind === 'mutual_fund')
  const tall = typeof window !== 'undefined' && window.matchMedia('(min-width: 1100px)').matches ? 280 : 232
  const recordWaiting = <figure className="panel price-chart" id="chart" aria-labelledby="h-chart" aria-busy="true"><div className="pc-top"><div className="pc-title"><h2 id="h-chart">Prices over time</h2><p>Recorded or published; no forecast</p></div></div><div className="pc-loading"><p className="pc-q loading-line">Reading the price record</p><Skel h={tall + 52} r={18} /></div></figure>

  return (
    <div className="gr-page">
      {head}

      {tab === 'portfolio' ? <>
        <div className={`gr-top${o.holdings.length ? ' three' : ''}`}>
          <Worth home={home.data} />
          {o.holdings.length ? <section className="panel gr-allocp" aria-labelledby="alloc-h"><Allocation holdings={o.holdings} /></section> : null}
          <Floor home={home.data} />
        </div>
        {o.holdings.length || waitingFunds ? <Holdings home={home.data} market={m} now={now} onChart={openChart} /> : null}
        {o.holdings.length > 0 && (features.rupeeInstruments || charted) ? <div className="gr-perf">
          <div className="gr-perf-bar" role="group" aria-label="Performance view"><h2 className="gr-perf-h">Performance</h2><div className="seg">
            {features.rupeeInstruments ? <button type="button" aria-pressed={perfView === 'bench'} onClick={() => setPerf('bench')}>Against a benchmark</button> : null}
            {charted ? <button type="button" aria-pressed={perfView === 'history' || !features.rupeeInstruments} onClick={() => setPerf('history')}>Price history</button> : null}
          </div></div>
          {perfView === 'bench' && features.rupeeInstruments ? <Suspense fallback={<Skel h={220} r={24} />}><GrowCompare /></Suspense> : charted ? <Suspense fallback={recordWaiting}><PriceRecord m={m} home={home.data} id={charted} onPick={setChart} now={now} /></Suspense> : null}
        </div> : null}
        <p className="gr-elsewhere small">Your card, loans and deposits are on <Link to="/accounts">My accounts</Link>{features.closed.includes('vault') ? null : <>; the dollar reserve on the blockchain is under <Link to="/holdings?tab=automate">Invest regularly</Link></>}.</p>
      </> : null}

      {tab === 'trade' ? <TradePart m={m} home={home.data} now={now} features={features} presentation={presentation} query={query} preset={preset} asked={toChart.current} setChart={setChart} recordWaiting={recordWaiting} /> : null}

      {tab === 'research' ? <>
        <ResearchEntries />
        <GrowIdeas />
        <Watching market={m} />
      </> : null}

      {tab === 'automate' ? <><Automate home={home.data} />{features.closed.includes('vault') ? null : <div className="gr-chain" data-block=""><Suspense fallback={<Skel h={320} r={24} />}><WalletGrowSection /></Suspense></div>}</> : null}
    </div>
  )
}

/**
 * Trade (R17): the ticket, then the latest orders; and one press away each, the price history of the name on the ticket and every
 * price by market. The ticket carries what bears on an order (the price and how fresh it is, generated or market data, costs,
 * risk, what cannot be undone); the long readings are behind their own line. A name chosen in the list of prices goes onto the
 * ticket; a reference value, which cannot be traded, opens its history. `asked` is a holding whose "Price history" led here.
 */
function TradePart({ m, home, now, features, presentation, query, preset, asked, setChart, recordWaiting }: {
  m: Market; home: Home; now: number; features: ReturnType<typeof useFeatures>; presentation: boolean; query: URLSearchParams; preset: { id?: string; side?: string }
  asked: string | null; setChart: (id: string) => void; recordWaiting: ReactNode
}) {
  const tradable = m.instruments.filter((i) => i.tradable)
  const can = (id: string | null | undefined): id is string => !!id && tradable.some((i) => i.id === id)
  // the name on the ticket: the one an address or a holding asked for, else the usual fund, else the first this household may trade
  const usual = can('amfi:120716') ? 'amfi:120716' : tradable[0]?.id ?? ''
  const [picked, setPicked] = useState<string>(() => (can(preset.id) ? preset.id : can(asked) ? asked : usual))
  // a reference value has no ticket: chosen from the list, it is what the history shows until a name that can be traded is chosen
  const [refOnly, setRefOnly] = useState<string | null>(() => (asked && !can(asked) && m.instruments.some((i) => i.id === asked) ? asked : null))
  const hash = typeof location === 'undefined' ? '' : location.hash.slice(1)
  const [historyOpen, setHistoryOpen] = useState(() => !!asked || hash === 'chart')
  const [pricesOpen, setPricesOpen] = useState(() => hash === 'prices' || hash === 'us-shares')
  const asks = `${query.get('buy')}-${query.get('sell')}`
  const first = useRef(true)
  // a later ?buy= or ?sell= (a holding's Buy more, Sell) puts that name on the ticket; the first one is the state above
  useEffect(() => { if (first.current) { first.current = false; return } if (can(preset.id)) { setPicked(preset.id); setRefOnly(null) } }, [asks]) // eslint-disable-line react-hooks/exhaustive-deps
  const id = can(picked) ? picked : usual
  const shown = refOnly ?? id
  const reduce = (): boolean => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
  const toTicket = (next: string): void => { setPicked(next); setRefOnly(null); setChart(next) }
  /** A name chosen in the list of prices: onto the ticket when it can be traded, else its history is opened. */
  const choose = (next: string): void => {
    if (can(next)) { toTicket(next); document.getElementById('ticket')?.scrollIntoView({ block: 'nearest', behavior: reduce() ? 'auto' : 'smooth' }) }
    else { setRefOnly(next); setChart(next); setHistoryOpen(true) }
  }
  // a market whose every price is generated here says so, wherever it is drawn (R15: a public address that may not show a provider's data)
  const synthetic = (list: MarketInstrument[]): boolean => list.length > 0 && list.every((i) => Object.values(i.quotes).length > 0 && Object.values(i.quotes).every((q) => q.synthetic === true))
  const name = (i: MarketInstrument) => <button type="button" className="gr-pick" onClick={() => choose(i.id)} aria-pressed={shown === i.id} title={i.tradable ? 'Put this on the ticket' : 'Show its price history'}>{i.name}</button>
  const assets = tradable.filter((i) => i.kind === 'crypto_spot')
  const funds = tradable.filter((i) => i.kind === 'mutual_fund')
  const listed = tradable.filter((i) => (i.kind === 'etf' || i.kind === 'equity') && i.venue !== 'paper-us-exchange')
  const usList = tradable.filter((i) => i.venue === 'paper-us-exchange')
  const usObserved = usList.some((i) => i.quotes.ask && !['synthetic-markets', 'synthetic'].includes(i.quotes.ask.provider))
  const govt = tradable.filter((i) => i.kind === 'tbill' || i.kind === 'gsec')
  const refs = m.instruments.filter((i) => !i.tradable)
  const groups: { id: string; label: string }[] = [
    ...(features.rupeeInstruments && funds.length ? [{ id: 'funds', label: 'Funds' }] : []),
    ...(features.rupeeInstruments ? [{ id: 'shares', label: 'Shares and ETFs' }] : []),
    ...(features.usShares && usList.length ? [{ id: 'us', label: 'US' }] : []),
    ...(features.rupeeInstruments && assets.length ? [{ id: 'crypto', label: 'Digital assets' }] : []),
    ...(features.rupeeInstruments && govt.length ? [{ id: 'bills', label: 'Bills and bonds' }] : []),
  ]
  // the list opens on the market of the name on the ticket (an address that names the US table opens there)
  const onTicket = tradable.find((i) => i.id === id)
  const [grpPick, setGrpPick] = useState<string>(() => (hash === 'us-shares' ? 'us' : ''))
  const grp = grpPick && (groups.some((g) => g.id === grpPick) || grpPick === 'refs') ? grpPick : (onTicket && groups.some((g) => g.id === marketOf(onTicket)) ? marketOf(onTicket) : groups[0]?.id ?? 'refs')
  if (!tradable.length) {
    const desk = features.home === 'HKD' ? 'Hong Kong shares in Hong Kong dollars' : features.home === 'CNH' ? 'Shares in offshore renminbi' : null
    return (
      <section className="panel gr-closed-trade" aria-labelledby="h-closed-trade" data-testid="trade-closed">
        <div className="panel-head"><h2 id="h-closed-trade">Buy or sell</h2></div>
        <p>Buying and selling funds, shares and coins here works in rupees, and your home currency is {features.homeName}. Nothing is bought for you in another currency, and nothing is converted behind your back.</p>
        {desk ? <p>{desk}: <Link to="/holdings?market=china-hk">open the China and Hong Kong desk</Link>.</p> : null}
      </section>
    )
  }
  return (
    <>
      <section className="panel gr-ticket" aria-labelledby="h-ticket" id="ticket">
        <div className="panel-head"><h2 id="h-ticket">Buy or sell by hand</h2></div>
        <Ticket market={m} home={home} preset={preset} id={id} onId={toTicket} presentation={presentation} onDone={(done) => navigate(`/record/${done}`)} />
      </section>
      <Fills />

      {/* the price history of the name on the ticket (or of a reference value chosen below), drawn when it is opened */}
      <Fold className="gr-fold" summary="Price history" open={historyOpen} onOpen={setHistoryOpen}>
        <Suspense fallback={recordWaiting}>
          <PriceRecord m={m} home={home} id={shown} onPick={choose} now={now} />
        </Suspense>
      </Fold>

      <Fold className="gr-fold" summary="All prices" open={pricesOpen} onOpen={setPricesOpen}>
        <section className="gr-market" aria-labelledby="h-prices" id="prices">
          <h2 id="h-prices" className="sr">Prices</h2>
          <div className="gr-groups" role="group" aria-label="Show prices for">
            <div className="seg">{groups.map((g) => <button key={g.id} type="button" aria-pressed={grp === g.id} onClick={() => setGrpPick(g.id)}>{g.label}</button>)}{refs.length ? <button type="button" aria-pressed={grp === 'refs'} onClick={() => setGrpPick('refs')}>Reference</button> : null}</div>
            <Link to="/holdings?market=china-hk" className="gr-groups-go">China and Hong Kong<ChevronRight aria-hidden="true" /></Link>
          </div>

          {grp === 'funds' ? <>
          <div className="gr-table-head"><h3>Mutual funds</h3><KindStamp simulated={presentation || synthetic(funds)} what="NAV" /><p className="small muted">{presentation || synthetic(funds) ? 'One generated NAV a day.' : 'One NAV a business day.'} An order gets the NAV for its own day.</p></div>
          {funds.length === 0 ? <p className="small muted gr-none">No fund can be bought here right now: the list of funds has not been read.</p> : <div className="gr-scroll" tabIndex={0} role="region" aria-label="Fund NAVs; scroll sideways on a narrow screen">
            <table className="ledger fixed market funds">
              <colgroup><col /><col className="c-px" /><col className="c-day" /></colgroup>
              <thead><tr><th scope="col">Fund</th><th scope="col" className="num">Latest NAV</th><th scope="col" className="day">For the day</th></tr></thead>
              <tbody>{funds.map((i) => <tr key={i.id}><th scope="row">{name(i)}<span className="sub">{i.meta.category ? `${String(i.meta.category)[0]!.toUpperCase()}${String(i.meta.category).slice(1)} fund` : ''}<span className="narrow-day">. <Heard inst={i} type="nav" q={i.quotes.nav} now={now} /></span></span></th><td className="num"><LivePrice inst={i} type="nav" q={i.quotes.nav} /></td><td className="small day"><Heard inst={i} type="nav" q={i.quotes.nav} now={now} short /></td></tr>)}</tbody>
            </table>
          </div>}

          </> : null}
          {grp === 'shares' ? <>
          <div className="gr-table-head"><h3>ETFs and shares, whole units</h3><KindStamp simulated={synthetic(listed) || presentation || listed.length > 0} what="quotes" /><p className="small muted">Generated here, never market data. 9:15 am to 3:30 pm India time, weekdays.</p></div>
          <SecurityTable list={listed} now={now} name={name} label="ETF and share prices; scroll sideways on a narrow screen" />
          </> : null}
          {grp === 'us' ? <>
          <div className="gr-table-head" id="us-shares"><h3>US shares and ETFs, in US dollars</h3><KindStamp simulated={!usObserved} what="quotes" /><p className="small muted">{usObserved ? <>Last-trade prices from Finnhub, no bid or ask. <MarketDataAttribution provider="finnhub" /></> : 'Synthetic prices generated on this QED installation, never market data.'} Paper exchange: nothing is sent to a broker. 9:30 am to 4:00 pm New York time.</p></div>
          <SecurityTable list={usList} now={now} name={name} label="US share and ETF prices; scroll sideways on a narrow screen" />
          </> : null}
          {grp === 'crypto' ? <>
          <div className="gr-table-head"><h3>Digital assets, in rupees</h3><KindStamp simulated={presentation || synthetic(assets)} what="quotes" /><p className="small muted">{presentation || synthetic(assets) ? 'Generated here, not CoinDCX data.' : 'Live order book from CoinDCX.'} Practice orders fill against it.</p></div>
          {assets.length === 0 ? <p className="small muted gr-none">No digital asset can be bought or sold here right now: the venue's list has not been read.</p> : <div className="gr-scroll" tabIndex={0} role="region" aria-label="Digital asset prices; scroll sideways on a narrow screen">
            <table className="ledger fixed market">
              <colgroup><col /><col className="c-px" /><col className="c-px c-ask" /><col className="c-age" /></colgroup>
              <thead><tr><th scope="col">Asset</th><th scope="col" className="num">Buyers offer</th><th scope="col" className="num ask">Sellers ask</th><th scope="col" className="age">Heard</th></tr></thead>
              <tbody>{assets.map((i) => <tr key={i.id}><th scope="row">{name(i)}<span className="sub">{tickerOf(i)}</span><span className="sub narrow-age"><Heard inst={i} type="bid" q={i.quotes.bid} now={now} /></span></th><td className="num"><LivePrice inst={i} type="bid" q={i.quotes.bid} /><span className="sub narrow-ask">Sellers ask <LivePrice inst={i} type="ask" q={i.quotes.ask} /></span></td><td className="num ask"><LivePrice inst={i} type="ask" q={i.quotes.ask} /></td><td className="small age"><Heard inst={i} type="bid" q={i.quotes.bid} now={now} /></td></tr>)}</tbody>
            </table>
          </div>}

          </> : null}
          {grp === 'bills' ? <>
          <div className="gr-table-head"><h3>Government bills and bonds, lots of 100 units</h3><KindStamp simulated what="quotes" /><p className="small muted">A unit is ₹100 of face value. Generated here. 9:00 am to 5:00 pm India time, weekdays.</p></div>
          <SecurityTable list={govt} now={now} name={name} label="Bill and bond prices; scroll sideways on a narrow screen" />
          </> : null}

          {grp === 'refs' && refs.length ? (
          <div className="gr-more">
            <p className="small muted"><Stamp tone="plain">Reference</Stamp> Shown for context. None can be bought or sold here.</p>
            <div className="gr-scroll" tabIndex={0} role="region" aria-label="Reference prices; scroll sideways on a narrow screen">
              <table className="ledger fixed market refs">
                <colgroup><col /><col className="c-px" /><col className="c-src" /><col className="c-age" /></colgroup>
                <thead><tr><th scope="col">What</th><th scope="col" className="num">Value</th><th scope="col">From</th><th scope="col" className="age">Heard</th></tr></thead>
                <tbody>{refs.map((i) => { const t = i.kind === 'fx_reference' ? 'reference' : i.kind === 'rate' ? 'rate' : 'bid'; return (
                  <tr key={i.id}><th scope="row">{name(i)}{i.meta.note ? <span className="sub">{String(i.meta.note)}</span> : null}</th><td className="num"><LivePrice inst={i} type={t} q={i.quotes[t]} />{t === 'bid' ? <span className="sub">buyers offer</span> : null}</td><td className="small muted">{sourceName(i.quotes[t]?.provider ?? i.provider)}</td><td className="small age"><Heard inst={i} type={t} q={i.quotes[t]} now={now} /></td></tr>) })}</tbody>
              </table>
            </div>
          </div>
          ) : null}
          <details className="gr-more"><summary>What the kinds of price mean</summary><PriceKey /><p className="small muted gr-src">Each source's connection, and the clock every price is timed by: <Link to="/safeguards#sources">safeguards</Link>.</p></details>
        </section>
      </Fold>
    </>
  )
}

/** Research: where an idea is tested, where a portfolio is studied, and the two markets beyond rupee shares. One line each; each page is its own home. */
function ResearchEntries() {
  const f = useFeatures()
  const entries: { to: string; icon: ReactNode; title: string; text: string }[] = [
    ...(f.ideas ? [{ to: '/holdings/idea', icon: <Scale aria-hidden="true" />, title: 'Test an idea', text: 'An idea against doing nothing, before money moves.' }] : []),
    ...(f.lab ? [{ to: '/holdings/lab', icon: <FlaskConical aria-hidden="true" />, title: 'Portfolio lab', text: 'A mix of funds and shares, tried on past prices.' }] : []),
    ...(f.lab ? [{ to: '/holdings/lab/stress', icon: <TrendingDown aria-hidden="true" />, title: 'What if this happened', text: 'A named shock, on your whole household.' }] : []),
    ...(deskOpen(f) ? [{ to: '/holdings?market=china-hk', icon: <Globe2 aria-hidden="true" />, title: 'China and Hong Kong', text: 'Hong Kong dollars and renminbi.' }] : []),
  ]
  if (!entries.length) return null
  return (
    <section className="gr-entries" aria-labelledby="h-research">
      <h2 id="h-research" className="sr">Research</h2>
      <ul>{entries.map((e) => <li key={e.to} className="gr-entry"><Link to={e.to} className="gr-entry-link">{e.icon}<span className="gr-entry-t">{e.title}</span><ChevronRight aria-hidden="true" /></Link><p>{e.text}</p></li>)}</ul>
    </section>
  )
}

/**
 * Automate: instructions that invest, withdraw or protect on a rule. Writing one stays in the instruction composer, which brings the
 * person back here (?from=); this part lists what is set up and where to start. A page like this only starts and shows an
 * instruction: what it may do is what was signed with the passkey, checked by QED's server on every run.
 */
function Automate({ home }: { home: Home }) {
  const f = useFeatures()
  const back = carry({ to: '/holdings?tab=automate' }, false)
  const mine = home.programs.filter((p) => (p.pillar === 'grow' || p.kind === 'exit') && ['active', 'paused', 'draft'].includes(p.state))
  const tone = (s: string): 'ok' | 'wait' | 'plain' => (s === 'active' ? 'ok' : s === 'paused' ? 'wait' : 'plain')
  const regular = kindOpen('invest', f)
  const more = ([['swp', '/holdings/regular/new?kind=swp', 'Withdraw regularly'], ['rebalance', '/holdings/regular/new?kind=rebalance', 'Keep a mix in balance'], ['exit', `/instructions/new?kind=exit${back}`, 'Sell if the price falls']] as const).filter(([kind]) => kindOpen(kind, f))
  return (
    <>
      <section className="gr-auto-head" aria-labelledby="h-auto">
        <div><h2 id="h-auto">Invest regularly</h2><p className="small muted">A fixed amount on a schedule. You sign it once with your passkey; QED acts only inside it.</p></div>
        {regular ? <Link to="/holdings/regular/new" className="btn fill"><FilePlus2 aria-hidden="true" />Start investing regularly</Link> : <p className="small muted">{f.rupeeHome ? 'Not available just now.' : `Works in rupees only; your home currency is ${f.homeName}.`}</p>}
      </section>
      {mine.length === 0 ? <p className="small muted gr-auto-none">Nothing set up yet.</p> : (
        <ul className="gr-auto-cards" aria-label="Your regular investments">{mine.map((p) => (
          <li key={p.id} className="gr-auto-card">
            <div className="gr-auto-top"><strong>{p.title}</strong><Stamp tone={tone(p.state)}>{p.state[0]!.toUpperCase() + p.state.slice(1)}</Stamp></div>
            <p className="gr-auto-sched">{p.scheduleText ?? p.headline ?? ''}</p>
            <p className="small muted">{p.nextDueAt ? `Next ${fmt.dayTime(p.nextDueAt)}` : p.state === 'paused' ? 'Paused' : ' '}</p>
            <Link className="btn sm" to={['invest', 'rebalance', 'swp'].includes(p.kind) ? `/holdings/regular/${p.id}` : `/instructions/${p.id}`}>Open and manage<span className="sr"> {p.title}</span></Link>
          </li>))}</ul>
      )}
      {/* R17 DF-7: each kind is linked only where this household may write it (the session's features); none of them is open to a household in another currency */}
      {more.length ? <p className="small gr-auto-more">{more.map(([kind, to, label], i) => <Fragment key={kind}>{i ? ' · ' : null}<Link to={to}>{label}</Link></Fragment>)}</p> : null}
    </>
  )
}

/**
 * The household's latest ideas and where each stands (R13), read only once the page's figures are drawn, so they never
 * compete with them on a slow link; nothing is drawn when there are none (the head's "Test an idea" is the way in).
 */
const IDEA_STATE: Record<IdeaSummary['state'], [string, 'ok' | 'plain' | 'you']> = { open: ['Not decided', 'you'], 'awaiting-signature': ['Waiting for your signature', 'you'], acted: ['Signed', 'ok'], declined: ['Not this', 'plain'], 'no-action': ['Nothing done', 'plain'] }
function GrowIdeas() {
  const open = useFeatures().ideas
  const ideas = useData<{ ideas: IdeaSummary[] }>(open ? '/api/ideas' : null, ['action', 'program'])
  const list = ideas.data?.ideas.slice(0, 3) ?? []
  if (!open || !list.length) return null
  return (
    <section className="panel gr-ideas" aria-labelledby="h-ideas">
      <div className="panel-head"><h2 id="h-ideas">Your ideas</h2><Link to="/holdings/idea">Test another</Link></div>
      <ol className="gr-idea-list">{list.map((i) => { const [w, tone] = IDEA_STATE[i.state]; return <li key={i.id}><Link to={`/holdings/idea/${i.id}`} className="gr-idea-row"><span className="gr-idea-t"><strong>{i.title}</strong><span className="sub">{fmt.dayTime(i.createdAt)}</span></span><Stamp tone={tone}>{w}</Stamp></Link></li> })}</ol>
    </section>
  )
}

/** One table of a securities desk's prices: buyers offer, sellers ask, and whether its market is open. */
function SecurityTable({ list, now, name, label }: { list: MarketInstrument[]; now: number; name: (i: MarketInstrument) => ReactNode; label: string }) {
  if (!list.length) return <p className="small muted gr-none">Nothing is listed on this desk right now.</p>
  return (
    <div className="gr-scroll" tabIndex={0} role="region" aria-label={label}>
      <table className="ledger fixed market">
        <colgroup><col /><col className="c-px" /><col className="c-px c-ask" /><col className="c-age" /></colgroup>
        <thead><tr><th scope="col">Name</th><th scope="col" className="num">Buyers offer</th><th scope="col" className="num ask">Sellers ask</th><th scope="col" className="age">Market</th></tr></thead>
        <tbody>{list.map((i) => { const d = deskStatus(i, now); return <tr key={i.id}><th scope="row">{name(i)}<span className="sub">{tickerOf(i)}</span><span className="sub narrow-age">{d.open ? 'Open' : 'Closed'}</span></th><td className="num"><LivePrice inst={i} type="bid" q={i.quotes.bid} /><span className="sub narrow-ask">Sellers ask <LivePrice inst={i} type="ask" q={i.quotes.ask} /></span></td><td className="num ask"><LivePrice inst={i} type="ask" q={i.quotes.ask} /></td><td className="small age">{d.open ? 'Open' : 'Closed'}</td></tr> })}</tbody>
      </table>
    </div>
  )
}

/** The page's shape while its data loads (the head is already drawn): the two lead panels, the holdings, the price record. */
function GrowSkeleton() {
  return (
    <div className="gr-skel" aria-busy="true">
      <p className="loading-line">Reading holdings and prices…</p>
      <div className="gr-top"><Skel h={340} r={24} /><Skel h={340} r={24} /></div>
      <Skel h={240} r={24} />
      <Skel h={560} r={24} />
    </div>
  )
}
