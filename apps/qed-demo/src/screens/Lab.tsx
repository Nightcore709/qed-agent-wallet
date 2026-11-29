/**
 * The Portfolio lab (/holdings/lab, R12; reworked R15): the household's own books beside the evidence about what to do with them.
 * First, three plain facts: the comparisons are past results after stated costs, QED does not forecast returns (the forecasting
 * decision record of 29 Nov 2026), and nothing shown is an order or advice. Then the mix and what watches it; one comparison of
 * strategies with two selectable views that never merge (the household's kind of funds on prices this app recorded; the 54-year
 * study on US data), each strategy's plain sentence before its technical name; the promises; a payment due in dollars; the terms.
 * How it all works is one report of its own, at /holdings/lab?view=method.
 *
 * Nothing here trades. The one action, "Propose this mix as an instruction", opens a draft of the existing rebalance
 * instruction, which the owner reads and signs with a passkey on the instruction's own page; it then asks before every
 * run. Design system "Meridian" (DESIGN.md); the layout is in src/styles/screens/lab.css.
 */
import { ArrowLeft, BookOpen, Download, FileSignature, Scale } from 'lucide-react'
import { type ReactNode, useMemo, useState } from 'react'
import type { LabCertificates, LabEvaluation, LabHedge, LabStrategy, LabView, StrategyAbout } from '../../shared/labTypes.ts'
import { api, fmt, navigate, useData, useLocation } from '../lib/core.ts'
import { CertificateCard, minor } from '../ui/certificate.tsx'
import { useWidth } from '../ui/charts.tsx'
import { Btn, Crumb, Field, Link, Note, Problem, SectionNav, useAction } from '../ui/kit.tsx'
import '../styles/screens/lab.css'
import { fromRupees, inrCompact } from '../../shared/money.ts'

/** The sentence a person reads where they might expect a forecast; the same words as server/lab-catalogue.ts NO_FORECAST (a test holds them equal). */
export const NO_FORECAST = 'This is how it did in the past, after costs; QED does not forecast returns, because no forecast we tested was reliably better than the past average.'

interface StudyWeight { asset: string; name: string; weight: number }
interface StudyStrategy { id: string; label: string; kind: string; run?: string; cagr: number; vol: number; sharpe: number; maxDD: number; cvar95: number; turnover: number; costDrag: number; vsEW: { diff: number; pFwer: number; early?: { diff: number; pFwer: number } | null; late?: { diff: number; pFwer: number } | null } | null; sharpeAtCost?: Record<string, number> | null; weightsLast?: StudyWeight[]; about?: StrategyAbout; defect?: string }
interface Research {
  label: string; caveat: string
  source: { note: string; experiment: string; preregistration: string; seed: number; window: number; start: string; end: string; costs: { equity: number; treasury: number }; files: { path: string; sha256: string }[] }
  data: { key: string; publisher: string; url: string; accessed: string; sha256: string; usedInRun: boolean }[]
  core: { months: number; from: string; to: string; strategies: StudyStrategy[] }
  r13?: { note: string; experiment: string; preregistration: string; family: string; strategies: StudyStrategy[] }
  net: { months: string[]; series: Record<string, number[]> }
  household: { run: string; liquidation: number; tax: number; trading: number; sharpe: number; maxDD: number; missed: number }[]
  rebalancing: { EW: { policy: string; sharpe: number; turnover: number; events: number; maxDD: number }[] }
  hedging: { liability: { horizon: number; starts: number; pShort: number; mean: number; cvar95: number; worst: number }[] }
  risk: { worst: { month: string; loss: number; cvar: number; multiple: number }[] }
}

