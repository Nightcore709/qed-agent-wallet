/**
 * Save (R16): a savings product. Row one is what is saved and set aside, in how many goals, what is added each month and
 * what is free to use, beside where that money is kept (set aside for goals, deposits), adding up to the same figure.
 * Then the goals, each a card with its progress and its actions in place (ui/goal.tsx); a goal in another currency is a
 * card in the same list, its figures in its own currency (/api/money). Then every saving instruction with its amount,
 * schedule, next run and state, each managed on its own page inside Save (/save/auto/:id; a new one is written at
 * /save/auto/new).
 *
 * What is kept for what is due, the floor and the balance day by day are Protect's and Home's: Save keeps one
 * link to each. Balances by currency and changing money are on My accounts.
 *
 * Every figure is the server's (/api/home, /api/liquidity, /api/goals, /api/programs, /api/money); the only sum made here is
 * deposits plus what is set aside for goals, and the statement beside it shows both parts.
 */
import { useFeatures } from '../ui/closed.tsx'
import { ChevronRight, PiggyBank, Plus, Target } from 'lucide-react'
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react'
import { api, fmt, type Resource, useData } from '../lib/core.ts'
import { entryFormat } from '../lib/money-entry.ts'
import { homeCurrency } from '../../shared/home-money.ts'
import type { GoalsView, GoalView, Home, Liquidity, ProgramSummary } from '../lib/types.ts'
import { GoalCard } from '../ui/goal.tsx'
import { Paise } from '../ui/charts.tsx'
import { Btn, EmptyState, Field, Link, MoneyBar, Problem, Sheet, Stamp, StateStamp, useAction } from '../ui/kit.tsx'
import type { MoneyView } from './Abroad.tsx'
import { type ReserveData, ReserveShort, Skel } from './Safeguards.tsx'
// The blockchain wallet's part is its own chunk, fetched only when its disclosure is opened (R12 perf, D-R12-G1).
const WalletSetAside = lazy(() => import('./WalletInline.tsx').then((m) => ({ default: m.WalletSetAside })))

/** Where a saving instruction is written and where each one is managed: inside Save (the router's addresses). */
const NEW_AUTO = '/save/auto/new'
const NEW_GOAL = '/save/auto/new?kind=goal'
const autoPage = (id: string): string => `/save/auto/${id}`

