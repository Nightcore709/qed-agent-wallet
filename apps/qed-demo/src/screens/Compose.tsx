/**
 * Writing or amending an instruction, as a guided form (DESIGN.md "Meridian"). First the kinds QED can follow, by
 * what they are for. Then one glass surface: three numbered steps on the left (what it does, its limits, how it acts) and,
 * beside them, what signing would allow, worked out by QED's server from your recorded position as you type and tinted
 * with QED's tide because it is what QED would be allowed: the document's own words for what it does; its limits on one
 * scale with its effect on your worst case against your floor; when it first runs and what each run then waits for; what
 * it costs; the server's own reason, refusals and warnings; what signing means in plain words (R17 review: never folded); and the
 * one button. R17: everything else (every figure with how it was worked out, the document word for word, what happens next) is
 * one disclosure under the button, so the page says what a person decides and no more. What you set here is a rule; QED's server is what refuses a run beyond it.
 * Nothing is saved, and nothing can act, until you sign the document; the approval sheet that signs it is UX only (the
 * hold and the button express intent), and the server checks the passkey's signature over the document's fingerprint.
 */
import { ChevronRight, HandCoins, PiggyBank, Receipt, Scale, ShieldCheck, Split, Target, TrendingDown, TrendingUp } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { api, ApiError, fmt, getDisplayZone, navigate, useData, useLocation, zoneDay, zoneEndOfDay } from '../lib/core.ts'
import { zoneFieldWords } from '../ui/zone-choice.ts'
import { ApprovalSheet, type AuthDoc, InstrumentDoc, type PendingApproval } from '../ui/instrument.tsx'
import { Basis, Btn, Crumb, Field, Link, Loading, MoneyInput, Note, Problem, useAction, useSession, useStickySide } from '../ui/kit.tsx'
import { EXAMPLE_APPROVES, inExample } from '../ui/example-exit.tsx'
import { Fold } from '../ui/enforced.tsx'
import { missingSentence, Suggest, SubmitRefusal, useRefusalFocus } from '../ui/form-check.tsx'
import { useFeatures } from '../ui/closed.tsx'
import type { Analysis, Authority, Draft, GoalsView, Home, Market, MarketInstrument, ProgramDetail, Proposal } from '../lib/types.ts'
import { Consequences } from './Instructions.tsx'
import { carry, dropDraft, readDraft, safeFrom, writeDraft } from '../lib/return-to.ts'
import { composeHeading, composePath, flowOfKind, flowOfPath, RULES } from '../lib/flows.ts'

type P = Record<string, unknown>
type Sched = { type: 'every'; minutes: number } | { type: 'daily'; at: string } | { type: 'weekly'; weekday: number; at: string } | { type: 'monthly'; day: number; at: string }
const DAY = 86_400_000
// R17 G-FORMS (W-07): a new instruction starts with nothing chosen for the person: no fund, no figure, no schedule, no limit and
// no end date. QED's suggested limits, end date and goal day are shown beside their fields with a button to use them (Suggest).
// Two defaults stay because they protect the household: how it acts starts as "Ask me each time" (nothing moves until each run
// is approved), and a sweep brings money back from the fund when the bank falls below what the person keeps there (topUp), so
// parking cash never leaves the bank short. A goal counts no growth unless the person names a rate, the cautious assumption.
const DEFAULTS: Record<string, P> = {
  invest: {},
  sweep: { topUp: true },
  swp: {},
  // R17 G-FORMS2: the paydown, rebalance and split composers start empty as the others do: no card figure (it was 10,000), no
  // funds or shares (70/30), no schedule (weekly at 11:00), no share or income floor (10%, 5,000). A rebalance starts with the two
  // empty rows it needs and a split with one. A rebalance's band stays: it limits how often QED trades, so the household is not
  // charged a spread on every small drift.
  paydown: {},
  bills: { payeeHandles: [] },
  exit: {},
  floor: {},
  rebalance: { legs: [{ instrumentId: '' }, { instrumentId: '' }], bandBps: 500 },
  split: { rules: [{ to: '' }] },
  goal: { name: '', date: '', growthBps: 0 },
}
/** The money figures among the starting figures, each a rupee sum. */
const MONEY_KEYS = ['amount', 'keep', 'minMove', 'capPerBill', 'minIncome'] as const
/**
 * R17 review: the figures a new instruction starts from, in the household's home currency. The rupee's are the table above. For
 * another currency the money figures start EMPTY: a rupee figure carried over as a number (₹5,000 as £5,000, eighty times the
 * money) is never offered, and the person types their own (a bills cap and a goal are what such a household may sign).
 */
export function startingParams(kind: string, home: string): P {
  const d = structuredClone(DEFAULTS[kind] ?? {})
  if (home !== 'INR') for (const k of MONEY_KEYS) delete d[k]
  return d
}
/** R17 review: whether a kept draft holds anything the person typed, so "Your draft is back" is not said of the starting figures. */
export function typedSince(stored: { params: P; auth?: unknown; accepted?: unknown[]; savedId?: string | null }, start: P): boolean {
  const auth = stored.auth && typeof stored.auth === 'object' ? Object.keys(stored.auth).length : 0
  return auth > 0 || (stored.accepted?.length ?? 0) > 0 || !!stored.savedId || canonicalJson(stored.params) !== canonicalJson(start)
}
const canonicalJson = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x))
/** A goal's monthly figure is worked out by QED's server each time it is drafted, so a stored one is never sent back. */
const goalParams = (p: P): P => { const { amount: _monthly, ...rest } = p; return rest }
const GROWTH = [0, 200, 300, 400, 500, 600, 700, 800]
const ordinal = (d: number): string => `${d}${d % 10 === 1 && d !== 11 ? 'st' : d % 10 === 2 && d !== 12 ? 'nd' : d % 10 === 3 && d !== 13 ? 'rd' : 'th'}`
const PILLARS: [string, string][] = [['spend', 'Spending'], ['save', 'Saving and debt'], ['grow', 'Growing'], ['earn', 'Earning'], ['protect', 'Protecting']]
const KIND_ICON: Record<string, typeof Receipt> = { bills: Receipt, sweep: PiggyBank, swp: HandCoins, paydown: HandCoins, invest: TrendingUp, rebalance: Scale, split: Split, exit: TrendingDown, floor: ShieldCheck, goal: Target }
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
// R17 D-c: an authority's last day ends at 23:59 in the household's zone, the zone a new instruction's clock times are read in
// (server/programs.ts buildDraft: format 2 states the household's zone); its dates are the household's days
const endOfDay = (date: string): number => { try { return zoneEndOfDay(date) } catch { return Number.NaN } }
const istDate = zoneDay
/** What each way of acting means for a run, in one short sentence beside when it first runs. */
const MODE_SHORT: Record<string, string> = { approve: 'Each run waits for your approval.', notify: 'Each run goes ahead after its notice unless you object.', auto: 'Each run goes ahead inside the limits without asking.' }
/** The same at length, for "What happens next". */
const MODE_MEANS: Record<string, string> = {
  approve: 'Each run is prepared and waits for you. Nothing moves until you approve that run; a request you do not answer lapses after 24 hours.',
  notify: 'You are told before every run, and the run goes ahead at its time unless you object to it.',
  auto: 'Each run goes ahead inside the limits without asking. You see every run, and can pause or revoke at any time.',
}

