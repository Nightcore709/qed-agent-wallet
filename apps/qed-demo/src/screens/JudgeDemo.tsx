/**
 * The recorded demonstration (R15, section 9 of the owner's 28 November directive), as a visitor reads it: first what it means for
 * the money (one sentence and four figures), then the six steps in order, each one line with where it comes from and a way to open
 * its evidence, then the separate layer on the local test chain. Everything comes from one file, evidence/demo-rent-friday/demo.json
 * (GET /api/judge/demo, readable without signing in), and the sentences are worked out from its figures by shared/judge.ts demoWords.
 * The page is a replay of that recording: it moves nothing, and each evidence case it opens is fetched as recorded and has its hashes
 * recomputed in this browser.
 */
import { Check, ChevronRight, X } from 'lucide-react'
import { useState } from 'react'
import { DEMO_LAYERS, DEMO_PROVENANCE_SAYS, type DemoChainStep, type DemoRecord, type DemoStep, type DemoVoice, demoLabel, demoLayerWord, demoLineWords, demoWords, PROVENANCE, type Provenance, SCRIPTED_AGENT } from '../../shared/judge.ts'
import { inrExact } from '../../shared/money.ts'
import { api, getDisplayZone, keepFigure, navigate, setCsrf, useData, zoneShort } from '../lib/core.ts'
import { Btn, Link, Note, Problem, useAction, useSession } from '../ui/kit.tsx'
import { deviceZone } from '../ui/zone-choice.ts'
import { type Case, checkHashes } from './Evidence.tsx'
import { type BillLike, billStop, TOUR, tourMode, type TourStop } from './judge-view.ts'

export function ProvTag({ p }: { p: Provenance }) {
  return <span className={`jg-tag jg-tag-${p}`}>{PROVENANCE[p].word}</span>
}

/**
 * R17 I-JUDGE: the judge's three-minute tour, at the top of /judge (judge-view.ts TOUR): five things worth seeing, in order, each one
 * tap into the example household at the page that shows it, in the More page's rows (a number, the step, one line). Signed out, a tap
 * opens the example as "Try QED with an example household" does (POST /api/auth/example; a browser already in a live example is
 * given that one again) and then goes to the step's page, so Back returns here; inside the example each step is a plain link, and
 * the bill's leads to the bill itself (billStop). Drawn only where its taps work (tourMode).
 */
export function JudgeTour({ level = 2 }: { level?: 1 | 2 }) {
  const { session, reload } = useSession()
  const mode = tourMode(session as typeof session & { exampleOffered?: boolean; example?: unknown })
  const bills = useData<{ bills: BillLike[] }>(mode === 'example' ? '/api/bills' : null)
  const [going, setGoing] = useState<TourStop['id'] | null>(null)
  const go = useAction(async (stop: TourStop) => {
    setGoing(stop.id)
    setCsrf((await api<{ csrf: string }>('POST', '/api/auth/example', { timeZone: deviceZone() })).csrf)
    const to = stop.id === 'pay' ? billStop((await api<{ bills: BillLike[] }>('GET', '/api/bills')).bills) : stop.to
    // signed in first, then the page: the step's page is drawn in the example, never the sign-in page in between
    await reload()
    navigate(to)
  })
  if (!mode) return null
  const H = level === 1 ? 'h1' : 'h2'
  return (
    <section className="jg-tour" aria-labelledby="jg-tour-h">
      <div className="jg-tour-head"><H id="jg-tour-h">QED in three minutes</H><p>{mode === 'open' ? 'Each step opens the example household at the page that shows it: invented figures, on paper money.' : 'Each step opens the page of this example household that shows it.'}</p></div>
      <ol className="more-list jg-tour-list" aria-label="The tour, in order">
        {TOUR.map((t, i) => {
          const row = <><span className="glyph" aria-hidden="true">{i + 1}</span><span className="more-t"><strong>{t.title}</strong><span className="small muted">{t.says}</span></span><ChevronRight className="more-chev" aria-hidden="true" /></>
          return (
            <li key={t.id}>{mode === 'example'
              ? <Link to={t.id === 'pay' && bills.data ? billStop(bills.data.bills) : t.to} className="more-row">{row}</Link>
              : <a href={t.to} className="more-row" aria-busy={go.busy && going === t.id ? true : undefined} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); if (!go.busy) void go.run(t) }}>{row}</a>}
            </li>
          )
        })}
      </ol>
      {go.busy ? <p className="loading-line" role="status">Opening the example household…</p> : null}
      <Problem error={go.error} />
    </section>
  )
}

