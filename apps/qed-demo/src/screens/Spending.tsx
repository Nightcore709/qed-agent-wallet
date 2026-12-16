/**
 * The spending glance, the first block of Spend (R15, lane SPENDING; docs/SPENDING.md). A prominent total, two bars on one
 * scale (this month so far, the same days last month), one sentence that names the amount, the period and the direction,
 * and one press to the transactions behind them. There is no forecast here: forecasting is decided NO-GO for the product
 * (29 Nov, final stretch), so no page shows a projected spending figure; the server's forecast endpoint is not read.
 */
import { useState } from 'react'
import { api, keepFigure, useData } from '../lib/core.ts'
import { ChevronRight } from 'lucide-react'
import { Btn, Link, Problem, useAction } from '../ui/kit.tsx'
import { moneyOf, SpendBars, SpendTable, Transactions, type SpendingView } from '../ui/spending.tsx'
import '../styles/screens/spending.css'

export function SpendingGlance() {
  const view = useData<SpendingView>('/api/spending', ['action', 'bill', 'profile'])
  const [tx, setTx] = useState(false)
  const removeExample = useAction(async () => { await api('POST', '/api/spending/example-history/remove', {}); view.reload() })
  const v = view.data
  if (!v) return <section className="panel spg" aria-labelledby="spg-h" aria-busy={!view.error}><h2 id="spg-h">What you have spent</h2>{view.error ? <Problem error={view.error} /> : <p className="loading-line">Reading your spending…</p>}</section>
  const total = v.current.amount === null ? null : moneyOf(v.current.amount, v.home)
  return (
    <section className="panel spg" aria-labelledby="spg-h">
      <h2 id="spg-h" className="spg-h">What you have spent</h2>
      <p className={`spg-total${total === null ? ' none' : ''}`}>{total ?? 'No record yet'}<small> so far this month</small></p>
      <p className="spg-cover" title={v.coverage.line}>{v.coverage.short}</p>
      <SpendBars v={v} />
      <p className="spg-sentence">{v.sentence}</p>
      {view.error ? <Problem error={view.error} /> : null}
      <div className="spg-acts" role="group" aria-label="More about these figures">
        <button type="button" className="spg-toggle" aria-expanded={tx} aria-controls="spg-tx" onClick={() => setTx(!tx)}>See the transactions</button>
      </div>
      {tx ? (
        <div id="spg-tx" className="spg-panel">
          <SpendTable v={v} />
          <Transactions title="This month so far" lines={v.lines.current} side={v.outside.current} home={v.home} empty="Nothing spent in these days." />
          {v.earlier ? <Transactions title="Same days last month" lines={v.lines.earlier} side={v.outside.earlier} home={v.home} empty="Nothing spent in these days." /> : null}
          {v.coverage.history.some((h) => h.source === 'example') ? (
            <div className="spg-example">
              <p className="spg-quiet">Example history is practice data made when this paper household was opened. It changes no balance, limit or record; it only gives the comparison something to compare with.</p>
              <Btn small busy={removeExample.busy} onClick={() => void removeExample.run()}>Remove the example history</Btn>
              <Problem error={removeExample.error} />
            </div>
          ) : null}
          <p className="spg-quiet">{v.coverage.line} {v.source} Repaying a card, moving money between your own accounts, investing and the principal of a loan are not spending.{v.notCounted ? ` ${v.notCounted} ${v.notCounted === 1 ? 'item' : 'items'} on the record could not be counted and ${v.notCounted === 1 ? 'is' : 'are'} listed apart where they fall.` : ''}</p>
        </div>
      ) : null}
    </section>
  )
}

/**
 * Home's part (R16): what was spent this month against the same days last month. Two bars on one scale, each with its
 * figure, and the server's one sentence; the transactions are Spend's, one link away. No forecast.
 */
export function SpendingBrief({ col }: { col: '1' | '2' }) {
  const view = useData<SpendingView>('/api/spending', ['action', 'bill', 'profile'])
  const v = view.data
  return (
    <section data-col={col} className="panel spb" aria-labelledby="spb-h" aria-busy={!v && !view.error}>
      <div className="panel-head"><h2 id="spb-h">Spent this month</h2><Link to="/pay" className="small">Transactions<ChevronRight aria-hidden="true" /></Link></div>
      {v ? <><SpendBars v={v} /><p className="spb-line">{keepFigure(v.sentence)}</p></> : view.error ? <Problem error={view.error} /> : <p className="loading-line">Reading your spending…</p>}
    </section>
  )
}