function InstrumentSelect({ value, onChange, market, only, ...p }: { value: string; onChange: (v: string) => void; market: Market; only?: (i: MarketInstrument) => boolean; id?: string }) {
  const list = market.instruments.filter((i) => i.tradable && (!only || only(i)))
  const funds = list.filter((i) => i.kind === 'mutual_fund'), digital = list.filter((i) => i.kind === 'crypto_spot')
  return (
    <select className="input" {...p} value={value} onChange={(e) => onChange(e.target.value)}>
      {!value ? <option value="">Choose one</option> : null}
      {funds.length ? <optgroup label="Mutual funds (priced once a day at NAV)">{funds.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</optgroup> : null}
      {digital.length ? <optgroup label="Digital assets (live order book, in rupees)">{digital.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</optgroup> : null}
    </select>
  )
}

/** A schedule as typed: R17 G-FORMS, how often, the day and the time start empty and are the person's to choose. */
type SchedDraft = { type?: Sched['type']; minutes?: number; at?: string; weekday?: number; day?: number }
const drop = <T extends Record<string, unknown>>(o: T, k: string): T => { const { [k]: _gone, ...rest } = o; return rest as T }
/** The part of a schedule still to choose, or null when it is whole. */
export function schedGap(v: SchedDraft | undefined): 'type' | 'day' | 'weekday' | 'minutes' | 'at' | null {
  if (!v?.type) return 'type'
  if (v.type === 'every') return v.minutes ? null : 'minutes'
  if (v.type === 'monthly' && !v.day) return 'day'
  if (v.type === 'weekly' && v.weekday === undefined) return 'weekday'
  return v.at ? null : 'at'
}

/** One thing still to fill in: its field, the words for it in the sentence by the button, and the words beside the field. */
type Gap = { key: string; words: string; err: string }
/**
 * R17 G-FORMS: what a person has still to fill in under "What it does" before QED can work anything out. Nothing here has a
 * starting value, so each is the person's own. Zero is a real answer where it is one, and is typed.
 */
export function paramGaps(kind: string, p: P): Gap[] {
  const g: Gap[] = []
  const num = (k: string): boolean => typeof p[k] === 'number'
  if (['invest', 'sweep', 'swp', 'exit'].includes(kind) && !p.instrumentId) g.push({ key: 'instrumentId', words: kind === 'invest' ? 'what to buy' : kind === 'exit' ? 'what to sell' : 'the fund', err: kind === 'invest' ? 'Choose what to buy.' : kind === 'exit' ? 'Choose what to sell.' : 'Choose a fund.' })
  if ((kind === 'invest' || kind === 'swp') && !num('amount')) g.push({ key: 'amount', words: 'how much each time', err: 'Enter how much each time.' })
  if (kind === 'sweep') {
    if (!num('keep')) g.push({ key: 'keep', words: 'how much to keep in the bank', err: 'Enter how much to keep in the bank. Zero is an answer: type 0.' })
    if (!num('minMove')) g.push({ key: 'minMove', words: 'the least worth moving', err: 'Enter the least worth moving.' })
  }
  // a rebalance's holdings stand above its schedule: named first
  if (kind === 'rebalance' && ((p.legs ?? []) as { instrumentId?: string; weightBps?: unknown }[]).some((l) => !l.instrumentId || typeof l.weightBps !== 'number')) g.push({ key: 'legs', words: 'each holding and its share', err: 'Choose each holding and type its share.' })
  if (['invest', 'sweep', 'swp', 'rebalance'].includes(kind) && schedGap(p.schedule as SchedDraft | undefined)) g.push({ key: 'schedule', words: 'when it runs', err: 'Choose when it runs.' })
  if (kind === 'bills') {
    if (!((p.payeeHandles ?? []) as string[]).length) g.push({ key: 'payeeHandles', words: 'who it may pay', err: 'Tick who it may pay.' })
    if (!num('capPerBill')) g.push({ key: 'capPerBill', words: 'the most for one bill', err: 'Enter the most for one bill.' })
  }
  if (kind === 'goal') {
    if (!String(p.name ?? '').trim()) g.push({ key: 'name', words: 'what it is for', err: 'Say what it is for.' })
    if (!num('target')) g.push({ key: 'target', words: 'how much', err: 'Enter how much.' })
    if (!p.date) g.push({ key: 'date', words: 'by when', err: 'Choose the date.' })
  }
  if (kind === 'exit') {
    if (p.mode !== 'trail' && p.mode !== 'below') g.push({ key: 'mode', words: 'when to sell', err: 'Choose when to sell.' })
    else if (p.mode === 'trail' ? !num('trailPct') : !p.price) g.push(p.mode === 'trail' ? { key: 'trailPct', words: 'the fall from the high', err: 'Enter the fall from the high, in percent.' } : { key: 'price', words: 'the price', err: 'Enter the price to sell at or below.' })
    if (!num('sellBps')) g.push({ key: 'sellBps', words: 'how much of it', err: 'Choose how much of it to sell.' })
  }
  if (kind === 'floor' && !num('buffer')) g.push({ key: 'buffer', words: 'how much above the floor', err: 'Enter how much above the floor. Zero is an answer: type 0.' })
  if (kind === 'paydown') {
    const plan = (p.plan ?? {}) as Record<string, unknown>
    for (const [k, words] of PLAN_WORDS) if (typeof plan[k] !== 'number') g.push({ key: `plan.${k}`, words, err: 'Enter an amount. Zero is an answer: type 0.' })
  }
  if (kind === 'split') {
    const rules = (p.rules ?? []) as { to?: string; instrumentId?: string; shareBps?: unknown }[]
    if (!rules.length || rules.some((r) => (r.to !== 'fund' && r.to !== 'card') || (r.to === 'fund' && !r.instrumentId) || typeof r.shareBps !== 'number')) g.push({ key: 'rules', words: 'each share and where it goes', err: 'Type each share and choose where it goes.' })
    if (!num('minIncome')) g.push({ key: 'minIncome', words: 'the least income to split', err: 'Enter the least income to split.' })
  }
  return g
}
/**
 * R17 K-FIX (QA-MONEY F4): the refusal by a composer's button. It names what is empty; when a filled field is refused as well (an amount
 * of 0 where the least is 100), it says to fix that too, where before it named only the empty ones.
 */
export function buttonRefusal(missingWords: string[], fixFields: boolean): string {
  if (missingWords.length) return `${missingSentence(missingWords)}${fixFields ? ' Fix the fields marked as refused, too.' : ''}`
  return fixFields ? 'Nothing was sent. Fix the fields marked above.' : ''
}
/** A debt plan's five amounts, each the person's (zero is typed where it is the answer), in the words a refusal names them by. */
const PLAN_WORDS: [string, string][] = [['card', 'the credit card'], ['personal_loan', 'the personal loan'], ['home_loan', 'the home loan'], ['fd', 'the fixed deposit'], ['liquid_fund', 'the liquid fund']]
/**
 * R17 G-FORMS: what the person states before saving or signing, where QED suggests a figure beside the field (its limits, its end
 * date, a goal's day) or would otherwise pick one (when a bill is paid). The words are the server's (server/stated.ts).
 */
export function statedGaps(kind: string, p: P, a: Partial<Authority>): Gap[] {
  const g: Gap[] = []
  if (kind === 'bills' && typeof p.leadMinutes !== 'number') g.push({ key: 'leadMinutes', words: 'when to pay each bill', err: 'Choose when to pay each bill.' })
  if (kind === 'goal' && !(p.schedule as SchedDraft | undefined)?.day) g.push({ key: 'schedule', words: 'the day to set money aside', err: 'Choose the day of the month to set money aside.' })
  if (kind !== 'goal' && kind !== 'exit' && kind !== 'floor') {
    if (typeof a.maxPerRun !== 'number') g.push({ key: 'maxPerRun', words: 'the most in one run', err: 'Enter the most it may move in one run.' })
    if (typeof a.maxPerMonth !== 'number') g.push({ key: 'maxPerMonth', words: 'the most in one month', err: 'Enter the most it may move in one month.' })
  }
  if (kind !== 'goal' && typeof a.expiresAt !== 'number') g.push({ key: 'expiresAt', words: 'the day its authority ends', err: 'Choose the day its authority ends.' })
  return g
}

function ScheduleField({ value, onChange, error, only }: { value: SchedDraft | undefined; onChange: (s: SchedDraft) => void; error?: string | undefined; only?: Sched['type'][] }) {
  const offer = (t: Sched['type']): boolean => !only || only.includes(t)
  const v: SchedDraft = value ?? {}
  // the error is said beside the part still to choose; a whole schedule the server refuses says it under the group
  const gap = error ? schedGap(v) : null
  const on = (k: NonNullable<ReturnType<typeof schedGap>>): string | undefined => (gap === k ? error : undefined)
  return (
    <fieldset className="pr-cw-group">
      <legend>When it runs</legend>
      <div className="form-grid cols-3 fields">
        <Field label="How often" error={on('type')}>{(p) => (
          <select {...p} className="input" value={v.type ?? ''} onChange={(e) => { const t = e.target.value; onChange(t === '' ? {} : t === 'every' ? { type: 'every' } : { type: t as Sched['type'], ...(v.at ? { at: v.at } : {}) }) }}>
            {!v.type ? <option value="">Choose how often</option> : null}
            {offer('monthly') ? <option value="monthly">Every month</option> : null}{offer('weekly') ? <option value="weekly">Every week</option> : null}{offer('daily') ? <option value="daily">Every day</option> : null}{offer('every') ? <option value="every">Every so many minutes</option> : null}
          </select>)}</Field>
        {v.type === 'monthly' ? <Field label="On day" hint="1 to 28." error={on('day')}>{(p) => <input {...p} className="input" type="number" min={1} max={28} value={v.day ?? ''} onChange={(e) => onChange(e.target.value === '' ? drop(v, 'day') : { ...v, day: Number(e.target.value) })} />}</Field> : null}
        {v.type === 'weekly' ? <Field label="On" error={on('weekday')}>{(p) => <select {...p} className="input" value={v.weekday ?? ''} onChange={(e) => onChange(e.target.value === '' ? drop(v, 'weekday') : { ...v, weekday: Number(e.target.value) })}>{v.weekday === undefined ? <option value="">Choose a day</option> : null}{WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>}</Field> : null}
        {v.type === 'every' ? <Field label="Minutes between runs" hint="Short intervals are for trying things out." error={on('minutes')}>{(p) => <input {...p} className="input" type="number" min={1} max={10080} value={v.minutes ?? ''} onChange={(e) => onChange(e.target.value === '' ? { type: 'every' } : { type: 'every', minutes: Number(e.target.value) })} />}</Field>
          : v.type ? <Field label={`At (${zoneFieldWords(getDisplayZone())})`} error={on('at')}>{(p) => <input {...p} className="input" type="time" value={v.at ?? ''} onChange={(e) => onChange(e.target.value ? { ...v, at: e.target.value } : drop(v, 'at'))} />}</Field> : null}
      </div>
      {error && !gap ? <span className="err">{error}</span> : null}
    </fieldset>
  )
}

/**
 * R17 I-UX: settings a person may leave alone, one press away (the R16 word goal, by progressive disclosure). Open from the start
 * when any of them is set or asked for, and opened when one becomes so; closed again only by the person.
 */
function Optional({ summary, set, children }: { summary: string; set: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(set)
  useEffect(() => { if (set) setOpen(true) }, [set])
  return <details className="disclose small pr-cw-optional" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}><summary>{summary}</summary><div className="pr-cw-optional-in">{children}</div></details>
}

/** R17 I-UX: a line that begins with the figure already said beside it, without that figure again (a goal's headline). */
export const afterFigure = (line: string, said: string): string => (line.startsWith(said) ? line.slice(said.length) : line)

/** One step of the guided form: its number and name and its fields. What each would allow is in the summary beside the steps. */
function Step({ n, id, title, children }: { n: number; id: string; title: string; children: ReactNode }) {
  return (
    <section className="pr-cw-step" aria-labelledby={id}>
      <div className="pr-cw-main">
        <div className="pr-cw-label"><span className="pr-cw-n" aria-hidden="true">{n}</span><h2 id={id}>{title}</h2></div>
        <div className="pr-cw-fields">{children}</div>
      </div>
    </section>
  )
}

export function ComposeScreen({ amendId }: { amendId?: string }) {
  const side = useStickySide<HTMLElement>()
  const example = inExample(useSession().session) // R17 H-DEMO5 (N-01): the example signs with one tap, never a passkey
  const { path, query } = useLocation()
  const proposalId = query.get('proposal')
  // R15: the screen that sent the person here (Save), so Cancel, the crumb and the end of signing lead back to it
  const from = safeFrom(query)
  const q = carry(from)
  // R15: a draft in the middle of being written survives going Back to this form and a reload (return-to.ts); it is
  // read once, for this kind, and dropped when the instruction is signed, saved, discarded or cancelled
  const slot = `${amendId ?? proposalId ?? 'new'}:${query.get('kind') ?? ''}`
  const [stored] = useState(() => readDraft(slot))
  const homeCcy = useFeatures().home
  const [kind, setKind] = useState(amendId ? '' : query.get('kind') ?? '')
  const [params, setParams] = useState<P>(() => (stored?.params as P | undefined) ?? startingParams(query.get('kind') ?? '', homeCcy))
  const [auth, setAuth] = useState<Partial<Authority>>((stored?.auth as Partial<Authority> | undefined) ?? {})
  // once the draft has been saved for signing, signing again changes that one instead of making a second
  const [restored, setRestored] = useState(() => !!stored && typedSince(stored as Parameters<typeof typedSince>[0], startingParams(query.get('kind') ?? '', homeCcy)))
  const [savedId, setSavedId] = useState<string | null>(stored?.savedId ?? null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [updating, setUpdating] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [previewError, setPreviewError] = useState<ApiError | null>(null)
  const [ready, setReady] = useState(!amendId && !proposalId || !!stored)
  const [approval, setApproval] = useState<(PendingApproval & { doc: AuthDoc; version: number; programId: string }) | null>(null)
  // Contradictions the server found in the draft (R7-093): each must be accepted, or the draft changed, before signing.
  const [conflicts, setConflicts] = useState<{ programId: string; list: { id: string; text: string }[] } | null>(null)
  // when the contradictions appear, they are announced and focus goes to them (R12 task comparison, WCAG 2.4.3, 4.1.3)
  const conflictRef = useRef<HTMLDivElement>(null)
  useEffect(() => { if (conflicts) conflictRef.current?.focus() }, [conflicts])
  const [accepted, setAccepted] = useState<string[]>(stored?.accepted ?? [])
  // R17 G-FORMS: a submit that cannot go ahead says why by its button and beside each field, and focus moves to the first field
  const [formRef, refuse] = useRefusalFocus<HTMLFormElement>()
  const [tried, setTried] = useState(false)
  const [refusal, setRefusal] = useState('')
  useEffect(() => { setRefusal('') }, [params, auth, accepted])
  const market = useData<Market>('/api/market')
  const home = useData<Home>('/api/home')
  const payees = useData<{ payees: { id: string; name: string; handle: string }[] }>(kind === 'bills' ? '/api/payees' : null)
  const kinds = useData<{ kinds: { kind: string; pillar: string; label: string; blurb: string }[]; closedNote?: string | null }>(!kind ? '/api/programs' : null)
  const goals = useData<GoalsView>(kind === 'goal' ? '/api/goals' : null)
  // a goal is worked out once it has what it is for, how much and by when; until then nothing is asked of the server
  const goalIncomplete = kind === 'goal' && (!String(params.name ?? '').trim() || typeof params.target !== 'number' || !params.date)
  // R17: a bills instruction with no payee ticked yet is not asked of the server either: it answered "Choose at least one payee"
  // before the person had touched the form, and the page opened on an error
  const billsNoPayee = kind === 'bills' && ((params.payeeHandles ?? []) as string[]).length === 0
  // R17 review: a household in another currency types its own cap (startingParams); until it has, nothing is asked of the server
  const billsNoCap = kind === 'bills' && typeof params.capPerBill !== 'number'
  const billsIncomplete = billsNoPayee || billsNoCap
  // R17 G-FORMS: nothing under "What it does" starts filled in, so QED works nothing out until the person has filled it in
  const gaps = kind ? paramGaps(kind, params) : []
  const incomplete = gaps.length > 0

  // R16: the section this instruction belongs to, from its own kind (lib/flows.ts): its addresses, its back link, where
  // Cancel and signing lead. An address in another section (an old link, a proposal, an amendment) is replaced by its own.
  const here = flowOfPath(path)
  const flow = kind ? flowOfKind(kind) : here
  useEffect(() => { if (kind && flow !== here && path.startsWith(`${here.base}/`)) navigate(`${flow.base}${path.slice(here.base.length)}${location.search}`, true) }, [kind, flow, here, path])

  // Start from an existing instruction (amend) or from a proposal.
  useEffect(() => {
    if (stored) return // the draft as it was left is the starting point
    // a goal's bound is the goal itself (server/goals.ts): only how it acts is carried over, and its monthly figure is worked out again
    if (amendId) void api<ProgramDetail>('GET', `/api/programs/${amendId}`).then((p) => { const v = p.versions.find((x) => x.state === 'draft') ?? p.versions.find((x) => x.state === 'live') ?? p.versions[0]; if (v) { setKind(p.kind); setParams(p.kind === 'goal' ? goalParams(v.params) : v.params); setAuth(p.kind === 'goal' ? { runMode: v.authority.runMode, ...(v.authority.runMode === 'notify' ? { noticeSec: v.authority.noticeSec } : {}) } : { ...v.authority, expiresAt: Math.max(v.authority.expiresAt, Date.now() + DAY) }) } setReady(true) }, (e: ApiError) => { setPreviewError(e); setReady(true) })
    else if (proposalId) void api<{ proposals: Proposal[] }>('GET', '/api/proposals').then((r) => { const pr = r.proposals.find((x) => x.id === proposalId); if (pr) { setKind(pr.kind); setParams(pr.params); setAuth({ ...(pr.authority ?? {}), ...(pr.origin === 'model' ? { runMode: 'approve' as Authority['runMode'] } : pr.runMode ? { runMode: pr.runMode as Authority['runMode'], ...(pr.runMode === 'notify' ? { noticeSec: 86_400 } : {}) } : {}) }) /* A3, D2: a model's run mode is not prefilled; it asks each time until the owner chooses */ } setReady(true) }, () => setReady(true))
  }, [amendId, proposalId])

  // Keep the draft as typed, for this tab only, once there is something to keep
  useEffect(() => { if (kind && ready) writeDraft(slot, { params, auth, accepted, savedId }) }, [slot, kind, ready, params, auth, accepted, savedId])

  // Recompute the instrument and its consequences shortly after each change.
  const seq = useRef(0)
  useEffect(() => {
    if (!kind || !ready) return
    const mine = ++seq.current
    if (incomplete) { setDraft(null); setFieldErrors({}); setPreviewError(null); setUpdating(false); return }
    setUpdating(true)
    const t = setTimeout(() => {
      api<{ draft: Draft }>('POST', '/api/programs/preview', { kind, params, authority: auth }).then(
        (r) => { if (mine === seq.current) { setDraft(r.draft); setFieldErrors({}); setPreviewError(null); setUpdating(false) } },
        (e: ApiError) => { if (mine === seq.current) { setFieldErrors(e.fields ?? {}); setPreviewError(Object.keys(e.fields ?? {}).length ? null : e); setUpdating(false) } })
    }, 350)
    return () => clearTimeout(t)
  }, [kind, params, auth, ready, incomplete])

  const sign = useAction(async () => {
    type Saved = { programId: string; version: number; contradictions: { id: string; text: string }[] }
    const target = amendId ?? savedId
    const saved = target ? await api<Saved>('POST', `/api/programs/${target}/draft`, { params, authority: auth }) : await api<Saved>('POST', '/api/programs', { kind, params, authority: auth, ...(proposalId ? { proposalId } : {}) })
    setSavedId(saved.programId)
    // Contradictions are shown before anything is sent for signing; the approval route refuses them only as a guard.
    const open = saved.contradictions.filter((c) => !accepted.includes(c.id))
    if (open.length) { setConflicts({ programId: saved.programId, list: saved.contradictions }); return }
    try { const a = await api<PendingApproval & { doc: AuthDoc; version: number }>('POST', `/api/programs/${saved.programId}/approval`, { acknowledge: accepted }); setConflicts(null); setApproval({ ...a, programId: saved.programId }) }
    catch (e) {
      if (e instanceof ApiError && e.code === 'contradiction_unresolved') { setConflicts({ programId: saved.programId, list: JSON.parse(e.fields.contradictions ?? '[]') as { id: string; text: string }[] }); return }
      navigate(`${flow.base}/${saved.programId}${q}`); throw e
    }
  })
  const saveOnly = useAction(async () => { const target = amendId ?? savedId; const saved = target ? await api<{ programId: string }>('POST', `/api/programs/${target}/draft`, { params, authority: auth }) : await api<{ programId: string }>('POST', '/api/programs', { kind, params, authority: auth, ...(proposalId ? { proposalId } : {}) }); dropDraft(slot); navigate(`${flow.base}/${saved.programId}${q}`, true) })
  const pick = (k: string) => { setKind(k); setParams(startingParams(k, homeCcy)); setAuth({}); setDraft(null); setFieldErrors({}); setConflicts(null); setAccepted([]); setSavedId(null); dropDraft(`new:${k}`); navigate(composePath(k, carry(from, false)), true) }

  if (!kind && !amendId && !proposalId) {
    const head = <header className="page-head pr-cw-head"><div><Crumb to={from?.to ?? here.home}>{from?.name ?? here.back}</Crumb><h1>{here === RULES ? 'Write a new instruction' : here.key === 'save' ? 'Save automatically' : here.key === 'grow' ? 'Invest automatically' : 'Pay automatically'}</h1><p>You read the exact document before you sign.</p></div></header>
    if (!kinds.data) return <div className="pr pr-cw">{head}{kinds.error ? <Problem error={kinds.error} /> : <Loading what="Reading what QED can follow" />}</div>
    const by = (p: string) => kinds.data!.kinds.filter((k) => k.pillar === p && (here === RULES || here.kinds.includes(k.kind)))
    return (
      <div className="pr pr-cw">
        {head}
        <div className="panel pr-cw-kinds">
          {PILLARS.map(([p, name]) => by(p).length ? (
            <section key={p} className="pr-cw-kind-row" aria-labelledby={`k-${p}`}>
              <div className="pr-cw-pillar"><h2 id={`k-${p}`}>{name}</h2></div>
              <ul className="pr-cw-kind-list" style={{ ['--n' as string]: Math.min(3, by(p).length) }}>{by(p).map((k) => { const I = KIND_ICON[k.kind] ?? TrendingUp; return (
                <li key={k.kind}><a className="pr-cw-kind" href={composePath(k.kind, carry(from, false))} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); pick(k.kind) }}>
                  <span className="pr-cw-kind-icon" aria-hidden="true"><I /></span>
                  <span className="pr-cw-kind-body"><strong>{k.label}</strong><span>{k.blurb}</span></span>
                  <ChevronRight className="pr-cw-kind-go" aria-hidden="true" />
                </a></li>
              ) })}</ul>
            </section>
          ) : null)}
        </div>
        {kinds.data!.closedNote ? <p className="pr-cw-quiet pr-cw-kinds-closed" data-testid="kinds-closed">{kinds.data!.closedNote}</p> : null}
        <p className="pr-cw-quiet pr-cw-kinds-foot">Not sure which? <Link to="/ask">Ask QED</Link> to draft one for you to read.</p>
      </div>
    )
  }
  if (!ready || !market.data) return <div className="pr pr-cw" aria-busy="true"><header className="page-head pr-cw-head"><div><Crumb to={from?.to ?? flow.home}>{from?.name ?? flow.back}</Crumb><h1>{amendId ? 'Amend the instruction' : composeHeading(kind)}</h1></div></header>{market.error ? <Problem error={market.error} /> : <Loading what="Preparing" />}</div>

  const set = (k: string, v: unknown) => setParams((s) => ({ ...s, [k]: v }))
  const setA = (patch: Partial<Authority>) => setAuth((s) => ({ ...s, ...patch }))
  const A = (k: keyof Authority) => (auth[k] ?? draft?.authority[k]) as never
  const inst = market.data.instruments.find((i) => i.id === params.instrumentId)
  const sellOnly = kind === 'exit' || kind === 'floor'
  const plan = (params.plan ?? {}) as Record<string, number>
  const legs = (params.legs ?? []) as { instrumentId: string; weightBps?: number }[]
  const rules = (params.rules ?? []) as { to: 'fund' | 'card' | ''; instrumentId?: string; shareBps?: number }[]
  const legsTotal = legs.reduce((t, l) => t + (l.weightBps ?? 0), 0)
  // a share box emptied is empty again, never zero
  const share = (v: string): number | undefined => (v === '' ? undefined : Math.round(Number(v) * 100))
  const handles = (params.payeeHandles ?? []) as string[]
  const held = new Set((home.data?.overview.holdings ?? []).map((h) => h.instrumentId))
  // a withdrawal plan may also sell from other funds the household holds (none to offer, no list)
  const otherFunds = kind === 'swp' && market.data ? market.data.instruments.filter((i) => i.tradable && i.kind === 'mutual_fund' && i.id !== params.instrumentId && held.has(i.id)) : []
  // R17 G-FORMS: what is still to fill in is said beside each field once the person has pressed a button, never on arrival
  const stated = statedGaps(kind, params, auth)
  const need: Record<string, string> = Object.fromEntries([...gaps, ...stated].map((x) => [x.key, x.err]))
  const E = (k: string) => fieldErrors[k] ?? (tried ? need[k] : undefined)
  // a cleared figure is empty again, never zero: zero is typed where it is an answer
  const moneyField = (k: string, label: string, hint?: string): ReactNode => <Field label={label} hint={hint} error={E(k)}>{(p) => <MoneyInput {...p} value={typeof params[k] === 'number' ? (params[k] as number) : null} onChange={(v) => (v === null ? setParams((s) => drop(s, k)) : set(k, v))} />}</Field>
  const hasErrors = Object.keys(fieldErrors).length > 0
  const refused = !!draft && draft.analysis.refusals.length > 0
  const setOrClear = (k: 'maxPerRun' | 'maxPerMonth' | 'expiresAt', v: number | null) => setAuth((s) => (v === null ? drop(s as Record<string, unknown>, k) as Partial<Authority> : { ...s, [k]: v }))
  // QED's suggestion is what its server worked out for a limit the person has left empty: offered beside the field, never filled in
  const offer = (k: 'maxPerRun' | 'maxPerMonth' | 'expiresAt', what: string, show: (v: number) => string): ReactNode => (draft && typeof auth[k] !== 'number' && typeof draft.authority[k] === 'number'
    ? <Suggest what={what} onUse={() => setOrClear(k, draft.authority[k] as number)}>QED suggests {show(draft.authority[k] as number)}.</Suggest> : null)
  // the moment QED's server is working the draft out: the buttons wait, with "Working out what it would allow…" beside them
  const computing = !draft && !incomplete && !hasErrors && !previewError
  const limitsStated = kind === 'goal' || sellOnly || (typeof auth.maxPerRun === 'number' && typeof auth.maxPerMonth === 'number')
  const endStated = kind === 'goal' || typeof auth.expiresAt === 'number'
  /** Whether a press may go ahead; if not, the reason is said by the button and beside each field, and focus moves to the first. */
  const check = (what: 'sign' | 'save'): boolean => {
    const all = [...gaps, ...stated]
    if (all.length || hasErrors) { if (all.length) setTried(true); setRefusal(buttonRefusal(all.map((x) => x.words), hasErrors)); refuse(); return false }
    if (!draft) { setRefusal('Nothing was sent: QED could not work out what it would allow. The reason is above this button.'); return false }
    if (what === 'sign' && refused) { setRefusal('It cannot be signed as it stands: the reason is above this button. Change the instruction, then sign.'); return false }
    if (what === 'sign' && conflicts && conflicts.list.some((c) => !accepted.includes(c.id))) { setRefusal('Accept each point above, or change the instruction.'); conflictRef.current?.focus(); return false }
    setRefusal('')
    return true
  }
  // what the summary says while the server works, or when a field must be fixed first
  const pending = hasErrors ? <p className="pr-cw-quiet">Fix the highlighted fields to see what it would allow.</p>
    : goalIncomplete ? <p className="pr-cw-quiet">Say what it is for, how much and by when. QED then works out what to set aside each month.</p>
    : billsIncomplete ? <p className="pr-cw-quiet">{billsNoPayee && billsNoCap ? 'Tick who it may pay and say the most for one bill.' : billsNoPayee ? 'Tick who it may pay.' : 'Say the most for one bill.'} QED then works out what it would allow.</p>
    : incomplete ? <p className="pr-cw-quiet">Fill in what it does (step 1). QED then works out what it would allow, and suggests its limits.</p>
    : <p className="pr-cw-quiet" aria-busy="true"><span className="skel pr-cw-skel" aria-hidden="true" />Working out what it would allow…</p>
  // a goal's day is the person's: QED suggests the day after salary (the server's own pick when none is sent), beside the field
  const goalDay = (params.schedule as { day?: number } | undefined)?.day
  const goalDaySuggested = (draft?.params.schedule as { day?: number } | undefined)?.day ?? goals.data?.defaultDay
  const salary = goals.data?.salaryDay ?? null
  // "Ask me each time" is the protective default every kind starts from (the server's too): nothing moves until each run is approved
  const runMode = (A('runMode') as Authority['runMode'] | undefined) ?? 'approve'
  // a withdrawal plan and a no-regret check keep their full reading in view before signing (what a run would sell; what the
  // check assumed): it is the fourth step, and the summary then does not repeat its reason, refusals and warnings
  const full = !!draft && (!!(draft.analysis.preview as { withdrawal?: unknown } | undefined)?.withdrawal || !!(draft.analysis.certificate as { counted?: unknown } | undefined)?.counted)

  return (
    <div className="pr pr-cw">
      <header className="page-head pr-cw-head">
        <div>
          <Crumb to={from?.to ?? (amendId ? `${flow.base}/${amendId}` : flow.home)}>{from?.name ?? (amendId ? 'The instruction' : flow.back)}</Crumb>
          <h1>{amendId ? 'Amend the instruction' : composeHeading(kind)}</h1>
          <p>{amendId ? 'A new version. The one in force keeps running until you sign this one.' : example ? `Nothing can act until you sign it. ${EXAMPLE_APPROVES}` : 'Nothing can act until you sign it with your passkey.'}</p>
        </div>
        {!amendId && !proposalId ? <Btn tone="quiet" onClick={() => { const to = `${flow.base}/new?kind=${carry(from, false)}`; setKind(''); setDraft(null); navigate(to, true) }}>Choose another kind</Btn> : null}
      </header>

      {restored && !amendId ? <Note tone="wait" title="Your draft is back as you left it">
        <span className="row pr-cw-restored">Nothing was sent or signed. <Btn small tone="quiet" onClick={() => { pick(kind); setRestored(false) }}>Start again with an empty form</Btn><Btn small tone="quiet" onClick={() => setRestored(false)}>Keep it</Btn></span>
      </Note> : null}

      <form id="compose-form" ref={formRef} noValidate className="panel pr-cw-form" onSubmit={(e) => { e.preventDefault(); if (check('sign')) void sign.run() }}>
        <div className="pr-cw-steps">
        <Step n={1} id="does-h" title={kind === 'goal' ? 'What you are saving for' : 'What it does'}>
          {kind === 'goal' ? <>
            <Field label="What it is for" hint="Such as a holiday in March" error={E('name')}>{(p) => <input {...p} className="input" maxLength={60} autoComplete="off" value={String(params.name ?? '')} onChange={(e) => set('name', e.target.value)} />}</Field>
            <div className="form-grid cols-2 fields">
              {moneyField('target', 'How much')}
              <Field label="By" hint={goals.data ? `A date up to ${fmt.isoDay(goals.data.latest)}` : undefined} error={E('date')}>{(p) => <input {...p} className="input" type="date" min={istDate(Date.now() + DAY)} max={goals.data?.latest} value={String(params.date ?? '')} onChange={(e) => set('date', e.target.value)} />}</Field>
            </div>
            <div className="form-grid cols-2 fields">
              <Field label="Set aside on day" hint="Of each month." error={E('schedule')}>{(p) => <div className="with-suggest"><select {...p} className="input" value={goalDay ?? ''} onChange={(e) => (e.target.value ? set('schedule', { type: 'monthly', day: Number(e.target.value), at: '10:00' }) : setParams((s) => drop(s, 'schedule')))}>{goalDay === undefined ? <option value="">Choose a day</option> : null}{Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}</select>
                {goalDay === undefined && goalDaySuggested ? <Suggest what="QED's day for setting money aside" onUse={() => set('schedule', { type: 'monthly', day: goalDaySuggested, at: '10:00' })}>QED suggests the {ordinal(goalDaySuggested)}{salary ? `, the day after your salary arrives on the ${ordinal(salary)}` : ''}.</Suggest> : null}</div>}</Field>
              <Field label="Growth to count" hint="Your assumption, not a forecast: it changes only whether the goal is on track." error={E('growthBps')}>{(p) => <select {...p} className="input" value={Number(params.growthBps ?? 0)} onChange={(e) => set('growthBps', Number(e.target.value))}>{GROWTH.map((g) => <option key={g} value={g}>{g === 0 ? 'None' : `${g / 100}% a year, as I assume`}</option>)}</select>}</Field>
            </div></> : null}
          {kind === 'invest' ? <>
            <div className="form-grid cols-2 fields"><Field label="Buy" error={E('instrumentId')}>{(p) => <InstrumentSelect {...p} market={market.data!} value={String(params.instrumentId ?? '')} onChange={(v) => set('instrumentId', v)} />}</Field>
            {moneyField('amount', 'With this much each time')}</div>
            <ScheduleField value={params.schedule as SchedDraft | undefined} onChange={(s) => set('schedule', s)} error={E('schedule')} /></> : null}
          {kind === 'swp' ? <>
            <Field label="Withdraw from" error={E('instrumentId')}>{(p) => <InstrumentSelect {...p} market={market.data!} only={(i) => i.kind === 'mutual_fund'} value={String(params.instrumentId ?? '')} onChange={(v) => setParams((s) => ({ ...s, instrumentId: v, alsoFrom: ((s.alsoFrom ?? []) as string[]).filter((x) => x !== v) }))} />}</Field>
            {/* R17: offered only where there is another fund held to tick (an empty list with its rule was all words); the order QED sells in is one press away */}
            {otherFunds.length || E('alsoFrom') ? <fieldset className="pr-cw-group"><legend>Also allow it to sell from</legend>
              <p className="pr-cw-quiet">It sells only from the funds you tick here.</p>
              <details className="disclose small"><summary>Which it sells first</summary><p className="pr-cw-quiet">Each run, a fund whose units are inside their exit-load period goes last, then the fund whose money arrives soonest, then the lower estimated cost.</p></details>
              <div className="choice pr-cw-payees">{otherFunds.map((i) => <label key={i.id}><input type="checkbox" checked={((params.alsoFrom ?? []) as string[]).includes(i.id)} onChange={(e) => { const cur = (params.alsoFrom ?? []) as string[]; const next = e.target.checked ? [...cur, i.id] : cur.filter((x) => x !== i.id); setParams((s) => { const { alsoFrom: _a, ...rest } = s; return next.length ? { ...rest, alsoFrom: next } : rest }) }} /> {i.name}</label>)}</div>
              {E('alsoFrom') ? <span className="err">{E('alsoFrom')}</span> : null}</fieldset> : null}
            {moneyField('amount', 'Each time')}
            {/* R17 I-UX: the two optional settings one press away (the R16 word goal, by progressive disclosure); open when either is set */}
            <Optional summary="A sum to keep, a deadline (optional)" set={typeof params.reserve === 'number' || typeof params.needByDays === 'number' || !!E('reserve') || !!E('needByDays')}>
            <Field label="Always keep in these funds" hint="Never sold; leave empty for none." error={E('reserve')}>{(p) => <MoneyInput {...p} value={typeof params.reserve === 'number' ? params.reserve : null} onChange={(v) => setParams((s) => { const { reserve: _r, ...rest } = s; return v ? { ...rest, reserve: v } : rest })} />}</Field>
            <Field label="Money needed within" hint="A fund that pays out later is not sold; the rest is reported as owed." error={E('needByDays')}>{(p) => <select {...p} className="input" value={String(params.needByDays ?? '')} onChange={(e) => setParams((s) => { const { needByDays: _n, ...rest } = s; return e.target.value ? { ...rest, needByDays: Number(e.target.value) } : rest })}><option value="">No deadline</option>{[1, 2, 3, 5].map((n) => <option key={n} value={n}>{n} business day{n === 1 ? '' : 's'}</option>)}</select>}</Field></Optional>
            <ScheduleField only={['monthly', 'weekly']} value={params.schedule as SchedDraft | undefined} onChange={(s) => set('schedule', s)} error={E('schedule')} /></> : null}
          {kind === 'sweep' ? <>
            <Field label="Park spare cash in" hint="Liquid, overnight and arbitrage funds only." error={E('instrumentId')}>{(p) => <InstrumentSelect {...p} market={market.data!} only={(i) => ['liquid', 'overnight', 'arbitrage'].includes(String(i.meta.category))} value={String(params.instrumentId ?? '')} onChange={(v) => set('instrumentId', v)} />}</Field>
            <div className="form-grid cols-2 fields">{moneyField('keep', 'Always keep in the bank')}{moneyField('minMove', 'Only move when at least this much is spare')}</div>
            <label className="check"><input type="checkbox" checked={params.topUp !== false} onChange={(e) => set('topUp', e.target.checked)} /> Bring money back from the fund when the bank falls below the buffer</label>
            <ScheduleField value={params.schedule as SchedDraft | undefined} onChange={(s) => set('schedule', s)} error={E('schedule')} /></> : null}
          {kind === 'paydown' ? <>
            <p className="pr-cw-quiet">Whole rupees. QED runs this only if two independent checkers find it never leaves you worse off in the scenarios it lists.</p>
            <div className="form-grid cols-2 fields">{[['card', 'To your credit card'], ['personal_loan', 'To your personal loan'], ['home_loan', 'To your home loan'], ['fd', 'Into a fixed deposit'], ['liquid_fund', 'Into a liquid fund']].map(([k, label]) => (
              <Field key={k} label={label!} error={E(`plan.${k}`)}>{(p) => <MoneyInput {...p} value={typeof plan[k!] === 'number' ? plan[k!]! * 100 : null} onChange={(v) => { const { [k!]: _was, ...rest } = plan; set('plan', v === null ? rest : { ...rest, [k!]: Math.round(v / 100) }) }} />}</Field>))}</div>
            {E('plan') ? <span className="err">{E('plan')}</span> : null}</> : null}
          {kind === 'bills' ? <>
            <fieldset className="pr-cw-group" data-need={E('payeeHandles') ? 'true' : undefined}><legend>Pay bills from</legend>
              {!payees.data ? <Loading /> : payees.data.payees.length === 0 ? <p className="pr-cw-quiet">You have no payees yet. <Link to="/pay">Add one on the Spend page</Link>, then come back.</p> : <div className="choice pr-cw-payees">{payees.data.payees.map((y) => <label key={y.id}><input type="checkbox" checked={handles.includes(y.handle)} onChange={(e) => set('payeeHandles', e.target.checked ? [...handles, y.handle] : handles.filter((h) => h !== y.handle))} /><b>{y.name}</b><small>{y.handle}</small></label>)}</div>}
              {E('payeeHandles') ? <span className="err">{E('payeeHandles')}</span> : null}</fieldset>
            <div className="form-grid cols-2 fields">{moneyField('capPerBill', 'Never pay a single bill above')}
              <Field label="Pay it" error={E('leadMinutes')}>{(p) => <select {...p} className="input" value={typeof params.leadMinutes === 'number' ? params.leadMinutes : ''} onChange={(e) => (e.target.value === '' ? setParams((s) => drop(s, 'leadMinutes')) : set('leadMinutes', Number(e.target.value)))}>{typeof params.leadMinutes !== 'number' ? <option value="">Choose when</option> : null}<option value={0}>At the due time</option><option value={60}>An hour before</option><option value={1440}>A day before</option></select>}</Field></div></> : null}
          {kind === 'exit' ? <>
            <Field label="Sell" hint={held.size ? undefined : 'You hold nothing yet; it can be signed once you do.'} error={E('instrumentId')}>{(p) => <InstrumentSelect {...p} market={market.data!} only={(i) => held.size === 0 || held.has(i.id)} value={String(params.instrumentId ?? '')} onChange={(v) => set('instrumentId', v)} />}</Field>
            <div className="choice" role="radiogroup" aria-label="When to sell" data-need={E('mode') ? 'true' : undefined}>
              <label><input type="radio" name="mode" checked={params.mode === 'trail'} onChange={() => setParams((s) => ({ ...s, mode: 'trail' }))} /><b>When it falls a set percentage from its highest price</b><small>The level follows the price up and never comes down.</small></label>
              <label><input type="radio" name="mode" checked={params.mode === 'below'} onChange={() => setParams((s) => ({ ...s, mode: 'below' }))} /><b>When it reaches a price you name</b><small>A fixed level.</small></label>
            </div>
            {E('mode') ? <span className="err">{E('mode')}</span> : null}
            <div className="form-grid cols-2 fields">
              {params.mode === 'trail' ? <Field label="Fall from the high, in percent" error={E('trailPct')}>{(p) => <input {...p} className="input" type="number" step="0.5" min={0.1} max={80} value={typeof params.trailPct === 'number' ? params.trailPct : ''} onChange={(e) => (e.target.value === '' ? setParams((s) => drop(s, 'trailPct')) : set('trailPct', Number(e.target.value)))} />}</Field>
                : params.mode === 'below' ? <Field label="Sell at or below" hint={inst?.quotes.bid ? `Buyers offer ${fmt.price(inst.quotes.bid.price)} now.` : undefined} error={E('price')}>{(p) => <input {...p} className="input" inputMode="decimal" value={String(params.price ?? '')} onChange={(e) => set('price', e.target.value.replace(/[,\s]/g, ''))} />}</Field> : null}
              <Field label="How much of it" error={E('sellBps')}>{(p) => <select {...p} className="input" value={typeof params.sellBps === 'number' ? params.sellBps : ''} onChange={(e) => (e.target.value === '' ? setParams((s) => drop(s, 'sellBps')) : set('sellBps', Number(e.target.value)))}>{typeof params.sellBps !== 'number' ? <option value="">Choose how much</option> : null}<option value={10_000}>All of it</option><option value={5000}>Half</option><option value={2500}>A quarter</option></select>}</Field></div></> : null}
          {kind === 'floor' ? <>{moneyField('buffer', 'Restore to this much above the floor', 'Zero restores exactly to your floor.')}<p className="pr-cw-quiet">Your floor itself is set on the Safeguards page: {home.data ? fmt.money(home.data.overview.worst.line) : ''}.</p></> : null}
          {kind === 'rebalance' ? <>
            <fieldset className="pr-cw-group" data-need={E('legs') ? 'true' : undefined}><legend>Keep these shares</legend>
              <div className="pr-cw-legs">{legs.map((l, i) => <div className="pr-cw-leg" key={i}><div className="pr-cw-leg-what"><InstrumentSelect market={market.data!} value={l.instrumentId} onChange={(v) => set('legs', legs.map((x, j) => (j === i ? { ...x, instrumentId: v } : x)))} /></div>
                <div className="pr-cw-pct"><input className="input" type="number" min={1} max={99} aria-label="Share in percent" value={typeof l.weightBps === 'number' ? l.weightBps / 100 : ''} onChange={(e) => set('legs', legs.map((x, j) => (j === i ? { ...x, weightBps: share(e.target.value) } : x)))} /></div>
                {legs.length > 2 ? <Btn small tone="quiet" onClick={() => set('legs', legs.filter((_, j) => j !== i))}>Remove</Btn> : null}</div>)}</div>
              {legs.length < 6 ? <div><Btn small onClick={() => set('legs', [...legs, { instrumentId: '' }])}>Add a holding</Btn></div> : null}
              <p className={`small ${legsTotal === 10_000 ? 'muted' : 'void'}`}>Shares add up to {legsTotal / 100}%. They must make 100%.</p>{E('legs') ? <span className="err">{E('legs')}</span> : null}</fieldset>
            <Field label="Trade only when a share is this far off, in percent of the mix" error={E('bandBps')}>{(p) => <input {...p} className="input" type="number" step="0.5" min={0.5} max={30} value={Number(params.bandBps ?? 500) / 100} onChange={(e) => set('bandBps', Math.round(Number(e.target.value) * 100))} />}</Field>
            <ScheduleField value={params.schedule as SchedDraft | undefined} onChange={(s) => set('schedule', s)} error={E('schedule')} /></> : null}
          {kind === 'split' ? <>
            <fieldset className="pr-cw-group" data-need={E('rules') ? 'true' : undefined}><legend>When income arrives, send</legend>
              <div className="pr-cw-legs">{rules.map((r, i) => <div className="pr-cw-leg" key={i}>
                <div className="pr-cw-pct"><input className="input" type="number" min={1} max={100} aria-label="Share in percent" value={typeof r.shareBps === 'number' ? r.shareBps / 100 : ''} onChange={(e) => set('rules', rules.map((x, j) => (j === i ? { ...x, shareBps: share(e.target.value) } : x)))} /></div>
                <div className="pr-cw-to"><select className="input" aria-label="Where it goes" value={r.to} onChange={(e) => set('rules', rules.map((x, j) => (j === i ? (e.target.value === 'card' ? { to: 'card', shareBps: x.shareBps } : { to: 'fund', instrumentId: '', shareBps: x.shareBps }) : x)))}>{r.to ? null : <option value="">Choose where</option>}<option value="fund">% into</option><option value="card">% to your card</option></select></div>
                {r.to === 'fund' ? <div className="pr-cw-leg-what"><InstrumentSelect market={market.data!} value={r.instrumentId ?? ''} onChange={(v) => set('rules', rules.map((x, j) => (j === i ? { ...x, instrumentId: v } : x)))} /></div> : <div className="pr-cw-leg-what" />}
                {rules.length > 1 ? <Btn small tone="quiet" onClick={() => set('rules', rules.filter((_, j) => j !== i))}>Remove</Btn> : null}</div>)}</div>
              {rules.length < 5 ? <div><Btn small onClick={() => set('rules', [...rules, { to: '' }])}>Add a share</Btn></div> : null}{E('rules') ? <span className="err">{E('rules')}</span> : null}</fieldset>
            {moneyField('minIncome', 'Only split income of at least')}</> : null}
        </Step>

        <Step n={2} id="limits-h" title="Its limits">
          {kind === 'goal' ? <p className="pr-cw-quiet">The goal is its limit.</p> : null}
          {kind !== 'goal' && !sellOnly ? <div className="form-grid cols-2 fields">
            <Field label="Most in one run" error={E('maxPerRun')}>{(p) => <div className="with-suggest"><MoneyInput {...p} value={typeof auth.maxPerRun === 'number' ? auth.maxPerRun : null} onChange={(v) => setOrClear('maxPerRun', v)} />{offer('maxPerRun', 'QED\'s figure for one run', fmt.exact)}</div>}</Field>
            <Field label="Most in one month" error={E('maxPerMonth')}>{(p) => <div className="with-suggest"><MoneyInput {...p} value={typeof auth.maxPerMonth === 'number' ? auth.maxPerMonth : null} onChange={(v) => setOrClear('maxPerMonth', v)} />{offer('maxPerMonth', 'QED\'s figure for one month', fmt.exact)}</div>}</Field>
          </div> : sellOnly ? <p className="pr-cw-quiet">This instruction only sells, so it has no spending limits. It can never buy or pay.</p> : null}
          {kind !== 'goal' ? <div className="form-grid cols-2 fields">
            <Field label="Authority ends on" hint="Within 400 days." error={E('expiresAt')}>{(p) => <div className="with-suggest"><input {...p} className="input" type="date" value={typeof auth.expiresAt === 'number' ? istDate(auth.expiresAt) : ''} min={istDate(Date.now() + DAY)} onChange={(e) => setOrClear('expiresAt', e.target.value ? endOfDay(e.target.value) : null)} />{offer('expiresAt', 'QED\'s end date', fmt.dayYear)}</div>}</Field>
            {inst?.kind === 'crypto_spot' || kind === 'floor' ? <Field label="Worst price it may accept" hint="Away from the best price on the book at that moment.">{(p) => <select {...p} className="input" value={A('maxSlippageBps') ?? 100} onChange={(e) => setA({ maxSlippageBps: Number(e.target.value) })}><option value={50}>0.5%</option><option value={100}>1%</option><option value={200}>2%</option><option value={500}>5%</option></select>}</Field> : null}
          </div> : null}
        </Step>

        <Step n={3} id="mode-h" title="How it acts">
          <div className="choice pr-cw-modes cw-modes" role="radiogroup" aria-labelledby="mode-h">
            <label><input type="radio" name="runMode" checked={runMode === 'approve'} onChange={() => setA({ runMode: 'approve' })} /><b>Ask me each time</b></label>
            <label><input type="radio" name="runMode" checked={runMode === 'notify'} onChange={() => setA({ runMode: 'notify', noticeSec: auth.noticeSec ?? 86_400 })} /><b>Tell me first, then run unless I object</b></label>
            <label><input type="radio" name="runMode" checked={runMode === 'auto'} onChange={() => setA({ runMode: 'auto' })} /><b>On its own, inside the limits</b></label>
          </div>
          {E('runMode') ? <span className="err">{E('runMode')}</span> : null}
          {runMode === 'notify' ? <div className="pr-cw-notice"><Field label="Notice before each run" hint="Indian mandate rules require 24 hours. Shorter is a paper setting for trying it out.">{(p) => <select {...p} className="input" value={A('noticeSec') ?? 86_400} onChange={(e) => setA({ noticeSec: Number(e.target.value) })}><option value={86_400}>24 hours</option><option value={3600}>1 hour</option><option value={600}>10 minutes</option><option value={60}>1 minute</option></select>}</Field></div> : null}
        </Step>

        {/* a withdrawal plan and a no-regret check: what a run would sell, and what the check assumed, in full and in view */}
        {full && draft ? <Step n={4} id="follows-h" title="What a run would do"><Consequences analysis={draft.analysis} heading={false} /></Step> : null}
        </div>
        {/* the computed terms and the one action, beside the steps and pinned there (kit.tsx useStickySide; no scrolling inside it) */}
        <aside ref={side} className="sticky-side pr-cw-live cw-live" aria-labelledby="live-h">
          <h2 className="pr-cw-live-h" id="live-h">What signing would allow</h2>
          {draft ? <>
            <div className="pr-cw-says">
              {kind === 'goal' && typeof draft.params.amount === 'number' ? <p className="pr-cw-says-big">{fmt.money(draft.params.amount)} a month<small>{afterFigure(draft.analysis.headline, `${fmt.money(draft.params.amount)} a month `)}</small></p> : null}
              {draft.doc.may.map((m, i) => <p key={i} className="pr-cw-may">{m}</p>)}
              {updating ? <p className="pr-cw-quiet">Updating…</p> : null}
            </div>
            <BoundPreview draft={draft} sellOnly={sellOnly} kind={kind} stated={{ limits: limitsStated, end: endStated }} />
            <WhenLine analysis={draft.analysis} runMode={runMode} />
            <Costs analysis={draft.analysis} />
            {full ? null : <Reasons analysis={draft.analysis} />}
            {full ? null : <PlainWords analysis={kind === 'swp' ? { consequences: draft.analysis.consequences.slice(1) } : draft.analysis} />}
          </> : pending}
          <div className="pr-cw-sign">
            <Problem error={previewError ?? sign.error ?? saveOnly.error} />
            {conflicts ? <div ref={conflictRef} tabIndex={-1} role="alert" className="pr-cw-conflicts"><Note tone="wait" title="This instruction contradicts itself or what you wrote">
              <p className="small">Change the instruction, or accept each point below. {example ? 'What you accept is written into the instruction the example approves with one tap.' : 'What you accept is written into the document your passkey signs.'}</p>
              <div className="pr-cw-accepts">{conflicts.list.map((c) => <label key={c.id} className="check"><input type="checkbox" checked={accepted.includes(c.id)} onChange={(e) => setAccepted((xs) => (e.target.checked ? [...xs, c.id] : xs.filter((x) => x !== c.id)))} /> <span>I accept: {c.text}</span></label>)}</div>
            </Note></div> : null}
            <SubmitRefusal>{refusal}</SubmitRefusal>
            <div className="pr-cw-go cw-go">
              <Btn tone="fill" type="submit" className="lg" busy={sign.busy} disabled={computing}>{conflicts ? 'Accept and continue to signing' : 'Review and sign'}</Btn>
              <Btn className="lg" busy={saveOnly.busy} disabled={computing} onClick={() => { if (check('save')) void saveOnly.run() }}>Save as a draft</Btn>
              <a className="btn quiet lg" href={from?.to ?? (amendId ? `${flow.base}/${amendId}` : flow.home)} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); dropDraft(slot); navigate(from?.to ?? (amendId ? `${flow.base}/${amendId}` : flow.home)) }}>Cancel</a>
            </div>
          </div>
        </aside>
        {/* everything else, one press away, under both columns: every figure with how it was worked out, the document word for word, what happens next */}
        {draft ? <Fold className="pr-cw-doc cw-more cw-all-fold" summary={<span>All figures, the document and what happens next</span>}>
          <div className="cw-all">
            {full ? null : <Follows analysis={draft.analysis} plain={false} />}
            <h3 className="cw-all-h">The document you would sign</h3>
            <InstrumentDoc doc={draft.doc} state="draft" />
            <h3 className="cw-all-h">What happens next</h3>
            <NextSummary draft={draft} runMode={runMode} sellOnly={sellOnly} stated={{ limits: limitsStated, end: endStated }} example={example} />
          </div>
        </Fold> : null}
      </form>

      <ApprovalSheet approval={approval} title="Sign this instruction" action="Sign and put in force" onClose={() => { const id = approval?.programId; setApproval(null); if (id) navigate(`${flow.base}/${id}${q}`) }}
        onApproved={async (approvalId) => { const id = approval!.programId; await api('POST', `/api/programs/${id}/activate`, { approvalId }); dropDraft(slot); setApproval(null); navigate(`${flow.base}/${id}${q}`, true) }}>
        {approval ? <InstrumentDoc doc={approval.doc} version={approval.version} state="review" /> : null}
      </ApprovalSheet>
    </div>
  )
}

