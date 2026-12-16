/**
 * Test an idea (/holdings/idea) and the idea's record (/holdings/idea/:id): Grow's central journey (R13). An idea in
 * the owner's words, or picked; the questions its words leave open; the investigation on the household's own books
 * and the recorded prices, with the five things kept apart (can QED place it, can free money pay for it, is it open to
 * you, does it keep your own rules, what the record shows); the idea beside doing nothing and simple alternatives on the
 * same past windows; what it does to the money and how it could go badly; the case against it; then the owner's
 * decision, the exact order or instruction their passkey signs, what ran with the checks it passed, its receipts, how it
 * is doing against doing nothing, and a way to revise or stop it.
 *
 * QED reads the idea by fixed rules, not a model, and nothing on these pages moves money: going ahead opens the same
 * approval sheet as Buy or sell, or the instruction's own signing. Not investment advice. Design system "Meridian";
 * the layout is in src/styles/screens/idea.css (every class ix-).
 */
import { Check, CircleHelp, FileSignature, History, Scale, TriangleAlert, X } from 'lucide-react'
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import type { AllocationCandidate, AllocationStudy, Choice, ChoiceId, IdeaReadView, IdeaRecord, IdeaState, IdeaSummary, Investigation, Judgement, Outcome, Verdict } from '../../shared/ideaTypes.ts'
import { horizonWords, PICKS } from '../../shared/ideaParse.ts'
import { api, ApiError, fmt, navigate, useData, useLocation } from '../lib/core.ts'
import { ActionDoc, ApprovalSheet, type AuthDoc, InstrumentDoc, type PendingApproval } from '../ui/instrument.tsx'
import { Btn, Crumb, Field, Link, Loading, MoneyInput, Note, Problem, SectionNav, Stamp, useAction } from '../ui/kit.tsx'
import type { ActionPreview } from '../lib/types.ts'
import { MarketDataAttribution } from '../ui/attribution.tsx'
import '../styles/screens/idea.css'

/** Word for word as the Portfolio lab says it (src/screens/Lab.tsx NO_FORECAST); on generated prices its first clause is left out. */
const NO_FORECAST = 'This is how it did in the past, after costs; QED does not forecast returns, because no forecast we tested was reliably better than the past average.'
const NO_FORECAST_GENERATED = 'QED does not forecast returns, because no forecast we tested was reliably better than the past average.'
const NOT_ADVICE = 'Not investment advice: QED is not a registered investment adviser or portfolio manager, and nothing here is a promise of returns. Every trade is on paper.'
/** The same label in one line, where the page shows it; the full sentence is in "How this was worked out". */
const NOT_ADVICE_SHORT = 'Not investment advice. Every trade is on paper.'
/** Grow's own row of parts (the same component, labels and addresses as src/screens/Holdings.tsx), with Research current. */
const GROW_PARTS = [{ to: '/holdings', label: 'Portfolio' }, { to: '/holdings?tab=trade', label: 'Trade' }, { to: '/holdings?tab=research', label: 'Research' }, { to: '/holdings?tab=automate', label: 'Invest regularly' }]
const GrowParts = () => <SectionNav label="Parts of Grow" path="research" items={GROW_PARTS.map((t) => ({ to: t.to, label: t.label, on: () => t.label === 'Research' }))} />
/** A disclosure whose body is drawn only once it is opened: the page carries its figures, the detail waits. */
function More({ summary, children, cls = 'disclose ix-more' }: { summary: ReactNode; children: () => ReactNode; cls?: string }) {
  const [open, setOpen] = useState(false)
  return <details className={cls} onToggle={(e) => setOpen(e.currentTarget.open)}><summary>{summary}</summary>{open ? children() : null}</details>
}
// a state still open carries the stamp's in-progress clock (no tone), never a check
type Tone = 'ok' | 'wait' | 'void' | 'plain' | 'you' | 'info' | undefined
const STATE_WORDS: Record<IdeaState, [string, Tone]> = {
  open: ['Not decided', undefined], 'awaiting-signature': ['Waiting for your signature', undefined], acted: ['Signed', 'ok'], declined: ['Not this', 'plain'], 'no-action': ['Nothing done', 'plain'],
}
/** R17 K-FIX (the wallet walk, F2): an order's check as its own page reads it (`ok`, `name`); an older shape (`pass`, `rule`) still reads. */
export function orderCheck(c: unknown): { passed: boolean; text: string } {
  const x = c as { ok?: boolean; pass?: boolean; name?: string; rule?: string; detail?: string }
  return { passed: !!(x.ok ?? x.pass), text: x.detail ?? x.name ?? x.rule ?? '' }
}

export const ideaState = (s: IdeaState): [string, Tone] => STATE_WORDS[s]
const rupees = (paise: number | null | undefined): string => (paise === null || paise === undefined || !Number.isFinite(paise) ? 'none' : fmt.inr(paise))
const share = (x: number | null): string => (x === null || !Number.isFinite(x) ? 'none' : `${Math.round(x * 100)}%`)

