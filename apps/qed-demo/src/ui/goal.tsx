/**
 * A savings goal, as Save lists it and as its instruction's record shows it (R12 task comparison, gap 5; T3-a to T3-d).
 *
 * One figure leads: what is set aside. Under it the goal at true scale on the money bar (DESIGN.md M14): set aside, the
 * contributions still scheduled, and what would be short on the date. Then the monthly figure QED worked out, when it
 * next moves, and the rule "on track" follows, in the words the server writes. When the goal is behind, the remedies come
 * as figures, each one press from being done: more a month or a later date (the goal signed again, the passkey signing
 * the new document), or a sum now (a payment by hand into the set-aside, approved with the passkey). When it is reached,
 * its date has passed or it was stopped, what happens to the money is said, with releasing it (the passkey again).
 *
 * R16: the card is a savings card. Name and standing, the target and its date, what is set aside with its share of the
 * target, the bar, three readings (each month, next, on the date), then the actions in place: add money (a sum by hand,
 * the same payment the "sum now" remedy makes), release, and change (the composer at the goal's own address with
 * /amend). How the standing is worked out is one disclosure. On Save the goal's page is inside Save (/save/auto/:id),
 * where it is paused or stopped; Save's "Automatic saving" lists it with the way there.
 *
 * Every figure is the server's (server/goals.ts); the share of the target is the only thing worked out here. The approval
 * sheets are UX only: what authorises is the server's check of the passkey's signature over each document's fingerprint.
 */
import { useId, useState } from 'react'
import { api, fmt, keepFigure, navigate } from '../lib/core.ts'
import { withPasskeyIfAsked } from '../lib/stepup.ts'
import type { ActionPreview, GoalView } from '../lib/types.ts'
import { ActionDoc, ApprovalSheet, type AuthDoc, InstrumentDoc, type PendingApproval } from './instrument.tsx'
import { Btn, Field, Link, MoneyBar, MoneyInput, Problem, Sheet, Stamp, useAction, useSession } from './kit.tsx'
import { EXAMPLE_APPROVES, inExample } from './example-exit.tsx'

const STAMP: Record<GoalView['status'], [string, 'ok' | 'wait' | 'plain']> = {
  'on-track': ['On track', 'ok'], behind: ['Behind', 'wait'], reached: ['Reached', 'ok'], 'date-passed': ['Its date has passed', 'plain'], stopped: ['Stopped', 'plain'], draft: ['Not signed yet', 'plain'],
}
const MODE: Record<string, string> = { approve: 'QED asks you first', notify: 'QED tells you first', auto: 'QED does it on its own' }
const ordinal = (d: number): string => `${d}${d % 10 === 1 && d !== 11 ? 'st' : d % 10 === 2 && d !== 12 ? 'nd' : d % 10 === 3 && d !== 13 ? 'rd' : 'th'}`
const day = (iso: string): string => fmt.isoDay(iso)
/**
 * Every amount the card shows, exactly: whole units when it is whole, the currency's own decimals when it is not (never "₹12,000.00", and
 * never rounded: R17 FIX-V1, C-7, the card read "₹50,001 by 30 Apr 2027" under a goal of ₹50,000.50). The home currency's own minor unit,
 * so a three-decimal currency is exact too.
 */
const rs = (minor: number): string => fmt.exact(minor)
/** R17 K-FIX (QA-MONEY F3): why "Review" cannot go on yet, said by the field when pressed; never a button disabled for want of input. */
/** R17 K-FIX (QA-H18 F4): what was typed but cannot be read as an amount: a minus, or nothing above zero, asks for an amount above zero; anything else, for figures. */
function unreadable(typed: string | undefined): string | null {
  if (!typed || !typed.trim()) return null
  return /^\s*[-−–]/.test(typed) || (/\d/.test(typed) && !/[1-9]/.test(typed)) ? 'Enter an amount above zero.' : 'Enter the amount in figures, such as 5,000.'
}
export function addMoneyWhy(sum: number | null, typed?: string): string | null {
  if (sum === null) return unreadable(typed) ?? 'Enter how much to add.'
  return sum <= 0 ? 'Enter an amount above zero.' : null
}
/** And for a release: an amount above zero, at most what is set aside. */
export function releaseWhy(v: number | null, setAside: number, typed?: string): string | null {
  if (v === null) return unreadable(typed) ?? 'Enter how much to release.'
  if (v <= 0) return 'Enter an amount above zero.'
  return v > setAside ? `At most ${rs(setAside)} is set aside for this goal.` : null
}

