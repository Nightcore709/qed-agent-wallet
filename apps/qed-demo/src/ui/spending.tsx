/**
 * The spending glance's parts (R15, lane SPENDING). Presentational: every figure arrives from `/api/spending` and
 * `/api/spending/forecast` (server/spending.ts) as exact text in the household's home currency; nothing here adds,
 * converts or estimates. Two bars share one scale that starts at zero, every value is printed beside its bar, and the
 * same figures are one press away as a table and a list of the transactions behind them.
 */
import type { ReactNode } from 'react'
import { keepFigure } from '../lib/core.ts'
import { rangeWords } from '../../shared/spending.ts'
import { formatMoneyExact } from '../../shared/home-money.ts'
import type { Currency } from '../../shared/currency.ts'
import type { spendingForecast, spendingView } from '../../server/spending.ts'

export type SpendingView = ReturnType<typeof spendingView>
export type ForecastView = ReturnType<typeof spendingForecast>
type Line = SpendingView['lines']['current'][number]
type Side = SpendingView['outside']['current'][number]

const SOURCE_WORD = { ledger: 'QED ledger', example: 'Example history', import: 'Supplied by you' } as const
export const moneyOf = (text: string, home: string): string => keepFigure(formatMoneyExact(BigInt(text), home as Currency))
const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const dayShort = (day: string): string => { const [, m, d] = day.split('-').map(Number); return `${d} ${SHORT[m! - 1]}` }

/** The widths of the two bars, in percent of one scale that starts at zero and ends at the larger figure. A negative or missing amount draws nothing. */
export function barWidths(current: string | null, earlier: string | null): { current: number; earlier: number } {
  const a = current === null ? 0n : BigInt(current), b = earlier === null ? 0n : BigInt(earlier)
  const max = a > b ? a : b
  if (max <= 0n) return { current: 0, earlier: 0 }
  const pct = (v: bigint): number => (v <= 0n ? 0 : Math.max(1, Number((v * 10_000n) / max) / 100))
  return { current: pct(a), earlier: pct(b) }
}

function Row({ tone, label, dates, value, width, note }: { tone: 'now' | 'then'; label: string; dates: string; value: string; width: number; note?: string | null }) {
  return (
    <div className={`spg-row ${tone}`}>
      <span className="spg-lab"><b>{label}</b><small>{dates}{note ? `; ${note}` : ''}</small></span>
      <b className="spg-val">{value}</b>
      <span className="spg-track" aria-hidden="true"><i style={{ width: `${width}%` }} /></span>
    </div>
  )
}

/** The headline and the two bars. The bars are one image whose label is the server's own sentence of figures. */
export function SpendBars({ v }: { v: SpendingView }) {
  const w = barWidths(v.current.amount, v.earlier?.amount ?? null)
  const m = (t: string) => moneyOf(t, v.home)
  return (
    <div className="spg-bars" role="img" aria-label={v.text}>
      <Row tone="now" label="This month so far" dates={rangeWords(v.current.first, v.current.last)} value={v.current.amount === null ? 'No record' : m(v.current.amount)} width={w.current} note={v.current.since ? `record begins ${dayShort(v.current.since)}` : null} />
      {v.earlier ? <Row tone="then" label="Same days last month" dates={rangeWords(v.earlier.first, v.earlier.last)} value={m(v.earlier.amount!)} width={w.earlier} /> : null}
    </div>
  )
}

/** The figures as a table: the text alternative to the bars, exact to the minor unit. */
export function SpendTable({ v }: { v: SpendingView }) {
  const m = (t: string) => moneyOf(t, v.home)
  const rows = [{ ...v.current, name: 'This month so far' }, ...(v.earlier ? [{ ...v.earlier, name: 'Same days last month' }] : [])]
  return (
    <div className="ledger-wrap" tabIndex={0} role="region" aria-label="Spending by period, scrollable">
      <table className="ledger spg-table">
        <caption className="sr-only">Spending in the household's home currency, by period</caption>
        <thead><tr><th scope="col">Period</th><th scope="col">Days</th><th scope="col" className="num">Spent</th></tr></thead>
        <tbody>
          {rows.map((r) => <tr key={r.name}><th scope="row">{r.name}</th><td>{rangeWords(r.first, r.last)}</td><td className="num">{r.amount === null ? 'Not on record' : m(r.amount)}</td></tr>)}
          {v.difference !== null && v.direction ? <tr><th scope="row">Difference</th><td>{v.direction === 'same' ? 'None' : v.direction === 'more' ? 'More this month' : 'Less this month'}</td><td className="num">{v.direction === 'same' ? m('0') : m(v.difference.replace('-', ''))}</td></tr> : null}
        </tbody>
      </table>
    </div>
  )
}