const pct = (x: number | null | undefined, dp = 1) => (x == null || !Number.isFinite(x) ? 'n/a' : fmt.pct(x, dp))
const num = (x: number | null | undefined, dp = 2) => (x == null || !Number.isFinite(x) ? 'n/a' : x.toFixed(dp))
const signed = (x: number, dp = 2) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(dp)}`
/** Rupees (not paise: the study's tables are in rupees), in the shared compact form (crore, or lakh below a crore). */
const crore = (rupees: number) => inrCompact(fromRupees(rupees))
const BASIS_TEXT = { books: 'Your books', simulation: 'Simulation, recomputed now', research: 'Research, recorded', modelled: 'Modelled', illustration: 'Illustration' } as const
const Chip = ({ kind, children }: { kind: keyof typeof BASIS_TEXT; children?: string }) => <span className={`lb-chip ${kind}`}>{children ?? BASIS_TEXT[kind]}</span>

// ------------------------------------------------------------------------------------------------ the page
export function LabScreen() {
  const { query } = useLocation()
  return query.get('view') === 'method' ? <Method /> : <Workspace />
}

/** Grow's own row of parts (the same component, labels and addresses as src/screens/Holdings.tsx), with Research current. */
const GROW_PARTS = [{ to: '/holdings', label: 'Portfolio' }, { to: '/holdings?tab=trade', label: 'Trade' }, { to: '/holdings?tab=research', label: 'Research' }, { to: '/holdings?tab=automate', label: 'Invest regularly' }]
const GrowParts = () => <SectionNav label="Parts of Grow" path="research" items={GROW_PARTS.map((t) => ({ to: t.to, label: t.label, on: () => t.label === 'Research' }))} />
/** A disclosure whose body is drawn only once it is opened: the page carries its figures, the detail waits. */
function More({ summary, children }: { summary: ReactNode; children: () => ReactNode }) {
  const [open, setOpen] = useState(false)
  return <details className="disclose lb-more-d" onToggle={(e) => setOpen(e.currentTarget.open)}><summary>{summary}</summary>{open ? <div className="lb-more-b">{children()}</div> : null}</details>
}

function Workspace() {
  const { query } = useLocation()
  const study = query.get('view') === 'study'
  // How the mix is chosen (R13, the allocator): equal shares by default; risk parity or minimum variance when asked for.
  const [policy, setPolicy] = useState<LabView['allocation']['policy']>('equal')
  const lab = useData<LabView>(`/api/lab${policy === 'equal' ? '' : `?policy=${policy}`}`, ['action', 'nav', 'profile'])
  const research = useData<Research>(study ? '/api/lab/research' : null)
  const report = useAction(async () => {
    const [certs, r] = await Promise.all([api<LabCertificates>('GET', '/api/lab/certificates'), api<Research>('GET', '/api/lab/research')])
    const doc = { kind: 'QED Portfolio lab report', generatedAt: new Date().toISOString(), note: `Past results after the stated costs, your own books and modelled figures, labelled apart. ${NO_FORECAST} Nothing here is advice. Money is in paise (INR) unless a field says otherwise.`, lab: lab.data, certificates: certs, research: { label: r.label, caveat: r.caveat, source: r.source, data: r.data, strategies: r.core.strategies, more: r.r13 ?? null, household: r.household } }
    const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }))
    const a = document.createElement('a'); a.href = url; a.download = `qed-portfolio-report-${new Date().toISOString().slice(0, 10)}.json`; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })
  // the head and the three plain facts are drawn before any data arrives (DESIGN.md M11)
  return (
    <div className="lb-page">
      <header className="page-head lb-head">
        <div>
          <Crumb to="/holdings?tab=research">Research</Crumb>
          <h1>Portfolio lab.<span className="dim"> Past results, not predictions.</span></h1>
          <p>Ways to choose shares, compared on the same past prices, after costs.</p>
        </div>
      </header>
      <GrowParts />
      <ul className="lb-plain" aria-label="Read this first">
        <li><b>Past results.</b> What happened on recorded prices, after the costs stated.</li>
        <li><b>No forecasts.</b> {NO_FORECAST}</li>
        <li><b>Not an order, not advice.</b> Nothing changes until you sign it. QED is not a registered investment adviser.</li>
      </ul>
      {!lab.data ? (lab.error ? <Problem error={lab.error} /> : <p className="loading-line" aria-busy="true">Reading your books and the recorded prices…</p>) : (<>
        <section className="panel lb-compare" aria-labelledby="h-compare">
          <div className="panel-head lb-compare-head">
            <h2 id="h-compare">Strategies, compared</h2>
            <div className="seg lb-views" role="group" aria-label="Which record">
              <button type="button" aria-pressed={!study} onClick={() => navigate('/holdings/lab', true)}>Your funds</button>
              <button type="button" aria-pressed={study} onClick={() => navigate('/holdings/lab?view=study', true)}>54-year US study</button>
            </div>
          </div>
          {study ? <StudyView r={research.data} error={research.error} /> : <Recorded e={lab.data.evaluation} />}
        </section>
        <Mix v={lab.data} policy={policy} setPolicy={setPolicy} />
        <nav className="lb-acts" aria-label="More in the lab">
          <Link to="/holdings/lab/stress" className="btn">What if this happened?</Link>
          <Link to="/holdings/lab?view=method" className="btn quiet"><BookOpen aria-hidden="true" />How this lab works</Link>
          <Btn tone="quiet" busy={report.busy} onClick={() => void report.run()}><Download aria-hidden="true" />Download the report</Btn>
        </nav>
        {report.error ? <Problem error={report.error} /> : null}
      </>)}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ the mix
function Mix({ v, policy, setPolicy }: { v: LabView; policy: LabView['allocation']['policy']; setPolicy: (p: LabView['allocation']['policy']) => void }) {
  const a = v.allocation
  const propose = useAction(async () => { const r = await api<{ programId: string }>('POST', '/api/lab/proposals/rebalance', { policy }); navigate(`/instructions/${r.programId}`) })
  const band = a.bandBps / 100
  const few = a.legs.length < 2
  return (
    <section className="panel lb-mix" aria-labelledby="h-mix">
      <div className="panel-head"><h2 id="h-mix"><Scale aria-hidden="true" />Your mix</h2><Chip kind="books" /></div>
      <div className="lb-mix-grid">
        <div className="lb-mix-now">
          {few ? <>
            <p className="lb-lead">{policy === 'equal' ? 'Nothing to balance yet' : `No ${policy === 'minvar' ? 'minimum-variance' : 'risk-parity'} mix to propose`}</p>
            <p className="lb-sub">{a.why}</p>
            <Link to="/holdings?tab=trade#ticket" className="btn">Buy or sell</Link>
          </> : <>
            <p className={`lb-lead ${a.outside ? 'out' : ''}`}>{a.outside ? `${(a.drift * 100).toFixed(1)} points out of balance` : `Within the ${band}-point band`}</p>
            <ul className="lb-legs">
              {a.legs.map((l) => (
                <li key={l.instrumentId}>
                  <div className="lb-leg-row"><span className="lb-leg-name">{l.name}</span><span className="lb-leg-fig">{pct(l.weight)} <span className="muted">of {pct(l.target, 0)}</span></span></div>
                  <div className="lb-bar" role="img" aria-label={`${l.name}: ${pct(l.weight)} now, ${pct(l.target, 0)} target, band ${pct(Math.max(0, l.target - band / 100), 0)} to ${pct(l.target + band / 100, 0)}`}>
                    <span className="lb-band" style={{ left: `${Math.max(0, l.target - band / 100) * 100}%`, width: `${(Math.min(1, l.target + band / 100) - Math.max(0, l.target - band / 100)) * 100}%` }} />
                    <span className={`lb-fill ${Math.abs(l.drift) > band / 100 ? 'out' : ''}`} style={{ width: `${l.weight * 100}%` }} />
                    <span className="lb-target" style={{ left: `${l.target * 100}%` }} />
                  </div>
                  <p className="lb-leg-sub">{fmt.inr(l.value)}{l.trade !== 0 && a.outside ? `; ${l.trade > 0 ? 'buy' : 'sell'} about ${fmt.inr(Math.abs(l.trade))}` : ''}</p>
                </li>
              ))}
            </ul>
            <p className="lb-key"><span className="lb-key-fill" aria-hidden="true" />share now <span className="lb-key-band" aria-hidden="true" />the band <span className="lb-key-target" aria-hidden="true" />the target share</p>
          </>}
        </div>
        <div className="lb-mix-do">
          <div className="lb-policy">
            <Field label="How the shares are chosen">
              {(p) => <select {...p} className="input" value={policy} onChange={(e) => setPolicy(e.target.value as typeof policy)}>
                <option value="equal">Equal shares (1/N)</option>
                <option value="riskparity">Risk parity: each investment adds the same risk</option>
                <option value="minvar">Minimum variance, long only</option>
              </select>}
            </Field>
          </div>
          {few ? null : <div className="lb-propose">
            <Btn tone="fill" busy={propose.busy} disabled={!a.proposable} onClick={() => void propose.run()}><FileSignature aria-hidden="true" />Propose this mix as an instruction</Btn>
            <p className="lb-note">{a.proposable ? 'A draft you read and sign with your passkey. Nothing trades until you sign, and it asks before every run.' : a.why}</p>
            {a.existing.length ? <p className="lb-note">{a.existing.map((e) => <Link key={e.id} to={`/instructions/${e.id}`}>{e.title} ({e.state})</Link>)}</p> : null}
            <Problem error={propose.error} />
          </div>}
        </div>
      </div>
      {few ? null : <More summary={a.outside ? 'What rebalancing would do, and the evidence' : 'The rule and its evidence'}>{() => <>
        <p className="lb-note">{a.policyText}, traded back only when a share drifts more than {band} percentage points. In the 54-year study such a band cut trading by about two thirds at the same return for risk.{a.evidence ? ' A calculation by QED, not advice.' : ''}</p>
        {a.evidence ? (
          <div className="lb-evidence" aria-label="The evidence for this mix">
            <h3>The evidence for this mix <Chip kind="simulation">Calculated now, from recorded values</Chip></h3>
            <ul className="lb-notes">
              <li><b>Solve:</b> {a.evidence.method}. From {a.evidence.window.observations} daily returns, {a.evidence.window.from} to {a.evidence.window.to}, covariance shrunk by {(a.evidence.shrinkage * 100).toFixed(0)}%. Its own optimality check {a.evidence.certified ? 'passed' : 'did NOT pass'} ({Object.entries(a.evidence.certificate).map(([k, x]) => `${k} ${x.toExponential(1)}`).join(', ')}).</li>
              <li><b>Out of sample, your investments:</b> {a.evidence.outOfSample.text}</li>
              <li><b>The study:</b> {a.evidence.study.text} <Chip kind="research" /></li>
              {a.evidence.caveats.map((c) => <li key={c}>{c}</li>)}
            </ul>
          </div>
        ) : null}
        {a.outside ? (
          <div className="lb-trades">
            <h3>What rebalancing today would do</h3>
            <div className="lb-scroll" tabIndex={0} role="region" aria-label="Trades and their tax and fees">
              <table className="ledger lb-table">
                <thead><tr><th scope="col">Trade</th><th scope="col" className="num">Amount</th><th scope="col" className="num">Gain realised</th><th scope="col" className="num">Tax (modelled)</th><th scope="col" className="num">Fees</th></tr></thead>
                <tbody>{a.trades.map((t) => <tr key={t.instrumentId}><th scope="row">{t.side === 'sell' ? 'Sell' : 'Buy'} {t.name}<span className="sub">{t.taxNote}</span></th><td className="num">{fmt.inr(t.amount)}</td><td className="num">{t.side === 'sell' ? fmt.signed(t.realisedGain, false) : '—'}</td><td className="num">{fmt.inr(t.tax)}</td><td className="num">{fmt.inr(t.fee, true)}<span className="sub">{t.feeNote}</span></td></tr>)}</tbody>
                <tfoot><tr><th scope="row">Total</th><td /><td /><td className="num">{fmt.inr(a.taxTotal)}</td><td className="num">{fmt.inr(a.feeTotal, true)}</td></tr></tfoot>
              </table>
            </div>
            {a.tdsTotal ? <p className="lb-note">{fmt.inr(a.tdsTotal, true)} would also be deducted at source on the digital-asset sale (1%, credited against your tax).</p> : null}
            {a.newMoney ? <p className="lb-note">{a.newMoney.months !== null ? `Your instruction${a.newMoney.programs.length === 1 ? '' : 's'} (${a.newMoney.programs.join(', ')}) invest about ${fmt.inr(a.newMoney.monthly)} a month. Pointed at what is under its share, that money would close the ${fmt.inr(a.newMoney.gap)} gap in about ${a.newMoney.months} month${a.newMoney.months === 1 ? '' : 's'} without selling anything, and so without tax.` : 'Your investing instructions put nothing in each month, so only selling would close the gap.'}</p> : null}
          </div>
        ) : null}
      </>}</More>}
    </section>
  )
}

/** What QED can promise (the certificates), on the report page: each promise is checked; a model is never called a guarantee. */
function Promises() {
  const [declared, setDeclared] = useState(false)
  const certs = useData<LabCertificates>(`/api/lab/certificates${declared ? '?declared=1' : ''}`, ['action', 'profile'])
  return (
    <section className="panel lb-certs" aria-labelledby="h-certs">
      <div className="panel-head"><h2 id="h-certs">What QED can promise about your money</h2><p>Each promise is checked; a model is never called a guarantee</p></div>
      <label className="lb-declare"><input type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} /><span>Every fee and tax I owe in the next 30 days is among my bills. <span className="muted">Your books do not record taxes; without this statement no reserve can be certified.</span></span></label>
      {certs.error ? <Problem error={certs.error} /> : null}
      {certs.data ? <>
        {certs.data.notes.length ? <ul className="lb-notes">{certs.data.notes.map((n, i) => <li key={i}>{n}</li>)}</ul> : null}
        {(['save', 'grow'] as const).map((pillar) => { const list = certs.data!.cases.filter((c) => c.pillar === pillar); return list.length ? (
          <div key={pillar} className="lb-cert-group">
            <h3 className="lb-group-h">{pillar === 'save' ? 'Save: what is due in the next 30 days' : 'Grow: your investments'}</h3>
            {list.map((c) => <CertificateCard key={c.id} title={c.title} plain={c.plain} basis={c.basis} assumptions={c.assumptions} request={c.request} outcome={c.outcome} />)}
          </div>) : null })}
      </> : <p className="loading-line" aria-busy="true">Checking each promise…</p>}
    </section>
  )
}

// ------------------------------------------------------------------------------------------------ the walk-forward
/** Each line keeps its own colour and its own dash, so the lines can be told apart without colour. */
const LINES: { color: string; dash: string; width: number }[] = [
  { color: 'var(--c1)', dash: '', width: 2.4 }, { color: 'var(--c2)', dash: '7 4', width: 1.7 }, { color: 'var(--c5)', dash: '', width: 1.7 },
  { color: 'var(--c4)', dash: '2 3', width: 1.9 }, { color: 'var(--c3)', dash: '9 3 2 3', width: 1.6 },
]
function Growth({ series, labels, title, unit }: { series: { id: string; label: string; path: number[] }[]; labels: [string, string]; title: string; unit: string }) {
  const [box, width] = useWidth()
  const W = Math.max(280, width || 640), H = W < 520 ? 180 : 220, P = { l: 46, r: 12, t: 12, b: 26 }
  const n = Math.max(...series.map((s) => s.path.length))
  const all = series.flatMap((s) => s.path)
  const lo = Math.log(Math.min(1, ...all)), hi = Math.log(Math.max(1, ...all))
  const x = (i: number) => P.l + (i / Math.max(1, n - 1)) * (W - P.l - P.r)
  const y = (v: number) => P.t + (1 - (Math.log(v) - lo) / Math.max(1e-9, hi - lo)) * (H - P.t - P.b)
  const ticks = [1, Math.exp(hi), Math.exp(lo)].filter((v, i, a) => a.slice(0, i).every((u) => Math.abs(y(u) - y(v)) > 16))
  const L = (k: number) => LINES[k % LINES.length]!
  return (
    <figure className="lb-chart" ref={box}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}: ${series.map((s) => `${s.label} ends at ${s.path[s.path.length - 1]!.toFixed(2)}`).join('; ')}`}>
        {ticks.map((t) => <g key={t}><line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} className="lb-grid" /><text x={P.l - 6} y={y(t) + 4} className="lb-axis" textAnchor="end">{t.toFixed(2)}</text></g>)}
        {series.map((s, k) => <polyline key={s.id} fill="none" stroke={L(k).color} strokeWidth={L(k).width} strokeDasharray={L(k).dash || undefined} strokeLinejoin="round" points={s.path.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} />)}
        <text x={P.l} y={H - 6} className="lb-axis">{labels[0]}</text><text x={W - P.r} y={H - 6} className="lb-axis" textAnchor="end">{labels[1]}</text>
      </svg>
      <figcaption><span className="lb-legend">{series.map((s, k) => <span key={s.id}><svg className="lb-swatch" viewBox="0 0 22 6" aria-hidden="true"><line x1="0" x2="22" y1="3" y2="3" stroke={L(k).color} strokeWidth={L(k).width + 0.6} strokeDasharray={L(k).dash || undefined} /></svg>{s.label}</span>)}</span><span className="muted">{unit}; a logarithmic scale, so equal steps are equal percentage changes.</span></figcaption>
    </figure>
  )
}