/** A sum with its paise set smaller (Home's way of writing the figure a person reads first). */
function Sum({ paise }: { paise: number }) {
  const s = fmt.money(paise, true), dot = s.lastIndexOf('.')
  return dot < 0 ? <>{s}</> : <>{s.slice(0, dot)}<span className="paise">{s.slice(dot)}</span></>
}

type Pending =
  | { kind: 'sign'; approval: PendingApproval; doc: AuthDoc; version: number; said: string }
  | { kind: 'now'; approval: PendingApproval; preview: ActionPreview; amount: number }
  | { kind: 'release'; approval: PendingApproval; preview: { summary: string; lines: ActionPreview['lines']; document: string; amount: number } }

/** The goal at true scale: set aside, still to come, and short; its label says every part with its figure. */
function GoalBar({ g }: { g: GoalView }) {
  const held = g.setAside + g.onItsWay
  const live = g.status === 'on-track' || g.status === 'behind' || g.status === 'draft'
  const coming = live ? g.scheduled.amount + g.growth : 0
  const short = g.status === 'reached' ? 0 : g.shortfall
  const label = g.status === 'reached'
    ? `${rs(held)} set aside, the whole of ${rs(g.target)}.`
    : `${held ? `${rs(held)} set aside` : 'Nothing set aside yet'}${coming ? `${held ? ' and' : ','} ${rs(coming)} still to come` : ''}: ${rs(g.projected)} by ${day(g.date)}${short ? `, ${rs(short)} short of ${rs(g.target)}` : `, the whole of ${rs(g.target)}`}.`
  return (
    <MoneyBar className="sv-goal-bar" label={label} parts={[{ tone: 'kept', value: held }, { tone: 'pay', value: coming }, { tone: 'short', value: short }]} keys={[
      { tone: 'kept', text: <>Set aside <b>{rs(held)}</b></> },
      ...(coming > 0 ? [{ tone: 'pay' as const, text: <>Still to come <b>{rs(coming)}</b></> }] : []),
      ...(short > 0 ? [{ tone: 'short' as const, text: <>Short <b>{rs(short)}</b></> }] : []),
    ]} />
  )
}

