/**
 * What if this happened? (/holdings/lab/stress, R15; one picker and one result, R16): the whole household under a named scenario, as a
 * part of Grow's Research. Pick a scenario; one panel answers what falls, by how much and where the floor stands; the breakdown, the
 * assumptions and how the sums are done are each one press away (drawn when opened). Read-only: it computes from your books and stated
 * shocks, never a probability or a forecast, and nothing here trades or proposes. The figures come from server/stress.ts.
 */
import { type FormEvent, type ReactNode, useState } from 'react'
import type { StressScenario, StressView } from '../../shared/stressTypes.ts'
import { fmt, useData } from '../lib/core.ts'
import { Btn, Crumb, Field, Note, Problem, SectionNav } from '../ui/kit.tsx'
import '../styles/screens/lab.css'
import '../styles/screens/stress.css'

const CUSTOM: { key: string; label: string }[] = [
  { key: 'shares-in', label: 'Indian shares and share funds' }, { key: 'shares-us', label: 'US shares and funds that follow them' }, { key: 'gold', label: 'Gold' },
  { key: 'crypto', label: 'Paper crypto' }, { key: 'debt', label: 'Bonds and debt funds (their price)' }, { key: 'fx', label: 'Each foreign currency\'s price in rupees' },
]
const rs = (p: number) => fmt.money(p, true)
/** A headline figure, to the rupee; the breakdown keeps the paise. */
const big = (p: number) => fmt.money(p)
const change = (loss: number) => (loss > 0 ? `${rs(loss)} less` : loss < 0 ? `${rs(-loss)} more` : 'no change')
const pct = (ppm: number | null) => (ppm === null || ppm === 0 ? 'no change' : `${ppm > 0 ? '+' : '−'}${Math.abs(ppm / 10_000).toFixed(2).replace(/\.?0+$/, '')}%`)
/** Grow's own row of parts (the same component, labels and addresses as src/screens/Holdings.tsx), with Research current. */
const GROW_PARTS = [{ to: '/holdings', label: 'Portfolio' }, { to: '/holdings?tab=trade', label: 'Trade' }, { to: '/holdings?tab=research', label: 'Research' }, { to: '/holdings?tab=automate', label: 'Invest regularly' }]
/** A disclosure whose body is drawn only once it is opened: the page carries its figures, the detail waits. */
function More({ summary, children, className = '' }: { summary: ReactNode; children: () => ReactNode; className?: string }) {
  const [open, setOpen] = useState(false)
  return <details className={`disclose st-more ${className}`} onToggle={(e) => setOpen(e.currentTarget.open)}><summary>{summary}</summary>{open ? children() : null}</details>
}