// ------------------------------------------------------------------------------------------------ the comparison
/** One strategy's plain sentence, then its technical name. */
const Named = ({ a, fallback }: { a: StrategyAbout | undefined; fallback: string }) => a ? <span className="lb-sum"><span className="lb-plain-s">{a.plain}</span><span className="lb-tech">{a.technical}</span></span> : <>{fallback}</>

function AboutList({ items, h }: { items: { id: string; about: StrategyAbout | undefined; holds: { name: string; weight: number }[]; defect?: string | undefined }[]; h: string }) {
  return (
    <div className="lb-about">
      <h4 className="lb-h3">{h}</h4>
      <ul className="lb-about-list">{items.filter((x) => x.about).map((x) => (
        <li key={x.id}><details className="disclose">
          <summary><span className="lb-sum"><span className="lb-plain-s">{x.about!.plain}</span><span className="lb-tech">{x.about!.technical}</span></span></summary>
          <dl className="lb-dl">
            <div><dt>Holds now</dt><dd>{x.holds.length ? x.holds.map((w) => `${w.name} ${pct(w.weight, 1)}`).join('; ') : 'n/a'}</dd></div>
            <div><dt>What it aims for</dt><dd>{x.about!.optimises}</dd></div>
            <div><dt>Risks</dt><dd>{x.about!.risks}</dd></div>
            <div><dt>Costs</dt><dd>{x.about!.costs}</dd></div>
            <div><dt>Why it is here</dt><dd>{x.about!.why}</dd></div>
            {x.defect ? <div><dt>A known fault</dt><dd>{x.defect}</dd></div> : null}
          </dl>
        </details></li>))}</ul>
    </div>
  )
}