export function GoalCard({ g, onChanged, onRecord = false }: { g: GoalView; onChanged: () => void; onRecord?: boolean }) {
  const { session } = useSession()
  // R17 I-WORDS (DELTA-I N-I-06): who approves each way to catch up, true of the example (one tap) and an own account (the passkey)
  const signs = inExample(session) ? 'the example approves it with one tap' : 'your passkey signs it', approves = inExample(session) ? 'the example approves it with one tap' : 'your passkey approves it'
  const hid = useId(), fixId = useId()
  const [pending, setPending] = useState<Pending | null>(null)
  const [releasing, setReleasing] = useState<number | null>(null)
  const [adding, setAdding] = useState(false)
  const [sum, setSum] = useState<number | null>(null)
  // R17 K-FIX: pressed without an amount it can take, each button says why by its field
  const [addAsked, setAddAsked] = useState(false), [relAsked, setRelAsked] = useState(false)
  // R17 K-FIX (QA-H18 F4): what was typed, so a field that cannot read it ("-50") says why
  const [sumTyped, setSumTyped] = useState(''), [relTyped, setRelTyped] = useState('')
  const [said, setSaid] = useState('')
  const held = g.setAside + g.onItsWay
  const share = g.target > 0 ? Math.min(100, Math.floor((held / g.target) * 100)) : 0
  const r = g.remedies
  const inForce = g.state === 'active' || g.state === 'paused'
  // the goal's own page: inside Save when the card stands on Save (/save/auto/:id); on its record, the record's own
  // address, whichever section drew it. Changing it is that address with /amend (the router draws the composer there).
  const page = onRecord ? location.pathname.replace(/\/+$/, '') : `/save/auto/${g.id}`
  const [stampWord, stampTone] = g.status === 'behind' && g.paused ? ['Paused, and behind', 'wait' as const] : g.status === 'stopped' && g.state !== 'revoked' ? ['Ended', 'plain' as const] : STAMP[g.status]

  // more a month, or a later date: the goal signed again; the server works out the monthly figure from what is set aside
  const resign = useAction(async (date?: string) => {
    setSaid('')
    const params = { name: g.name, target: g.target, date: date ?? g.date, schedule: { type: 'monthly', day: g.day, at: '10:00' }, growthBps: g.growthBps, ...(date ? { amount: g.monthly } : {}) }
    const authority = { runMode: g.runMode ?? 'approve', ...(g.runMode === 'notify' ? { noticeSec: g.noticeSec } : {}) }
    const saved = await api<{ programId: string; contradictions: { id: string; text: string }[] }>('POST', `/api/programs/${g.id}/draft`, { params, authority })
    // a contradiction is the owner's to accept, on the instruction's own page; it is never accepted for them here
    if (saved.contradictions.length) { navigate(page); return }
    const a = await api<PendingApproval & { doc: AuthDoc; version: number }>('POST', `/api/programs/${g.id}/approval`, {})
    setPending({ kind: 'sign', approval: a, doc: a.doc, version: a.version, said: date ? `Signed: ${g.name} by ${day(date)}.` : 'Signed: the new monthly figure is in force.' })
  })
  const topUp = useAction(async (amount: number) => {
    setSaid('')
    const pv = await api<PendingApproval & ActionPreview>('POST', '/api/actions/preview', { kind: 'payment', purpose: 'goal', goalId: g.id, amount })
    setAdding(false)
    setPending({ kind: 'now', approval: pv, preview: pv, amount })
  })
  const prepare = useAction(async () => {
    const amount = releasing ?? held
    const p = await api<PendingApproval & { summary: string; lines: ActionPreview['lines']; document: string }>('POST', `/api/goals/${g.id}/release/prepare`, { amount })
    setReleasing(null)
    setPending({ kind: 'release', approval: p, preview: { summary: p.summary, lines: p.lines, document: p.document, amount } })
  })
  const resume = useAction(async () => { await withPasskeyIfAsked(() => api('POST', `/api/programs/${g.id}/resume`), session.hasPasskey); setSaid(`Resumed: ${g.name} sets money aside again from its next day.`); onChanged() })

  const next = g.waiting ? `Waiting for your approval${g.waiting.deadline ? `, until ${fmt.dayTime(g.waiting.deadline)}` : ''}` : g.state === 'active' && g.next ? fmt.dayTime(g.next) : g.paused ? 'None while it is paused' : g.status === 'draft' ? 'Not until you sign it' : 'None: nothing more is moved'
  const again = g.paused ? ' Signing resumes it.' : ''
  return (
    <article className={`sv-goal ${g.status}`} id={`goal-${g.id}`} aria-labelledby={hid}>
      <div className="sv-goal-in">
      <div className="sv-goal-main">
        <div className="sv-goal-head">
          <h3 id={hid}>{g.name}</h3>
          <Stamp tone={stampTone}>{stampWord}</Stamp>
        </div>
        <p className="sv-goal-by">{rs(g.target)} by {day(g.date)}</p>
        <p className="sv-goal-k"><span>Set aside</span><span className="sv-goal-share">{share}% of {rs(g.target)}</span></p>
        <p className="sv-goal-v" data-resolve=""><Sum paise={held} /></p>
        {g.onItsWay > 0 ? <p className="sv-goal-s">{rs(g.onItsWay)} of it is on its way from your bank account.</p> : null}
        <GoalBar g={g} />
      </div>
      <dl className="sv-goal-facts">
        <div><dt>Each month</dt><dd>{rs(g.monthly)} on the {ordinal(g.day)}</dd><dd className="sv-goal-note">{MODE[g.runMode ?? 'approve'] ?? 'QED asks you first'}</dd></div>
        <div><dt>Next</dt><dd>{next}</dd></div>
        <div><dt>On {day(g.date)}</dt><dd className={g.shortfall > 0 && g.status !== 'reached' ? 'short' : ''}>{rs(g.projected)}</dd><dd className="sv-goal-note">{g.status === 'reached' ? 'Reached' : g.shortfall > 0 ? `${rs(g.shortfall)} short` : 'The whole amount'}{g.growthBps > 0 && g.status !== 'reached' ? ', at the growth you assume (not a forecast)' : ''}</dd></div>
      </dl>
      <div className="sv-goal-acts">
        {g.status === 'draft' ? <Link className="btn sm fill" to={page}>Review and sign<span className="sr"> “{g.name}”</span></Link> : null}
        {inForce && g.status !== 'reached' ? <Btn small onClick={() => { setSaid(''); setSum(null); setAdding(true) }}>Add money<span className="sr"> to {g.name}</span></Btn> : null}
        {g.setAside > 0 ? <Btn small onClick={() => { setSaid(''); setReleasing(g.setAside) }}>Release<span className="sr"> money set aside for {g.name}</span></Btn> : null}
        {inForce ? <Link className="btn sm" to={`${page}/amend`}>{onRecord ? 'Change it' : 'Change'}<span className="sr">: {g.name}</span></Link> : null}
        {onRecord || inForce ? null : <Link className="btn sm quiet" to={page}>Its instruction<span className="sr">: {g.name}</span></Link>}
      </div>
      {g.status === 'behind' ? (
        <div className="sv-goal-fix">
          <p className="sv-goal-fix-h" id={fixId}>{g.paused ? 'It is paused. To catch up' : 'To catch up, any one of these'}</p>
          <ul aria-labelledby={fixId}>
            {g.paused ? <li><span><b>Resume it</b><small>{g.resumeEnough ? `${rs(g.monthly)} a month then reaches ${rs(g.target)} by ${day(g.date)}.` : 'Then one of the figures below as well.'}</small></span><Btn small tone="fill" busy={resume.busy} onClick={() => void resume.run()}>Resume<span className="sr"> {g.name}</span></Btn></li> : null}
            {r?.more ? <li><span><b>{rs(r.more.extra)} more a month</b><small>{rs(r.more.monthly)} a month from the next one; {signs}.{again}</small></span><Btn small busy={resign.busy} onClick={() => void resign.run()}>Sign {rs(r.more.monthly)} a month<span className="sr"> for {g.name}</span></Btn></li> : null}
            {r?.later ? <li><span><b>{day(r.later.date)} instead of {day(g.date)}</b><small>The same {rs(g.monthly)} a month, for longer; {signs}.{again}</small></span><Btn small busy={resign.busy} onClick={() => void resign.run(r.later!.date)}>Sign the later date<span className="sr"> of {day(r.later.date)} for {g.name}</span></Btn></li> : null}
            {r?.now ? <li><span><b>{rs(r.now.amount)} now</b><small>Once, from your bank account; {approves}.</small></span><Btn small busy={topUp.busy && !adding} onClick={() => void topUp.run(r.now!.amount)}>Set aside {rs(r.now.amount)}<span className="sr"> now for {g.name}</span></Btn></li> : null}
          </ul>
        </div>
      ) : g.status !== 'on-track' ? <p className="sv-goal-if">{g.ifNothing}</p> : null}
      <details className="sv-more sv-goal-how">
        <summary>How this is worked out<span className="sr">: {g.name}</span></summary>
        <p className="sv-goal-rule">{keepFigure(g.rule)}</p>
        {g.status === 'behind' ? <p className="sv-goal-rule">{g.ifNothing}</p> : null}
      </details>
      <Problem error={resign.error ?? (adding ? null : topUp.error) ?? resume.error} />
      <p className="sr" role="status">{said}</p>
      </div>

      <Sheet open={adding} title={`Add money to ${g.name}`} onClose={() => setAdding(false)}
        foot={<><Btn onClick={() => setAdding(false)}>Not now</Btn><Btn tone="fill" busy={topUp.busy} onClick={() => { if (addMoneyWhy(sum, sumTyped)) { setAddAsked(true); return } void topUp.run(sum!) }}>Review</Btn></>}>
        <p>Once, from your bank account into this goal. {inExample(session) ? EXAMPLE_APPROVES : 'Your passkey approves it.'}</p>
        <Field label="How much to add" hint={`${rs(held)} of ${rs(g.target)} is set aside`} error={topUp.error?.fields.amount ?? (addAsked ? addMoneyWhy(sum, sumTyped) ?? undefined : undefined)}>{(p) => <MoneyInput {...p} value={sum} onChange={(v, typed) => { setSum(v); setSumTyped(typed ?? ''); setAddAsked(false) }} />}</Field>
        <Problem error={topUp.error && !topUp.error.fields.amount ? topUp.error : null} />
      </Sheet>

      <Sheet open={releasing !== null} title={`Release money set aside for ${g.name}`} onClose={() => setReleasing(null)}
        foot={<><Btn onClick={() => setReleasing(null)}>Not now</Btn><Btn tone="fill" busy={prepare.busy} onClick={() => { if (releaseWhy(releasing, g.setAside, relTyped)) { setRelAsked(true); return } void prepare.run() }}>Review the release</Btn></>}>
        <p>It goes back to your bank account at once, where it is free to use. {inForce ? 'The goal\'s instruction carries on as you signed it; to stop saving for this, revoke it on its page.' : 'Nothing more is set aside for this goal.'}</p>
        <Field label="How much to release" hint={`${rs(g.setAside)} is set aside`} error={prepare.error?.fields.amount ?? (relAsked ? releaseWhy(releasing, g.setAside, relTyped) ?? undefined : undefined)}>{(p) => <MoneyInput {...p} value={releasing} onChange={(v, typed) => { setReleasing(v); setRelTyped(typed ?? ''); setRelAsked(false) }} />}</Field>
        <Problem error={prepare.error && !prepare.error.fields.amount ? prepare.error : null} />
      </Sheet>

      <ApprovalSheet approval={pending?.approval ?? null}
        title={pending?.kind === 'sign' ? `Sign "${g.name}" again` : pending?.kind === 'now' ? 'Set money aside now' : 'Release money set aside'}
        action={pending?.kind === 'sign' ? 'Sign and put in force' : pending?.kind === 'now' ? 'Set it aside' : 'Release it'}
        onClose={() => setPending(null)}
        onApproved={async (approvalId) => {
          const p = pending!
          if (p.kind === 'sign') { await api('POST', `/api/programs/${g.id}/activate`, { approvalId }); setSaid(p.said) }
          else if (p.kind === 'now') { await api('POST', '/api/actions', { approvalId }); setSaid(`Approved: ${rs(p.amount)} is being set aside for ${g.name}.`) }
          else { await api('POST', `/api/goals/${g.id}/release`, { approvalId }); setSaid(`Released ${rs(p.preview.amount)} to your bank account.`) }
          setPending(null)
          onChanged()
        }}>
        {pending?.kind === 'sign' ? <InstrumentDoc doc={pending.doc} version={pending.version} state="review" /> : null}
        {pending?.kind === 'now' ? <ActionDoc summary={pending.preview.summary} lines={pending.preview.lines} warnings={pending.preview.warnings} worst={pending.preview.worst} document={pending.preview.document} /> : null}
        {pending?.kind === 'release' ? <ActionDoc summary={pending.preview.summary} lines={pending.preview.lines} warnings={[]} document={pending.preview.document} /> : null}
      </ApprovalSheet>
    </article>
  )
}