/**
 * An instruction's limits on one scale (one run, one month, everything until it ends), so they are seen to nest, with the
 * most it may ever move said once as a sentence (announced when it changes); then its effect on the worst case against the
 * floor, as the server worked it out, in one line.
 */
export function BoundPreview({ draft, sellOnly, kind, stated }: { draft: Draft; sellOnly: boolean; kind: string; stated: { limits: boolean; end: boolean } }) {
  const a = draft.authority, all = draft.doc.ceilingPaise
  const w = draft.analysis.worst
  const rows: [string, number][] = typeof all === 'number' ? [['One run', a.maxPerRun], ['One month', a.maxPerMonth], ['In all', all]] : []
  const top = Math.max(1, ...rows.map((r) => r[1]))
  const fall = w ? w.before - w.after : 0
  return (
    <div className="pr-cw-bound">
      {sellOnly || typeof all !== 'number' ? <p className="pr-cw-says-big">Sells only<small aria-live="polite">It never buys and never pays anyone. {stated.end ? `It ends ${fmt.dayYear(a.expiresAt)}.` : 'Its end date is yours to set in step 2.'}</small></p>
        : !stated.limits || !stated.end ? <p className="pr-cw-quiet" aria-live="polite">Its limits and its end date are yours to set in step 2. QED's suggestions are beside each field.</p> : <>
        <ul className="pr-cw-ladder">
          {rows.map(([label, v]) => <li key={label}><span className="k">{label}</span><span className="bar" aria-hidden="true"><i style={{ width: `${((v / top) * 100).toFixed(2)}%` }} /></span><b>{fmt.exact(v)}</b></li>)}
        </ul>
        <p className="pr-cw-quiet" aria-live="polite">Until {fmt.dayYear(a.expiresAt)}. A run beyond these is refused.</p>
      </>}
      {/* R17 J-POLISH (DELTA-I): a goal never changes the worst case, so its line says what the figure is, in the sign sheet's words
          (src/ui/instrument.tsx), and why it stays: it had a large figure with no word of what it was, and "(illustrative limits)".
          R17 J-FIX-D: what it subtracts as server/valuation.ts does (the card, what falls due in 30 days, the orders waiting), not the loans.
          R17 J-WORDS: that line, 49 words, took amending a signed goal to 327 words in view, past the R16 word goal of 300
          (browser/tests/r17-i-ux.spec.ts:79). A goal never changes the worst case, so the line says so in words, with no figure; the
          worst case's definition stays under "All figures" (Follows, below). A figure is named only when it matters to the goal: below the
          floor, where a run would be refused. */}
      {w && kind === 'goal' ? (
        <p className="pr-cw-worst-line">A goal does not change your worst case: its money stays yours.{w.after < w.line ? <span className="void"> Your worst case, <span className="nowrap">{fmt.money(w.after)}</span>, is below your floor of <span className="nowrap">{fmt.money(w.line)}</span>, so a run would be refused today.</span> : null}{!w.valid ? <span className="void"> It cannot be relied on right now: the reasons are below.</span> : null}</p>
      ) : w ? (
        <p className="pr-cw-worst-line">Worst case <b>{fmt.money(w.before)}</b> now{fall > 0 ? <>, <b>{fmt.money(w.after)}</b> after one run</> : <>: {kind === 'floor' || kind === 'exit' ? 'it only sells, so it can only raise it' : 'it does not change'}</>}; {w.after < w.line ? <span className="void">below your floor of {fmt.money(w.line)}, so a run would be refused today</span> : <><span className="nowrap">{fmt.money(w.after - w.line)}</span> above your floor</>}{w.illustrative ? ' (illustrative limits)' : ''}.{!w.valid ? <span className="void"> It cannot be relied on right now: the reasons are below.</span> : null}</p>
      ) : null}
    </div>
  )
}