/** The strategies on the prices this app recorded: one chart, then one card each (its idea, what it holds, the same four past figures). */
function Recorded({ e }: { e: LabEvaluation | { error: string; source: string } }) {
  if ('error' in e) return (
    <div className="lb-view">
      <p className="lb-sub">Not enough recorded prices to compare strategies: {e.error}</p><p className="lb-note">Source: {e.source}.</p>
    </div>
  )
  const short = (id: string) => (e.assets.find((a) => a.id === id)?.name ?? id).replace(/ \(.*\)$/, '')
  const hue = (id: string) => `var(--c${(Math.max(0, e.assets.findIndex((a) => a.id === id)) % 5) + 1})`
  const from = fmt.isoDay(`${e.months[0]}-01`).replace(/^1 /, ''), to = fmt.isoDay(`${e.months[e.months.length - 1]}-01`).replace(/^1 /, '')
  const L = (k: number) => LINES[k % LINES.length]!
  return (
    <div className="lb-view">
      <p className="lb-meta"><Chip kind="simulation">{e.synthetic ? 'Generated prices' : 'Past, after costs'}</Chip> {e.assets.length} funds, in rupees, {from} to {to}.</p>
      <p className="lb-lead-s">{e.verdict}</p>
      <Growth series={e.strategies.map((s) => ({ id: s.id, label: s.about?.technical ?? s.label, path: s.path }))} labels={[e.months[0]!, e.months[e.months.length - 1]!]} title="Growth of 1 rupee, after costs" unit="Growth of 1 rupee, after costs" />
      <ol className="lb-cards" aria-label="Each strategy">{e.strategies.map((s: LabStrategy, k) => {
        const holds = Object.entries(s.weightsLast).filter(([, w]) => w > 5e-4).sort((x, y) => y[1] - x[1])
        return (
          <li key={s.id} className="lb-card">
            <h3><svg className="lb-swatch" viewBox="0 0 22 6" aria-hidden="true"><line x1="0" x2="22" y1="3" y2="3" stroke={L(k).color} strokeWidth={L(k).width + 0.6} strokeDasharray={L(k).dash || undefined} /></svg>{s.about?.technical ?? s.label}</h3>
            <p className="lb-card-p">{s.about?.plain ?? ''}</p>
            <div className="lb-alloc" role="img" aria-label={`Holds now: ${holds.map(([id, w]) => `${short(id)} ${pct(w, 0)}`).join('; ') || 'nothing'}`}>{holds.map(([id, w]) => <i key={id} style={{ width: `${(w * 100).toFixed(2)}%`, background: hue(id) }} />)}</div>
            <ul className="lb-alloc-l">{holds.map(([id, w]) => <li key={id}><i style={{ background: hue(id) }} aria-hidden="true" /><span>{short(id)}</span><b>{pct(w, 0)}</b></li>)}</ul>
            <dl className="lb-card-f">
              <div><dt>Growth a year</dt><dd>{pct(s.metrics.cagr)}</dd></div>
              <div><dt>Worst fall</dt><dd>{pct(s.metrics.maxDD)}</dd></div>
              <div><dt>Worst month</dt><dd>{pct(s.metrics.worstMonth)}</dd></div>
              <div><dt>Return for risk</dt><dd>{num(s.metrics.sharpe)}</dd></div>
            </dl>
            <p className="lb-card-vs">{!s.vsEW ? 'The benchmark' : s.vsEW.tooShort ? '' : `${signed(s.vsEW.diff)} against equal shares: ${s.vsEW.detectable ? 'a difference beyond chance' : 'no detectable difference'}`}</p>
          </li>
        )
      })}</ol>
      <div className="lb-more">
        {e.leftOut?.length ? <More summary={`${e.leftOut.length} strategies left out, and why`}>{() => <ul className="lb-notes">{e.leftOut!.map((x) => <li key={x.id}><b>{x.plain}</b> ({x.technical}). {x.why}</li>)}</ul>}</More> : null}
        <More summary="How they were tested">{() => <>
          <p className="lb-note">Each month's shares were decided only from the {e.lookbackDays} days before it. Source: {e.source}. Return for risk is the Sharpe ratio.</p>
          <AboutList h="Each strategy: what it aims for, and why it is here" items={e.strategies.map((s: LabStrategy) => ({ id: s.id, about: s.about, holds: Object.entries(s.weightsLast).filter(([, w]) => w > 5e-4).map(([id, weight]) => ({ name: short(id), weight })) }))} />
          <p className="lb-note"><Link to="/holdings/lab?view=method">The full method, and where every figure comes from</Link></p>
        </>}</More>
        <More summary="Costs">{() => <p className="lb-note">{e.costs.note}</p>}</More>
        <More summary="Caveats">{() => <ul className="lb-notes">
          <li>{e.historical ?? (e.synthetic ? 'Generated prices: this shows the method, not markets.' : 'Historical, after costs.')}</li>
          {e.strategies.filter((s) => s.about).map((s) => <li key={s.id}><b>{s.about!.technical}:</b> {s.about!.risks}</li>)}
        </ul>}</More>
      </div>
    </div>
  )
}

