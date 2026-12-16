/**
 * US shares' returns on Grow (R14): one summary line above the holdings, and on each US holding its value and unrealised gain
 * in dollars with a "Returns" disclosure (closed until opened) holding the cost basis, realised gain, dividends and fees, total
 * return, the rupee view and the annualised figure or the reason it is not shown. The figures come from the server
 * (server/us-returns.ts, GET /api/grow/us-returns); nothing here works out money.
 */
import { useId } from 'react'
import { money as moneyOf, moneyText } from '../../shared/currency.ts'
import { fmt, useData, zoneShortDay } from '../lib/core.ts'
import { useMoneyWords } from '../ui/money-mode.tsx'

export interface UnsettledRupees { paise: string; settledBankPaise: string; items: { instrumentId: string; name: string; paise: string; arrivesAt: number | null; basis?: string | null }[] }
interface Annual { rate: number | null; reason: string | null; heldDays: number; text: string }
interface InrView { costInr: string; valueInr: string; gainInr: string; securityInr: string; fxInr: string; costUsd: string; purchaseRate: string }
interface Row {
  instrumentId: string; status: 'ok' | 'incomplete'; why: string | null; qty: string; costUsd: string; valueUsd: string | null; unrealisedUsd: string | null; unrealisedPct: number | null
  boughtUsd: string; realisedUsd: string; dividendsUsd: string; feesUsd: string; totalReturnUsd: string | null; totalReturnPct: number | null
  inr: InrView | null; inrWhy: string | null; annual: Annual
}
export interface UsReturnsData {
  /** The currency the ...Usd fields are in (minor units): USD for US shares, INR for Indian ones (securityReturnsView). */
  currency?: 'USD' | 'INR'
  /** Sale money of Indian shares and ETFs not yet in the bank, apart from the settled bank balance. */
  unsettled?: UnsettledRupees
  holdings: Row[]; total: Row; any: boolean; home: string; practice: string; noEvents: string | null
  rateNow: { text: string; label: string; source: string; observedAt: number } | null
  prices: Record<string, { label: string; usable: boolean }>
  portfolio: { cash: { settledUsd: string; heldUsd: string; buyingPowerUsd: string; unsettledUsd: string; withdrawableUsd: string }; sharesUsd: string | null; cashUsd: string; inTransitUsd: string; totalUsd: string | null; inr: { valueInr: string; rate: string; label: string; source: string; observedAt: number } | null }
}

/** The figures, kept current when an order or a price record changes. Null path (nothing in US dollars held) fetches nothing. */
export const useUsReturns = (enabled: boolean): UsReturnsData | null => useData<UsReturnsData>(enabled ? '/api/grow/us-returns' : null, ['action', 'nav']).data
/** Returns for Indian shares, ETFs and bills: the same figures in rupees. */
export const useSecurityReturns = (enabled: boolean): UsReturnsData | null => useData<UsReturnsData>(enabled ? '/api/grow/returns' : null, ['action', 'nav']).data

const MINUS = '−'
const usdIn = (c: string | null, currency: 'USD' | 'INR'): string => (c === null ? 'not available now' : moneyText(moneyOf(currency, BigInt(c))))
const paise = (p: string): string => moneyText(moneyOf('INR', BigInt(p)))
const signed = (c: string | null, f: (x: string) => string): string => {
  if (c === null) return 'not known'
  const n = BigInt(c)
  return `${n < 0n ? MINUS : n > 0n ? '+' : ''}${f((n < 0n ? -n : n).toString())}`
}
const pctOf = (p: number | null): string => (p === null ? '' : `${p < 0 ? MINUS : p > 0 ? '+' : ''}${Math.abs(p * 100).toFixed(1)}%`)
const tone = (c: string | null): string => (c === null ? '' : BigInt(c) < 0n ? 'loss' : BigInt(c) > 0n ? 'gain' : '')
const dayIst = (ms: number): string => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })

