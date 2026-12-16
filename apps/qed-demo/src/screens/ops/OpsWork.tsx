/**
 * The operator console's day-to-day work (R17 OPS): claims with each market's clocks (RR-8.3, RR-8.4), and the household look-up with
 * support's pause. A claim's full text and a household are opened only with a reason the operator types, which the server keeps in the
 * audit log; the look-up and the claim's detail are POSTs, so nothing personal is put in a page's address.
 */
import { type FormEvent, useState } from 'react'
import { api, type ApiError, fmt, useData } from '../../lib/core.ts'
import { Btn, Field, Loading, Note, Problem, Stamp, useAction } from '../../ui/kit.tsx'
import type { Me } from './OpsConsole.tsx'
import { CASE_WORDS, CLAIM_KIND_WORDS, dateWords, dueWords, MARKET_WORDS, modeLabel, reasonOk, STEP_WORDS } from './ops-words.ts'
import { type Begin, signWithPasskey } from './ops-sign.ts'

type Operator = Extract<Me, { operator: true }>
interface Source { ref: string; url: string; readOn: string; status: string }
interface Clock { id: string; duty: string; due: string; daysLeft: number; status: 'met' | 'running' | 'overdue'; legalReview: boolean; source: Source; note: string | null }
interface Claim { id: string; household: string; market: string | null; country: string; currency: string; amount: string | null; openedAt: number; state: string; kind: string; clocks: Clock[]; window: string | null; steps: number }
interface StepRow { at: number; step: string; by: string; kind: string | null; why: string; partnerRef: string | null }
interface ClaimDetail extends Claim { reason: string; payee: string | null; purpose: string | null; resolution: string | null; history: StepRow[] }

const clockTone = (c: Clock): 'ok' | 'void' | 'wait' => (c.status === 'met' ? 'ok' : c.status === 'overdue' ? 'void' : 'wait')
const next = (c: Claim): Clock | undefined => c.clocks.find((x) => x.status !== 'met')

function Head({ title, children }: { title: string; children?: string }) {
  return <div className="ops-head"><h1>{title}</h1>{children ? <p className="muted">{children}</p> : null}</div>
}

// ------------------------------------------------------------------------------------------------ claims

export function Claims({ op }: { op: Operator }) {
  const list = useData<{ claims: Claim[] }>('/api/ops/claims')
  const [open, setOpen] = useState<string | null>(null)
  const label = modeLabel(op.mode)
  return (
    <>
      <Head title="Claims">Each market's clock runs from the day after a person reports a payment. The partner bank decides; this page keeps the dates and the steps.</Head>
      <section className="panel ops-panel" aria-labelledby="cl-h">
        <h2 id="cl-h" className="sr">Claims</h2>
        {list.loading && !list.data ? <Loading what="Reading the claims" /> : <Problem error={list.error} />}
        {list.data && !list.data.claims.length ? <p className="muted">No claims are open, and none closed in the last 90 days.</p> : null}
        {list.data?.claims.length ? (
          <div className="ops-table-wrap"><table className="ops-table stack-table">
            <caption className="sr">Claims, open ones first</caption>
            <thead><tr><th scope="col">Reported</th><th scope="col">Market</th><th scope="col" className="num">Amount{label ? <span className="small muted"> ({label.toLowerCase()})</span> : null}</th><th scope="col">State</th><th scope="col">Next duty</th><th scope="col">Claim</th></tr></thead>
            <tbody>{list.data.claims.map((c) => {
              const n = next(c)
              return (
                <tr key={c.id}>
                  <td>{fmt.at(c.openedAt)}</td>
                  <td>{c.market ? MARKET_WORDS[c.market] : `${MARKET_WORDS[c.country] ?? c.country} (no clock recorded)`}</td>
                  <td className="num">{c.amount ?? 'Not shown to your role'}</td>
                  <td>{c.state === 'open' ? 'Open' : 'Closed'}</td>
                  <td>{n ? <span><Stamp tone={clockTone(n)}>{n.status === 'overdue' ? 'Late' : 'Running'}</Stamp> {dateWords(n.due)}, {dueWords(n.daysLeft)}</span> : c.clocks.length ? 'Every duty met' : 'None recorded'}</td>
                  <td><Btn small onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id}>{open === c.id ? 'Close' : 'Open'}</Btn></td>
                </tr>
              )
            })}</tbody>
          </table></div>
        ) : null}
      </section>
      {open ? <ClaimPanel key={open} id={open} op={op} done={list.reload} /> : null}
    </>
  )
}