function StudyView({ r, error }: { r: Research | null; error: { message: string } | null }) {
  const recomputed = useMemo(() => {
    if (!r) return null
    const keep = ['EW', 'B6040', 'RP_LW', 'MINV_LW', 'VW_MKT']
    return keep.map((id) => {
      let v = 1; const path: number[] = []
      for (const x of r.net.series[id] ?? []) { v *= 1 + x; path.push(v) }
      const cagr = Math.pow(v, 12 / path.length) - 1
      const table = r.core.strategies.find((s) => s.id === id)!
      return { id, label: table.about?.technical ?? table.label, path, cagr, tableCagr: table.cagr }
    })
  }, [r])
  if (!r) return <section className="lb-view lb-study" aria-labelledby="h-study"><div className="lb-view-head"><h3 id="h-study" className="lb-view-h">The 54-year study</h3><Chip kind="research" /></div>{error ? <Note tone="void">{error.message}</Note> : <p className="loading-line" aria-busy="true">Reading the recorded study…</p>}</section>
  const all = [...r.core.strategies, ...(r.r13?.strategies ?? [])]
  const ew = r.core.strategies.find((s) => s.id === 'EW')!
  const better = all.filter((s) => s.vsEW && s.vsEW.pFwer < 0.05 && s.vsEW.diff > 0), worse = all.filter((s) => s.vsEW && s.vsEW.pFwer < 0.05 && s.vsEW.diff < 0)
  const agree = recomputed!.every((x) => Math.abs(x.cagr - x.tableCagr) < 5e-5)
  const hh = (run: string) => r.household.find((h) => h.run === run)
  return (
    <section className="lb-view lb-study" aria-labelledby="h-study">
      <div className="lb-view-head"><h3 id="h-study" className="lb-view-h">The 54-year study: nothing beat equal shares after costs</h3><Chip kind="research" /></div>
      <p className="lb-meta">Eleven US investments (ten industry groups and a 10-year Treasury), in dollars, {r.core.from} to {r.core.to}; public data from the Kenneth French library, the Federal Reserve and the BIS. Not your funds or your currency.</p>
      <p className="lb-lead-s">Over {r.core.months} months, after trading costs, {better.length ? `${better.map((s) => s.about?.technical ?? s.label).join(' and ')} had a return for risk detectably better than equal shares'` : `none of the ${all.length - 1} strategies tried had a return for risk detectably better than equal shares'`} {num(ew.sharpe, 2)}.{worse.length ? ` ${worse.length === 1 ? 'One' : worse.length} did detectably worse: ${worse.map((s) => s.about?.technical ?? s.label).join(', ')}.` : ''}</p>
      <Growth series={recomputed!.map((x) => ({ id: x.id, label: x.label, path: x.path }))} labels={[r.core.from, r.core.to]} title="Growth of 1 dollar in the study, after costs" unit="Growth of 1 dollar, after costs, recomputed here from the study's monthly returns" />
      <p className="lb-note">{agree ? 'Recomputed in your browser from the recorded monthly returns, each line agrees with the study\'s own table.' : 'Recomputed in your browser, a line differs from the study\'s table: the recorded series and the table disagree.'} Historical, after costs. {NO_FORECAST}</p>
      <div className="lb-scroll" tabIndex={0} role="region" aria-label="The study's strategies against equal shares">
        <table className="ledger lb-table">
          <thead><tr><th scope="col">Strategy</th><th scope="col" className="num">Growth a year</th><th scope="col" className="num">Worst fall</th><th scope="col" className="num">Return for risk (Sharpe)</th><th scope="col" className="num">Against equal shares</th><th scope="col" className="num">Cost a year</th></tr></thead>
          <tbody>{all.map((s) => <tr key={`${s.run ?? 'R11'}-${s.id}`}><th scope="row"><Named a={s.about} fallback={s.label} />{s.defect ? <span className="sub">Known fault in this run: see below.</span> : null}</th><td className="num">{pct(s.cagr)}</td><td className="num">{pct(s.maxDD)}</td><td className="num">{num(s.sharpe, 2)}</td><td className="num">{s.vsEW ? <>{signed(s.vsEW.diff)}<span className="sub">{s.vsEW.pFwer < 0.05 ? 'a difference beyond chance' : 'no detectable difference'}</span></> : 'the benchmark'}</td><td className="num">{pct(s.costDrag, 2)}</td></tr>)}</tbody>
        </table>
      </div>
      <div className="lb-more">
        <More summary="Each strategy: what it held at the end, aims for, risks and costs">{() => <AboutList h="Each strategy" items={all.map((s) => ({ id: `${s.run ?? 'R11'}-${s.id}`, about: s.about, holds: s.weightsLast ?? [], defect: s.defect }))} />}</More>
        <More summary="For a taxed rupee household, tax mattered more than the method">{() => <>
          <p className="lb-note">A made-up household, 2001 to 2026, with rupee and dollar bills (every one paid), 20% capital-gains tax and fund fees.</p>
      <div className="lb-scroll" tabIndex={0} role="region" aria-label="The taxed household">
        <table className="ledger lb-table compact">
          <thead><tr><th scope="col">How the growth part was run</th><th scope="col" className="num">Worth at the end</th><th scope="col" className="num">Tax paid</th></tr></thead>
          <tbody>{([['EW', 'Equal shares, rebalanced monthly'], ['EW_BAND5', 'Equal shares, only past a 5-point drift'], ['VW_MKT', 'The market, held'], ['RP_LW', 'Risk parity, monthly']] as const).map(([run, label]) => { const h = hh(run); return h ? <tr key={run}><th scope="row">{label}</th><td className="num">{crore(h.liquidation)}</td><td className="num">{crore(h.tax)}</td></tr> : null })}</tbody>
        </table>
      </div>
        </>}</More>
      </div>
    </section>
  )
}