// R17 D-c: in the reader's zone (a signed-out reader's is India's, as before)
const day = (iso: string): string => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: getDisplayZone() })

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

function StepCard({ s, d, voice }: { s: DemoStep; d: DemoRecord; voice: DemoVoice }) {
  const layer = DEMO_LAYERS[s.layer]
  // each sentence is worked out in the page's voice (for 'own' it is the record's own line: server/judge-public.test.ts)
  const w = demoWords(d, voice)
  return (
    <li className="jg-st is-done">
      <span className="jg-node" aria-hidden="true">{s.n}</span>
      <section className="panel jg-card jg-demo-step" aria-labelledby={`jgd-${s.key}`}>
        <header className="jg-card-head">
          <p className="jg-step">Step {s.n} of 6</p>
          <h3 id={`jgd-${s.key}`}>{s.title}</h3>
          <div className="jg-tags"><span className="jg-tag jg-tag-layer">{demoLayerWord(s.layer, voice)}</span><ProvTag p={s.provenance} /></div>
        </header>
        <p className="jg-finding">{demoLineWords(w.lines[s.key])}</p>
        <details className="jg-expert jg-step-detail"><summary>Details of this step</summary>
        {s.key === 'check' ? <div className="jg-two"><p className="jg-answer">{w.finding}</p><p className="small">{w.checksInWords.permitted}</p><p className="small">{w.floorRule}</p>
          <ul className="jg-two-list">{d.figures.filter((f) => f.screen && f.definition && f.id !== 'mustStay').map((f) => <li key={f.id} className="tile"><p className="jg-two-fig"><strong>{demoLabel(f.label, voice)}</strong> {inrExact(BigInt(f.paise))}</p><p className="small">&ldquo;{f.definition}&rdquo;</p><p className="small muted">Shown on {f.screen}</p></li>)}</ul></div> : null}
        {s.key === 'refused' ? <p className="small">{w.checksInWords.refused}</p> : null}
        {s.key === 'check' ? <Checks title="The engine's checks, each from the record" checks={d.permitted.checks} /> : null}
        {s.key === 'refused' ? <Checks title="The engine's checks on the larger amount" checks={d.refused.checks} deciding={d.refused.deciding.name} /> : null}
        {s.caseId ? <CaseCheck id={s.caseId} label={s.title} /> : null}
        {s.clockMoved ? <p className="small muted">Time of this step: {new Date(s.at).toLocaleString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: getDisplayZone() })} {zoneShort(new Date(s.at).getTime())}, on the recording stack’s clock after it was moved forward to publish the NAV day’s value (a test stack allows that; a real one does not).</p> : null}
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
          <span><span className="sr">{c.pass ? 'Passed: ' : 'Failed: '}</span><strong>{c.name}</strong>{c.name === deciding ? <span className="muted">, the one that decided</span> : null}<span className="jg-check-detail">{keepFigure(c.detail)}</span></span></li>
      ))}</ul>
    </details>
  )
}

function ChainCard({ s, line }: { s: DemoChainStep; line: string }) {
  return (
    <li className="jg-demo-chain-step">
      <h4>{s.title}</h4>
      <p className="jg-finding">{line}</p>
      <p className="small">{s.outcome === 'executed' ? 'Executed' : 'Refused, nothing sent'}{s.tx ? <> · transaction <span className="code">{s.tx.hash.slice(0, 14)}…</span> in block {s.tx.block}</> : null} · <ProvTag p={s.provenance} /></p>
      <CaseCheck id={s.caseId} label={s.title} />
    </li>
  )
}