/** When it first runs, and what each run then waits for: the "what happens when" of the instruction, in one line. */
function WhenLine({ analysis, runMode }: { analysis: Analysis; runMode: Authority['runMode'] | undefined }) {
  const f = analysis.figures.find((x) => /^First run|^Next run/.test(x.label))
  return <p className="cw-when">{f ? <><b>{f.label}</b> {f.value}. </> : null}{runMode ? MODE_SHORT[runMode] : 'Choose how it acts: until you do, nothing is assumed.'}</p>
}

/** What it costs, where the server gives a figure for it (a fee, a charge, a duty, a load, a tax): a label that stays in view. */
const COST = /cost|fee|charge|duty|load|tax|commission/i
function Costs({ analysis }: { analysis: Analysis }) {
  const rows = costRows(analysis.figures)
  if (!rows.length) return null
  return <dl className="cw-costs">{rows.map((f, i) => <div key={i}><dt>{f.label}</dt><dd>{f.value} <Basis kind={f.basis} /></dd></div>)}</dl>
}
/** R17 I-UX: the cost figures, those with the same value and kind said once under their labels together ("Exit load, tax on the gain"). */
export function costRows(figures: Analysis['figures']): Analysis['figures'] {
  const out: Analysis['figures'] = []
  for (const f of figures.filter((x) => COST.test(x.label))) {
    const same = out.find((o) => o.value === f.value && o.basis === f.basis)
    if (same) same.label = `${same.label}, ${f.label.charAt(0).toLowerCase()}${f.label.slice(1)}`
    else out.push({ ...f })
  }
  return out
}