// ------------------------------------------------------------------------------------------------ a dollar liability
function Hedge() {
  const [usd, setUsd] = useState('25000')
  const [due, setDue] = useState(() => new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10))
  const [h, setH] = useState<LabHedge | null>(null)
  const run = useAction(async () => setH(await api<LabHedge>('POST', '/api/lab/hedge', { usd: Number(usd.replace(/[,\s$]/g, '')), due })))
  const fields = (run.error as { fields?: Record<string, string> } | null)?.fields
  return (
    <section className="panel lb-hedge" aria-labelledby="h-hedge">
      <div className="panel-head"><h2 id="h-hedge">A payment due in dollars</h2><span className="lb-chips"><Chip kind="simulation" /><Chip kind="illustration" /></span></div>
      <p className="lb-sub">Tuition or a bill abroad, owed in dollars on a date. Leave the rupees in a liquid fund and convert on the day, and the rupee can fall first; buy dollar Treasury bills that mature in time, and the dollars are there by construction, at the price of the rupee interest you give up.</p>
      <form className="lb-form" onSubmit={(e) => { e.preventDefault(); void run.run() }}>
        <Field label="Dollars owed" error={fields?.usd}>{(p) => <input {...p} className="input" inputMode="decimal" value={usd} onChange={(e) => setUsd(e.target.value)} />}</Field>
        <Field label="Due on" error={fields?.due}>{(p) => <input {...p} className="input" type="date" value={due} onChange={(e) => setDue(e.target.value)} />}</Field>
        <Btn busy={run.busy} type="submit">See the risk and the hedge</Btn>
      </form>
      {run.error && !fields ? <Problem error={run.error} /> : null}
      {h ? (
        <div className="lb-hedge-out">
          <div className="lb-twin">
            <div className="tile">
              <p className="k">Unhedged: rupees set aside now, converted on the day</p>
              {h.unhedged ? <>
                <p className="v">{pct(h.unhedged.pShort, 0)} <span className="muted">of past windows short</span></p>
                <p className="s">Across {h.fx!.windows} windows of {h.days} days on {h.fx!.source} ({fmt.isoDay(h.fx!.from)} to {fmt.isoDay(h.fx!.to)}), with the rupees earning {h.unhedged.growth}: on average {h.unhedged.mean > 0 ? 'short' : 'ahead'} by {pct(Math.abs(h.unhedged.mean))}; the worst 5% of windows short by {pct(h.unhedged.cvar95)}, the worst by {pct(h.unhedged.worst)}.</p>
              </> : <p className="s">{h.notes[0]}</p>}
            </div>
            <div className="tile">
              <p className="k">Hedged by construction: US Treasury bills</p>
              <p className="v">${(h.hedged.costUsd / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
              <p className="s">{h.hedged.lots} bills of $100 face maturing {fmt.isoDay(h.hedged.maturity)}, at most ${(h.hedged.limitPerLot / 100).toFixed(2)} each{h.hedged.costInr !== null ? `; about ${fmt.inr(h.hedged.costInr)} at the reference rate of ${fmt.isoDay(h.fx!.latestDate)} plus a 0.25% spread, an illustration` : ''}. Priced from {h.hedged.rate ? `${h.hedged.rate.source} (${pct(h.hedged.rate.value, 2)}, ${fmt.isoDay(h.hedged.rate.date)})` : 'the R11 study\'s 3-month Treasury yield of 4.32%'}: indicative, not a quote.</p>
            </div>
          </div>
          <CertificateCard title={`USD ${h.usd.toLocaleString('en-US')} due ${fmt.isoDay(h.due)}, from Treasury bills`} basis="illustration" plain="What a hedge by construction would rest on. This app cannot buy Treasury bills or hold dollars at a custodian." outcome={h.certificate} />
          <ul className="lb-notes">{h.notes.slice(h.unhedged ? 0 : 1).map((n, i) => <li key={i}>{n}</li>)}</ul>
        </div>
      ) : null}
      <HedgeStudy />
    </section>
  )
}
function HedgeStudy() {
  const r = useData<Research>('/api/lab/research')
  if (!r.data) return null
  return (
    <div className="lb-hedge-study">
      <h3 className="lb-h3">In the study: USD 25,000 owed by a rupee household, 2001 to 2026 <Chip kind="research" /></h3>
      <div className="lb-scroll" tabIndex={0} role="region" aria-label="The study: a dollar payment owed by a rupee household"><table className="ledger lb-table compact">
        <thead><tr><th scope="col">Owed in</th><th scope="col" className="num">Start months</th><th scope="col" className="num">Short in</th><th scope="col" className="num">On average</th><th scope="col" className="num">Worst 5%</th><th scope="col" className="num">Worst</th></tr></thead>
        <tbody>{r.data.hedging.liability.map((x) => <tr key={x.horizon}><th scope="row">{x.horizon} months</th><td className="num">{x.starts}</td><td className="num">{pct(x.pShort, 0)}</td><td className="num">{x.mean < 0 ? `ahead ${pct(-x.mean)}` : `short ${pct(x.mean)}`}</td><td className="num">short {pct(x.cvar95)}</td><td className="num">short {pct(x.worst)}</td></tr>)}</tbody>
      </table></div>
      <p className="lb-note">Not hedging left a surplus on average (rupee interest outran the rupee's fall) but was short in a quarter to over a third of start months, by up to 18%. Hedging buys certainty at the price of that carry.</p>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ terms
function Terms({ v }: { v: LabView }) {
  return (
    <section className="panel lb-terms" aria-labelledby="h-terms">
      <div className="panel-head"><h2 id="h-terms">Terms and assumptions</h2><p>Each with its status</p></div>
      <ul className="lb-term-list">{v.terms.map((t) => <li key={t.id}><span className={`lb-status ${t.status}`}>{t.status}</span><span>{t.name}<span className="sub">{t.source}</span></span></li>)}</ul>
    </section>
  )
}

// ------------------------------------------------------------------------------------------------ the methodology report
/** How the lab works, in one place (/holdings/lab?view=method): what each label means, the two records, how a strategy is tested,
 *  why there is no forecast, the limits, and where every research figure comes from. */
function Method() {
  const lab = useData<LabView>('/api/lab', ['nav', 'profile'])
  const research = useData<Research>('/api/lab/research')
  const e = lab.data && !('error' in lab.data.evaluation) ? lab.data.evaluation : null
  const r = research.data
  const defects = r ? [...r.core.strategies, ...(r.r13?.strategies ?? [])].filter((s) => s.defect) : []
  return (
    <div className="lb-page lb-method">
      <header className="page-head lb-head">
        <div>
          <h1>How the Portfolio lab works.<span className="dim"> The method behind every figure.</span></h1>
          <p>What each label means, where the prices come from, how a strategy is tested, and why QED shows no forecast.</p>
        </div>
        <nav className="lb-acts" aria-label="Report actions"><Link to="/holdings/lab" className="btn quiet"><ArrowLeft aria-hidden="true" />Back to the Portfolio lab</Link></nav>
      </header>
      <GrowParts />
      <section className="panel" aria-labelledby="h-m-labels">
        <div className="panel-head"><h2 id="h-m-labels">What the labels mean</h2></div>
        <dl className="lb-dl">
          <div><dt><Chip kind="books" /></dt><dd>Your own records: what you hold, owe and have due.</dd></div>
          <div><dt><Chip kind="simulation" /></dt><dd>Worked out now from prices this app recorded, as if a strategy had been followed in the past.</dd></div>
          <div><dt><Chip kind="research" /></dt><dd>A study run once on public data, stored with the fingerprint of every file it came from; not re-run here.</dd></div>
          <div><dt><Chip kind="modelled" /></dt><dd>A figure from rules QED models, such as tax; not verified against the law this session, and not tax advice.</dd></div>
          <div><dt><Chip kind="illustration" /></dt><dd>What something would take, such as buying government bills, which this app cannot do.</dd></div>
        </dl>
      </section>
      <section className="panel" aria-labelledby="h-m-records">
        <div className="panel-head"><h2 id="h-m-records">The two records</h2><p>Never merged into one table</p></div>
        <div className="lb-scroll" tabIndex={0} role="region" aria-label="The two records">
          <table className="ledger lb-table">
            <thead><tr><th scope="col">Record</th><th scope="col">Investments</th><th scope="col">Currency</th><th scope="col">Period</th><th scope="col">Source</th></tr></thead>
            <tbody>
              <tr><th scope="row">Your kind of funds</th><td>{e ? e.assets.map((a) => a.name).join('; ') : 'The growth funds this app lists, and a liquid fund'}</td><td>Rupees</td><td>{e ? `${e.months[0]} to ${e.months[e.months.length - 1]}` : 'As recorded'}</td><td>{e ? e.source : 'Prices this app recorded'}</td></tr>
              <tr><th scope="row">The 54-year study</th><td>Ten US industry groups and a 10-year Treasury</td><td>Dollars</td><td>{r ? `${r.core.from} to ${r.core.to}` : '1972 to 2026'}</td><td>{r ? [...new Set(r.data.map((d) => d.publisher))].join('; ') : 'Public data'}</td></tr>
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel" aria-labelledby="h-m-test">
        <div className="panel-head"><h2 id="h-m-test">How a strategy is tested</h2></div>
        <ul className="lb-notes">
          <li><b>No hindsight.</b> Each month's shares are decided only from prices before that month (a walk-forward). {e ? `Your record: the ${e.lookbackDays} days before each month end.` : ''} The study: the 120 months before.</li>
          <li><b>After costs.</b> {e ? e.costs.note : 'Your record: stamp duty on purchases.'} The study: {r ? `${(r.source.costs.equity * 1e4).toFixed(0)} basis points on shares and ${(r.source.costs.treasury * 1e4).toFixed(0)} on Treasuries for every unit traded` : 'its stated trading costs'}.</li>
          <li><b>Return for risk.</b> The Sharpe ratio: the yearly return above cash for each unit of ups and downs. Cash is {e ? e.rf : 'the liquid fund'} in your record, US bills in the study.</li>
          <li><b>Chance counted.</b> A difference from equal shares is called real only with 36 months or more, and only if it survives every comparison made together (Bonferroni in your record; a family-wise bootstrap in the study). Intervals come from a block bootstrap of paired months (block 3, 1,000 draws, seed 20261124).</li>
          <li><b>Fixed in advance.</b> The study's design was frozen before its first full run{r ? ` (${r.source.preregistration.split(' ')[0]})` : ''}; every later change is recorded beside it.</li>
        </ul>
      </section>
      <section className="panel" aria-labelledby="h-m-forecast">
        <div className="panel-head"><h2 id="h-m-forecast">Why there is no forecast</h2></div>
        <p className="lb-lead-s">{NO_FORECAST}</p>
        <ul className="lb-notes">
          <li>On a century of US market data (1926 to 2026), two US portfolios from 1972 and the US market in rupees, forecasting methods (an economic regression, with and without a floor on its forecast, a volatility model and a machine-learning model) were tested against simple rules, the plain past average among them, one and five years ahead, on years they had never seen.</li>
          <li>None beat the past average in both test periods. At five years, no range was right as often as it claimed: in one period far too narrow, in the next far too wide.</li>
          <li>The funds in a QED household have under 14 years of published prices: too few independent years to check any forecast of them.</li>
          <li>The full record: docs/research/qed-quant-finance/20261129-forecasting-go-no-go.md, with the code and every forecast in experiments/r15-forecast.</li>
        </ul>
      </section>
      <section className="panel" aria-labelledby="h-m-limits">
        <div className="panel-head"><h2 id="h-m-limits">Limits</h2></div>
        <ul className="lb-notes">
          <li>Not advice: the lab shows evidence and works out what a choice would do. QED holds no investment adviser or portfolio manager registration.</li>
          <li>It trades nothing. A mix becomes a draft instruction you sign, and each run asks you first.</li>
          <li>It cannot buy government securities or Treasury bills, or hold dollars at a custodian; those appear only as illustrations.</li>
          {r?.risk.worst.length ? <li>A risk model's limit is an estimate, never a guarantee: in the study the worst months lost {r.risk.worst.map((w) => `${pct(w.loss, 0)} (${w.month}, ${num(w.multiple, 1)} times the model's estimate)`).join(', ')}.</li> : null}
          {defects.map((s) => <li key={s.id}><b>{s.about?.technical ?? s.label}:</b> {s.defect}</li>)}
        </ul>
      </section>
      <section className="panel" aria-labelledby="h-m-files">
        <div className="panel-head"><h2 id="h-m-files">Where every research figure comes from</h2>{r ? <p>{r.source.files.length} files, {r.data.length} data sources</p> : null}</div>
        {research.error ? <Note tone="void">{research.error.message}</Note> : !r ? <p className="loading-line" aria-busy="true">Reading the recorded study…</p> : <>
          <p className="lb-note">{r.source.note}; code and outputs in {r.source.experiment}{r.r13 ? ` and ${r.r13.experiment} (${r.r13.note})` : ''}. Seed {r.source.seed}; {r.source.window}-month estimation window.</p>
          <ul className="lb-files">{r.source.files.map((f) => <li key={f.path}><code>{f.path}</code><span className="muted"> SHA-256 {f.sha256.slice(0, 16)}…</span></li>)}</ul>
          <ul className="lb-files">{r.data.map((d) => <li key={d.key}>{d.publisher}<span className="muted">, read {d.accessed.slice(0, 10)}, SHA-256 {d.sha256.slice(0, 16)}…{d.usedInRun ? '' : ' (not this run\'s copy)'}</span></li>)}</ul>
        </>}
      </section>
      <Promises />
      <Hedge />
      {lab.data ? <Terms v={lab.data} /> : null}
    </div>
  )
}