// ------------------------------------------------------------------------------------------------ a new idea
type Answers = { instrumentId?: string; amount?: number; cadence?: 'once' | 'monthly'; count?: number }
export function IdeaScreen() {
  const { query } = useLocation()
  const revise = query.get('revise')
  const prior = useData<IdeaRecord>(revise ? `/api/ideas/${encodeURIComponent(revise)}` : null)
  // an idea Ask handed over arrives in the address (?text=): read at once, as if the person had pressed Read
  const handed = revise ? '' : (query.get('text') ?? '').slice(0, 300)
  // the watchlist hands over the name too (?instrument=): it is the answer to "which one?", which the person can still change
  const handedId = revise ? '' : (query.get('instrument') ?? '').slice(0, 80)
  const [text, setText] = useState(handed)
  const [answers, setAnswers] = useState<Answers>(handedId ? { instrumentId: handedId } : {})
  const [view, setView] = useState<IdeaReadView | null>(null)
  const recent = useData<{ ideas: IdeaSummary[] }>('/api/ideas', ['action', 'program'])
  const reading = useAction(async (t: string, a: typeof answers) => { setView(await api<IdeaReadView>('POST', '/api/ideas/read', { text: t, answers: a })) })
  const test = useAction(async () => {
    const made = await api<{ id: string }>('POST', '/api/ideas', { text, answers, ...(revise ? { revises: revise } : {}) })
    navigate(`/holdings/idea/${made.id}`)
  })
  // a revision starts from the idea as it was decided: its words and its answers, read again on today's books
  const { run: readNow } = reading
  useEffect(() => {
    const p = prior.data
    if (!p) return
    const a = { instrumentId: p.investigation.plan.instrumentId, amount: p.investigation.plan.amount, cadence: p.investigation.plan.cadence }
    setText(p.text); setAnswers(a); void readNow(p.text, a)
  }, [prior.data, readNow])
  useEffect(() => { if (handed) void readNow(handed, handedId ? { instrumentId: handedId } : {}) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const submitRead = (e: FormEvent) => { e.preventDefault(); void reading.run(text, answers) }
  const pick = (p: string) => { setText(p); setAnswers({}); setView(null); void reading.run(p, {}) }
  const answer = (patch: typeof answers) => { const next = { ...answers, ...patch }; setAnswers(next); void reading.run(text, next) }
  const ready = !!view && !view.reading.refusal && view.reading.questions.length === 0
  // a value QED understood is corrected where it was written: its words are selected in the sentence, ready to type over
  const box = useRef<HTMLInputElement>(null)
  const fix = (words: string) => {
    const el = box.current
    if (!el) return
    el.focus()
    const at = words ? el.value.toLowerCase().indexOf(words.toLowerCase()) : -1
    if (at >= 0) el.setSelectionRange(at, at + words.length); else el.setSelectionRange(el.value.length, el.value.length)
  }
  return (
    <div className="ix-page">
      <header className="page-head ix-head">
        <div>
          <Crumb to="/holdings?tab=research">Research</Crumb>
          <h1>Test an idea.<span className="dim"> Before any money moves.</span></h1>
          <p>Say it in your own words. Nothing is bought or signed here.</p>
        </div>
      </header>
      <GrowParts />
      {revise && prior.data ? <Note tone="qed" title="Revising an idea">{prior.data.title}. The earlier record is kept.</Note> : null}

      <section className="panel ix-ask" aria-labelledby="ix-ask-h">
        <h2 id="ix-ask-h" className="sr">Your idea</h2>
        <form onSubmit={submitRead} className="ix-ask-form">
          <Field label="Your idea" hint="For example: ₹10,000 across 3 funds for a year.">{(p) => <input {...p} ref={box} className="input ix-text" value={text} maxLength={300} autoComplete="off" onChange={(e) => { setText(e.target.value); setView(null) }} />}</Field>
          <div className="ix-ask-go"><Btn type="submit" tone={ready ? undefined : 'fill'} busy={reading.busy} disabled={!text.trim()}>Read it</Btn></div>
        </form>
        <More summary="Or pick an example">{() => (
          <div className="ix-picks" role="group" aria-label="Or pick an idea">
            {PICKS.map((p) => <button key={p} type="button" className="ix-pick" aria-pressed={text === p} onClick={() => pick(p)}>{p}</button>)}
          </div>
        )}</More>
        {reading.error ? <Problem error={reading.error} /> : null}
        {view ? <Reading view={view} answers={answers} onAnswer={answer} onFix={fix} /> : null}
        {ready ? (
          <div className="ix-test">
            <Btn tone="fill" busy={test.busy} onClick={() => void test.run()}><Scale aria-hidden="true" />{view?.reading.plan.action === 'allocate' ? 'Work out the splits' : 'Test this idea'}</Btn>
            <span className="small muted">Checked on your books. Nothing is bought or signed.</span>
          </div>
        ) : null}
        {test.error ? <Problem error={test.error} /> : null}
      </section>

      <RecentList ideas={recent.data?.ideas ?? null} />
      <p className="ix-fine">{NOT_ADVICE_SHORT}</p>
    </div>
  )
}

/** What QED understood, as five values the person can correct, and what it still needs to know, one question at a time. */
function Reading({ view, answers, onAnswer, onFix }: { view: IdeaReadView; answers: { amount?: number }; onAnswer: (a: Answers) => void; onFix: (words: string) => void }) {
  const [amount, setAmount] = useState<number | null>(answers.amount ?? null)
  const r = view.reading
  if (r.refusal) return <Note tone="void" title={/\?/.test(r.refusal) ? 'QED needs to ask' : 'Not something this tests'}>{r.refusal}</Note>
  const i = r.intent, p = r.plan
  const chips: [string, string, string][] = i ? [
    ['Amount', p.amount ? `${fmt.inr(p.amount)}` : 'not said', i.amount?.words ?? ''],
    p.action === 'allocate' ? ['Securities', p.count ? String(p.count) : 'not said', i.count?.words ?? ''] : ['Into', view.instrument ? view.instrument.name.replace(/ \(.*\)$/, '') : 'not said', ''],
    ['For', i.horizon ? horizonWords(i.horizon.value) : 'not said', i.horizon?.words ?? ''],
    ['Risk', i.risk ? i.risk.value : 'not said', i.risk?.words ?? ''],
    ['How often', p.cadence === 'monthly' ? 'every month' : p.cadence === 'once' ? 'one time' : 'not said', i.cadence?.words ?? ''],
  ] : []
  return (
    <div className="ix-read" aria-live="polite">
      {chips.length ? (
        <div className="ix-under-row" role="group" aria-label="What QED understood. Press a value to change it in your sentence.">
          <span className="ix-heard-k">QED understood</span>
          {chips.map(([k, v, words]) => <button key={k} type="button" className="ix-fix" onClick={() => onFix(words)}><span>{k}</span><b>{v}</b></button>)}
          <span className="ix-fix-hint small muted">Press one to change it.</span>
        </div>
      ) : r.heard.length ? <p className="ix-heard"><span className="ix-heard-k">QED read</span>{r.heard.map((h) => <span key={h} className="ix-chip">{h}</span>)}</p> : null}
      {r.questions.map((q) => (
        <fieldset key={q.key} className="ix-q">
          <legend>{q.text}</legend>
          {q.key === 'amount' ? (
            <div className="ix-q-amount">
              {q.choices?.length ? <div className="ix-q-choices">{q.choices.map((c) => <button key={c.value} type="button" className="ix-pick" onClick={() => onAnswer({ amount: Number(c.value) })}>{c.label}</button>)}</div> : null}
              <div className="ix-q-row">
                <MoneyInput aria-label={q.text} value={amount} onChange={setAmount} />
                <Btn disabled={!amount} onClick={() => amount && onAnswer({ amount })}>Use this amount</Btn>
              </div>
              {view.free ? <p className="small muted">{fmt.inr(view.free)} is free: not needed for anything due.</p> : null}
            </div>
          ) : (
            <div className="ix-q-choices">{(q.choices ?? []).map((c) => <button key={c.value} type="button" className="ix-pick" onClick={() => onAnswer(q.key === 'cadence' ? { cadence: c.value as 'once' | 'monthly' } : q.key === 'count' ? { count: Number(c.value) } : { instrumentId: c.value })}>{c.label}</button>)}</div>
          )}
        </fieldset>
      ))}
    </div>
  )
}

function RecentList({ ideas }: { ideas: IdeaSummary[] | null }) {
  if (!ideas?.length) return null
  return (
    <section className="panel ix-recent" aria-labelledby="ix-recent-h">
      <div className="panel-head"><h2 id="ix-recent-h"><History aria-hidden="true" />Your ideas</h2><span className="small muted">Newest first</span></div>
      <ol className="ix-recent-list">{ideas.slice(0, 8).map((i) => { const [w, tone] = ideaState(i.state); return (
        <li key={i.id}><Link to={`/holdings/idea/${i.id}`} className="ix-recent-row"><span className="ix-recent-t"><strong>{i.title}</strong><span className="small muted">{fmt.dayTime(i.createdAt)}</span></span><Stamp tone={tone}>{w}</Stamp></Link></li>
      ) })}</ol>
    </section>
  )
}

// ------------------------------------------------------------------------------------------------ the idea's record
const VERDICT: Record<string, Partial<Record<Verdict, [string, 'ok' | 'wait' | 'void' | 'plain' | 'info']>>> = {
  implementable: { yes: ['Yes, on paper', 'ok'], no: ['No', 'void'], unknown: ['Not now', 'plain'] },
  affordable: { yes: ['Yes, from free money', 'ok'], no: ['No', 'void'] },
  eligible: { yes: ['Yes', 'ok'], no: ['No', 'void'] },
  compatible: { yes: ['Yes', 'ok'], caution: ['Yes, with a caution', 'wait'], no: ['No', 'void'] },
  supported: { yes: ['Some support', 'info'], no: ['Against it', 'void'], unknown: ['Cannot tell', 'plain'] },
}
const ICON: Record<Verdict, typeof Check> = { yes: Check, no: X, caution: TriangleAlert, unknown: CircleHelp }

export function IdeaRecordScreen({ id }: { id: string }) {
  const rec = useData<IdeaRecord>(`/api/ideas/${encodeURIComponent(id)}`, ['action', 'program', 'run', 'nav'])
  const head = (title: ReactNode, sub: ReactNode) => (
    <>
      <header className="page-head ix-head ix-rec-head">
        <div><Crumb to="/holdings/idea">Test an idea</Crumb><h1>{title}</h1>{sub}</div>
      </header>
      <GrowParts />
    </>
  )
  if (!rec.data) return <div className="ix-page">{head('An idea', null)}{rec.error ? <Problem error={rec.error} /> : <Loading what="Reading the idea and its investigation" />}</div>
  const r = rec.data, inv = r.investigation
  const [w, tone] = ideaState(r.state)
  if (inv.allocation) return <AllocationRecord r={r} a={inv.allocation} head={head} onDone={rec.reload} />
  return (
    <div className="ix-page">
      {head(inv.title, <p className="ix-quote"><span className="small muted">Tested {fmt.dayTime(inv.at)}.{r.revises ? <> Revises <Link to={`/holdings/idea/${r.revises}`}>an earlier idea</Link>.</> : null}</span> <Stamp tone={tone}>{w}</Stamp></p>)}
      {rec.error ? <Problem error={rec.error} /> : null}
      <Understood id={r.id} rows={singleRows(inv)} />
      <section className="panel ix-six" aria-labelledby="ix-q2">
        <h2 id="ix-q2" className="ix-h2">Can QED do it?</h2>
        <ol className="ix-judge-list">{inv.judgements.map((j) => <JudgementCard key={j.key} j={j} />)}</ol>
        {inv.effects.concentration ? <p className="ix-caution"><TriangleAlert aria-hidden="true" />{inv.effects.concentration}</p> : null}
      </section>
      <section className="panel ix-six" aria-labelledby="ix-q3">
        <h2 id="ix-q3" className="ix-h2">What it does to your money</h2>
        <Effects inv={inv} />
      </section>
      <Alternatives inv={inv} />
      {r.order || r.instruction || r.state === 'declined' || r.state === 'no-action' ? <Followed r={r} /> : null}
      {r.state === 'open' || r.state === 'awaiting-signature' ? <Decide r={r} onDone={rec.reload} /> : null}
      <Method inv={inv} hash={r.hash} text={r.text} />
      <p className="ix-fine">{NOT_ADVICE_SHORT}</p>
    </div>
  )
}

function JudgementCard({ j }: { j: Judgement }) {
  const [word, tone] = VERDICT[j.key]?.[j.verdict] ?? [j.verdict, 'plain']
  const I = ICON[j.verdict]
  return (
    <li className={`ix-jcard ${j.verdict} ${j.key}`} aria-label={`${j.title} ${word}`}>
      <span className="ix-jcard-i" aria-hidden="true"><I /></span>
      <h3>{j.title}</h3>
      <Stamp tone={tone}>{word}</Stamp>
      <p>{j.says}</p>
    </li>
  )
}

/** The idea beside doing nothing and the alternatives: what one would have been worth after a year, on the same windows. */
function Alternatives({ inv }: { inv: Investigation }) {
  const e = inv.evidence
  const total = inv.plan.cadence === 'once' ? inv.plan.amount : inv.plan.amount * 12
  const past = showPast(inv)
  const shown = e.outcomes.filter((o) => o.median !== null)
  const lo = Math.min(1, ...shown.map((o) => o.p05 ?? 1)), hi = Math.max(1, ...shown.map((o) => o.median ?? 1))
  const pad = (hi - lo) * 0.08 || 0.02
  const scale = { lo: lo - pad, hi: hi + pad }
  return (
    <section className="panel ix-alts ix-six" aria-labelledby="ix-alts-h">
      <div className="panel-head">
        <h2 id="ix-alts-h" className="ix-h2">What might happen</h2>
        <span className={`ix-basis ${e.basis}`}>{e.basis === 'synthetic' ? 'Synthetic prices' : e.basis === 'none' ? 'No record of the idea' : 'Recorded prices'}</span>
        {(e.sources ?? []).map((id) => <MarketDataAttribution key={id} provider={id} />)}
      </div>
      <Might inv={inv} />
      <ol className={`ix-alt-list ${past ? '' : 'plain'}`}>{e.outcomes.map((o) => <AltRow key={o.id} o={past ? o : { ...o, median: null }} total={total} scale={scale} plain={!past} />)}</ol>
      {past ? <p className="ix-key"><span><i className="ix-k-range" aria-hidden="true" />From the 1-in-20 low to the middle outcome</span><span><i className="ix-k-mid" aria-hidden="true" />The middle outcome</span><span><i className="ix-k-put" aria-hidden="true" />What was put in</span></p> : null}
      {inv.case.against.length ? <><h3 className="ix-h3">Against it</h3><ul className="ix-case-list against">{inv.case.against.map((x) => <li key={x}>{x}</li>)}</ul></> : null}
      <div className="ix-mores">
        <More summary="What the record can and cannot say">{() => <>
          <p className="ix-key-note small muted">Middle: half the past periods ended above it, half below. 1 in 20 below: only one period in twenty ended lower.</p>
          <ul className="ix-says">{e.says.map((x) => <li key={x}>{x}</li>)}</ul>
        </>}</More>
        {past && inv.stress.length ? <More summary="If it goes badly">{() => <dl className="ix-rows">{inv.stress.map((x) => <div key={x.label}><dt>{x.label}<span>{x.note}</span></dt><dd className="ix-bad">{x.loss > 0 ? `−${fmt.inr(x.loss)}` : fmt.inr(0)}</dd></div>)}</dl>}</More> : null}
      </div>
    </section>
  )
}
function AltRow({ o, total, scale, plain }: { o: Outcome; total: number; scale: { lo: number; hi: number }; plain?: boolean }) {
  const at = (x: number) => `${(((x - scale.lo) / (scale.hi - scale.lo)) * 100).toFixed(2)}%`
  const none = o.median === null
  const certain = o.kind === 'loan'
  return (
    <li className={`ix-alt ${o.kind}`}>
      <div className="ix-alt-what"><strong>{o.label}</strong><span>{o.why}</span></div>
      {plain ? null : none ? <p className="ix-alt-none">No figure: there is no record to work it out from.</p> : (
        <>
          <dl className="ix-alt-figs">
            <div><dt>{certain ? 'After a year' : 'Middle'}</dt><dd>{rupees(o.medianValue)}</dd></div>
            <div><dt>{certain ? 'Certain' : '1 in 20 below'}</dt><dd>{certain ? 'While it lasts' : rupees(o.p05 === null ? null : Math.round(total * o.p05))}</dd></div>
            <div><dt>Lost money in</dt><dd>{certain ? 'None' : share(o.lostIn)}</dd></div>
          </dl>
          <span className="ix-range" role="img" aria-label={certain ? `${o.label}: ${rupees(o.medianValue)} after a year, modelled.` : `${o.label}: the middle outcome ${rupees(o.medianValue)}; 1 in 20 windows ended below ${rupees(Math.round(total * (o.p05 ?? 0)))}.`}>
            <i className="ix-range-put" style={{ left: at(1) }} />
            {certain ? null : <i className="ix-range-band" style={{ left: at(Math.min(o.p05!, o.median!)), width: `calc(${at(Math.max(o.p05!, o.median!))} - ${at(Math.min(o.p05!, o.median!))})` }} />}
            <i className="ix-range-mid" style={{ left: at(o.median!) }} />
          </span>
        </>
      )}
    </li>
  )
}

/** A single idea's typed fields, as label and value. */
function singleRows(inv: Investigation): [string, string][] {
  const i = inv.intent
  return [
    ['Into', inv.instrument.name.replace(/ \(.*\)$/, '')],
    ['Amount', `${fmt.inr(inv.plan.amount)}${inv.plan.cadence === 'monthly' ? ' a month' : ''}`],
    ['How often', inv.plan.cadence === 'once' ? 'one time' : 'every month, 12 times'],
    ...(i?.horizon ? [['For', horizonWords(i.horizon.value)] as [string, string]] : []),
    ...(i?.risk ? [['Risk', i.risk.value] as [string, string]] : []),
  ]
}
/** Past figures only from a real record that can tell (36 months or more, as the claim rule): never from generated prices. */
const showPast = (inv: Investigation): boolean => inv.evidence.basis === 'recorded' && inv.evidence.claims.length > 0 && !inv.evidence.claims.every((c) => c.difference.tooShort)
/** What the figures below are, in one line (no forecast; no past figure on generated prices), and the fall the floor check counts. */
function Might({ inv }: { inv: Investigation }) {
  const total = inv.plan.cadence === 'once' ? inv.plan.amount : inv.plan.amount * 12
  const idea = inv.evidence.outcomes.find((o) => o.id === 'idea')
  const limit = inv.stress.find((x) => x.label === 'A fall by its limit')
  const fall = limit ? <p className="small muted">What QED does count: {limit.note} would leave about {fmt.inr(Math.max(0, total - limit.loss))} of the {fmt.inr(total)}. A real fund can fall further.</p> : null
  if (!showPast(inv) || !idea || idea.median === null) return (
    <>
      <p className="ix-answer">{NO_FORECAST_GENERATED} {inv.evidence.basis === 'synthetic' ? 'The prices on this installation are generated, not market data, so there is no real record to show.' : inv.evidence.basis === 'none' ? 'QED has no recorded prices for it.' : 'The record is too short to show past figures.'}</p>
      {fall}
    </>
  )
  return (
    <>
      <p className="ix-answer">{NO_FORECAST}</p>
      <p className="ix-lede"><strong>Historical:</strong> {inv.evidence.windows.toLocaleString('en-IN')} past one-year periods, {inv.plan.cadence === 'once' ? `${fmt.inr(total)} put in once` : `${fmt.inr(inv.plan.amount)} a month (${fmt.inr(total)} in all)`}, after costs and modelled tax.</p>
      {fall}
    </>
  )
}

/** What it does to the household's money, and what it costs. */
function Effects({ inv }: { inv: Investigation }) {
  const f = inv.effects
  return (
    <div className="ix-effects">
      <dl className="ix-rows">
        <div><dt>Free to use<span>Not needed for anything due</span></dt><dd>{fmt.inr(f.freeBefore)} <span className="ix-to">to</span> {fmt.inr(f.freeAfter)}</dd></div>
        <div><dt>Your worst case<span>Your floor is {fmt.inr(f.floor)}</span></dt><dd className={f.worstAfter < f.floor ? 'ix-bad' : ''}>{fmt.inr(f.worstBefore)} <span className="ix-to">to</span> {fmt.inr(f.worstAfter)}</dd></div>
        <div><dt>In markets<span>Share of what you have</span></dt><dd>{share(f.marketShareBefore)} <span className="ix-to">to</span> {share(f.marketShareAfter)}</dd></div>
      </dl>
      <More summary="What it costs">{() => <dl className="ix-rows ix-costs">{inv.costs.map((x) => <div key={x.label}><dt>{x.label}<span>{x.status}</span></dt><dd>{x.value}</dd></div>)}</dl>}</More>
    </div>
  )
}

/** The decision: go ahead (the exact order or instruction, signed with the passkey), an alternative, not this, or nothing. */
function Decide({ r, onDone }: { r: IdeaRecord; onDone: () => void }) {
  const inv = r.investigation
  const first = inv.choices.find((c) => c.allowed && c.id !== 'reject' && c.id !== 'nothing')?.id ?? 'nothing'
  const [choice, setChoice] = useState<ChoiceId>(r.choice ?? first)
  const [reason, setReason] = useState('')
  const [order, setOrder] = useState<(PendingApproval & ActionPreview) | null>(null)
  const [signing, setSigning] = useState<(PendingApproval & { doc: AuthDoc; version: number; programId: string }) | null>(null)
  const chosen = inv.choices.find((c) => c.id === choice)
  const go = useAction(async () => {
    const d = await api<{ kind: string; preview?: PendingApproval & ActionPreview; programId?: string }>('POST', `/api/ideas/${encodeURIComponent(r.id)}/decide`, { choice, reason })
    if (d.kind === 'order' && d.preview) { setOrder(d.preview); return }
    if (d.kind === 'instruction' && d.programId) {
      try { const a = await api<PendingApproval & { doc: AuthDoc; version: number }>('POST', `/api/programs/${d.programId}/approval`, {}); setSigning({ ...a, programId: d.programId }) }
      catch (e) { onDone(); if (e instanceof ApiError) throw e }
      return
    }
    onDone()
  })
  const verb = choice === 'order' || choice === 'alt:liquid' ? (r.state === 'awaiting-signature' && r.choice === choice ? 'Prepare the order again' : 'See the exact order') : choice === 'instruction' || choice === 'alt:spread' ? (r.state === 'awaiting-signature' && r.choice === choice ? 'Prepare the instruction again' : 'See the exact instruction') : choice === 'reject' ? 'Record: not this' : 'Record: do nothing'
  return (
    <section className="panel ix-decide" aria-labelledby="ix-dec-h">
      <div className="panel-head"><h2 id="ix-dec-h"><FileSignature aria-hidden="true" />Your decision</h2><span className="small muted">Yours alone: QED does not choose for you</span></div>
      {r.state === 'awaiting-signature' ? <Note tone="wait" title="Not signed yet">{r.instruction ? <>The instruction is drafted and waits for your passkey. <Link to={`/instructions/${r.instruction.programId}`}>Read and sign it on its page</Link>, or prepare it again here.</> : 'The order was prepared but not signed. Prepare it again to see current prices, or choose differently.'}</Note> : null}
      <form onSubmit={(e) => { e.preventDefault(); void go.run() }}>
        <fieldset className="ix-choices">
          <legend className="sr">What to do</legend>
          {inv.choices.map((c) => <ChoiceRow key={c.id} c={c} checked={choice === c.id} onPick={() => setChoice(c.id)} />)}
        </fieldset>
        <Field label="Why, in a few words (optional)" hint="Kept with the idea, so you can see later what you decided and why.">{(p) => <input {...p} className="input" maxLength={280} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        {go.error ? <Problem error={go.error} /> : null}
        <div className="ix-decide-go">
          <Btn tone="fill" type="submit" busy={go.busy} disabled={!chosen?.allowed}>{verb}</Btn>
          <span className="small muted">{choice === 'reject' || choice === 'nothing' ? 'Nothing is sent or signed.' : 'Nothing is sent until you sign it with your passkey, and it is checked again when it is sent.'}</span>
        </div>
      </form>
      <ApprovalSheet approval={order} title="Approve this order" action="Approve and send" onClose={() => { setOrder(null); onDone() }}
        onApproved={async (approvalId) => { await api('POST', '/api/actions', { approvalId }); setOrder(null); onDone() }}>
        {order ? <ActionDoc summary={order.summary} lines={order.lines} warnings={order.warnings} worst={order.worst} /> : null}
      </ApprovalSheet>
      <ApprovalSheet approval={signing} title="Sign this instruction" action="Sign and put in force" onClose={() => { setSigning(null); onDone() }}
        onApproved={async (approvalId) => { const pid = signing!.programId; await api('POST', `/api/programs/${pid}/activate`, { approvalId }); setSigning(null); onDone() }}>
        {signing ? <InstrumentDoc doc={signing.doc} version={signing.version} state="review" /> : null}
      </ApprovalSheet>
    </section>
  )
}
function ChoiceRow({ c, checked, onPick }: { c: Choice; checked: boolean; onPick: () => void }) {
  return (
    <label className={`ix-choice ${c.allowed ? '' : 'off'} ${checked ? 'on' : ''}`}>
      <input type="radio" name="ix-choice" value={c.id} checked={checked} disabled={!c.allowed} onChange={onPick} />
      <span className="ix-choice-t"><strong>{c.label}</strong><span>{c.why}</span></span>
    </label>
  )
}

/** After the decision: what was signed, what ran and the checks it passed, the receipts, how it is doing, and what next. */
function Followed({ r }: { r: IdeaRecord }) {
  const m = r.monitor
  return (
    <section className="panel ix-follow" aria-labelledby="ix-fol-h">
      <div className="panel-head"><h2 id="ix-fol-h">What you decided, and what followed</h2></div>
      {r.decidedAt ? <p className="ix-lede">{fmt.dayTime(r.decidedAt)}: {r.choice ? choiceWords(r.choice) : ''}{r.reason ? <>, because “{r.reason}”</> : null}.</p> : null}
      {r.order ? (
        <dl className="ix-rows">
          <div><dt>{r.order.signed ? 'Signed' : 'Not signed'}<span>{r.order.signed ? `With your ${r.order.method ?? 'passkey'}, ${r.order.signedAt ? fmt.dayTime(r.order.signedAt) : ''}` : r.order.lapsed ? 'The request lapsed or was withdrawn' : 'Waiting for your passkey'}</span></dt><dd><span className="ix-fp">Fingerprint</span> <code className="ix-hash" title={r.order.docHash}>{r.order.docHash.slice(0, 12)}</code></dd></div>
          {r.order.action ? <div><dt>The order<span>{r.order.action.what}</span></dt><dd><Link to={`/record/${r.order.action.id}`}>{stateText(r.order.action.state)}</Link></dd></div> : null}
          {r.order.action?.receiptId ? <div><dt>Receipt<span>Its record, hashed into the chain of receipts</span></dt><dd><Link to={`/receipts/${r.order.action.receiptId}`}>Open the receipt</Link></dd></div> : null}
        </dl>
      ) : null}
      {r.order?.action?.checks.length ? (
        <details className="ix-checks"><summary>Checked again when it was sent ({r.order.action.checks.filter((c) => orderCheck(c).passed).length} of {r.order.action.checks.length} passed)</summary>
          <ul>{r.order.action.checks.map((c, i) => { const k = orderCheck(c); return <li key={i} className={k.passed ? 'pass' : 'fail'}>{k.passed ? <Check aria-hidden="true" /> : <X aria-hidden="true" />}<span><b>{k.passed ? 'Passed' : 'Failed'}:</b> {k.text}</span></li> })}</ul>
        </details>
      ) : null}
      {r.instruction ? (
        <dl className="ix-rows">
          <div><dt>The instruction<span>{r.instruction.title}</span></dt><dd><Link to={`/instructions/${r.instruction.programId}`}>{r.instruction.signed ? programWord(r.instruction.state) : 'Draft, not signed'}</Link></dd></div>
          {r.instruction.signed ? <div><dt>Signed<span>With your passkey{r.instruction.signedAt ? `, ${fmt.dayTime(r.instruction.signedAt)}` : ''}</span></dt><dd><span className="ix-fp">Fingerprint</span> <code className="ix-hash" title={r.instruction.contentHash ?? ''}>{(r.instruction.contentHash ?? '').slice(0, 12)}</code></dd></div> : null}
          <div><dt>Purchases<span>Each asks you first</span></dt><dd>{r.instruction.runs.done} done{r.instruction.runs.waiting ? `, ${r.instruction.runs.waiting} waiting` : ''}{r.instruction.runs.refused ? `, ${r.instruction.runs.refused} not made` : ''}</dd></div>
        </dl>
      ) : null}
      {m ? (
        <>
          <h3 className="ix-h3">How it is doing</h3>
          <dl className="ix-tiles">
            <div><dt>Put in</dt><dd>{fmt.inr(m.put)}</dd></div>
            <div><dt>Worth now</dt><dd>{rupees(m.value)}</dd></div>
            <div><dt>Had it stayed in the bank</dt><dd>{fmt.inr(m.doNothing)}</dd></div>
            {m.liquid !== null ? <div><dt>In the liquid fund</dt><dd>{fmt.inr(m.liquid)}</dd></div> : null}
          </dl>
          <p className="small muted">{m.says}</p>
        </>
      ) : null}
      <div className="ix-next">
        <Link className="btn" to={`/holdings/idea?revise=${encodeURIComponent(r.id)}`}>Revise this idea</Link>
        {r.instruction?.signed && (r.instruction.state === 'active' || r.instruction.state === 'paused') ? <Link className="btn quiet" to={`/instructions/${r.instruction.programId}`}>Pause or stop it</Link> : null}
        {r.order?.action && (r.order.action.state === 'working' || r.order.action.state === 'planned') ? <Link className="btn quiet" to={`/record/${r.order.action.id}`}>Cancel it if it has not gone</Link> : null}
        {r.revisedBy ? <Link className="btn quiet" to={`/holdings/idea/${r.revisedBy}`}>See the revision</Link> : null}
      </div>
      <h3 className="ix-h3">The idea's history</h3>
      <ol className="ix-events">{r.events.map((e, i) => <li key={i}><span className="small muted">{fmt.dayTime(e.at)}</span> {e.says}</li>)}</ol>
    </section>
  )
}
const choiceWords = (c: ChoiceId): string => ({ order: 'go ahead, once', instruction: 'go ahead, every month', 'alt:liquid': 'the liquid fund instead', 'alt:spread': 'spread over six months', reject: 'not this', nothing: 'do nothing for now' })[c]
const stateText = (s: string): string => ({ planned: 'Waiting to be sent', submitting: 'Being sent', working: 'With the venue', done: 'Done', failed: 'Failed', rejected: 'Refused by the venue', blocked: 'Refused by QED\'s checks', cancelled: 'Cancelled', partial: 'Partly done' } as Record<string, string>)[s] ?? s
const programWord = (s: string): string => ({ active: 'In force', paused: 'Paused', revoked: 'Revoked', completed: 'Completed', expired: 'Ended', draft: 'Draft' } as Record<string, string>)[s] ?? s

// ------------------------------------------------------------------------------------------------ an allocation (R15)
const isoDay = (iso: string): string => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const pctOf = (bps: number): string => `${Math.round(bps / 100)}%`
const okOf = (c: AllocationCandidate): boolean => c.checks.free.ok && c.checks.floor.ok && c.checks.minimum.ok
const shortName = (n: string): string => n.replace(/ \(.*\)$/, '')

/** What QED understood: each value under its label, with one way to change them (a revision starts from these words). */
function Understood({ id, rows, children }: { id: string; rows: [string, string][]; children?: ReactNode }) {
  return (
    <section className="panel ix-under" aria-labelledby="ix-q1">
      <div className="panel-head"><h2 id="ix-q1" className="ix-h2">What QED understood</h2><Link className="btn sm ix-change" to={`/holdings/idea?revise=${encodeURIComponent(id)}`}>Change<span className="sr"> what QED understood</span></Link></div>
      <dl className="ix-chips">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {children}
    </section>
  )
}

/** One split as a bar: each security's share, in the order and colour of the list beside it. */
function SplitBar({ c, hue }: { c: AllocationCandidate; hue: (id: string) => string }) {
  return <div className="ix-bar" role="img" aria-label={`${c.label}: ${c.legs.map((l) => `${shortName(l.name)} ${pctOf(l.weightBps)}`).join(', ')}`}>{c.legs.map((l) => <i key={l.instrumentId} style={{ width: `${(l.weightBps / 100).toFixed(2)}%`, background: hue(l.instrumentId) }} />)}</div>
}

function AllocationRecord({ r, a, head, onDone }: { r: IdeaRecord; a: AllocationStudy; head: (t: ReactNode, sub: ReactNode) => ReactNode; onDone: () => void }) {
  const inv = r.investigation
  const [w, tone] = ideaState(r.state)
  const built = a.candidates.filter((c) => c.built)
  const [pick, setPick] = useState<string | null>(null)
  const shown = built.find((c) => c.id === pick) ?? built[0]
  const total = a.asked.cadence === 'once' ? a.asked.amount : a.asked.amount * 12
  const period = a.asked.horizonMonths === null ? 'one year' : horizonWords(a.asked.horizonMonths)
  const hue = (id: string) => `var(--c${(Math.max(0, a.falls.findIndex((f) => f.instrumentId === id)) % 5) + 1})`
  const rows: [string, string][] = [
    ['Amount', `${fmt.inr(a.asked.amount)}${a.asked.cadence === 'monthly' ? ' a month' : ''}`],
    ['Securities', String(a.asked.count)],
    ['For', a.asked.horizonMonths === null ? 'one year (not said)' : horizonWords(a.asked.horizonMonths)],
    ['Risk', a.asked.risk ?? 'not said'],
    ['How often', a.asked.cadence === 'once' ? 'one time' : 'every month'],
    ...(a.asked.market ? [['Market', a.asked.market] as [string, string]] : []),
  ]
  const over = a.asked.amount > a.free
  return (
    <div className="ix-page">
      {head(inv.title, <p className="ix-quote"><span className="small muted">Research only: nothing is bought or signed.</span> <Stamp tone={tone}>{w}</Stamp></p>)}
      <Understood id={r.id} rows={rows}>
        <p className="ix-can"><Stamp tone={a.can.yes ? 'ok' : 'void'}>{a.can.yes ? 'Yes, as research' : 'Not as asked'}</Stamp><span>{a.can.says.replace(/^Yes, as research:\s*(.)/, (_m, c: string) => c.toUpperCase())}</span></p>
        {a.can.next ? <p><Link className="btn" to={a.can.next.to}>{a.can.next.label}</Link></p> : null}
      </Understood>

      <p className="sr" role="status">{pick && shown ? `Showing ${shown.label}.` : ''}</p>
      <div className={`ix-duo ${shown ? '' : 'one'}`}>
        {shown ? (
          <section className="panel ix-split" aria-labelledby="ix-q3">
            <div className="panel-head"><h2 id="ix-q3" className="ix-h2">The split: {shown.label.toLowerCase()}</h2><Stamp tone={okOf(shown) ? 'ok' : 'void'}>{okOf(shown) ? 'Passes the checks' : 'Fails a check'}</Stamp></div>
            <SplitBar c={shown} hue={hue} />
            <ul className="ix-split-l">{shown.legs.map((l) => <li key={l.instrumentId}><i style={{ background: hue(l.instrumentId) }} aria-hidden="true" /><span>{shortName(l.name)}</span><b>{pctOf(l.weightBps)}</b><em>{fmt.inr(l.amount)}</em></li>)}</ul>
            <p className="ix-foot small muted">Costs {fmt.inr(shown.costs)} stamp duty.</p>
          </section>
        ) : null}
        <section className="panel ix-limit" aria-labelledby="ix-q4">
          <h2 id="ix-q4" className="ix-h2">The most that can go in now</h2>
          <p className={`ix-big ${over ? 'ix-bad' : ''}`}>{fmt.inr(a.free)}</p>
          <div className="ix-meter" role="img" aria-label={`You asked for ${fmt.inr(a.asked.amount)}; ${fmt.inr(a.free)} is free.`}><i className={over ? 'over' : ''} style={{ width: `${Math.min(100, (a.asked.amount / Math.max(1, a.free)) * 100).toFixed(1)}%` }} /></div>
          <p className="ix-limit-s">{howMuch(a, built)}</p>
          {shown ? <dl className="ix-rows ix-foot">
            <div><dt>Worst case after<span>Your floor is {fmt.inr(a.floor)}</span></dt><dd className={shown.checks.floor.ok ? '' : 'ix-bad'}>{fmt.inr(shown.checks.floor.worstAfter)}</dd></div>
          </dl> : null}
        </section>
      </div>

      <section className="panel ix-six" aria-labelledby="ix-q5">
        <div className="panel-head"><h2 id="ix-q5" className="ix-h2">What might happen</h2><span className={`ix-basis ${a.generated ? 'synthetic' : a.basis}`}>{a.generated ? 'Generated prices: no past figures' : 'Past, not a forecast'}</span></div>
        <AllocationMight a={a} built={built} total={total} period={period} />
      </section>

      <section className="panel ix-six" aria-labelledby="ix-q6">
        <h2 id="ix-q6" className="ix-h2">Other ways to split it</h2>
        <ol className="ix-cands">{a.candidates.map((c) => <Candidate key={c.id} c={c} hue={hue} on={shown?.id === c.id} onShow={() => setPick(c.id)} />)}
          <li className="ix-cand"><h3>Do nothing</h3><p className="small muted">Keep {fmt.inr(total)} in the bank, at its savings rate.</p></li>
        </ol>
      </section>

      <section className="panel ix-nextp" aria-labelledby="ix-q7">
        <h2 id="ix-q7" className="ix-h2">Next</h2>
        {/* buying is offered only for a split QED can build and that passes its checks; the order's own checks still decide */}
        {a.can.yes && shown?.legs[0] && okOf(shown) ? <>
          <div className="ix-next">
            <Link className="btn fill" to={`/holdings?tab=trade&buy=${encodeURIComponent(shown.legs[0].instrumentId)}#ticket`}>Buy these</Link>
            <Link className="btn" to="/holdings/regular/new">Invest this regularly</Link>
            <Link className="btn quiet" to="/holdings/lab">Portfolio lab</Link>
          </div>
          <p className="small muted">One order for each fund. Each is shown in full and needs your passkey.</p>
        </> : <>
          <div className="ix-next">
            <Link className="btn fill" to={`/holdings/idea?revise=${encodeURIComponent(r.id)}`}>Change the idea</Link>
            <Link className="btn quiet" to="/holdings/lab">Portfolio lab</Link>
          </div>
          <p className="small muted">{shown ? 'This split fails a check, so there is nothing to buy as it stands.' : 'QED could not build a split, so there is nothing to buy.'}</p>
        </>}
      </section>

      {r.order || r.instruction || r.state === 'declined' || r.state === 'no-action' ? <Followed r={r} /> : null}
      {/* research only: the next steps are above; recording "not this" or "nothing for now" is one press away */}
      {r.state === 'open' ? <More summary="Record a decision: not this, or nothing for now">{() => <Decide r={r} onDone={onDone} />}</More> : r.state === 'awaiting-signature' ? <Decide r={r} onDone={onDone} /> : null}
      <More cls="panel ix-method" summary={<><Scale aria-hidden="true" />How this was worked out</>}>{() => (
        <ul className="ix-says">
          <li>You wrote: “{r.text}”</li>
          <li>{a.riskNote}</li>
          <li>Which securities: {a.universe.rule}</li>
          {a.universe.leftOut.length ? <li>Left out: {a.universe.leftOut.join('; ')}.</li> : null}
          <li>Prices: {a.source}.{built[0]?.record ? ` ${built[0].record.windows.toLocaleString('en-IN')} past periods, started on each recorded day from ${isoDay(built[0].record.from)} to ${isoDay(built[0].record.to)}.` : ''}</li>
          {built.map((c) => <li key={c.id}><b>{c.label}:</b> {c.rule} {c.checks.free.says} {c.checks.floor.says} {c.checks.minimum.says}</li>)}
          {a.notes.map((n) => <li key={n}>{n}</li>)}
          <li>Read by fixed rules, not a model. Kept as it was shown; its fingerprint is <code className="ix-hash">{r.hash.slice(0, 16)}</code>.</li>
          <li>{NOT_ADVICE}</li>
        </ul>
      )}</More>
      <p className="ix-fine">{NOT_ADVICE_SHORT}</p>
    </div>
  )
}
/** The limit in one sentence, from the engine's figures: what is free (after what must stay in the bank), and the floor. */
function howMuch(a: AllocationStudy, built: AllocationCandidate[]): string {
  const need = a.mustStay > 0 ? `${fmt.inr(a.mustStay)} must stay in the bank for what is due${a.mustStayBy ? ` by ${isoDay(a.mustStayBy)}` : ''}` : ''
  if (a.asked.amount > a.free) return `No: the most you can invest today is ${fmt.inr(a.free)}${need ? `, because ${need}` : ''}.`
  if (built.length && built.every((c) => !c.checks.floor.ok)) return `No: ${fmt.inr(a.asked.amount)} is free, but it would take your worst case below your floor of ${fmt.inr(a.floor)}.`
  return `Yes: ${fmt.inr(a.asked.amount)} is within what you can invest today, ${fmt.inr(a.free)}${need ? ` (${need})` : ''}, and every split keeps your floor.`
}
const pctWord = (x: number): string => `${Math.round(x * 100)}%`
/** No forecast; on generated prices no past figure at all, only the fall the floor check counts; on a real record that can tell, the past, labelled, as one small comparison. */
function AllocationMight({ a, built, total, period }: { a: AllocationStudy; built: AllocationCandidate[]; total: number; period: string }) {
  const recorded = built.filter((c) => c.record)
  const fall = built.length ? (
    <>
      <table className="ix-cmp">
        <caption>If each fund fell by its limit, of {fmt.inr(a.asked.amount)}</caption>
        <thead><tr><th scope="col">Split</th><th scope="col">Left</th><th scope="col">Your floor</th></tr></thead>
        <tbody>{built.map((c) => <tr key={c.id}><th scope="row">{c.label}</th><td>{fmt.inr(Math.max(0, a.asked.amount - c.atRisk))}</td><td className={c.checks.floor.ok ? '' : 'ix-bad'}>{c.checks.floor.ok ? 'Kept' : 'Not kept'}</td></tr>)}</tbody>
      </table>
    </>
  ) : null
  const limits = built.length ? <p className="small muted">Limits: {a.falls.map((f) => `${pctWord(f.fall)} in ${shortName(f.name)}`).join(', ')}. A real fund can fall further.</p> : null
  if (a.generated || !recorded.length) return (
    <div className="ix-might2">
      <div className="ix-might-say"><p className="ix-answer">{NO_FORECAST_GENERATED}{a.generated ? '' : ` ${built[0]?.recordSays ?? ''}`}</p>{limits}</div>
      <div>{fall}</div>
    </div>
  )
  const r0 = recorded[0]!.record!
  return (
    <>
      <p className="ix-answer">{NO_FORECAST}</p>
      <table className="ix-cmp">
        <caption><strong>Historical:</strong> {fmt.inr(total)} over {r0.windows.toLocaleString('en-IN')} past periods of {period}, {isoDay(r0.from)} to {isoDay(r0.to)}</caption>
        <thead><tr><th scope="col">Split</th><th scope="col">Middle case</th><th scope="col">Worst 1 in 20, below</th><th scope="col">Periods that ended below what went in</th></tr></thead>
        <tbody>
          {recorded.map((c) => { const x = c.record!; const below = Math.round(x.lostIn * x.windows); return <tr key={c.id}><th scope="row">{c.label}</th><td>{fmt.inr(x.medianValue)}</td><td>{fmt.inr(x.lowValue)}</td><td>{below === 0 ? 'none' : `${below.toLocaleString('en-IN')} of ${x.windows.toLocaleString('en-IN')}`}</td></tr> })}
          {r0.cashValue ? <tr><th scope="row">Left in the bank</th><td>{fmt.inr(r0.cashValue)}</td><td>not shown</td><td>not shown</td></tr> : null}
        </tbody>
      </table>
      {[...new Set(recorded.map((c) => c.record!.vsNothing))].map((t) => <p key={t} className="small muted">{t}</p>)}
      <div className="ix-might2"><div className="ix-might-say">{limits}</div><div>{fall}</div></div>
    </>
  )
}

/** Another way to split it, as a compact card; pressing it shows that split above. */
function Candidate({ c, hue, on, onShow }: { c: AllocationCandidate; hue: (id: string) => string; on: boolean; onShow: () => void }) {
  if (!c.built) return <li className="ix-cand off"><h3>{c.label}</h3><p className="small muted">Skipped: {c.why}</p></li>
  const ok = okOf(c)
  return (
    <li className={`ix-cand ${on ? 'on' : ''}`}>
      <h3>{c.label} <Stamp tone={ok ? 'ok' : 'void'}>{ok ? 'Passes the checks' : 'Fails a check'}</Stamp></h3>
      <SplitBar c={c} hue={hue} />
      <p className="small muted">{c.legs.map((l) => `${shortName(l.name)} ${pctOf(l.weightBps)}`).join(' · ')}</p>
      <button type="button" className="btn sm ix-cand-b" aria-pressed={on} onClick={onShow}>{on ? 'Shown above' : 'Show this split'}<span className="sr">: {c.label}</span></button>
    </li>
  )
}

/** How the figures were worked out, one press away, with the fingerprint of what was shown. */
function Method({ inv, hash, text }: { inv: Investigation; hash: string; text: string }) {
  const claims = useMemo(() => inv.evidence.claims, [inv])
  return (
    <More cls="panel ix-method" summary={<><Scale aria-hidden="true" />How this was worked out</>}>{() => (
      <ul className="ix-says">
        <li>You wrote: “{text}”</li>
        <li>Prices: {inv.evidence.source}. {(inv.evidence.sources ?? []).map((id) => <MarketDataAttribution key={id} provider={id} />)} Each window starts on a recorded day and ends a year and a day later; a window counts only if every plan can be valued in it.</li>
        <li>Claims use monthly returns: none on fewer than 36 months, and each needs its interval to exclude zero at 5% divided by the {claims.length || 'number of'} comparisons made.</li>
        {inv.evidence.notes.map((n) => <li key={n}>{n}</li>)}
        {inv.schedule ? <li>{inv.schedule}</li> : null}
        <li>The idea was read by fixed rules, not a model. The investigation was kept as it was shown; its fingerprint is <code className="ix-hash">{hash.slice(0, 16)}</code>.</li>
        <li>{NOT_ADVICE}</li>
      </ul>
    )}</More>
  )
}