/** The whole demonstration. `heading` is the page's own h1 for a visitor, or an h2 inside the signed-in page. */
export function DemoSection({ level = 2, voice = 'own' }: { level?: 1 | 2; voice?: DemoVoice }) {
  const demo = useData<DemoRecord>('/api/judge/demo')
  const d = demo.data
  const H = level === 1 ? 'h1' : 'h2'
  if (!d) return <section className="panel jg-demo" aria-labelledby="jgd-h" aria-busy={!demo.error}><H id="jgd-h">How QED decides</H>{demo.error ? <><Problem error={demo.error} /><Btn small onClick={demo.reload}>Try again</Btn></> : <p className="loading-line">Reading the recorded demonstration…</p>}</section>
  const w = demoWords(d, voice)
  return (
    <div className="jg-demo-wrap">
      <section className="panel jg-demo" aria-labelledby="jgd-h">
        <H id="jgd-h">How QED decides</H>
        <p className="jg-demo-scene">{voice === 'own' ? <strong>{d.scene}</strong> : <><strong>The recorded demonstration household says:</strong> &ldquo;{d.scene}&rdquo;</>} <span className="muted">&ldquo;{d.question}&rdquo;</span></p>
        <p className="jg-demo-lead">{w.consequence}</p>
        <dl className="jg-figures" aria-label="The four figures">{w.headline.map((f) => <div key={f.id} className={`tile jg-figure${f.id === 'freeToUse' ? ' is-key' : ''}`}><dt>{f.label}</dt><dd>{f.text}</dd><dd className="jg-figure-sub">{f.sub}</dd></div>)}</dl>
        <p className="jg-sum">{w.sumLine}</p>
        <p className="small muted">A replay of a recording made on {day(d.producedAt)}, read from files. Every step marked "Newly reproduced" was produced by QED's own code when the demonstration was recorded and is replayed here; nothing on this page is running now and nothing here can move money. The household is invented; its money is paper and its prices are made up. {d.proposer.isModel ? 'The agent is a real model.' : SCRIPTED_AGENT}</p>
        <details className="jg-expert"><summary>Where each figure comes from</summary>
          <dl className="kv small">{d.figures.map((f) => <div key={f.id} className="jg-fact"><dt>{demoLabel(f.label, voice)} <span className="muted">({f.kind === 'input' ? 'given' : f.kind === 'engine' ? 'read from the engine' : 'worked out'})</span></dt><dd>{inrExact(BigInt(f.paise))}<span className="muted"> · {f.source}</span></dd></div>)}</dl>
          <p className="small">{w.keptLine}</p>
          <p className="small"><strong>{w.plannerOwn}</strong> {w.noIncome}</p>
          <p className="small">The planner was told to expect {inrExact(BigInt(d.planner.assumes.incomeMonthlyPaise))} a month, {d.planner.assumes.incomeLateDays} days late, and to allow for {d.planner.assumes.salariesLost} month lost. {w.noIncome}</p>
          <p className="small">The planner's own parts: {d.planner.mustStayBreakdown.map((x) => `${x.label} ${inrExact(BigInt(x.paise))}`).join(', ')}.</p>
        </details>
      </section>

      <ol className="jg-flow" aria-label="The decision, in six steps">{d.steps.map((s) => <StepCard key={s.key} s={s} d={d} voice={voice} />)}</ol>

      <section className="panel jg-demo-risk" aria-labelledby="jgd-risk"><h3 id="jgd-risk" className="jg-label">Why protecting the rent is not the same as safety</h3><p>{d.riskLine}</p></section>

      <section className="panel jg-demo-chain" aria-labelledby="jgd-chain">
        <div className="panel-head"><h3 id="jgd-chain">The same principle on the local test chain</h3><p><span className="jg-tag jg-tag-layer">{DEMO_LAYERS['local-chain'].word}</span></p></div>
        <p>{d.chain.separateIllustration}</p>
        <p className="small muted">{d.chain.note}</p>
        <p className="small">{d.chain.contractLevel}</p>
        <ol className="jg-demo-chain-list">{d.chain.steps.map((s) => <ChainCard key={s.key} s={s} line={w.chain[s.key]} />)}</ol>
      </section>

      <details className="panel jg-expert jg-demo-cannot"><summary>This recording's scope, as recorded with it</summary><ul className="small">{d.cannotProve.map((t, i) => <li key={i}>{t}</li>)}</ul></details>
    </div>
  )
}