/** One line above the rows: what the US shares are worth, what they have returned in all, and the annual rate or why not. */
export function UsSummary({ data }: { data: UsReturnsData | null }) {
  const modeWords = useMoneyWords() // R17 (ADR-1): the money mode's words, from the session; none in live
  if (!data || !data.any || data.currency === 'INR') return null
  const usd = (c: string | null): string => usdIn(c, 'USD')
  const t = data.total
  if (t.status !== 'ok') return <p className="ur-sum" role="note">US shares: {t.why}</p>
  const pf = data.portfolio
  return (
    <div className="ur-wrap">
    <p className="ur-sum" role="note">
      <b>US shares</b> worth <span className="ur-n">{usd(t.valueUsd)}</span>
      {t.totalReturnUsd !== null ? <>, total return <span className={`ur-n ${tone(t.totalReturnUsd)}`}>{signed(t.totalReturnUsd, usd)} ({pctOf(t.totalReturnPct)} on {usd(t.boughtUsd)} bought in all, money put in again counted each time)</span></> : null}.{' '}
      <span>{t.annual.text}.</span> {modeWords ? <span className="sub">{modeWords}: not a taxable transaction.</span> : null}
    </p>
    <details className="ur-det ur-port">
      <summary>US portfolio: shares, dollar cash and money on its way</summary>
      <dl className="ur-lines">
        <Line label="Shares" note="at the price the desk shows" value={usd(pf.sharesUsd)} />
        <Line label="US-dollar cash" value={usd(pf.cashUsd)} />
        <Line label="Sale money on its way" note="reaches your dollar balance the next US business day" value={usd(pf.inTransitUsd)} />
        <Line sum label="Total, in US dollars" value={usd(pf.totalUsd)} />
      </dl>
      <h4 className="ur-h">US-dollar cash, in five figures</h4>
      <dl className="ur-lines ur-cash">
        <Line label="Settled cash" note="what the dollar balance holds" value={usd(pf.cash.settledUsd)} />
        <Line label="Set aside for resting orders" note="a limit buy keeps its dollars until it fills, is cancelled or expires" value={usd(pf.cash.heldUsd)} />
        <Line label="Buying power" note="settled and not set aside: the most a purchase can use now" value={usd(pf.cash.buyingPowerUsd)} />
        <Line label="Unsettled proceeds" note="from sales, due on their settlement day; not spendable, convertible or withdrawable before it" value={usd(pf.cash.unsettledUsd)} />
        <Line label="Withdrawable cash" note="the most a conversion back to rupees can use; the same as buying power today" value={usd(pf.cash.withdrawableUsd)} />
      </dl>
      {pf.inr ? <p className="ur-foot ur-dim">In rupees, translated once: {paise(pf.inr.valueInr)} at ₹{pf.inr.rate} to the dollar ({pf.inr.label} reference rate of {dayIst(pf.inr.observedAt)}: {pf.inr.source}). Dollars and rupees are shown apart and never added. A reference rate is not a price anyone can trade at.</p> : data.home === 'INR' ? <p className="ur-foot ur-dim">The rupee figure is not available now.</p> : null}
      <p className="ur-foot ur-dim">{data.practice}</p>
    </details>
    </div>
  )
}

function Line({ label, value, note, tn, sum }: { label: string; value: string; note?: string; tn?: string; sum?: boolean }) {
  return <div className={sum ? 'sum' : undefined}><dt>{label}{note ? <span className="sub">{note}</span> : null}</dt><dd className={`ur-n ${tn ?? ''}`}>{value}</dd></div>
}

/** R17 K-FIX (QA-H18 F7): "on the dollars still invested" was said of a rupee share too: the words follow the holding's own currency. */
const MONEY_NOUN: Record<string, string> = { USD: 'dollars', INR: 'rupees', HKD: 'Hong Kong dollars', SGD: 'Singapore dollars', EUR: 'euros', GBP: 'pounds', CNY: 'yuan' }
export const investedWords = (currency: string | null | undefined): string => `on the ${MONEY_NOUN[currency ?? 'USD'] ?? 'money'} still invested`