export function StressScreen() {
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [custom, setCustom] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const [own, setOwn] = useState(false)
  const q = useData<StressView>(`/api/lab/stress${custom ? `?custom=${encodeURIComponent(custom)}` : ''}`, ['action', 'nav', 'profile'])
  const v = q.data
  const bad = Object.entries(draft).filter(([, t]) => t.trim() !== '' && !/^-?\d{1,3}(\.\d{1,2})?$/.test(t.trim()))
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const parts = Object.entries(draft).filter(([, t]) => t.trim() !== '').map(([k, t]) => `${k}:${t.trim()}`)
    if (!bad.length) { setCustom(parts.join(',')); setPicked('custom') }
  }
  // until one is picked, the first scenario that touches something you hold
  const shown = v ? v.scenarios.find((s) => s.id === picked) ?? v.scenarios.find((s) => s.lines.some((l) => l.changePpm)) ?? v.scenarios[0] : undefined
  return (
    <div className="lb-page st-page">
      <header className="page-head lb-head st-head">
        <div>
          <Crumb to="/holdings?tab=research">Research</Crumb>
          <h1>What if this happened?<span className="dim"> Your whole household.</span></h1>
          <p><span className="lb-chip modelled">Modelled</span> What-if sums from stated falls, not a forecast. Nothing here buys or sells.</p>
        </div>
      </header>
      <SectionNav label="Parts of Grow" path="research" items={GROW_PARTS.map((t) => ({ to: t.to, label: t.label, on: () => t.label === 'Research' }))} />
      {!v ? (q.error ? <Problem error={q.error} /> : <p className="loading-line" aria-busy="true">Reading your books…</p>) : (<>
        <section className="panel st-picker" aria-labelledby="h-st-list">
          <h2 id="h-st-list" className="sr">Pick a scenario</h2>
          <div className="st-pick">
            <label className="st-select"><span>Scenario</span>
              <select className="input" value={shown?.id ?? ''} onChange={(e) => setPicked(e.target.value)}>{v.scenarios.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            </label>
            <button type="button" className="btn st-own" aria-expanded={own} aria-controls="st-own-form" onClick={() => setOwn(!own)}>Your own…</button>
            <span className="st-now">Net worth {big(v.before)} <span className="muted">· floor {big(v.floor)}</span></span>
          </div>
          {own ? (
            <form id="st-own-form" className="lb-form st-own-form" onSubmit={submit} aria-label="Your own scenario">
              <p className="st-own-hint">A change in % for any kind: −25 is a fall of a quarter. Empty leaves it alone.</p>
              {CUSTOM.map((c) => {
                const t = draft[c.key] ?? '', wrong = t.trim() !== '' && !/^-?\d{1,3}(\.\d{1,2})?$/.test(t.trim())
                return <Field key={c.key} label={`${c.label} (%)`} error={wrong ? 'Use a number such as -25 or 10.5' : undefined}>{(p) => <input {...p} className="input" inputMode="decimal" value={t} onChange={(e) => setDraft({ ...draft, [c.key]: e.target.value })} />}</Field>
              })}
              <Btn type="submit" disabled={bad.length > 0 || Object.values(draft).every((t) => t.trim() === '')}>Work it out</Btn>
              {custom && !v.scenarios.some((s) => s.id === 'custom') ? <p className="lb-note" role="status">Working out your scenario…</p> : null}
            </form>
          ) : null}
        </section>
        <p className="sr" role="status">{shown ? `${shown.name}: net worth after ${big(shown.after)}. Worst case ${big(shown.worst.after)}, ${shown.worst.verdict === 'above' ? 'above' : 'below'} your floor of ${big(shown.worst.floor)}.` : ''}</p>
        {shown ? <Result key={shown.id} s={shown} /> : null}
        <More className="panel" summary="What the sums leave out, and how they are done">{() => <>
          <ul className="lb-notes">{v.left.map((x, i) => <li key={i}>{x}</li>)}</ul>
          {v.cannot.length ? <><h3 className="lb-h3">Cannot be stressed</h3><ul className="lb-notes">{v.cannot.map((c, i) => <li key={i}>{c.label}: {c.why}</li>)}</ul></> : null}
          <h3 className="lb-h3">How the sums are done</h3>
          <p className="lb-note">{v.provenance}</p>
          <ul className="lb-notes">{v.rules.map((x, i) => <li key={i}>{x}</li>)}</ul>
          <div className="lb-scroll" tabIndex={0} role="region" aria-label="Each instrument and its class">
            <table className="ledger lb-table"><caption className="sr-only">Each instrument, the class it is stressed as and the reason</caption>
              <thead><tr><th scope="col">What</th><th scope="col">Class</th><th scope="col">Why</th></tr></thead>
              <tbody>{v.table.map((r) => <tr key={r.id}><th scope="row">{r.name}</th><td>{r.className}</td><td>{r.why}</td></tr>)}</tbody>
            </table>
          </div>
          <h3 className="lb-h3">The classes</h3>
          <ul className="lb-notes">{v.classes.map((c) => <li key={c.classId}><b>{c.name}.</b> {c.reason}</li>)}</ul>
        </>}</More>
      </>)}
    </div>
  )
}