/** The transactions behind one bar: each line once, refunds as their own lines, a foreign amount beside its home amount. */
export function Transactions({ title, lines, side, home, empty }: { title: string; lines: Line[]; side: Side[]; home: string; empty: string }) {
  const m = (t: string) => moneyOf(t, home)
  return (
    <section className="spg-tx" aria-label={title}>
      <h4>{title}</h4>
      {lines.length === 0 ? <p className="spg-quiet">{empty}</p> : (
        <div className="ledger-wrap" tabIndex={0} role="region" aria-label={`${title}, transactions, scrollable`}>
          <table className="ledger">
            <thead><tr><th scope="col">Day</th><th scope="col">What</th><th scope="col" className="num">Amount</th></tr></thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id}>
                  <td className="nowrap">{dayShort(l.day)}</td>
                  <td>{l.refund ? <b className="spg-tag">Refund</b> : null}{l.what}{l.category !== 'Spending' ? <small className="spg-cat"> {l.category}</small> : null}{l.original ? <small className="spg-cat"> Paid {moneyOf(l.original.minor, l.original.currency)}{l.original.rate ? ` at ${l.original.rate} (rate of ${l.original.rateDate})` : ' at the rate recorded for this payment'}</small> : null}{l.source !== 'ledger' ? <small className="spg-cat"> {SOURCE_WORD[l.source]}</small> : null}</td>
                  <td className="num">{m(l.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {side.length ? (
        <div className="spg-apart">
          <h5>Listed apart, not in the total</h5>
          <ul>{side.map((s) => <li key={s.id}><b>{dayShort(s.day)} {s.what}: {m(s.amount)}{s.source !== 'ledger' ? ` (${SOURCE_WORD[s.source]})` : ''}</b><span>{s.why}</span></li>)}</ul>
        </div>
      ) : null}
    </section>
  )
}

/** The forecast: scheduled obligations apart from estimated everyday spending, a range with its method, what changed, and the held-out check. */
export function ForecastBody({ f }: { f: ForecastView }): ReactNode {
  const m = (t: string) => moneyOf(t, f.home)
  const hi = BigInt(f.total.high), sched = BigInt(f.scheduled.total)
  const pct = (v: bigint): number => (hi <= 0n ? 0 : Number((v * 10_000n) / hi) / 100)
  const low = f.variable ? BigInt(f.variable.low) : 0n
  return (
    <div className="spg-fc">
      <p className="spg-lead">{f.sentence}</p>
      <p className="spg-cover">{f.coverage.line}</p>
      <div className="spg-fcbar" role="img" aria-label={`Next month, ${f.label}: scheduled ${m(f.scheduled.total)}${f.variable ? `, everyday spending ${m(f.variable.low)} to ${m(f.variable.high)}` : ', everyday spending not estimated'}`}>
        <i className="sch" style={{ width: `${pct(sched)}%` }} />
        {f.variable ? <i className="low" style={{ width: `${pct(low)}%` }} /> : null}
        {f.variable ? <i className="band" style={{ width: `${pct(BigInt(f.variable.high) - low)}%` }} /> : null}
      </div>
      <p className="spg-key" aria-hidden="true"><span><i className="sch" />Scheduled {m(f.scheduled.total)}</span>{f.variable ? <span><i className="low" />Everyday, lowest {m(f.variable.low)}</span> : null}{f.variable ? <span><i className="band" />up to {m(f.variable.high)}</span> : null}</p>
      <h4>Scheduled</h4>
      {f.scheduled.items.length ? (
        <ul className="spg-list">{f.scheduled.items.map((i, k) => <li key={`${i.label}-${k}`}><span>{dayShort(i.day)} {i.label}<small>{i.note}</small></span><b>{m(i.amount)}</b></li>)}</ul>
      ) : <p className="spg-quiet">Nothing scheduled for {f.label} is on record.</p>}
      {f.outside.length ? <p className="spg-quiet">Not spending, left out: {f.outside.map((o) => `${o.label} ${m(o.amount)}`).join('; ')}.</p> : null}
      <h4>Everyday spending</h4>
      {f.variable ? <p>{m(f.variable.low)} to {m(f.variable.high)}, the middle {m(f.variable.mid)}. {f.variable.method}</p> : <p className="spg-quiet">Not estimated: fewer than three full months are on record, so only what is scheduled is shown.</p>}
      <h4>What changed</h4>
      <p>{f.changed}</p>
      <h4>How well the method has done</h4>
      <p>{f.checkText}</p>
      {f.history.length ? (
        <div className="ledger-wrap" tabIndex={0} role="region" aria-label="Full months on record, scrollable">
          <table className="ledger">
            <caption className="sr-only">Full months on record</caption>
            <thead><tr><th scope="col">Month</th><th scope="col" className="num">Scheduled</th><th scope="col" className="num">Everyday</th></tr></thead>
            <tbody>{[...f.history].reverse().map((h) => <tr key={h.month}><th scope="row">{h.label}</th><td className="num">{m(h.scheduled)}</td><td className="num">{m(h.variable)}</td></tr>)}</tbody>
          </table>
        </div>
      ) : null}
      <p className="spg-quiet">{f.scheduledNote}</p>
    </div>
  )
}