/** The server's own reason, and what it refuses or warns of: said beside the button, never behind a disclosure. */
function Reasons({ analysis }: { analysis: Analysis }) {
  return (
    <div className="cw-reasons">
      <p className="pr-cq-reason"><Unbroken text={analysis.tierReason} /></p>
      {analysis.refusals.map((r, i) => <Note key={`r${i}`} tone="void" title="Cannot be signed as it stands"><Unbroken text={r} /></Note>)}
      {analysis.warnings.map((w, i) => <Note key={`w${i}`} tone="wait"><Unbroken text={w} /></Note>)}
    </div>
  )
}

/**
 * A figure below zero stays on one line with its sign. In a narrow column the line broke after the minus sign ("about −" and
 * then "₹43,986 a month to spare" at 375 px), and the figure on the next line read as money to spare. The words are the
 * server's, unchanged: only where a line may break.
 */
const BELOW_ZERO = /(−\s?[^\s\d]{0,3}\d[\d,.]*)/
function Unbroken({ text }: { text: string }): ReactNode {
  const parts = text.split(BELOW_ZERO)
  return parts.length === 1 ? text : <>{parts.map((p, i) => (i % 2 ? <span key={i} className="nowrap">{p}</span> : p))}</>
}

/**
 * Every figure of the server's analysis, behind the summary's one disclosure (R17): each as a tile (its label, the figure,
 * the kind of figure it is), what follows in plain words, and how each figure was worked out. Nothing is dropped: the same
 * figures, consequences and notes as Consequences (Instructions.tsx); its reason, refusals and warnings stand in the summary.
 */
