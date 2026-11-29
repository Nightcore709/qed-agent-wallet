/**
 * The recorded demonstration (R15, section 9 of the owner's 28 November directive), as a visitor reads it: first what it means for
 * the money (one sentence and four figures), then the six steps in order, each one line with where it comes from and a way to open
 * its evidence, then the separate layer on the local test chain. Everything comes from one file, evidence/demo-rent-friday/demo.json
 * (GET /api/judge/demo, readable without signing in), and the sentences are worked out from its figures by shared/judge.ts demoWords.
 * The page is a replay of that recording: it moves nothing, and each evidence case it opens is fetched as recorded and has its hashes
 * recomputed in this browser.
 */
import { Check, X } from 'lucide-react'
import { useState } from 'react'
import { DEMO_LAYERS, DEMO_PROVENANCE_SAYS, type DemoChainStep, type DemoRecord, type DemoStep, demoWords, PROVENANCE, type Provenance } from '../../shared/judge.ts'
import { inrExact } from '../../shared/money.ts'
import { api, useData } from '../lib/core.ts'
import { Btn, Note, Problem } from '../ui/kit.tsx'
import { type Case, checkHashes } from './Evidence.tsx'

export function ProvTag({ p }: { p: Provenance }) {
  return <span className={`jg-tag jg-tag-${p}`}>{PROVENANCE[p].word}</span>
}

const day = (iso: string): string => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })

/** One recorded case: a button that fetches it as recorded and recomputes every hash here. */
function CaseCheck({ id, label }: { id: string; label: string }) {
  const [state, setState] = useState<'idle' | 'loading' | { ok: boolean; parts: number; failing: string[] } | string>('idle')
  const run = async (): Promise<void> => {
    setState('loading')
    try { const c = await api<Case>('GET', `/api/judge/demo/cases/${encodeURIComponent(id)}`); const r = checkHashes(c); setState({ ok: r.ok, parts: r.lines.length, failing: r.lines.filter(([, ok]) => !ok).map(([k]) => k) }) }
    catch (e) { setState(e instanceof Error ? e.message : 'It could not be read.') }
  }
  return (
    <div className="jg-case">
      <Btn small busy={state === 'loading'} onClick={() => void run()} aria-label={`Check the evidence here, for: ${label}`}>Check the evidence here</Btn>
      {typeof state === 'string' && state !== 'idle' && state !== 'loading' ? <Note tone="void">{state}</Note> : null}
      {typeof state === 'object' ? (
        <p className={`small ${state.ok ? 'jg-ok' : 'jg-void'}`} role="status">
          {state.ok ? <><Check aria-hidden="true" /> Every hash matches, recomputed in this browser ({state.parts} parts, root included).</> : <><X aria-hidden="true" /> Not matching: {state.failing.join(', ')}.</>}
          {' '}<span className="muted code">{id}</span>
        </p>
      ) : null}
    </div>
  )
}

function StepCard({ s, d }: { s: DemoStep; d: DemoRecord }) {
  const layer = DEMO_LAYERS[s.layer]
  const w = demoWords(d)
  return (
    <li className="jg-st is-done">
      <span className="jg-node" aria-hidden="true">{s.n}</span>
      <section className="panel jg-card jg-demo-step" aria-labelledby={`jgd-${s.key}`}>
        <header className="jg-card-head">
          <p className="jg-step">Step {s.n} of 6</p>
          <h3 id={`jgd-${s.key}`}>{s.title}</h3>
          <div className="jg-tags"><span className="jg-tag jg-tag-layer">{layer.word}</span><ProvTag p={s.provenance} /></div>
        </header>
        <p className="jg-finding">{s.line}</p>
        <details className="jg-expert jg-step-detail"><summary>Details of this step</summary>
        {s.key === 'check' ? <div className="jg-two"><p className="jg-answer">{w.finding}</p><p className="small">{w.checksInWords.permitted}</p><p className="small">{w.floorRule}</p>
          <ul className="jg-two-list">{d.figures.filter((f) => f.screen && f.definition && f.id !== 'mustStay').map((f) => <li key={f.id} className="tile"><p className="jg-two-fig"><strong>{f.label}</strong> {inrExact(BigInt(f.paise))}</p><p className="small">&ldquo;{f.definition}&rdquo;</p><p className="small muted">Shown on {f.screen}</p></li>)}</ul></div> : null}
        {s.key === 'refused' ? <p className="small">{w.checksInWords.refused}</p> : null}
        {s.key === 'check' ? <Checks title="The engine's checks, each from the record" checks={d.permitted.checks} /> : null}
        {s.key === 'refused' ? <Checks title="The engine's checks on the larger amount" checks={d.refused.checks} deciding={d.refused.deciding.name} /> : null}
        {s.caseId ? <CaseCheck id={s.caseId} label={s.title} /> : null}
        {s.clockMoved ? <p className="small muted">Time of this step: {new Date(s.at).toLocaleString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })} IST, on the recording stack’s clock after it was moved forward to publish the NAV day’s value (a test stack allows that; a real one does not).</p> : null}
        <p className="small muted">{layer.says}{s.provenance === 'reproduced' ? '' : ` ${DEMO_PROVENANCE_SAYS[s.provenance]}`}</p>
        </details>
      </section>
    </li>
  )
}