/** A US holding's value and unrealised gain in dollars, and its Returns disclosure. */
export function UsHolding({ data, id, name }: { data: UsReturnsData | null; id: string; name: string }) {
  const uid = useId()
  const usd = (c: string | null): string => usdIn(c, data?.currency ?? 'USD')
  const h = data?.holdings.find((x) => x.instrumentId === id)
  if (!data || !h) return null
  if (h.status !== 'ok') return <p className="ur-line sub">Returns are not shown: {h.why}.</p>
  const i = h.inr
  const rate = data.rateNow
  return (
    <div className="ur" data-testid="us-returns">
      <p className="ur-line">
        <span>Worth <span className="ur-n">{usd(h.valueUsd)}</span>{data.prices[id] ? <span className="sub"> · price: {data.prices[id]!.label}</span> : null}</span>
        <span>Unrealised <span className={`ur-n ${tone(h.unrealisedUsd)}`}>{h.unrealisedUsd === null ? 'not known' : `${signed(h.unrealisedUsd, usd)} (${pctOf(h.unrealisedPct)})`}</span><span className="sr"> {investedWords(data.currency)}</span></span>
      </p>
      <details className="ur-det">
        <summary aria-describedby={`${uid}-d`}>Returns<span className="sr">: {name}</span></summary>
        <p id={`${uid}-d`} className="sr">Cost basis, realised gain, dividends, fees, total return, the rupee view and the annual rate for {name}.</p>
        <dl className="ur-lines">
          <Line label="Cost basis" note="what the shares you still hold cost, every charge included" value={usd(h.costUsd)} />
          <Line label="Realised gain" note="from shares you sold, first bought sold first" value={signed(h.realisedUsd, usd)} tn={tone(h.realisedUsd)} />
          <Line label="Dividends" note={data.noEvents ?? 'paid on shares held before the ex-date'} value={signed(h.dividendsUsd, usd)} tn={tone(h.dividendsUsd)} />
          <Line label="Fees paid" note="commissions, already inside the figures above and below" value={usd(h.feesUsd)} />
          <Line sum label="Total return" note={`realised + unrealised + dividends, on ${usd(h.boughtUsd)} bought`} value={h.totalReturnUsd === null ? 'not known' : `${signed(h.totalReturnUsd, usd)} (${pctOf(h.totalReturnPct)})`} tn={tone(h.totalReturnUsd)} />
        </dl>
        {data.home === 'INR' ? (
          i && rate ? (
            <>
              <h4 className="ur-h">In rupees</h4>
              <dl className="ur-lines">
                <Line label="Cost" note={`dollars bought at ₹${i.purchaseRate} on average, from your own conversions (the rupees paid, fee included)`} value={paise(i.costInr)} />
                <Line label="Value now" note={`at ₹${rate.text} to the dollar, ${rate.label} reference rate of ${dayIst(rate.observedAt)}: ${rate.source}`} value={paise(i.valueInr)} />
                <Line label="Security effect" note={`the dollar gain × ₹${i.purchaseRate} you paid`} value={signed(i.securityInr, paise)} tn={tone(i.securityInr)} />
                <Line label="Exchange-rate effect" note={`the dollar value × (₹${rate.text} now less ₹${i.purchaseRate} paid)`} value={signed(i.fxInr, paise)} tn={tone(i.fxInr)} />
                <Line sum label="Gain in rupees" note="the two effects add up to this, to the paisa" value={signed(i.gainInr, paise)} tn={tone(i.gainInr)} />
              </dl>
              <p className="ur-foot ur-dim">A reference rate is not a price anyone can trade at. Rounding: the value is rounded down, the security effect to the nearest paisa, and the exchange-rate effect is what is left.</p>
            </>
          ) : h.inrWhy ? <p className="ur-foot ur-dim">Rupee view not shown: {h.inrWhy}.</p> : null
        ) : null}
        <details className="ur-how">
          <summary>How this is worked out</summary>
          <ul className="ur-foot">
            <li>Shares sold are matched to the oldest shares bought first (first in, first out). A buy costs its amount plus its commission; a sale pays its amount less its commission.</li>
            <li>The rupee cost of dollars is the average rupees you paid for the dollars in your US-dollar balance, from your own conversions, fee included. Dollars spent or changed back leave at that average; sale money returns at it.</li>
            <li>Rupee value uses a reference rate, labelled with its date and source, not a price anyone can trade at. The rupee gain splits into the share effect (dollar gain × the rate you paid) and the exchange-rate effect (the rest); they add up exactly.</li>
            <li>The yearly rate is shown only after a full year of history and only when one rate fits the cash flows. Amounts are in whole cents or paise: values round down, the share effect to the nearest paisa.</li>
            <li>Dividends and splits are counted only from a verified source. None is connected yet, so none is assumed.</li>
          </ul>
        </details>
        <p className="ur-annual"><b>{h.annual.text}.</b>{h.annual.rate === null ? ' The gain above is for the whole time you have held it.' : ' Money-weighted: the yearly rate that fits the dated money you put in and took out. A record, not a forecast.'}</p>
        <p className="ur-foot ur-dim">{data.practice}</p>
      </details>
    </div>
  )
}

/** Sale money from Indian shares and ETFs that has not reached the bank yet, apart from the settled balance (as the dollars' figures are). */
export function SecurityCash({ data }: { data: UsReturnsData | null }) {
  const u = data?.unsettled
  if (!u || BigInt(u.paise) === 0n) return null
  // R17 D-c: when the money arrives is an instant, written in the household's zone with the zone named
  const day = (ms: number | null): string => (ms === null ? 'its settlement day' : `${zoneShortDay(ms)}, ${fmt.timeZone(ms)}`)
  return (
    <div className="ur-wrap">
      <p className="ur-sum" role="note" data-testid="in-unsettled">
        <b>Sale money on its way</b> <span className="ur-n">{paise(u.paise)}</span>, apart from your <b>settled bank balance</b> <span className="ur-n">{paise(u.settledBankPaise)}</span>. It reaches the bank on its settlement day and cannot be spent or paid out before it.
        {' '}<span className="sub">{u.items.map((i) => `${i.name}: ${paise(i.paise)} on ${day(i.arrivesAt)}${i.basis ? `. ${i.basis}` : ''}`).join('; ')}.</span>
      </p>
    </div>
  )
}