function Follows({ analysis, plain = true }: { analysis: Analysis; plain?: boolean }) {
  const notes = analysis.figures.filter((f) => f.note)
  return (
    <div className="pr-cq cw-follows">
      {analysis.figures.length ? <dl className="pr-cq-figs cw-tiles">{analysis.figures.map((f, i) => <div key={i}><dt>{f.label}</dt><dd className="v">{f.value}</dd><dd className="n"><Basis kind={f.basis} /></dd></div>)}</dl> : null}
      {plain && analysis.consequences.length ? <div className="pr-cq-plain"><h3>In plain words</h3><ul>{analysis.consequences.map((c, i) => <li key={i}>{c}</li>)}</ul></div> : null}
      {notes.length ? <div className="pr-cq-plain"><h3>How these are worked out</h3><dl className="pr-cq-kv cw-kv">{notes.map((f, i) => <div key={i}><dt>{f.label}</dt><dd>{f.note}</dd></div>)}</dl><p>The worst case is all you have if prices fall to your limits, less what you owe on your card, what falls due in the next 30 days and any order waiting to fill.</p></div> : null}
    </div>
  )
}

/**
 * R17 review: what signing means, in the server's plain words, in view beside the button and never behind a disclosure. The
 * signed document carries the figures (doc.consequences is the figures, label and value), not these sentences, so they are said
 * here, before signing: a withdrawal plan's tax, and that the money which arrives can differ, are among them.
 */
