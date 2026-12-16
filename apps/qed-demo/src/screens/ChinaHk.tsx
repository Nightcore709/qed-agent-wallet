/**
 * Grow, China and Hong Kong (R15, lane CNHK): paper shares and ETFs on Shanghai and Shenzhen by Stock Connect Northbound, and
 * Hong Kong listings on HKEX. Every figure, rule, status and sentence comes from the server (server/cn-hk-desk.ts, GET /api/cnhk);
 * nothing here works out money or reads a rule. Prices are SYNTHETIC and say so wherever they appear. The route is named on every
 * line (the same share by another route is a different order with different rules), and a rule that is not Verified is marked with its
 * status in plain words (R17 H-CLEAR): QED's reading (Hypothesis), Sources differ (Conflict), Modelled.
 */
import { useState } from 'react'
import { money as moneyOf, moneyText } from '../../shared/currency.ts'
import { api, useData } from '../lib/core.ts'
import { ActionDoc, ApprovalSheet, type PendingApproval } from '../ui/instrument.tsx'
import { Btn, EmptyState, Field, Link, Note, Problem, useAction, useStickySide } from '../ui/kit.tsx'
import { useMoneyWords } from '../ui/money-mode.tsx'
import { composePath } from '../lib/flows.ts'

interface Route { route: string; label: string; currency: string; buy: { ok: boolean; code?: string; text?: string }; sell: { ok: boolean; code?: string; text?: string } }
interface Listing {
  id: string; securityId: string; code: string; name: string; board: string; boardName: string; open: boolean; closedWhy: string | null; mic: string; kind: string; currency: string; counter: string | null
  connect: { status: string; listDate: string } | null; lot: string; tick: string | null; limits: { low: string; high: string; pct: string; status: string } | null
  quote: { bid: string; ask: string; last: string; prevClose: string; envelope: { provider: string; licence: string; synthetic: boolean; freshness: { label: string } } } | null
  price: { usable: boolean; label: string; text: string; ageMs: number | null }; routes: Route[]; primaryRoute: string; settlementCurrency: string
  holding: { held: string; sellable: string; locked: string; setAside: string }
}
interface Session { route: string; label: string; open: boolean; phase: { label: string; note: string; cancel: boolean; fills: boolean } | null; closedWhy: string | null }
interface Cash { currency: string; settled: string; setAside: string; buyingPower: string; unsettled: string; withdrawable: string; statement: Record<string, string> }
interface OrderRec {
  clientRef: string; state: string; routeLabel: string; code: string; name: string; side: string; qty: string; limitPrice: string | null; currency: string; waiting: string | null; filledQty: string; placedHk: string; reject: string | null
  fills: { id: string; qty: string; price: string; amount: string; fee: string; tax: string; ts: number; cashAt: number | null; cashDone: boolean }[]
}
interface Ret { status: string; why: string | null; qty: string; costUsd: string; valueUsd: string | null; unrealisedUsd: string | null; realisedUsd: string; feesUsd: string; totalReturnUsd: string | null; totalReturnPct: number | null; inr: { costInr: string; valueInr: string; gainInr: string; securityInr: string; fxInr: string; purchaseRate: string } | null; inrWhy: string | null; annual: { text: string } }
interface Returns { any: boolean; currency: string; total: Ret; rupeeWhy: string | null; practice: string; noEvents: string | null; rateNow: { text: string; label: string; source: string } | null }
interface Hold { code: string; name: string; currency: string; qty: string; nativeValue: string | null; homeValue: string | null; homeCurrency: string; why: string | null }
interface View {
  holdings: Hold[]; notInStatement: string
  returns: Record<string, Returns>
  now: number; words: string; home: string; provider: { name: string; licence: string; coverage: string }; listings: Listing[]; sessions: Session[]; cash: Cash[]; orders: OrderRec[]
  quota: { shanghai: string; shenzhen: string; words: string }; rules: { id: string; area: string; text: string; status: string; source: string }[]; notModelled: string[]; calendar: string
  calendarEnds: string; calendarNear: boolean
  connectList: { date: string; source: string }; refusals: { domestic: string }; commission: string
}
interface Sheet {
  terms: unknown; routeLabel: string | null; refusal: { code: string; text: string } | null; lines: { label: string; value: string; basis: string; note?: string }[]; warnings: string[]
  notVerified: string[]; summary: string; approval: { approvalId: string; docHash: string; expiresAt: number; requiresStepUp: boolean } | null; document: string
}
const cur = (c: string, minor: string): string => moneyText(moneyOf(c, BigInt(minor)), { locale: 'en-US' })
const hk = (ms: number): string => `${new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Hong_Kong', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })} Hong Kong time`
const px = (p: string): string => p.replace(/(\.\d{2}\d*?)0+$/, '$1')
const STATE: Record<string, string> = { new: 'Resting', accepted: 'Part filled, resting', filled: 'Filled', partially_filled: 'Cancelled after a part fill', cancelled: 'Cancelled', expired: 'Expired at the close', rejected: 'Refused' }
const STATUS_WORDS = (s: string): string => (s === 'Hypothesis' ? 'QED\'s reading' : s === 'Conflict' ? 'Sources differ' : s)
const CONNECT_WORDS: Record<string, string> = { 'buy-and-sell': 'Buy and sell', 'sell-only': 'Sell only', 'not-on-list': 'Not on the list' }
/**
 * R17 FIX-CNHK (SPECS-M fault 1): the two refusals the owner may overrule knowingly, as on the rupee desk's sheet (server/owner.ts
 * previewAction): the floor, and what the bank account must keep. Only on the owner's own explicit "Go ahead knowing this" is the sheet
 * asked for again with that acknowledgement; the server then says the warning first on the sheet and records it in the document the
 * passkey signs (server/cn-hk-desk.ts acceptedWarnings). Never sent unasked, and never carried to another order.
 */