function ClaimPanel({ id, op, done }: { id: string; op: Operator; done: () => void }) {
  const [why, setWhy] = useState('')
  const [claim, setClaim] = useState<ClaimDetail | null>(null)
  const view = useAction(async () => { setClaim((await api<{ claim: ClaimDetail }>('POST', `/api/ops/claims/${id}/view`, { why })).claim) })
  const sees = op.sees.includes('claim-detail')
  return (
    <section className="panel ops-panel" aria-labelledby="cd-h">
      <h2 id="cd-h">The claim</h2>
      {!claim && sees ? (
        <form className="ops-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void view.run() }}>
          <Field label="Why are you opening it" hint="Kept in the audit log.">{(f) => <input {...f} className="input" value={why} onChange={(e) => setWhy(e.target.value)} />}</Field>
          <div className="ops-actions"><Btn tone="fill" type="submit" busy={view.busy} disabled={!reasonOk(why)}>Open the claim</Btn></div>
          <Problem error={view.error} />
        </form>
      ) : null}
      {!sees ? <p className="muted">Your roles see the claim's amount and clocks, not its words.</p> : null}
      {claim ? <ClaimBody claim={claim} op={op} done={() => { done(); void view.run() }} /> : null}
    </section>
  )
}

function ClaimBody({ claim, op, done }: { claim: ClaimDetail; op: Operator; done: () => void }) {
  return (
    <>
      <dl className="ops-facts">
        <div><dt>What the person said</dt><dd>{claim.reason}</dd></div>
        <div><dt>Payment</dt><dd>{claim.amount ?? 'Amount not shown to your role'}{claim.payee ? ` to ${claim.payee}` : ''}</dd></div>
        <div><dt>Market</dt><dd>{claim.market ? MARKET_WORDS[claim.market] : `${MARKET_WORDS[claim.country] ?? claim.country}: no clock recorded for this market`}</dd></div>
        <div><dt>Kind</dt><dd>{CLAIM_KIND_WORDS[claim.kind] ?? claim.kind}</dd></div>
        <div><dt>Household</dt><dd><span className="code">{claim.household}</span></dd></div>
      </dl>
      {claim.clocks.length ? (
        <ul className="ops-clocks">{claim.clocks.map((c) => (
          <li key={c.id}>
            <p><Stamp tone={clockTone(c)}>{c.status === 'met' ? 'Met' : c.status === 'overdue' ? 'Late' : 'Running'}</Stamp> <strong>{dateWords(c.due)}</strong>{c.status !== 'met' ? `, ${dueWords(c.daysLeft)}` : ''}. {c.duty}.</p>
            <p className="small muted">{c.source.ref}, <a href={c.source.url} target="_blank" rel="noopener noreferrer">the official page</a>, read {c.source.readOn}.{c.source.status !== 'Verified' ? ' Not verified.' : ''}{c.legalReview ? ' Needs legal review.' : ''}{c.note ? ` ${c.note}` : ''}</p>
          </li>
        ))}</ul>
      ) : null}
      {claim.window ? <p className="small muted">The person's own window: {claim.window}</p> : null}
      <h3>Steps</h3>
      {claim.history.length ? <ol className="ops-steps">{claim.history.map((s) => <li key={`${s.at}-${s.step}`}><strong>{STEP_WORDS[s.step] ?? s.step}</strong>{s.kind ? `: ${CLAIM_KIND_WORDS[s.kind]}` : ''}. {s.why}{s.partnerRef ? ` Partner reference: ${s.partnerRef}.` : ''} <span className="small muted">({s.by}, {fmt.at(s.at)})</span></li>)}</ol> : <p className="muted">No step recorded yet.</p>}
      {op.does.includes('claim-step') ? <StepForm id={claim.id} uk={claim.market === 'UK'} op={op} done={done} /> : null}
    </>
  )
}

/** The steps that change a claim's clocks or meet a duty: they are proposed, and a second operator approves them. */
const FOUR_EYES_STEPS: Readonly<Record<string, 'claim-reclassify' | 'claim-duty-met'>> = { classified: 'claim-reclassify', 'provisional-credit': 'claim-duty-met', 'decided-refund': 'claim-duty-met', 'decided-upheld': 'claim-duty-met' }

function StepForm({ id, uk, op, done }: { id: string; uk: boolean; op: Operator; done: () => void }) {
  const [step, setStep] = useState('passed-to-partner')
  const [kind, setKind] = useState('unauthorised')
  const [partnerRef, setPartnerRef] = useState('')
  const [why, setWhy] = useState('')
  const [made, setMade] = useState(false)
  const proposal = FOUR_EYES_STEPS[step]
  const allowed = (k: string): boolean => { const p = FOUR_EYES_STEPS[k]; return p === undefined || op.proposes.includes(p) }
  const send = useAction(async () => {
    setMade(false)
    if (!proposal) { await api('POST', `/api/ops/claims/${id}/steps`, { step, why }); setWhy(''); done(); return }
    const params = proposal === 'claim-reclassify' ? { kind } : { step, partnerRef }
    const b = await api<Begin & { proposal: { id: string } }>('POST', '/api/ops/proposals/begin', { kind: proposal, target: `dispute:${id}`, params, why })
    await api('POST', '/api/ops/proposals', { challengeId: b.challengeId, response: await signWithPasskey(b) })
    setMade(true); setWhy(''); setPartnerRef(''); done()
  })
  const needsRef = proposal === 'claim-duty-met'
  return (
    <form className="ops-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void send.run() }}>
      <h3>Record a step</h3>
      <p className="small muted">This records what happened. It moves no money: the partner pays and decides. Changing the kind of claim, or recording that the partner met a duty, is signed with your passkey and approved by a second operator.</p>
      <Field label="Step">{(f) => <select {...f} className="input" value={step} onChange={(e) => { setStep(e.target.value); setMade(false) }}>{Object.entries(STEP_WORDS).filter(([k]) => allowed(k)).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>}</Field>
      {step === 'classified' ? <Field label="Kind of claim">{(f) => <select {...f} className="input" value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(CLAIM_KIND_WORDS).filter(([k]) => k !== 'app-scam' || uk).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>}</Field> : null}
      {needsRef ? <Field label="The partner's reference" hint="What the partner gave you for it. Without one, the duty does not show as met.">{(f) => <input {...f} className="input" value={partnerRef} onChange={(e) => setPartnerRef(e.target.value)} autoComplete="off" spellCheck={false} />}</Field> : null}
      <Field label="What happened" hint="Kept in the audit log.">{(f) => <input {...f} className="input" value={why} onChange={(e) => setWhy(e.target.value)} />}</Field>
      <div className="ops-actions"><Btn tone="fill" type="submit" busy={send.busy} disabled={!reasonOk(why) || (needsRef && partnerRef.trim().length < 3)}>{proposal ? 'Sign the proposal with your passkey' : 'Record it'}</Btn></div>
      {made ? <Note tone="ok">Proposed. It waits for a second operator, who finds it under Four eyes.</Note> : null}
      <Problem error={send.error} />
    </form>
  )
}

// ------------------------------------------------------------------------------------------------ households

interface Household { household: string; name: string; handle: string; email: string | null; kind: string; homeCurrency: string; country: string; mode: string; since: number; paused: { since: number; protectiveSellingKept: boolean } | null; openClaims: number }

export function Households({ op }: { op: Operator }) {
  const [q, setQ] = useState('')
  const [why, setWhy] = useState('')
  const [found, setFound] = useState<Household[] | null>(null)
  const find = useAction(async () => { setFound((await api<{ households: Household[] }>('POST', '/api/ops/households/lookup', { q, why })).households) })
  return (
    <>
      <Head title="Households">Find the household you are helping by its exact handle, e-mail address or id. You see what helping needs, and no money.</Head>
      <section className="panel ops-panel" aria-labelledby="hh-find">
        <h2 id="hh-find" className="sr">Find a household</h2>
        <form className="ops-form ops-form-row" onSubmit={(e: FormEvent) => { e.preventDefault(); void find.run() }}>
          <Field label="Handle, e-mail address or id">{(f) => <input {...f} className="input" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" spellCheck={false} />}</Field>
          <Field label="Why" hint="Kept in the audit log.">{(f) => <input {...f} className="input" value={why} onChange={(e) => setWhy(e.target.value)} />}</Field>
          <div className="ops-actions"><Btn tone="fill" type="submit" busy={find.busy} disabled={q.trim().length < 3 || !reasonOk(why)}>Find</Btn></div>
        </form>
        <Problem error={find.error} />
        {found && !found.length ? <p className="muted">No household has exactly that handle, address or id.</p> : null}
      </section>
      {found?.map((h) => <HouseholdCard key={h.household} h={h} op={op} done={(n) => setFound((all) => all?.map((x) => (x.household === n.household ? n : x)) ?? null)} />)}
    </>
  )
}

function HouseholdCard({ h, op, done }: { h: Household; op: Operator; done: (h: Household) => void }) {
  const [pausing, setPausing] = useState(false)
  const [because, setBecause] = useState<'at-request' | 'protect'>('at-request')
  const [why, setWhy] = useState('')
  const pause = useAction(async () => { done((await api<{ household: Household }>('POST', `/api/ops/households/${h.household}/pause`, { because, why })).household); setPausing(false); setWhy('') })
  return (
    <section className="panel ops-panel" aria-labelledby={`hh-${h.household}`}>
      <div className="ops-item-top"><h2 id={`hh-${h.household}`}>{h.name}</h2>{h.paused ? <Stamp tone="wait">Paused</Stamp> : null}</div>
      <dl className="ops-facts">
        <div><dt>Handle</dt><dd>@{h.handle}</dd></div>
        <div><dt>E-mail</dt><dd>{h.email ?? 'None given'}</dd></div>
        <div><dt>Home currency</dt><dd>{h.homeCurrency}</dd></div>
        <div><dt>Country</dt><dd>{MARKET_WORDS[h.country] ?? h.country}</dd></div>
        <div><dt>Money</dt><dd>{modeLabel(h.mode) ?? 'Real money'}</dd></div>
        <div><dt>With QED since</dt><dd>{fmt.dayYear(h.since)}</dd></div>
        <div><dt>QED's own activity</dt><dd>{h.paused ? `Paused since ${fmt.at(h.paused.since)}${h.paused.protectiveSellingKept ? '; protective selling keeps running' : '; protective selling is stopped too'}` : 'Running'}</dd></div>
        <div><dt>Open claims</dt><dd>{h.openClaims}</dd></div>
        <div><dt>Id</dt><dd><span className="code">{h.household}</span></dd></div>
      </dl>
      {op.does.includes('pause-household') && !h.paused ? (pausing ? (
        <form className="ops-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void pause.run() }}>
          <fieldset className="ops-choice"><legend>Why pause QED for this household</legend>
            <label className="check"><input type="radio" name={`b-${h.household}`} checked={because === 'at-request'} onChange={() => setBecause('at-request')} /> The person asked</label>
            <label className="check"><input type="radio" name={`b-${h.household}`} checked={because === 'protect'} onChange={() => setBecause('protect')} /> To protect the account</label>
          </fieldset>
          <Field label="What happened" hint="Kept in the audit log. The household is told it was paused.">{(f) => <input {...f} className="input" value={why} onChange={(e) => setWhy(e.target.value)} />}</Field>
          <p className="small muted">QED stops starting new runs; selling that holds the floor keeps running. Only the household resumes, from its own screen.</p>
          <div className="ops-actions"><Btn tone="fill" type="submit" busy={pause.busy} disabled={!reasonOk(why)}>Pause QED</Btn><Btn onClick={() => setPausing(false)}>Cancel</Btn></div>
          <Problem error={pause.error as ApiError | null} />
        </form>
      ) : <div className="ops-actions"><Btn onClick={() => setPausing(true)}>Pause QED for this household</Btn></div>) : null}
      {h.paused ? <Note tone="wait">Only the household can resume QED, from its own screen.</Note> : null}
    </section>
  )
}

// ------------------------------------------------------------------------------------------------ operator-assisted recovery (O-5)

interface RecoveryCase { id: string; person: string; handle: string; state: string; why: string | null; askedAt: number; updatedAt: number; lapsesAt: number | null; requestId: string | null }

export function Recovery({ op }: { op: Operator }) {
  const d = useData<{ recovery: 'on' | 'off'; words: string | null; cases: RecoveryCase[] }>('/api/ops/recovery')
  return (
    <>
      <Head title="Recovery">For someone who has lost every passkey and every other proof. A new identity check must match the one on record and two operators approve; then the usual recovery wait runs.</Head>
      {d.loading && !d.data ? <Loading what="Reading the recovery cases" /> : <Problem error={d.error} />}
      {d.data?.recovery === 'off' ? <Note tone="wait" title="Switched off">{d.data.words}</Note> : null}
      {d.data && d.data.cases.length ? (
        <section className="panel ops-panel" aria-labelledby="rc-h">
          <h2 id="rc-h">Cases</h2>
          <ul className="ops-list">{d.data.cases.map((c) => <CaseRow key={c.id} c={c} op={op} on={d.data!.recovery === 'on'} done={d.reload} />)}</ul>
        </section>
      ) : d.data ? <p className="muted">No one has asked for help.</p> : null}
    </>
  )
}

function CaseRow({ c, op, on, done }: { c: RecoveryCase; op: Operator; on: boolean; done: () => void }) {
  const [why, setWhy] = useState('')
  const propose = useAction(async () => {
    const b = await api<{ challengeId: string; options: Record<string, unknown> }>('POST', '/api/ops/proposals/begin', { kind: 'assisted-recovery', target: `recovery:${c.id}`, why })
    await api('POST', '/api/ops/proposals', { challengeId: b.challengeId, response: await signWithPasskey(b) })
    setWhy(''); done()
  })
  const may = on && c.state === 'checked' && op.proposes.includes('assisted-recovery')
  return (
    <li className="ops-item">
      <div className="ops-item-top"><h3>@{c.handle}</h3><Stamp tone={c.state === 'opened' ? 'ok' : c.state === 'refused' || c.state === 'lapsed' ? 'void' : 'wait'}>{CASE_WORDS[c.state] ?? c.state}</Stamp></div>
      <dl className="ops-facts">
        <div><dt>Asked</dt><dd>{fmt.at(c.askedAt)}</dd></div>
        {c.lapsesAt ? <div><dt>Lapses</dt><dd>{fmt.at(c.lapsesAt)}</dd></div> : null}
        {c.why ? <div><dt>Why</dt><dd>{c.why}</dd></div> : null}
        <div><dt>Reference</dt><dd><span className="code">{c.id}</span></dd></div>
      </dl>
      {may ? (
        <form className="ops-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void propose.run() }}>
          <Field label="Why help this person back in" hint="Kept in the audit log. A second operator must approve.">{(f) => <input {...f} className="input" value={why} onChange={(e) => setWhy(e.target.value)} />}</Field>
          <div className="ops-actions"><Btn tone="fill" type="submit" busy={propose.busy} disabled={!reasonOk(why)}>Propose with your passkey</Btn></div>
          <Problem error={propose.error} />
        </form>
      ) : null}
    </li>
  )
}