export function PlainWords({ analysis }: { analysis: Pick<Analysis, 'consequences'> }) {
  return analysis.consequences.length ? <div className="cw-plain" data-testid="cw-plain"><h3>What it means</h3><ul>{analysis.consequences.map((c, i) => <li key={i}>{c}</li>)}</ul></div> : null
}

/** What happens next, from the terms the server worked out. UX only: signing itself needs your passkey. Behind the summary's disclosure. */
function NextSummary({ draft, runMode, sellOnly, stated, example }: { draft: Draft; runMode: Authority['runMode'] | undefined; sellOnly: boolean; stated: { limits: boolean; end: boolean }; example: boolean }) {
  const a = draft.authority, all = draft.doc.ceilingPaise
  const first = draft.analysis.figures.find((x) => /^First run|^Next run/.test(x.label))
  const rows: [string, ReactNode][] = [
    ['Now', 'Nothing has been saved and nothing can act. "Review and sign" shows you the exact document first.'],
    // R17 I-WORDS (CLAIMS-I Major 6): the example approves with one tap and never uses a passkey
    ['You sign', example ? 'The example approves that document with one tap. Only then is the instruction in force.' : 'Your passkey signs that document. Only then is the instruction in force.'],
    ...(first ? [[first.label, first.value] as [string, ReactNode]] : []),
    ['Each run', runMode ? MODE_MEANS[runMode] : 'You have not chosen how it acts yet (step 3).'],
    ['Limits', sellOnly || typeof all !== 'number' ? 'It only sells. It never buys and never pays anyone.' : !stated.limits || !stated.end ? 'Yours to set in step 2.' : <>At most {fmt.exact(a.maxPerRun)} in one run, {fmt.exact(a.maxPerMonth)} in one month and {fmt.exact(all)} in all.</>],
    ['It ends', stated.end ? fmt.dayYear(a.expiresAt) : 'Yours to set in step 2.'],
    ['You can', 'Pause or revoke it at any time from its page. A draft is kept unsigned until you sign or discard it.'],
  ]
  return (
    <section className="pr-cw-next cw-next" aria-label="What happens next">
      <dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <p className="pr-cw-quiet">As QED's server worked it out just now. This is only a reading of the terms; the server enforces them.</p>
    </section>
  )
}