type Knowing = Partial<Record<'acknowledgeFloor' | 'acknowledgeReserve', true>>
const KNOWING: Record<string, { title: string; ask: keyof Knowing }> = {
  floor: { title: 'Below your floor', ask: 'acknowledgeFloor' },
  reserve: { title: 'Money your bank account must keep', ask: 'acknowledgeReserve' },
}
const GROUPS: [string, string][] = [['XSHG', 'Shanghai, by Northbound Shanghai Connect'], ['XSHE', 'Shenzhen, by Northbound Shenzhen Connect'], ['XHKG', 'Hong Kong, on HKEX']]

export function ChinaHkScreen() {
  const modeWords = useMoneyWords() // R17 (ADR-1): the money mode's words, from the session; none in live
  // R17 (layout rule L2): the ticket beside the long list of names stays in view; it ended 2,500 px above the list at 1440
  const stick = useStickySide<HTMLElement>()
  const view = useData<View>('/api/cnhk', ['action', 'nav', 'provider'])
  const [pick, setPick] = useState<string>('lst:XSHG:601318')
  const [side, setSide] = useState<'buy' | 'sell'>('buy')
  const [qty, setQty] = useState('')
  const [limit, setLimit] = useState('')
  const [type, setType] = useState('limit')
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [placed, setPlaced] = useState<OrderRec | null>(null)
  // the terms the sheet shown was asked for, and what the owner chose to go ahead knowing for it: "Go ahead knowing this" asks again for
  // exactly those terms, never for what the ticket has been edited to since; a review from the ticket asks for no acknowledgement
  const [asked, setAsked] = useState<{ terms: Record<string, string>; knowing: Knowing } | null>(null)
  const review = useAction(async (terms: Record<string, string>, knowing: Knowing = {}) => {
    setPlaced(null)
    const s = await api<Sheet>('POST', '/api/cnhk/sheet', { ...terms, ...knowing })
    setAsked({ terms, knowing }); setSheet(s)
  })
  // the one listing the ticket displays is what is reviewed: its id and its route, never a separate selection
  const termsOf = (shown: { id: string; primaryRoute: string }): Record<string, string> => ({ route: shown.primaryRoute, listingId: shown.id, side, type, qty, ...(type === 'at-auction' ? {} : { limitPrice: limit }) })
  const cancel = useAction(async (ref: string) => { await api('POST', `/api/cnhk/orders/${encodeURIComponent(ref)}/cancel`); view.reload() })
  const head = (
    <header className="page-head gr-head">
      <div><h1>Grow.<span className="dim"> China and Hong Kong.</span></h1>
        <p>{modeWords ? `${modeWords}. ` : ''}Every order needs your approval.</p></div>
      <nav aria-label="Markets"><ul className="cnhk-markets"><li><Link to="/holdings">India and the US</Link></li><li><span className="cnhk-cur" aria-current="page"><span className="sr">Showing: </span>China and Hong Kong</span></li></ul></nav>
    </header>
  )
  if (!view.data) return <div className="gr-page cnhk-page">{head}{view.error ? <Problem error={view.error} /> : <p role="status">Loading the China and Hong Kong desk.</p>}</div>
  const v = view.data
  // R17 review: a household the desk takes no order from (the address typed, Grow offers no link to it) reads the desk's own words for
  // why (the server's, from the parts table's row: cn-hk-api.ts closedWhy) and one step it can take, never an empty desk
  if (v.listings.length && v.listings.every((x) => !x.open)) return (
    <div className="gr-page cnhk-page">
      {head}
      <section className="panel" data-testid="cnhk-shut">
        <EmptyState as="h2" title="Closed to your household" action={<Link to={composePath('goal')} className="btn fill">Save toward a goal</Link>}>
          {v.listings.find((x) => !x.open)!.closedWhy} Saving toward a goal works in your own currency.
        </EmptyState>
      </section>
    </div>
  )
  const openOnes = v.listings.filter((x) => x.open)
  const l = openOnes.find((x) => x.id === pick) ?? openOnes[0] ?? v.listings[0]!
  const route = l.routes.find((r) => r.route === l.primaryRoute)!
  const choose = (id: string, s: 'buy' | 'sell'): void => { setPick(id); setSide(s); setSheet(null); setPlaced(null); setQty(''); setLimit(''); setType('limit'); document.getElementById('cnhk-ticket')?.scrollIntoView({ block: 'nearest' }) }
  const lotWord = l.kind === 'etf' ? 'units' : 'shares'
  const open = v.orders.filter((o) => o.state === 'new' || o.state === 'accepted')
  const overrule = sheet?.refusal ? KNOWING[sheet.refusal.code] : undefined
  return (
    <div className="gr-page cnhk-page">
      {head}
      <p className="cnhk-synth" role="note" data-testid="cnhk-synthetic">{modeWords ? `${modeWords}: orders` : 'Orders'} are simulated at generated prices. Nothing is sent to an exchange or a broker.</p>
      <details className="disclose" data-testid="cnhk-not-built"><summary>What this desk trades</summary>
        <p className="small muted">Limit orders in whole board lots, in each market's regular sessions. Mainland domestic access is for investors resident in mainland China.</p></details>
      {openOnes.length === 0 ? null : (
      <section aria-labelledby="cnhk-s-h" className="panel"><div className="panel-head"><h2 id="cnhk-s-h">The markets now</h2><p>Hong Kong time</p></div>
        <dl className="cnhk-sessions">{v.sessions.filter((s) => openOnes.some((x) => x.primaryRoute === s.route)).map((s) => <div key={s.route}><dt>{s.label}</dt><dd>{s.phase ? (s.phase.note === 'Continuous trading.' ? s.phase.label : `${s.phase.label}. ${s.phase.note}`) : s.closedWhy}</dd></div>)}</dl>
        {v.calendarNear ? <Note tone="wait" title="The calendar is ending"><p data-testid="cnhk-calendar-end">QED's calendar for these markets ends on {v.calendarEnds}: no order dated after it can be placed, and an order whose settlement would fall after it is refused.</p></Note> : null}
        {openOnes.some((x) => x.primaryRoute !== 'hk-direct') ? <p className="small muted">Daily Northbound quota left (synthetic): Shanghai {cur('CNH', v.quota.shanghai)}, Shenzhen {cur('CNH', v.quota.shenzhen)}. {v.quota.words}</p> : null}
      </section>
      )}
      <div className="cnhk-grid">
        <section aria-labelledby="cnhk-l-h" className="panel">
          <div className="panel-head"><h2 id="cnhk-l-h">Shares and funds</h2><p>Generated prices, not market data</p></div>
          {v.listings.some((x) => !x.open) ? <Note tone="wait" title={v.listings.every((x) => !x.open) ? 'Closed to your household' : 'Some markets are closed to you'}><p data-testid="cnhk-closed">{v.listings.find((x) => !x.open)!.closedWhy}</p></Note> : null}
          {GROUPS.filter(([mic]) => v.listings.some((x) => x.mic === mic && x.open)).map(([mic, title]) => (
            <div key={mic}><h3 className="cnhk-group">{title}</h3>
              <ul className="cnhk-list">{v.listings.filter((x) => x.mic === mic && x.open).map((x) => {
                const r = x.routes.find((y) => y.route === x.primaryRoute)!
                return (
                  <li key={x.id} className="cnhk-row" aria-current={x.id === l.id} data-code={x.code}>
                    <div className="cnhk-name">{x.name}<span className="sub">{x.code} · {x.boardName} · {r.label} · settles in {x.settlementCurrency}{x.counter === 'rmb' ? ' (RMB counter)' : x.counter === 'hkd' ? ' (HKD counter)' : ''}</span></div>
                    <div className="cnhk-fig">{x.quote ? <>Sellers ask {x.quote.ask}, buyers offer {x.quote.bid} {x.settlementCurrency}. Last {x.quote.last}. <b>{x.price.usable ? `Generated price, ${Math.max(0, Math.round((x.price.ageMs ?? 0) / 1000))} s old` : x.price.label}.</b></> : 'No price now.'}</div>
                    <ul className="cnhk-chips" aria-label={`${x.code} status`}>
                      {x.connect ? <li className={`cnhk-chip${x.connect.status === 'buy-and-sell' ? '' : ' no'}`}>{CONNECT_WORDS[x.connect.status]}, list of {x.connect.listDate}</li> : <li className="cnhk-chip">Open on HKEX</li>}
                      {!r.buy.ok ? <li className="cnhk-why">Cannot buy: {r.buy.text}</li> : null}
                    </ul>
                    <div><Btn small disabled={!r.buy.ok} onClick={() => choose(x.id, 'buy')} aria-label={`Buy ${x.name}`}>Buy</Btn>{' '}<Btn small onClick={() => choose(x.id, 'sell')} aria-label={`Sell ${x.name}`}>Sell</Btn></div>
                  </li>
                )
              })}</ul>
            </div>
          ))}
        </section>
        {openOnes.length === 0 ? null : (
        <section ref={stick} aria-labelledby="cnhk-t-h" className="panel sticky-side" id="cnhk-ticket">
          <div className="panel-head"><h2 id="cnhk-t-h">Buy or sell</h2><p>{route.label}</p></div>
          <form className="cnhk-ticket" onSubmit={(e) => { e.preventDefault(); void review.run(termsOf(l)) }}>
            <p><b>{l.name}</b> ({l.code}) · {route.label} · settles in {l.settlementCurrency}</p>
            <div className="seg fill" role="group" aria-label="Buy or sell"><button type="button" aria-pressed={side === 'buy'} onClick={() => { setSide('buy'); setSheet(null) }}>Buy</button><button type="button" aria-pressed={side === 'sell'} onClick={() => { setSide('sell'); setSheet(null) }}>Sell</button></div>
            <Field label={`How many ${lotWord}`} hint={l.lot} error={review.error?.fields.qty}>{(p) => <input {...p} className="input" inputMode="numeric" autoComplete="off" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} />}</Field>
            {l.mic === 'XHKG' ? <Field label="Order type" hint="Hong Kong orders modelled here: limit, at-auction limit, at-auction">{(p) => <select {...p} className="input" value={type} onChange={(e) => setType(e.target.value)}><option value="limit">Limit order</option><option value="at-auction-limit">At-auction limit order</option><option value="at-auction">At-auction order</option></select>}</Field> : <p className="small muted">Northbound takes limit orders with a specified price only.</p>}
            {type === 'at-auction' ? null : <Field label={`Your limit price in ${l.settlementCurrency}`} hint={l.tick ?? undefined} error={review.error?.fields.limitPrice}>{(p) => <input {...p} className="input" inputMode="decimal" autoComplete="off" value={limit} placeholder={l.quote ? (side === 'buy' ? l.quote.ask : l.quote.bid) : ''} onChange={(e) => setLimit(e.target.value.replace(/[^\d.]/g, ''))} />}</Field>}
            <p className="small muted">Held: {l.holding.held}; can be sold now: {l.holding.sellable}{BigInt(l.holding.locked) > 0n ? ` (${l.holding.locked} bought today cannot be sold today)` : ''}.</p>
            <Btn tone="fill" type="submit" busy={review.busy} disabled={!qty || (type !== 'at-auction' && !limit)}>Review the order</Btn>
          </form>
          {review.error && Object.keys(review.error.fields).length === 0 ? <Problem error={review.error} /> : null}
          {sheet ? (
            <div className="cnhk-sheet" data-testid="cnhk-sheet" aria-live="polite">
              <h3 className="cnhk-group" id="cnhk-sheet-h" tabIndex={-1}>{sheet.summary}</h3>
              {sheet.refusal ? <Note tone="void" title={overrule?.title ?? 'This order cannot be approved'}><p data-testid="cnhk-refusal" data-code={sheet.refusal.code}>{sheet.refusal.text}</p>
                {overrule && asked ? <>
                  <p>You may do it yourself; QED&apos;s instructions may not.</p>
                  {/* the button goes once the sheet is asked for again: focus waits on the order's heading, where the approval gives it back */}
                  <p><Btn busy={review.busy} onClick={() => { document.getElementById('cnhk-sheet-h')?.focus(); void review.run(asked.terms, { ...asked.knowing, [overrule.ask]: true }) }}>Go ahead knowing this</Btn></p>
                </> : null}
              </Note> : null}
              <dl className="cnhk-lines">{sheet.lines.map((x) => <div key={x.label}><dt>{x.label}</dt><dd><span className="v">{x.value}</span>{x.note ? <span className="note">{x.note}</span> : null}</dd></div>)}</dl>
              {sheet.notVerified.length ? <Note tone="wait" title="Rules from QED's reading"><p>This order follows QED's reading of: {sheet.notVerified.join('; ')}. Each is marked, with its source, under How this market works.</p></Note> : null}
              {sheet.approval ? (
                <ApprovalSheet approval={{ approvalId: sheet.approval.approvalId, docHash: sheet.approval.docHash, expiresAt: sheet.approval.expiresAt, requiresStepUp: sheet.approval.requiresStepUp } satisfies PendingApproval} title="Approve this order" action="Approve and place"
                  onClose={() => setSheet(null)} onApproved={async (approvalId) => { const r = await api<{ order: OrderRec }>('POST', '/api/cnhk/order', { approvalId }); setSheet(null); setPlaced(r.order); setQty(''); view.reload() }}>
                  <ActionDoc summary={sheet.summary} lines={sheet.lines} warnings={sheet.warnings} document={sheet.document} />
                </ApprovalSheet>
              ) : null}
            </div>
          ) : null}
          {placed ? <Note tone="ok" title="Order placed"><p data-testid="cnhk-placed">{STATE[placed.state] ?? placed.state}: {placed.side === 'buy' ? 'Buy' : 'Sell'} {placed.qty} of {placed.name} ({placed.code}), {placed.routeLabel}. It is a day order: it rests until it fills or the session closes.</p></Note> : null}
        </section>
        )}
      </div>
      {(openOnes.length > 0 || v.cash.some((c) => BigInt(c.settled) + BigInt(c.unsettled) > 0n)) ? (
      <section aria-labelledby="cnhk-c-h" className="panel"><div className="panel-head"><h2 id="cnhk-c-h">Your cash for these markets</h2><p>Five figures for each currency</p></div>
        <details className="disclose" open={v.cash.some((c) => BigInt(c.setAside) + BigInt(c.unsettled) > 0n)}><summary>The five figures, in each currency</summary>
        {v.cash.filter((c) => openOnes.some((x) => x.settlementCurrency === c.currency) || BigInt(c.settled) + BigInt(c.unsettled) > 0n).map((c) => (
          <div key={c.currency} data-currency={c.currency}><h3 className="cnhk-group">{c.currency}</h3>
            <dl className="cnhk-lines">
              {([['Settled', c.settled, 'settled'], ['Set aside for resting orders', c.setAside, 'setAside'], ['Buying power', c.buyingPower, 'buyingPower'], ['Unsettled proceeds', c.unsettled, 'unsettled'], ['Withdrawable', c.withdrawable, 'withdrawable']] as const).map(([label, val, key]) => <div key={key}><dt>{label}</dt><dd><span className="v" data-testid={`cnhk-cash-${c.currency}-${key}`}>{cur(c.currency, val)}</span><span className="note">{c.statement[key]}</span></dd></div>)}
            </dl>
          </div>
        ))}
        </details>
        <p className="small muted">{v.home === 'INR' ? 'Rupees reach CNH and HKD only by a conversion at the paper FX desk (Save). A balance in either gives no market access by itself: the route and the listing\'s eligibility do.' : 'A balance in either gives no market access by itself.'}</p>
      </section>
      ) : null}
      {(openOnes.length > 0 || v.holdings.length > 0) ? (
      <section aria-labelledby="cnhk-h-h" className="panel"><div className="panel-head"><h2 id="cnhk-h-h">What you hold here</h2><p>At what a sale would fetch now</p></div>
        {v.holdings.length === 0 ? <EmptyState compact title="Nothing held here yet">Shares you buy appear here with their value.</EmptyState> : (
          <ul className="cnhk-list">{v.holdings.map((h) => (
            <li key={h.code} className="cnhk-hold" data-testid={`cnhk-hold-${h.code}`}>
              <p><b>{h.name}</b> ({h.code}) · {h.qty} held</p>
              <p className="cnhk-fig">{h.nativeValue === null ? 'Worth: not available now' : `Worth ${cur(h.currency, h.nativeValue)}`}{h.homeValue !== null ? `, about ${moneyText(moneyOf(h.homeCurrency, BigInt(h.homeValue)))} in your net position` : ''}</p>
              {h.why ? <p className="small muted">{h.why}</p> : null}
            </li>
          ))}</ul>
        )}
        <p className="small muted">{v.notInStatement} Your worst case counts these shares as zero: the floor cannot sell them.</p>
      </section>
      ) : null}
      {(openOnes.length > 0 || Object.values(v.returns).some((r) => r.any)) ? (
      <section aria-labelledby="cnhk-g-h" className="panel"><div className="panel-head"><h2 id="cnhk-g-h">What these orders have made</h2><p>{v.home === 'INR' ? 'In each currency, then in rupees where a published rate allows' : 'In each currency'}</p></div>
        {Object.values(v.returns).every((r) => !r.any) ? <EmptyState compact title="Nothing to show yet">Returns appear once an order here has filled.</EmptyState> : Object.values(v.returns).filter((r) => r.any).map((r) => {
          const t = r.total
          const signed = (m: string | null, c: string): string => (m === null ? 'not available now' : `${BigInt(m) > 0n ? '+' : ''}${cur(c, m)}`)
          return (
            <div key={r.currency} data-testid={`cnhk-returns-${r.currency}`}><h3 className="cnhk-group">{r.currency}</h3>
              {t.status !== 'ok' ? <p className="small muted">{t.why}</p> : (
                <dl className="cnhk-lines">
                  {([['Cost of what you hold, with every charge', cur(r.currency, t.costUsd)], ['Worth now at what a sale would fetch', t.valueUsd === null ? 'not available now' : cur(r.currency, t.valueUsd)], ['Gain or loss not yet taken', signed(t.unrealisedUsd, r.currency)], ['Gain or loss taken by selling', signed(t.realisedUsd, r.currency)], ['Total return', `${signed(t.totalReturnUsd, r.currency)}${t.totalReturnPct === null ? '' : ` (${(t.totalReturnPct * 100).toFixed(2)}%)`}`]] as const).map(([k, val]) => <div key={k}><dt>{k}</dt><dd><span className="v">{val}</span></dd></div>)}
                  {t.inr ? <><div><dt>In rupees: cost, then worth now</dt><dd><span className="v">{moneyText(moneyOf('INR', BigInt(t.inr.costInr)))} then {moneyText(moneyOf('INR', BigInt(t.inr.valueInr)))}</span></dd></div>
                    <div><dt>The shares' own part of the rupee gain</dt><dd><span className="v">{moneyText(moneyOf('INR', BigInt(t.inr.securityInr)), { sign: 'always' })}</span></dd></div>
                    <div><dt>The currency's part of the rupee gain</dt><dd><span className="v">{moneyText(moneyOf('INR', BigInt(t.inr.fxInr)), { sign: 'always' })}</span><span className="note">The rupees paid for the {r.currency} (average rate {t.inr.purchaseRate}) against the reference rate now. The two parts add to the gain.</span></dd></div></> : <div><dt>In rupees</dt><dd><span className="v">not given</span><span className="note">{r.rupeeWhy ?? t.inrWhy}</span></dd></div>}
                </dl>
              )}
              <p className="small muted">{t.annual.text}. {r.noEvents ?? ''}{modeWords ? ` ${modeWords}, synthetic prices: not a taxable transaction.` : ''}</p>
            </div>
          )
        })}
      </section>
      ) : null}
      {(openOnes.length > 0 || v.orders.length > 0) ? (
      <section aria-labelledby="cnhk-o-h" className="panel"><div className="panel-head"><h2 id="cnhk-o-h">Your orders</h2><p>{open.length} resting</p></div>
        {v.orders.length === 0 ? <EmptyState compact title="No China or Hong Kong orders yet">Choose a share above and review an order.</EmptyState> : (
          <ul className="cnhk-list">{v.orders.map((o) => (
            <li key={o.clientRef} className="cnhk-order" data-state={o.state}>
              <p><b>{STATE[o.state] ?? o.state}</b>: {o.side === 'buy' ? 'Buy' : 'Sell'} {o.qty} of {o.name} ({o.code}) · {o.routeLabel}{o.limitPrice ? ` · limit ${o.limitPrice} ${o.currency}` : ''}</p>
              {o.waiting && (o.state === 'new' || o.state === 'accepted') ? <p className="small muted" data-testid="cnhk-waiting">Waiting: {o.waiting}</p> : null}
              {o.reject ? <p className="small muted">{o.reject}</p> : null}
              {o.fills.map((f) => <p className="small" key={f.id}>Simulated fill: {f.qty} at {px(f.price)} {o.currency}, a price generated on this QED installation, on {hk(f.ts)}: value {cur(o.currency, f.amount)}, fees and taxes {cur(o.currency, String(BigInt(f.fee) + BigInt(f.tax)))}.{f.cashAt ? ` Cash ${f.cashDone ? 'settled' : 'settles'} ${hk(f.cashAt)}.` : ''}</p>)}
              {o.state === 'new' || o.state === 'accepted' ? <p><Btn small onClick={() => void cancel.run(o.clientRef)} busy={cancel.busy} aria-label={`Cancel the order for ${o.name}`}>Cancel</Btn></p> : null}
            </li>
          ))}</ul>
        )}
        {cancel.error ? <Problem error={cancel.error} /> : null}
      </section>
      ) : null}
      <section aria-labelledby="cnhk-r-h" className="panel"><div className="panel-head"><h2 id="cnhk-r-h">How this market works</h2><p>Each rule with its source and status</p></div>
        <details className="disclose" data-testid="cnhk-how"><summary>The rules this desk applies, with their sources</summary>
          <p className="small muted">{v.provider.name}. Licence: {v.provider.licence} {v.provider.coverage.replace(/\.?$/, '.')} {v.commission} Northbound status read from {v.connectList.source}, list of {v.connectList.date}.</p>
          <ul className="cnhk-rules">{v.rules.map((r) => <li key={r.id}><b>{r.area}.</b> {r.text} {r.status === 'Verified' ? null : <span className="cnhk-chip nv">{STATUS_WORDS(r.status)}</span>} <span className="faint">Source: {r.source}.</span></li>)}</ul>
          <h3 className="cnhk-group">Not modelled</h3>
          <ul className="cnhk-rules">{v.notModelled.map((n) => <li key={n}>{n}</li>)}</ul>
          <p className="small muted">{v.calendar}</p>
        </details>
      </section>
    </div>
  )
}
export default ChinaHkScreen