/** One scenario's answer: what you would have, what falls and by how much, and where your worst case stands against your floor. */
function Result({ s }: { s: StressScenario }) {
  const w = s.worst
  const held = s.lines.some((l) => l.changePpm)
  const moved = s.byClass.filter((c) => c.loss !== 0).sort((a, b) => Math.abs(b.loss) - Math.abs(a.loss))
  const top = Math.max(1, ...moved.map((c) => Math.abs(c.loss)))
  const lo = Math.min(0, w.after, w.floor), hi = Math.max(w.before, w.after, w.floor, 1)
  const at = (x: number) => `${(((x - lo) / Math.max(1, hi - lo)) * 100).toFixed(1)}%`
  const cushion = w.cushionAfter >= 0 ? `${big(w.cushionAfter)} above your floor` : `${big(-w.cushionAfter)} below your floor`
  return (
    <section className="panel st-res" aria-labelledby="h-st-res">
      <div className="panel-head"><h2 id="h-st-res">{s.name}</h2><span className={`st-verdict ${w.verdict}`}>{w.verdict === 'above' ? 'Floor kept' : 'Below your floor'}</span></div>
      <dl className="st-figs">
        <div><dt>Net worth after</dt><dd>{big(s.after)}</dd><dd className="st-s">{big(s.before)} now</dd></div>
        <div><dt>Change</dt><dd className={s.loss > 0 ? 'st-down' : ''}>{!held || s.loss === 0 ? 'No change' : s.loss > 0 ? `${big(s.loss)} less` : `${big(-s.loss)} more`}</dd><dd className="st-s">{held ? `${s.lines.filter((l) => l.changePpm).length} of ${s.lines.length} holdings move` : 'Nothing you hold is touched'}</dd></div>
        <div><dt>Worst case after</dt><dd>{big(w.after)}</dd><dd className={`st-s st-verdict ${w.verdict}`}>{cushion} of {big(w.floor)}</dd></div>
      </dl>
      <div className="st-two">
        <div className="st-falls">
          <h3 className="lb-h3 st-h3">What moves</h3>
          {moved.length ? (
            <ul className="st-bars">{moved.map((c) => (
              <li key={c.classId}>
                <span className="st-bar-n">{c.name}</span>
                <span className="st-bar" aria-hidden="true"><i className={c.loss < 0 ? 'up' : ''} style={{ width: `${Math.max(2, (Math.abs(c.loss) / top) * 100).toFixed(1)}%` }} /></span>
                <span className={`st-bar-v ${c.loss > 0 ? 'st-down' : ''}`}>{c.loss > 0 ? `−${big(c.loss)}` : `+${big(-c.loss)}`}</span>
              </li>))}</ul>
          ) : <p className="lb-note">Nothing you hold is touched.</p>}
        </div>
        <div className="st-floor">
          <h3 className="lb-h3 st-h3">Where the floor stands</h3>
          <div className="st-track" role="img" aria-label={`Worst case ${rs(w.before)} now and ${rs(w.after)} after; your floor is ${rs(w.floor)}.`}>
            <i className="st-t-fill" style={{ left: at(Math.min(w.after, w.floor)), width: `calc(${at(Math.max(w.after, w.floor))} - ${at(Math.min(w.after, w.floor))})` }} data-verdict={w.verdict} />
            <i className="st-t-floor" style={{ left: at(w.floor) }} />
            <i className="st-t-before" style={{ left: at(w.before) }} />
            <i className="st-t-after" style={{ left: at(w.after) }} />
          </div>
          <dl className="st-key">
            <div><dt><i className="st-k-floor" aria-hidden="true" />Your floor</dt><dd>{big(w.floor)}</dd></div>
            <div><dt><i className="st-k-before" aria-hidden="true" />Worst case now</dt><dd>{big(w.before)}</dd></div>
            <div><dt><i className="st-k-after" aria-hidden="true" />Worst case after</dt><dd>{big(w.after)}</dd></div>
          </dl>
        </div>
      </div>
      {!w.valid ? <Note tone="wait">Your worst case is not fully valid today ({w.invalidReasons.join('; ')}), so this verdict rests on a figure that is itself incomplete.</Note> : null}
      <More summary="The details: what is assumed, and every holding">{() => (
        <div className="st-body">
          <p className="lb-lead-s">{s.plain}</p>
          {w.allowsMore.length ? <Note>Your floor's worst case already allows for a bigger fall than this on {w.allowsMore.join(', ')}.</Note> : null}
          <h3 className="lb-h3">What is assumed</h3>
          <ul className="st-shocks">{s.shocks.map((x, i) => <li key={i}><b>{x.what}</b> {x.how}. <span className={`lb-chip ${x.basis === 'history' ? 'research' : 'illustration'}`}>{x.basis === 'history' ? 'From a record' : 'An assumption, not a history'}</span><span className="sub">{x.source} ({x.date})</span>{x.where ? <details className="st-where"><summary>Where this figure comes from</summary><p className="sub">{x.from ? `Built from ${x.from}. ` : ''}{x.where}</p></details> : null}</li>)}</ul>
          {s.limits.length ? <ul className="lb-notes">{s.limits.map((x, i) => <li key={i}>{x}</li>)}</ul> : null}
          <h3 className="lb-h3">By kind of holding</h3>
          <div className="lb-scroll" tabIndex={0} role="region" aria-label={`${s.name}: by kind of holding`}>
            <table className="ledger lb-table st-t"><caption className="sr-only">{s.name}: value before, change and value after, by kind of holding, in rupees</caption>
              <thead><tr><th scope="col">Kind</th><th scope="col" className="num">Before</th><th scope="col" className="num">Loss (a gain is negative)</th><th scope="col" className="num">After</th></tr></thead>
              <tbody>{s.byClass.map((c) => <tr key={c.classId}><th scope="row">{c.name}</th><td className="num" data-label="Before">{rs(c.value)}</td><td className="num" data-label="Loss">{rs(c.loss)}</td><td className="num" data-label="After">{rs(c.after)}</td></tr>)}</tbody>
              <tfoot><tr><th scope="row">Everything</th><td className="num" data-label="Before">{rs(s.before)}</td><td className="num" data-label="Loss">{rs(s.loss)}</td><td className="num" data-label="After">{rs(s.after)}</td></tr></tfoot>
            </table>
          </div>
          <h3 className="lb-h3">By holding</h3>
          <div className="lb-scroll" tabIndex={0} role="region" aria-label={`${s.name}: by holding`}>
            <table className="ledger lb-table st-t"><caption className="sr-only">{s.name}: each holding, its change and its value after, in rupees</caption>
              <thead><tr><th scope="col">Holding</th><th scope="col" className="num">Before</th><th scope="col" className="num">Change</th><th scope="col" className="num">Loss</th><th scope="col" className="num">After</th></tr></thead>
              <tbody>{s.lines.map((l) => <tr key={l.id}>
                <th scope="row">{l.label}<span className="sub">{l.className}{l.note ? `. ${l.note}` : ''}</span></th>
                {l.value === null ? <td colSpan={4}>cannot be stressed: {l.cannot}</td> : <><td className="num" data-label="Before">{rs(l.value)}</td><td className="num" data-label="Change">{pct(l.changePpm)}</td><td className="num" data-label="Loss">{rs(l.loss!)}</td><td className="num" data-label="After">{rs(l.after!)}</td></>}
              </tr>)}</tbody>
            </table>
          </div>
          <h3 className="lb-h3">Your worst case, free to use and what is due</h3>
          <dl className="st-dl">
            <div><dt>Worst case before</dt><dd>{rs(w.before)} ({w.cushionBefore >= 0 ? `${rs(w.cushionBefore)} above` : `${rs(-w.cushionBefore)} below`} your floor)</dd></div>
            <div><dt>Worst case after</dt><dd>{rs(w.after)} ({w.cushionAfter >= 0 ? `${rs(w.cushionAfter)} above` : `${rs(-w.cushionAfter)} below`} your floor)</dd></div>
            <div><dt>Free to use, before and after</dt><dd>{rs(s.due.free)}, unchanged</dd></div>
            <div><dt>Kept for what is due, before and after</dt><dd>{rs(s.due.need)}, unchanged</dd></div>
            <div><dt>Due in the next 30 days</dt><dd>{rs(s.due.due30)}; your bank holds {rs(s.due.bank)}</dd></div>
          </dl>
          <p className="lb-note">{s.due.why}</p>
        </div>
      )}</More>
    </section>
  )
}