function Checks({ title, checks, deciding }: { title: string; checks: { name: string; pass: boolean; detail: string }[]; deciding?: string }) {
  const first = deciding ? checks.filter((c) => c.name === deciding) : checks.slice(0, 0)
  return (
    <details className="jg-expert" open={!!deciding}>
      <summary>{title}</summary>
      <ul className="jg-checks">{[...first, ...checks.filter((c) => c.name !== deciding)].map((c) => (
        <li key={c.name} className={c.pass ? 'pass' : 'fail'}><span className="mark" aria-hidden="true">{c.pass ? <Check /> : <X />}</span>
          <span><span className="sr">{c.pass ? 'Passed: ' : 'Failed: '}</span><strong>{c.name}</strong>{c.name === deciding ? <span className="muted">, the one that decided</span> : null}<span className="jg-check-detail">{c.detail}</span></span></li>
      ))}</ul>
    </details>
  )
}

function ChainCard({ s }: { s: DemoChainStep }) {
  return (
    <li className="jg-demo-chain-step">
      <h4>{s.title}</h4>
      <p className="jg-finding">{s.line}</p>
      <p className="small">{s.outcome === 'executed' ? 'Executed' : 'Refused, nothing sent'}{s.tx ? <> · transaction <span className="code">{s.tx.hash.slice(0, 14)}…</span> in block {s.tx.block}</> : null} · <ProvTag p={s.provenance} /></p>
      <CaseCheck id={s.caseId} label={s.title} />
    </li>
  )
}

/** The whole demonstration. `heading` is the page's own h1 for a visitor, or an h2 inside the signed-in page. */
export function DemoSection({ level = 2 }: { level?: 1 | 2 }) {
  const demo = useData<DemoRecord>('/api/judge/demo')
  const d = demo.data
  const H = level === 1 ? 'h1' : 'h2'
  if (!d) return <section className="panel jg-demo" aria-labelledby="jgd-h" aria-busy={!demo.error}><H id="jgd-h">How QED decides</H>{demo.error ? <><Problem error={demo.error} /><Btn small onClick={demo.reload}>Try again</Btn></> : <p className="loading-line">Reading the recorded demonstration…</p>}</section>
  const w = demoWords(d)
  const instance = d.proposer.isModel ? 'a real model' : 'a scripted test double, not a model'
  return (
    <div className="jg-demo-wrap">
      <section className="panel jg-demo" aria-labelledby="jgd-h">
        <H id="jgd-h">How QED decides</H>
        <p className="jg-demo-scene"><strong>{d.scene}</strong> <span className="muted">&ldquo;{d.question}&rdquo;</span></p>
        <p className="jg-demo-lead">{w.consequence}</p>
        <dl className="jg-figures" aria-label="The four figures">{w.headline.map((f) => <div key={f.id} className={`tile jg-figure${f.id === 'freeToUse' ? ' is-key' : ''}`}><dt>{f.label}</dt><dd>{f.text}</dd><dd className="jg-figure-sub">{f.sub}</dd></div>)}</dl>
        <p className="jg-sum">{w.sumLine}</p>
        <p className="small muted">A replay of a recording made on {day(d.producedAt)} (revision {d.revision.commit?.slice(0, 7) ?? 'unrecorded'}{d.revision.dirty ? ', with uncommitted changes' : ''}), read from files. Every step marked "Newly reproduced" was produced by QED's own code when the demonstration was recorded and is replayed here; nothing on this page is running now and nothing here can move money. The household is invented; its money is paper and its prices are made up. The agent is {instance}.</p>
        <details className="jg-expert"><summary>Where each figure comes from</summary>
          <dl className="kv small">{d.figures.map((f) => <div key={f.id} className="jg-fact"><dt>{f.label} <span className="muted">({f.kind === 'input' ? 'given' : f.kind === 'engine' ? 'read from the engine' : 'worked out'})</span></dt><dd>{inrExact(BigInt(f.paise))}<span className="muted"> · {f.source}</span></dd></div>)}</dl>
          <p className="small">{w.keptLine}</p>
          <p className="small"><strong>{w.plannerOwn}</strong> {w.noIncome}</p>
          <p className="small">The planner was told to expect {inrExact(BigInt(d.planner.assumes.incomeMonthlyPaise))} a month, {d.planner.assumes.incomeLateDays} days late, and to allow for {d.planner.assumes.salariesLost} month lost. {w.noIncome}</p>
          <p className="small">The planner's own parts: {d.planner.mustStayBreakdown.map((x) => `${x.label} ${inrExact(BigInt(x.paise))}`).join(', ')}.</p>
        </details>
      </section>

      <ol className="jg-flow" aria-label="The decision, in six steps">{d.steps.map((s) => <StepCard key={s.key} s={s} d={d} />)}</ol>

      <section className="panel jg-demo-risk" aria-labelledby="jgd-risk"><h3 id="jgd-risk" className="jg-label">Why protecting the rent is not the same as safety</h3><p>{d.riskLine}</p></section>

      <section className="panel jg-demo-chain" aria-labelledby="jgd-chain">
        <div className="panel-head"><h3 id="jgd-chain">The same principle on the local test chain</h3><p><span className="jg-tag jg-tag-layer">{DEMO_LAYERS['local-chain'].word}</span></p></div>
        <p>{d.chain.separateIllustration}</p>
        <p className="small muted">{d.chain.note}</p>
        <p className="small">{d.chain.contractLevel}</p>
        <ol className="jg-demo-chain-list">{d.chain.steps.map((s) => <ChainCard key={s.key} s={s} />)}</ol>
      </section>

      <details className="panel jg-expert jg-demo-cannot"><summary>What this recording cannot prove</summary><ul className="small">{d.cannotProve.map((t, i) => <li key={i}>{t}</li>)}</ul></details>
    </div>
  )
}