/** What a saving instruction may still move this month: the policy check's own count against its signed limit. */
const left = (p: ProgramSummary): { left: number; of: number } | null => p.authority && p.usedThisMonth !== null && p.usedThisMonth !== undefined ? { left: Math.max(0, p.authority.maxPerMonth - p.usedThisMonth), of: p.authority.maxPerMonth } : null
const many = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`
/** A goal in another currency, as the paper bank's money view gives it (Abroad.tsx MoneyView). */
type FxGoal = MoneyView['goals'][number]
/** A currency's name as a plural where English makes one (US dollars, euros); yen, yuan and the like stay as they are. */
const plural = (name: string): string => (/(dollar|euro|pound|franc|dirham|rupee|peso|riyal|dinar|krone|krona)$/i.test(name) ? `${name}s` : name)
/** How a reference rate is named, as My accounts names it (Abroad.tsx). */
const RATE_WORDS: Record<string, string> = { historical: 'recorded reference', synthetic: 'synthetic reference', observation: 'reference', fixture: 'test reference' }

/** The page's head: drawn before any of its data (DESIGN.md M11), and never replaced while the data arrives. */
function Head() {
  return (
    <header className="page-head sv-head">
      <div><h1>Save</h1><p>Save for goals, automatically. Nothing moves until you sign.</p></div>
      <div className="row sv-acts">
        <Link className="btn fill" to={NEW_GOAL}>Save for a goal</Link>
        <Link className="btn" to={NEW_AUTO}>Start saving automatically</Link>
      </div>
    </header>
  )
}

export function SaveScreen() {
  const home = useData<Home>('/api/home', ['action', 'run', 'program', 'bill', 'profile', 'stop'])
  const liq = useData<ReserveData>('/api/liquidity', ['action', 'program', 'profile', 'bill', 'run'])
  const progs = useData<{ programs: ProgramSummary[] }>('/api/programs', ['program', 'run'])
  const goals = useData<GoalsView>('/api/goals', ['program', 'run', 'action'])
  const money = useData<MoneyView>(homeCurrency() === 'INR' ? '/api/money' : null)
  const error = home.error ?? liq.error
  return (
    <div className="sv">
      <Head />
      {home.data && liq.data ? <SaveBody h={home.data} l={liq.data.liquidity} progs={progs} goals={goals} money={money} reload={() => { liq.reload(); home.reload() }} />
        : error ? <Problem error={error} /> : <SaveWaiting />}
    </div>
  )
}

function SaveBody({ h, l, progs, goals, money, reload }: { h: Home; l: Liquidity; progs: Resource<{ programs: ProgramSummary[] }>; goals: Resource<GoalsView>; money: Resource<MoneyView>; reload: () => void }) {
  const features = useFeatures()
  const o = h.overview
  const list = goals.data?.goals ?? []
  const saved = o.setAside + o.deposits
  // the goals whose instruction is in force and still has something to add
  const adding = list.filter((g) => g.state === 'active' && (g.status === 'on-track' || g.status === 'behind'))
  const monthly = adding.reduce((s, g) => s + g.monthly, 0)
  const count = (s: GoalView['status']) => list.filter((g) => g.status === s).length
  const standing = [[count('on-track'), 'on track'], [count('behind'), 'behind'], [count('reached'), 'reached'], [count('draft'), 'not signed yet']].filter(([n]) => (n as number) > 0).map(([n, w]) => `${n} ${w}`).join(', ')
  const fx = money.data?.goals.length ?? 0
  // the next automatic saving: the goals that next set money aside, on one day, with what they set aside together
  const first = adding.reduce<number | null>((t, g) => (g.next !== null && (t === null || g.next < t) ? g.next : t), null)
  const due = first === null ? [] : adding.filter((g) => g.next === first)
  const isShort = l.short > 0
  return (
    <>
      <div className="sv-top">
        <section className={`panel sv-reserve sv-sum ${isShort ? 'is-short' : ''}`} id="summary" aria-labelledby="sum-h">
          <div className="sv-reserve-head"><h2 id="sum-h">Saved and set aside</h2><span className="sv-asof">As of {fmt.time(o.asOf)}</span></div>
          <p className="sv-hero" data-resolve=""><Paise paise={saved} /></p>
          <dl className="sv-stats">
            <div><dt>Goals</dt><dd>{goals.data ? list.length + fx : '…'}</dd><dd className="s">{[standing, fx ? `${fx} in another currency` : ''].filter(Boolean).join(', ') || (goals.data ? 'None yet' : '')}</dd></div>
            <div><dt>Added each month</dt><dd>{fmt.money(monthly)}</dd><dd className="s">{adding.length ? `By ${many(adding.length, 'goal')}` : 'Nothing yet'}</dd></div>
            <div><dt>Next automatic saving</dt><dd>{first === null ? 'None' : fmt.day(first)}</dd><dd className="s">{first === null ? 'Nothing is scheduled' : `${fmt.money(due.reduce((t, g) => t + g.monthly, 0))} for ${due.length === 1 ? due[0]!.name : many(due.length, 'goal')}`}</dd></div>
          </dl>
          <ReserveShort l={l} />
          <p className="sv-links">
            <Link to="/#hz-h">How low could my balance go?<ChevronRight aria-hidden="true" /></Link>
            <Link to="/protect">What is kept, and your floor<ChevronRight aria-hidden="true" /></Link>
          </p>
        </section>

        <section className="panel sv-held" aria-labelledby="held-h">
          <div className="panel-head"><h2 id="held-h">Deposits and set aside</h2></div>
          <dl className="sv-held-list">
            <div><dt>Set aside for goals<small>Only you can release it</small></dt><dd>{fmt.money(o.setAside, true)}</dd></div>
            <div><dt>Fixed deposit<small>Held at your bank</small></dt><dd>{fmt.money(o.deposits, true)}</dd></div>
            <div className="total"><dt>Saved and set aside</dt><dd>{fmt.money(saved, true)}</dd></div>
          </dl>
          {/* a household the wallet is closed to is not offered it */}
          {features.closed.includes('vault') ? null : <ChainAside />}
          <p className="sv-links sv-held-links">
            <Link to="/accounts">{homeCurrency() === 'INR' ? 'Balances by currency' : 'My accounts'}<ChevronRight aria-hidden="true" /></Link>
          </p>
        </section>
      </div>

      <Goals goals={goals} money={money} onChanged={() => { goals.reload(); reload() }} />
      <Auto progs={progs} goals={list} />
    </>
  )
}

/**
 * The goals (R12 task comparison, gap 5): each with where it stands by the stated rule, its monthly figure, and when it
 * is behind the remedies in figures (ui/goal.tsx). The set-asides are the household's own accounts in the paper bank:
 * not free to use, and no instruction can spend them.
 */
function Goals({ goals, money, onChanged }: { goals: Resource<GoalsView>; money: Resource<MoneyView>; onChanged: () => void }) {
  const list = goals.data?.goals ?? []
  const fx = money.data?.goals ?? []
  const [adding, setAdding] = useState(false)
  // a link to a goal (Home's "See how to catch up": /save#goal-<id>) lands on it once the goals have been read; the router
  // looks for two seconds, and on a phone the data alone can take longer (as Spend lands on a bill's review, gap 13)
  const landed = useRef(false)
  useEffect(() => {
    if (landed.current || !goals.data) return
    const id = location.hash.slice(1)
    const el = id.startsWith('goal') ? document.getElementById(id) : null
    if (!el) return
    landed.current = true
    requestAnimationFrame(() => { el.scrollIntoView({ block: 'start' }); if (!el.hasAttribute('tabindex')) el.tabIndex = -1; el.focus({ preventScroll: true }) })
  }, [goals.data])
  return (
    <section className="panel sv-goals" id="goals" aria-labelledby="goals-h">
      <div className="sv-goals-head">
        <h2 id="goals-h">Goals</h2>
        <div className="row">
          {list.length + fx.length ? <Link className="btn sm" to={NEW_GOAL}><Plus aria-hidden="true" />New goal</Link> : null}
          {money.data ? <Btn small onClick={() => setAdding(true)}><Plus aria-hidden="true" /><span className="sr">New goal </span>In another currency</Btn> : null}
        </div>
      </div>
      {!goals.data ? (goals.error ? <Problem error={goals.error} /> : <Skel h={180} r={18} />) : list.length + fx.length === 0 ? (
        <EmptyState across icon={<Target />} title="No goal yet" action={<Link className="btn sm" to={NEW_GOAL}><Plus aria-hidden="true" />Save for a goal</Link>}>
          Name an amount and a date; QED works out what to set aside each month.
        </EmptyState>
      ) : (
        <ul className="sv-goal-list">
          {list.map((g) => <li key={g.id}><GoalCard g={g} onChanged={onChanged} /></li>)}
          {fx.map((x) => <li key={x.id}><FxGoalCard x={x} onChanged={() => money.reload()} /></li>)}
        </ul>
      )}
      {money.error ? <Problem error={money.error} /> : null}
      {money.data ? <FxGoalSheet m={money.data} open={adding} onClose={() => setAdding(false)} onAdded={() => { setAdding(false); money.reload() }} /> : null}
    </section>
  )
}

/**
 * A goal in another currency, drawn as the other goals are: name, target and date, what is held with its share and
 * bar, what is still to come, its actions. Its figures are in its own currency, as the server writes them; it is
 * counted from the balance held in that currency and moves no money itself (server/fx; Abroad.tsx had it as a list).
 */
function FxGoalCard({ x, onChanged }: { x: FxGoal; onChanged: () => void }) {
  const hid = useId()
  const remove = useAction(async () => { await api('POST', `/api/fx/goals/${x.id}/remove`); onChanged() })
  const going = x.status === 'on-the-way'
  const r = x.leftInRupees
  return (
    <article className="sv-goal fx" data-currency={x.currency} aria-labelledby={hid}>
      <div className="sv-goal-in">
        <div className="sv-goal-main">
          <div className="sv-goal-head">
            <h3 id={hid}>{x.name}</h3>
            <span className="row"><span className="chip">In {plural(x.currencyName)}</span>{going ? null : <Stamp tone={x.status === 'reached' ? 'ok' : 'plain'}>{x.status === 'reached' ? 'Reached' : 'Its date has passed'}</Stamp>}</span>
          </div>
          <p className="sv-goal-by">{x.targetText} by {x.byText}</p>
          <p className="sv-goal-k"><span>Held</span><span className="sv-goal-share">{(x.progressPermille / 10).toFixed(1)}% of {x.targetText}</span></p>
          <p className="sv-goal-v">{x.heldText}</p>
          <MoneyBar className="sv-goal-bar" label={`${x.heldText} held of ${x.targetText}${going ? `, ${x.leftText} still to come` : ''}.`}
            parts={[{ tone: 'kept', value: x.progressPermille }, { tone: 'pay', value: going ? Math.max(0, 1000 - x.progressPermille) : 0 }]}
            keys={[{ tone: 'kept', text: <>Held <b>{x.heldText}</b></> }, ...(going ? [{ tone: 'pay' as const, text: <>Still to come <b>{x.leftText}</b></> }] : [])]} />
        </div>
        <dl className="sv-goal-facts">
          {going ? <div><dt>Each month</dt><dd>{x.perMonthText}</dd><dd className="sv-goal-note">For {many(x.monthsLeft, 'month')}; you add it</dd></div> : null}
          {going ? <div><dt>Still to come</dt><dd>{x.leftText}</dd>{r ? <dd className="sv-goal-note">About {r.text}, an estimate</dd> : null}</div> : null}
          <div><dt>By</dt><dd>{x.byText}</dd></div>
        </dl>
        <div className="sv-goal-acts">
          <Link className="btn sm" to="/accounts">Change money into {x.currency}</Link>
          <Btn small busy={remove.busy} onClick={() => void remove.run()}>Stop this goal<span className="sr">: {x.name}</span></Btn>
        </div>
        <details className="sv-more sv-goal-how">
          <summary>How this is worked out<span className="sr">: {x.name}</span></summary>
          {going ? <p className="sv-goal-rule">{x.leftText} left: {x.perMonthText} a month over {many(x.monthsLeft, 'month')}{r ? <>; about {r.text} in rupees{x.perMonthInRupees ? ` (about ${x.perMonthInRupees.text} a month)` : ''} at ₹{r.rate} per {x.currency}, a {RATE_WORDS[r.label] ?? `${r.label} reference`} observed {r.observedText}</> : null}.</p> : null}
          <p className="sv-goal-rule">{x.words}</p>
        </details>
        <Problem error={remove.error} />
      </div>
    </article>
  )
}

/** A new goal in another currency: what it is for, the currency, the target and the date (POST /api/fx/goals, as before). */
function FxGoalSheet({ m, open, onClose, onAdded }: { m: MoneyView; open: boolean; onClose: () => void; onAdded: () => void }) {
  const blank = { name: '', currency: 'JPY', target: '', by: '' }
  const [g, setG] = useState(blank)
  const add = useAction(async () => { await api('POST', '/api/fx/goals', g); setG(blank); onAdded() })
  const unit = m.currencies.find((c) => c.code === g.currency)?.minorUnit ?? 2
  const sign = entryFormat(g.currency).sign
  const E = (k: string) => add.error?.fields[k]
  return (
    <Sheet open={open} title="A goal in another currency" onClose={onClose}
      foot={<><Btn onClick={onClose}>Not now</Btn><Btn tone="fill" busy={add.busy} onClick={() => void add.run()}>Add the goal</Btn></>}>
      <p>Counted from your balance in that currency. It moves no money.</p>
      <div className="form-grid cols-2 fields">
        <Field label="What it is for" error={E('name')}>{(p) => <input {...p} className="input" value={g.name} onChange={(e) => setG({ ...g, name: e.target.value })} />}</Field>
        <Field label="Currency" error={E('currency')}>{(p) => <select {...p} className="input" value={g.currency} onChange={(e) => setG({ ...g, currency: e.target.value })}>{m.currencies.filter((c) => c.code !== 'INR').map((c) => <option key={c.code} value={c.code}>{c.name} ({c.code})</option>)}</select>}</Field>
        <Field label={`Target in ${g.currency}`} hint={`${unit === 0 ? 'No decimal places' : `${unit} decimal places`} (ISO 4217)`} error={E('target')}>{(p) => <div className="money" data-sign={sign} data-sign-len={sign.length > 1 ? 'code' : 'one'} data-currency={g.currency}><input {...p} className="input" inputMode="decimal" value={g.target} onChange={(e) => setG({ ...g, target: e.target.value })} /></div>}</Field>
        <Field label="By" error={E('by')}>{(p) => <input {...p} className="input" type="date" value={g.by} onChange={(e) => setG({ ...g, by: e.target.value })} />}</Field>
      </div>
      {add.error && !Object.keys(add.error.fields).length ? <Problem error={add.error} /> : null}
    </Sheet>
  )
}

/**
 * Automatic saving: every saving instruction that is in force, paused or not yet signed, with its amount, schedule, next
 * run and state. Pausing, changing and stopping one are on its own page inside Save.
 */
function Auto({ progs, goals }: { progs: Resource<{ programs: ProgramSummary[] }>; goals: GoalView[] }) {
  const rows = (progs.data?.programs ?? []).filter((p) => p.pillar === 'save' && ['active', 'paused', 'draft'].includes(p.state))
  const amount = (p: ProgramSummary): string => {
    const g = p.kind === 'goal' ? goals.find((x) => x.id === p.id) : null
    if (g) return `${fmt.money(g.monthly)} a month`
    const m = left(p)
    return m ? `${fmt.money(m.left)} left of ${fmt.money(m.of)} this month` : typeof p.params.keep === 'number' ? `Keeps ${fmt.money(p.params.keep)} in the bank` : 'No limit in force'
  }
  const next = (p: ProgramSummary): string => p.state === 'active' && p.nextDueAt ? fmt.dayTime(p.nextDueAt) : p.state === 'paused' ? 'None while it is paused' : p.state === 'draft' ? 'Not until you sign it' : 'None'
  return (
    <section className="panel sv-auto" id="auto" aria-labelledby="auto-h">
      <div className="sv-goals-head">
        <h2 id="auto-h">Automatic saving</h2>
        {rows.length ? <Link className="btn sm" to={NEW_AUTO}><Plus aria-hidden="true" />Start another<span className="sr"> automatic saving</span></Link> : null}
      </div>
      {!progs.data ? (progs.error ? <Problem error={progs.error} /> : <Skel h={64} r={14} />) : rows.length === 0 ? (
        <EmptyState across icon={<PiggyBank />} title="Nothing saves automatically yet" action={<Link className="btn sm" to={NEW_AUTO}><Plus aria-hidden="true" />Start saving automatically</Link>}>
          A signed instruction sets money aside on its day, within the limit you give it.
        </EmptyState>
      ) : (
        <ul className="sv-autos">
          {rows.map((p) => (
            <li key={p.id}>
              <div className="sv-auto-name"><span className="sv-auto-t">{p.title}</span><StateStamp state={p.state} /></div>
              <dl className="sv-auto-facts">
                <div><dt>Amount</dt><dd>{amount(p)}</dd></div>
                <div><dt>Schedule</dt><dd>{p.scheduleText ?? 'When its condition is met'}</dd></div>
                <div><dt>Next</dt><dd>{next(p)}</dd></div>
              </dl>
              <Link className="btn sm sv-auto-go" to={autoPage(p.id)}>Manage<span className="sr">: {p.title}</span></Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/**
 * What is set aside on the blockchain wallet (test tokens on a local chain): one line until it is opened, then the
 * wallet's own figures and its set-aside form in place (WalletInline.tsx), fetched when first opened.
 */
function ChainAside() {
  const [open, setOpen] = useState(false)
  return (
    <details className="sv-more sv-chain-more" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>On your blockchain wallet (test tokens)</summary>
      {open ? (
        <div className="sv-chain">
          <Suspense fallback={<div aria-busy="true"><p className="loading-line">Reading the wallet on the chain…</p><Skel h={160} r={16} /></div>}><WalletSetAside /></Suspense>
          <p className="sv-links"><Link to="/vault">All of the blockchain wallet<ChevronRight aria-hidden="true" /></Link></p>
        </div>
      ) : null}
    </details>
  )
}

/** While the figures are read: the same shapes the page will have, so nothing below them moves when they arrive. */
function SaveWaiting() {
  return (
    <div className="sv-wait page-wait" aria-busy="true">
      <p className="loading-line">Reading what you have saved…</p>
      <div className="sv-top"><Skel h={320} r={24} /><Skel h={320} r={24} /></div>
      <Skel h={420} r={24} />
    </div>
  )
}
