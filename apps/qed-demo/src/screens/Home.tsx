/**
 * Home (R16): one concise overview, in the owner's order. Your money (what is free, the bank it is part of, net worth and
 * investments, each figure once) beside what needs you; the bank balance at worst, day by day (this chart's one home); what
 * you can do (what falls due, what was spent against the same days last month, ways to do better); how QED protects you;
 * recent activity. Everything longer lives on its own page and is linked once: accounts on My accounts, standing
 * instructions on Protect, the record on Activity. Every figure is the server's; nothing is computed here that the
 * server does not also enforce. The board (ui/board.ts) places the cards marked auto under the shorter column.
 */
import { kindOpen, useFeatures } from '../ui/closed.tsx'
import { ArrowLeftRight, ArrowUpRight, Check, ChevronRight, PiggyBank, RotateCcw } from 'lucide-react'
import { type Dispatch, lazy, type ReactNode, type SetStateAction, Suspense, useMemo, useRef, useState } from 'react'
import { api, fmt, keepFigure, navigate, useData, useNow, zoneHour, zoneLongDay } from '../lib/core.ts'
import { nearDay } from '../lib/words.ts'
import type { AuthorityEnvelope, Home as HomeData, Liquidity, NeedsYou, PassbookView, Proposal } from '../lib/types.ts'
import { ApprovalSheet, type PendingApproval } from '../ui/instrument.tsx'
import { dayName, NO_WHAT_IF, Paise, runwayOf, type WhatIf, whatIf, whatIfChoices, type WhatIfResult, whatIfSum } from '../ui/charts.tsx'
import { Horizon } from '../ui/horizon.tsx'
import { Btn, Field, Link, Loading, MoneyBar, MoneyInput, Problem, Seal, Swatch, useAction, useMasonry, useSession } from '../ui/kit.tsx'
import { useMoneyWords } from '../ui/money-mode.tsx'
// the what-if's sum is drawn with Safeguards' own terms, fetched only once a what-if is set
const Terms = lazy(() => import('./Safeguards.tsx').then((m) => ({ default: m.Terms })))
import { SpendingBrief } from './Spending.tsx'
import { withPasskeyIfAsked } from '../lib/stepup.ts'
import { ChainClosing } from '../ui/chain-closing.tsx'
import { CreateOwnAccount, EXAMPLE_APPROVES, inExample } from '../ui/example-exit.tsx'

const MINUS = '−'
/** A rupee sum with the paise set smaller: the figure a person reads first, then the exact remainder. */
/**
 * R17 K-FIX (QA-MONEY F2): while a payment is on its way, net worth still counts its money (it comes back if the payment fails) and "In
 * your bank" no longer does; Home says so, so the two figures read as one.
 */
export function inProgressNote(paymentsInProgress: number): string | null {
  return paymentsInProgress > 0 ? `Net worth still counts ${fmt.money(paymentsInProgress, true)} a payment is taking to its payee: it leaves your books when the bank confirms it, and comes back if it fails.` : null
}

export function Rupees({ paise }: { paise: number }) {
  const s = fmt.money(paise, true)
  const dot = s.lastIndexOf('.')
  return dot < 0 ? <>{s}</> : <>{s.slice(0, dot)}<span className="paise">{s.slice(dot)}</span></>
}
const out = (paise: number): string => `${MINUS}${fmt.money(Math.abs(paise), true)}`
const inn = (paise: number): string => `+${fmt.money(Math.abs(paise), true)}`

// R17 D-c: the greeting's day and the near days are the household's (lib/words.ts nearDay, core.ts zoneLongDay)
const longDay = zoneLongDay
const nearDayIn = (ms: number, now: number): string => { const d = nearDay(ms, now); return d === 'Today' || d === 'Tomorrow' || d === 'Yesterday' ? d.toLowerCase() : `on ${d}` }
const clock = (ms: number): string => fmt.time(ms)
/** The worst case the server models, in the household's own allowances (server/liquidity.ts), in one line. */
const worstOf = (a: { lateDays: number; lostSalaries: number }): string =>
  `Income ${a.lateDays > 0 ? `up to ${a.lateDays} day${a.lateDays === 1 ? '' : 's'} late` : 'on its day'}${a.lostSalaries > 0 ? `, ${a.lostSalaries === 1 ? 'one salary' : `${a.lostSalaries} salaries`} lost` : ''}, every bill on its day.`


/** The vault's figures that belong in the owner's position (raw token units as strings). */
interface VaultBrief { setUp: boolean; available: boolean; workspace?: { reserveAsset: { decimals: number } } | null; state: { provisioned: boolean; treasury: { balance: string; ringFenced: string; free: string; paused: boolean; token?: string; decimals?: number }; ownerHolds?: { asset: string }; reserve: { balance: string }; mandate: { status: string; usage: { perPayment: { limit: string }; lifetime: { limit: string; remaining: string }; validity: { validUntil: number } } } | null; policy: { status: string; targetFree: string } | null } | null }


/** A run's approval document, as signed: what it will do, each action, the limits used and left, the bank before and after. */
interface RunDoc { program: string; willDo: string[]; note: string; lines?: { to: string; amount: string; asset: string; route: string; once: string; nav?: string }[]; limits?: { label: string; value: string }[]; bank?: { now: string; after: string } }

export function HomeScreen() {
  const modeWords = useMoneyWords() // R17 (ADR-1): the money mode's words, from the session; none in live
  const features = useFeatures()
  const now = useNow(30_000)
  const { session } = useSession()
  const home = useData<HomeData>('/api/home', ['action', 'run', 'program', 'notice', 'bill', 'stop', 'profile', 'recon', 'earn', 'nav'])
  const book = useData<PassbookView>('/api/passbook?limit=6', ['action', 'run', 'bill', 'program', 'profile'])
  const liq = useData<{ liquidity: Liquidity; envelope: AuthorityEnvelope }>('/api/liquidity', ['action', 'run', 'program', 'bill', 'profile'])
  const vault = useData<VaultBrief>('/api/vault', ['vault'])
  const stored = useData<{ proposals: Proposal[] }>('/api/proposals')
  const [approval, setApproval] = useState<(PendingApproval & { item: NeedsYou; doc: RunDoc }) | null>(null)
  const ask = useAction(async (item: NeedsYou) => {
    const a = await api<PendingApproval & { document: string }>('POST', `/api/runs/${item.runId}/approval`)
    setApproval({ ...a, item, doc: JSON.parse(a.document) as RunDoc })
  })
  const decline = useAction(async (item: NeedsYou) => { await withPasskeyIfAsked(() => api('POST', `/api/runs/${item.runId}/cancel`), session.hasPasskey); home.reload() })
  // Acknowledging changes nothing but the notice: it says the person has read it (server/notify.ts).
  const ackN = useAction(async (id: string) => { await withPasskeyIfAsked(() => api('POST', `/api/notices/${id}/ack`), session.hasPasskey); home.reload() })
  const board = useMasonry()
  const [allNeeds, setAllNeeds] = useState(false)

  if (!home.data) return home.error ? <Problem error={home.error} /> : <HomeSkeleton />
  // the cards are dealt to the columns by their rows (below): the day book is waited for, so no card changes column after the first paint
  if ((!book.data && !book.error) || (!stored.data && !stored.error)) return <HomeSkeleton />
  const h = home.data, o = h.overview, lq = o.liquidity
  const free = lq.short > 0 ? 0 : lq.free
  const kept = Math.min(o.bankAvailable, lq.need)
  const held = o.bankHeld
  const active = h.programs.filter((p) => p.state === 'active' || p.state === 'paused')
  // an event is listed once: when it has escalated, in its escalated form (acknowledging either settles both, server/notify.ts), carrying the original's own words
  const escalatedFrom = new Map(h.notices.filter((n) => n.kind === 'escalation' && n.subject).map((n) => [n.subject!, n.id]))
  const original = new Map(h.notices.map((n) => [n.id, n]))
  const notices = h.notices.filter((n) => n.level === 'action' && !['run-approval', 'run-notice', 'bill-waiting', 'milestone-disputed'].includes(n.kind) && !escalatedFrom.has(n.id))
  const expected = book.data?.expected ?? []
  const allComing = expected.filter((e) => e.dueAt <= now + 14 * 86_400_000)
  const coming = allComing.slice(0, 6)
  const v = vault.data?.setUp && vault.data.state?.provisioned ? vault.data.state : null
  const walletGrantCount = (v?.mandate?.status === 'active' ? 1 : 0) + (v?.policy?.status === 'active' ? 1 : 0)
  const month = liq.data?.envelope.windows.find((w) => w.days === 30)?.most ?? null
  const stopped = !!h.stop
  // while QED is paused it starts nothing on its own, so it may move nothing (R12 task comparison, gap 15); what it may
  // move once resumed is said beside
  const signed = month !== null && active.length ? month : 0
  const may = stopped ? 0 : signed
  const { basis } = runwayOf(lq, expected)

  const first = (session.user?.displayName ?? '').split(/\s+/)[0] ?? ''
  const hour = zoneHour(now)
  const greet = hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
  // who paused it, when it was not the person (a saved code, a recovery contact), and whether protective selling runs (review M4, M5)
  const byOther = h.stop?.reason && !/^(Paused|Stopped) by you$/.test(h.stop.reason) ? ` ${h.stop.reason}.` : ''
  const working = stopped ? (h.stop?.protectiveContinues ? `QED is paused, except selling to protect you: it starts nothing else on its own until you resume it.${byOther}` : `QED is paused: it does nothing on its own until you resume it.${byOther}`) : active.length ? `QED is working under ${active.length} instruction${active.length === 1 ? '' : 's'} you signed.` : walletGrantCount ? 'QED is working inside the limits you signed.' : 'QED does nothing on its own until you sign an instruction.'
  // R17 H-CLEAR: inside an example household (R17 H-DEMO) no prompt points to a step it is refused (a passkey, finishing
  // setting up): the panel under the head offers the step that works, an own account
  const example = inExample(session)
  const needs = h.needsYou.filter((n) => !(example && n.type === 'account-safety'))
  const needsCount = needs.length + notices.length
  // a household the wallet is closed to is never offered it: no step to set it up, and none counted
  const walletClosed = features.closed.includes('vault')
  const showSetup = !setupDone(session.hasPasskey, walletClosed ? null : vault.data, active.length, h.needsYou)

  // What needs the person, the most urgent first: a deadline inside two days or a change to the account's security; then what has a
  // deadline (the nearest first), the account's own safety and what nobody has acknowledged; then the rest in the server's order. More than four are shown as the first three and one press for the rest, in place.
  const needItems: { rank: number; when: number; node: ReactNode }[] = [
    ...needs.map((n) => {
      const soon = !!n.deadline && n.deadline - now < 2 * 86_400_000
      return { rank: soon ? 0 : n.deadline || n.type === 'account-safety' ? 1 : 2, when: n.deadline ?? Infinity, node: (
                <article key={`${n.type}-${n.kind ?? ''}-${n.runId ?? n.billId ?? n.milestoneId ?? n.programId ?? n.id}`} className={`need ${soon ? 'urgent' : ''}`}>
                  <div className="need-body">
                    <h3>{n.title}</h3>
                    <OneLine text={[n.detail, n.ifNothing].filter(Boolean).join(' ')} />
                  </div>
                  <div className="need-acts">
                    {n.type === 'approve-run' ? <><Btn small tone="fill" busy={ask.busy} onClick={() => void ask.run(n)}>Review and approve</Btn><Btn small busy={decline.busy} onClick={() => void decline.run(n)}>Decline this run</Btn></> : null}
                    {n.type === 'object-run' ? <Btn small busy={decline.busy} onClick={() => void decline.run(n)}>Object: do not run it</Btn> : null}
                    {n.type === 'pay-bill' ? <Link className="btn sm fill" to={`/pay?bill=${n.billId}#pay-review`}>Pay this bill</Link> : null}
                    {n.type.startsWith('milestone-') ? <Link className="btn sm" to={`/earn#ms-${n.milestoneId}`}>Open the milestone</Link> : null}
                    {n.type === 'account-safety' ? <Link className="btn sm fill" to="/security">Add a passkey</Link> : null}
                    {n.type === 'sign-again' && n.href ? <Link className="btn sm fill" to={String(n.href)}>{n.kind === 'instruction' ? 'Sign it again' : 'Review it'}</Link> : null}
                    {n.type === 'recovery-device' && n.href ? <Link className="btn sm fill" to={String(n.href)}>Answer on Security</Link> : null}
                    {n.type === 'goal-behind' ? <Link className="btn sm fill" to={`/save#goal-${n.programId}`}>See how to catch up</Link> : null}
                    {n.deadline ? <span className="need-when">{n.type === 'object-run' ? 'Goes ahead' : n.type === 'approve-run' ? 'Lapses' : 'Due'} {nearDayIn(n.deadline, now)}, {clock(n.deadline)}</span> : null}
                  </div>
                </article>
              ) }
    }),
    ...notices.map((n) => ({ rank: n.kind === 'security-change' || (n.kind === 'escalation' && original.get(n.subject ?? '')?.kind === 'security-change') ? 0 : n.kind === 'escalation' ? 1 : 2, when: Infinity, node: <article key={n.id} className={`need ${n.kind === 'security-change' || n.kind === 'escalation' ? 'urgent' : ''}`}><div className="need-body"><h3>{n.title}</h3><OneLine text={n.kind === 'escalation' && n.subject && original.get(n.subject) ? `${original.get(n.subject)!.body} Nobody has acknowledged it yet.` : n.body} /></div><div className="need-acts">
              {n.kind === 'security-change' || n.kind === 'escalation' ? <><Btn small tone="fill" busy={ackN.busy} onClick={() => void ackN.run(n.id)}>Acknowledge</Btn><Link className="btn sm quiet" to="/security" aria-label="Not you? Open Security">Not you?</Link></> : null}
              {n.subject?.startsWith('act_') ? <Link className="btn sm" to={`/record/${n.subject}`}>See what happened</Link> : null}
              {n.kind === 'vault-job-reorged' && n.subject ? <><Btn small tone="fill" busy={ackN.busy} onClick={() => void ackN.run(n.id)}>Acknowledge</Btn><Link className="btn sm quiet" to={`/vault/job/${n.subject}`}>See the operation</Link></> : null}
              {n.kind === 'chain-books-disagree' && /different chain/.test(n.body) ? <ChainClosing /> : null}
            </div></article> })),
  ].map((e, i) => ({ ...e, i })).sort((x, y) => x.rank - y.rank || x.when - y.when || x.i - y.i)
  const needsShown = allNeeds || needItems.length <= 4 ? needItems : needItems.slice(0, 3)

  // Where the four lower cards go at two columns. Each card's height is estimated from its rows (measured at 1440 on a new
  // household, the seeded returning one and the dollar one); every way of dealing the four to the two columns is tried and
  // the one whose columns end closest together is used. The board (ui/board.ts) then levels what is left (it lengthens the
  // shorter column's last card by up to 168 px). Marking them all auto instead stacked them across both columns whenever
  // the columns happened to be level, and one auto card at the end left a hole when that card was the tall one.
  // Ways to do better closes the board across both columns.
  const recent = (book.data?.lines ?? []).slice(0, 5)
  const ways = (stored.data?.proposals ?? []).filter((p) => p.origin === 'rules' && p.state === 'new').slice(0, 3)
  const marks = new Set(basis.named.map((e) => e.date)).size + 1
  let left = 385 + 510 + 48 * Math.ceil(marks / 2), right = needsCount ? 100 + needsShown.length * 150 + (needItems.length > 4 ? 46 : 0) : 190
  if (Math.abs(left - right) <= 72) left = right = Math.max(left, right)
  // With suggestions on file, Ways to do better stands in the right column above the protection card: both are placed there
  // and the other three are dealt. With none it is the board's slim closing band and all four are dealt.
  if (ways.length) right += 130 + ways.length * 135 + 20 + 240 + 20
  const heights = [130 + Math.max(1, coming.length) * 56, 216, 100 + Math.max(1, recent.length) * 58, ...(ways.length ? [] : [240])]
  let deal = 0, apart = Infinity
  for (let m = 0; m < 2 ** heights.length; m++) {
    let l = left, r = right
    heights.forEach((height, k) => { if (m & (1 << k)) r += height + 20; else l += height + 20 })
    if (Math.abs(l - r) < apart) { apart = Math.abs(l - r); deal = m }
  }
  const colOf = (k: number): '1' | '2' => (deal & (1 << k) ? '2' : '1')
  const colComing = colOf(0), colSpent = colOf(1), colRecent = colOf(2), colProtect = ways.length ? '2' : colOf(3)

  return (
    <div className="home">
      {/* the greeting, and beside it the day's standing and the three things a person does most */}
      <header className="page-head hm-head">
        <h1>{greet}{first ? `, ${first}` : ''}.<span className="dim"> Here is your money.</span></h1>
        <div className="hm-now">
          <p><span className="hm-when">{longDay(now)}, {clock(now)}.</span> {working}</p>
          {/* R17 DF-7: "Buy or sell" is offered only to a household with a market open to it (the session's features); it led a pound household to a closed panel */}
          <nav className={`hm-acts${features.rupeeInstruments || features.usShares ? '' : ' two'}`} aria-label="Do something yourself">
            <Link to="/pay" className="btn fill"><ArrowUpRight aria-hidden="true" />Pay someone</Link>
            {features.rupeeInstruments || features.usShares ? <Link to="/holdings#ticket" className="btn"><ArrowLeftRight aria-hidden="true" />Buy or sell</Link> : null}
            <Link to="/save/auto/new" className="btn"><PiggyBank aria-hidden="true" />Save automatically</Link>
          </nav>
        </div>
      </header>

      {example ? <OwnAccountStep /> : null}
      {showSetup && !example ? <SetupSteps hasPasskey={!!session.hasPasskey} wallet={walletClosed ? 'closed' : vault.data ? !!vault.data.setUp : null} instructions={active.length} secondWay={!h.needsYou.some((n) => n.type === 'account-safety')} /> : null}

      <div className="hm-grid board" ref={board}>
        {/* YOUR MONEY: what is free, the bank it is part of, and net worth and investments as figures; every figure once */}
        {/* R17 H-DEMO5 (N-03): the money figure is drawn at once, never faded in from nothing */}
        <section data-col="1" className="panel hm-position" aria-labelledby="pos-h">
          <div className="hm-pos-head">
            <h2 id="pos-h">{lq.short > 0 ? 'Short for what is due' : 'Free to use'}</h2>
            <span className="small faint">{modeWords ? `${modeWords}, as of ` : 'As of '}{clock(o.asOf)}</span>
          </div>
          <p className={`hm-hero ${lq.short > 0 ? 'short' : ''}`}><Rupees paise={lq.short > 0 ? lq.short : free} /></p>
          <p className="hm-hero-sub">{lq.short > 0 ? `If the worst you allow for happens, your bank cannot cover everything due${lq.binding ? ` by ${fmt.isoDay(lq.binding.date)}` : ''}. Nothing has failed yet.` : 'After everything kept for what falls due.'}</p>
          <PositionBar free={free} kept={kept} held={held} short={lq.short} bank={o.bank} stopped={stopped} instructions={active.length} month={month} />
          <ul className="hm-figs" aria-label="Your bank, net worth and investments">
            <li><span className="k"><Swatch tone="kept" />Kept for what is due</span><b data-reserve="kept">{fmt.money(kept, true)}</b></li>
            <li><span className="k"><Swatch tone="held" />Held for orders and payments on hold</span><b>{fmt.money(held, true)}</b></li>
            <li><span className="k">In your bank</span><b>{fmt.money(o.bank, true)}</b></li>
            <li><span className="k">Net worth</span><b>{o.netWorth < 0 ? out(o.netWorth) : fmt.money(o.netWorth, true)}</b></li>
            <InvestmentsFigure holdingsValue={o.holdingsValue} inTransit={o.inTransit} />
            <li className="go"><Link to="/accounts" className="btn sm">All accounts<ChevronRight aria-hidden="true" /></Link></li>
          </ul>
          {o.foreign?.leftOut ? <p className="hm-note">{o.foreign.leftOut}</p> : null}
          {inProgressNote(o.paymentsInProgress) ? <p className="hm-note" data-in-progress="">{inProgressNote(o.paymentsInProgress)}</p> : null}
        </section>

        {/* WHAT NEEDS ATTENTION: a title, one line and the one thing to press; the rest is one press away */}
        <section data-col="2" className={`panel hm-needs ${needsCount ? 'has' : 'calm'}`} aria-labelledby="att-h">
          <div className="panel-head"><h2 id="att-h">{needsCount ? 'Needs you' : 'Nothing needs you'}</h2>{needsCount ? <span className="count" aria-label={`${needsCount} item${needsCount === 1 ? '' : 's'}`}>{needsCount}</span> : null}</div>
          <div className="hm-needs-list">
            {needsShown.map((e) => e.node)}
            {needItems.length > 4 ? <button type="button" className="btn sm hm-needs-more" aria-expanded={allNeeds} onClick={() => setAllNeeds((x) => !x)}>{allNeeds ? 'Show the first three' : `${needItems.length - 3} more`}</button> : null}
            {!needsCount ? <div className="hm-calm"><Seal size="xl" /><p>Bills due soon are covered and nothing waits for your approval.</p></div> : null}
          </div>
          <Problem error={ask.error ?? decline.error ?? ackN.error} />
        </section>

        <BalanceCard lq={lq} expected={expected} free={free} />

        {/* WHAT YOU CAN DO: what falls due, what was spent, and ways to do better */}
        <section data-col={colComing} className="panel hm-coming" aria-labelledby="up-h">
          <div className="panel-head"><h2 id="up-h">Coming up</h2><p>Next two weeks</p></div>
          {coming.length === 0 ? <p className="small muted hm-empty-line">Nothing is due.</p> : (
            <ul className="hm-days" aria-labelledby="up-h">
              {coming.map((e, i) => (
                <li key={i}>
                  <span className="when">{nearDay(e.dueAt, now)}</span>
                  <span className="what">{e.kind === 'program' && e.subject ? <Link to={`/instructions/${e.subject}`}>{e.label}</Link> : e.kind === 'bill' && e.subject ? <Link to={`/pay?bill=${e.subject}#pay-review`}>{e.label}</Link> : e.label}
                    <small className={`why ${e.unpaid ? 'due' : ''}`}>{e.kind === 'bill' ? (e.unpaid ? 'Over the cap: nobody pays it unless you do' : e.by ? (e.by.runMode === 'approve' ? 'QED asks you first' : 'QED pays it') : 'Nobody pays it unless you do') : e.kind === 'program' ? (stopped ? 'Paused: it will not run until you resume QED' : e.runMode === 'approve' ? 'Asks you first' : e.runMode === 'notify' ? 'QED, after telling you' : 'QED, under your instruction') : e.kind === 'income' ? 'Expected; an estimate' : e.kind === 'emi' ? 'Your bank takes it' : ''}</small></span>
                  <span className={`amt ${e.amount > 0 ? 'in' : ''}`}>{e.amount > 0 ? inn(e.amount) : out(e.amount)}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="panel-foot hm-regular">
            {kindOpen('invest', features) ? <Link to="/holdings/regular/new">Invest regularly</Link> : null}<Link to="/pay/repeat/new">Repeat a payment</Link>
            {allComing.length > coming.length ? <Link to="/passbook" className="end">{allComing.length - coming.length} more due</Link> : null}
          </div>
        </section>

        <SpendingBrief col={colSpent} />

        {ways.length ? <Better col="2" list={ways} reload={stored.reload} /> : null}

        {/* HOW QED PROTECTS YOU: the floor, the passkey and QED's state; the rest is Protect's */}
        <section data-col={colProtect} className="panel hm-protect" aria-labelledby="prot-h">
          <div className="panel-head"><h2 id="prot-h">How QED protects you</h2><Link to="/protect" className="small">Protect<ChevronRight aria-hidden="true" /></Link></div>
          <ul className="hm-book" aria-labelledby="prot-h">
            <SheetRow name="Your floor" what={o.worst.cushion >= 0 ? `${fmt.money(o.worst.cushion, true)} above it if prices fall to your limits` : `${fmt.money(Math.abs(o.worst.cushion), true)} below it if prices fall to your limits: QED will not buy`} value={fmt.money(o.worst.line, true)} />
            <SheetRow name={example ? 'Approval' : 'Passkey'} what={example ? EXAMPLE_APPROVES : session.hasPasskey ? (h.needsYou.some((n) => n.type === 'account-safety') ? 'A second way back in is still to be set up' : 'Approves every payment') : 'Nothing can be approved without it'} value={example ? 'One tap' : session.hasPasskey ? 'On' : 'Not added'} quiet={!example && !session.hasPasskey} />
            <SheetRow name="QED" what={stopped ? `Starts nothing on its own until you resume it${signed ? `; then at most ${fmt.money(signed)} in 30 days` : ''}` : may ? `May move at most ${fmt.money(may)} in 30 days, inside the limits you signed` : active.length || walletGrantCount ? 'Works only inside the limits you signed' : 'Does nothing on its own until you sign an instruction'} value={stopped ? 'Paused' : 'Active'} />
          </ul>
          {/* R17 H-DEMO5 (H-10): the path to real money and the judges' page, one step from Home, in the example and out of it */}
          <p className="small hm-more-line"><Link to="/readiness">The path to real money</Link> · <Link to="/judge">How QED decides</Link></p>
        </section>

        {/* RECENT ACTIVITY: the newest five; the whole record is Activity's */}
        <section data-col={colRecent} className="panel hm-recent" aria-labelledby="rec-h">
          <div className="panel-head"><h2 id="rec-h">Recent activity</h2><Link to="/activity" className="small">All activity<ChevronRight aria-hidden="true" /></Link></div>
          {recent.length === 0 ? <p className="small muted hm-empty-line">Nothing has happened yet.</p> : (
            <ul className="hm-days" aria-labelledby="rec-h">{recent.map((l) => {
              const memo = l.memo.replace(/\bBTC\b/g, 'bitcoin').replace(/\bETH\b/g, 'ether').replace(/\bUSDT\b/g, 'tether')
              const head = memo.includes(' at ') ? memo.slice(0, memo.indexOf(' at ')) : memo
              const whoText = l.actor === 'you' ? 'By you' : l.actor === 'qed' ? 'By QED' : l.actor === 'bank' ? 'Your bank' : l.actor === 'employer' ? 'Your employer' : l.actor === 'client' ? 'Your client' : l.actor
              return (
                <li key={l.seq}>
                  <span className="when">{nearDay(l.effectiveTs, now)}<small>{clock(l.effectiveTs)}</small></span>
                  <span className="what">{l.actionId ? <Link to={`/record/${l.actionId}`}>{head}</Link> : head}
                    <small className="why"><span className={l.actor === 'qed' ? 'by-qed' : 'by-who'}>{whoText}</span></small></span>
                  <span className={`amt ${l.amount > 0 ? 'in' : ''}`}>{l.amount > 0 ? inn(l.amount) : out(l.amount)}</span>
                </li>
              )
            })}</ul>
          )}
          {!h.receipts.ok ? <p className="small void hm-more-line">Receipt chain broken at {h.receipts.brokenAt}</p> : null}
        </section>

        {ways.length ? null : <Better list={ways} reload={stored.reload} />}
      </div>

      <ApprovalSheet approval={approval} title="Approve this run" action="Approve this run" onClose={() => setApproval(null)} onApproved={async () => { setApproval(null); home.reload() }}>
        {approval ? (
          <article className="instrument"><div className="i-head"><span>One run of “{approval.doc.program}”</span><span>Not approved yet</span></div>
            <div className="i-body">{approval.doc.willDo.map((w, i) => <p className="i-pay" key={i}>{w}.</p>)}
              {/* each action's recipient, amount, asset, route and what follows, as signed (R12 section 4) */}
              {(approval.doc.lines ?? []).map((l, i) => (
                <dl className="doc-lines" key={i} aria-label={`Action ${i + 1}`}>
                  <div><dt>To</dt><dd><strong>{l.to}</strong></dd></div>
                  {l.amount ? <div><dt>Amount</dt><dd><strong>{l.amount}</strong></dd></div> : null}
                  {l.asset ? <div><dt>Asset</dt><dd>{l.asset}</dd></div> : null}
                  <div><dt>Route</dt><dd>{l.route}</dd></div>
                  {l.nav ? <div><dt>Executes at</dt><dd>The NAV for {l.nav}</dd></div> : null}
                  <div><dt>Once approved</dt><dd>{l.once}</dd></div>
                </dl>
              ))}
              {/* the limits the record shows afterwards, and the bank before and after, as signed (R12 task comparison, gap 6) */}
              {approval.doc.limits?.length ? <dl className="doc-lines" aria-label="Limits">{approval.doc.limits.map((l) => <div key={l.label}><dt>{l.label}</dt><dd>{l.value}</dd></div>)}</dl> : null}
              {approval.doc.bank ? <dl className="doc-lines" aria-label="Your bank account"><div><dt>Your bank now</dt><dd>{approval.doc.bank.now}</dd></div><div><dt>After this run</dt><dd><strong>{approval.doc.bank.after}</strong></dd></div></dl> : null}
              <p className="small muted" style={{ marginTop: 10 }}>{approval.doc.note}</p></div></article>
        ) : null}
      </ApprovalSheet>
    </div>
  )
}

/**
 * What QED may move from the free part of the bank, in the bar's words (R17 FIX-UI-A, SPECS-S2 fault 4): a statement of authority that
 * screen-reader users hear, so it is true in each state. Paused, QED may move none of it until it is resumed, whatever is signed, and what it
 * may move then is said beside; running, the most the instructions in force allow in 30 days (`month`: the authority envelope's 30-day
 * figure, null until it is read); with no instruction, nothing until one is signed.
 */
/**
 * Investments, and under it the money on its way to or from them (R17 J-POLISH, RISK-236): a fund purchase's money waiting for its
 * units has left the bank and is not yet units, so without this line Home showed it nowhere and its figures moved when the order
 * filled. R17 J-FIX-B (review item 1): `inTransit` also holds a redemption's payout, an exchange sale's money waiting for its
 * settlement day and a non-rupee home's own-currency sale money, so the words are true of all of it, as My accounts' are, and the
 * line opens Grow, which always exists and says which it is.
 */
export function InvestmentsFigure({ holdingsValue, inTransit }: { holdingsValue: number; inTransit: number }) {
  return (
    <li><span className="k">Investments</span><b>{fmt.money(holdingsValue, true)}</b>
      {inTransit > 0 ? <Link to="/holdings" className="hm-fig-note">{fmt.money(inTransit, true)} on its way to or from your investments</Link> : null}
    </li>
  )
}

function mayWords(stopped: boolean, instructions: number, month: number | null): string {
  const most = instructions > 0 && month !== null ? month : 0
  if (stopped) {
    if (instructions === 0) return 'QED may move none of it: it is paused, and you have signed no instruction.'
    return `QED may move none of it while it is paused${most ? `; once you resume it, at most ${fmt.money(most)} in 30 days, from the free part only` : ''}.`
  }
  if (most) return `QED may move at most ${fmt.money(most)} in 30 days, from the free part only.`
  if (instructions === 0) return 'QED may move none of it until you sign an instruction.'
  return month === null ? 'QED may move only what the instructions you signed allow, from the free part only.' : 'QED may move none of it in the next 30 days under the instructions you signed.'
}

/**
 * Free, kept and held at true scale on the money bar (kit.tsx, DESIGN.md M14), with the span of the most QED may move
 * under the free part. Short, the bar shows what is missing as a dashed hollow after what the bank holds.
 */
export function PositionBar({ free, kept, held, short, bank, stopped, instructions, month }: { free: number; kept: number; held: number; short: number; bank: number; stopped: boolean; instructions: number; month: number | null }) {
  // while QED is paused it starts nothing on its own, so it may move nothing (R12 task comparison, gap 15)
  const may = stopped || instructions === 0 ? 0 : month ?? 0
  const label = short > 0
    ? `${fmt.money(bank, true)} in your bank${held ? `, ${fmt.money(held, true)} of it held for orders and payments on hold` : ''}; all the rest is kept for what is due, and ${fmt.money(short, true)} more is needed. ${stopped ? 'QED may move nothing from the bank: it is paused, and that must be covered first.' : 'QED may move nothing from the bank until that is covered.'}`
    : `${fmt.money(free, true)} free, ${fmt.money(kept, true)} kept${held ? `, ${fmt.money(held, true)} held for orders and payments on hold` : ''}: ${fmt.money(bank, true)} in your bank. ${mayWords(stopped, instructions, month)}`
  return (
    <div className="hm-bar-wrap">
      <MoneyBar label={label} parts={[{ tone: 'free', value: free, reach: may }, { tone: 'kept', value: kept }, { tone: 'held', value: held }, { tone: 'short', value: short }]} />
    </div>
  )
}

function SheetRow({ name, what, value, quiet, test }: { name: ReactNode; what: string; value: string; quiet?: boolean; test?: boolean | string }) {
  return <li className="hm-row"><span className="nw"><span className="n">{name}</span><span className="w">{what}</span></span><span className={`val ${quiet ? 'quiet' : ''}`}>{value}{test ? <small>{test === true ? 'test tokens' : test}</small> : null}</span></li>
}

/** The first sentence of a longer explanation. A full stop inside a figure (₹6,120.50) does not end it. */
const firstSentence = (t: string): string => { const s = t.trim(); const m = /^.*?[.!?](?=\s|$)/.exec(s); return m ? m[0] : s }
/** One line of an explanation; the rest is one press away (a disclosure: the button says whether it is open). */
function OneLine({ text }: { text: string }) {
  const [all, setAll] = useState(false)
  const whole = keepFigure(text.trim()), first = firstSentence(whole)
  if (!whole) return null
  return <div className={`d ${all ? '' : 'clamped'}`}><p>{all ? whole : first}</p>{first.length < whole.length ? <button type="button" className="linkish more" aria-expanded={all} onClick={() => setAll((x) => !x)}>{all ? 'Show less' : 'Show all of it'}</button> : null}</div>
}
/** A question that opens its answer in place. */
function Reveal({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return <div className="hm-reveal"><button type="button" className="linkish" aria-expanded={open} onClick={() => setOpen((x) => !x)}>{label}</button>{open ? <p>{children}</p> : null}</div>
}

const LATE = [7, 10, 15, 20, 30, 45, 60]
const DAYS = Array.from({ length: 28 }, (_, i) => i + 1)

/**
 * The balance at worst, day by day (this chart's one home, R16), and under it two things one press away: how what is kept
 * is worked out, and the what-if (Save's rail until R16; the engine is charts.tsx `whatIf`, untouched). While a what-if is
 * set the chart draws the what-if's own line and says so: nothing is saved or sent, and no check QED makes reads it.
 */
function BalanceCard({ lq, expected, free }: { lq: Liquidity; expected: PassbookView['expected']; free: number }) {
  const shape = useMemo(() => runwayOf(lq, expected), [lq, expected])
  const [open, setOpen] = useState(false)
  const [w, setW] = useState<WhatIf>(NO_WHAT_IF)
  const [bill, setBill] = useState('')
  const [more, setMore] = useState<number | null>(null)
  const choices = useMemo(() => whatIfChoices(lq.path, shape.basis), [lq.path, shape.basis])
  const picked = choices.bills.find((b) => `${b.date}|${b.label}` === bill) ?? null
  const scenario = useMemo<WhatIf>(() => ({ ...w, bill: picked && more ? { date: picked.date, label: picked.label, more } : null }), [w, picked, more])
  const r = useMemo(() => whatIf(lq.path, shape.basis, scenario), [lq.path, shape.basis, scenario])
  const on = open && r.changed
  return (
    <section data-col="1" className={`panel hm-horizon ${on ? 'what-if' : ''}`} aria-labelledby="hz-h">
      <Horizon path={on ? r.path : lq.path} start={lq.available} free={on ? Math.max(0, r.low.low) : free} short={on ? Math.max(0, -r.low.low) : lq.short} lowDate={on ? r.low.date : lq.binding?.date ?? null} basis={on ? r.basis : shape.basis}
        title={<h2 id="hz-h">Your bank balance, at worst</h2>}
        sub={on ? <b className="hm-wi-showing">Showing your what-if, not your account.</b> : worstOf(lq.assumptions)}
        foot={(
          <div className="hm-chart-more">
            <Reveal label="How what is kept is worked out">Kept is what your bank needs up to its lowest day: the bills and instalments on record and everyday spending of {fmt.money(lq.assumptions.spending)} a month, less income sure to arrive. The steps are the days money moves.</Reveal>
            <button type="button" className="linkish" aria-expanded={open} aria-controls="what-if" onClick={() => setOpen((x) => !x)}>What if…?</button>
            {open ? <WhatIfRail l={lq} r={r} w={w} setW={setW} bill={bill} setBill={setBill} more={more} setMore={setMore} choices={choices} beyond={shape.beyond} /> : null}
          </div>
        )} />
    </section>
  )
}

type Choices = ReturnType<typeof whatIfChoices>

/**
 * Harder assumptions, tried here: the worst case worked out again to the paisa (charts.tsx `whatIf`) and drawn on the chart
 * above. Nothing is saved or sent and no check QED makes reads it.
 */
function WhatIfRail({ l, r, w, setW, bill, setBill, more, setMore, choices, beyond }: {
  l: Liquidity; r: WhatIfResult; w: WhatIf; setW: Dispatch<SetStateAction<WhatIf>>; bill: string; setBill: (v: string) => void
  more: number | null; setMore: (v: number | null) => void; choices: Choices; beyond: { date: string; free: number } | null
}) {
  const head = useRef<HTMLHeadingElement>(null)
  const s = choices.salary
  const picked = choices.bills.find((x) => `${x.date}|${x.label}` === bill) ?? null
  const lateValue = w.salaryLost ? 'never' : w.salaryLate > (s?.allowed ?? 0) ? String(w.salaryLate) : 'as'
  // the button goes once there is nothing to clear, so the keyboard is taken to the what-if's heading instead of the page's top
  const clear = () => { setW(NO_WHAT_IF); setBill(''); setMore(null); head.current?.focus() }
  const n = l.path.length
  // one status line, always in the rail, so that a screen reader hears each new result once
  const said = !r.changed ? '' : r.low.low < 0
    ? `If this happens, your bank could not pay everything due from ${dayName(r.firstShort!.date)}: at the lowest, on ${dayName(r.low.date)}, it would be ${fmt.money(-r.low.low, true)} short. Nothing in your account changes.`
    : `If this happens, the lowest your bank would stand is ${fmt.money(r.low.low, true)}, on ${dayName(r.low.date)}: ${fmt.money(r.recordedLow.low - r.low.low, true)} less than recorded. Nothing in your account changes.`
  return (
    <section className={`hm-wi ${r.changed ? 'on' : ''}`} id="what-if" aria-labelledby="wi-h">
      <div className="hm-wi-head">
        <h3 id="wi-h" ref={head} tabIndex={-1}>What if</h3>
        {r.changed ? <Btn small onClick={clear}><RotateCcw aria-hidden="true" />Clear the what-if</Btn> : <span className="hm-wi-tag">Changes nothing in your account</span>}
      </div>
      <p className="hm-wi-says">Try a harder month: the worst case is worked out again in your browser and drawn above. Nothing is saved; QED's checks never use it.</p>
      <p className="sr" role="status">{said}</p>
      <form className="form-grid fields hm-wi-form" aria-label="What if" onSubmit={(e) => e.preventDefault()}>
        <Field label="You spend this today" hint="By hand, any way you pay">{(p) => <MoneyInput {...p} value={w.spend > 0 ? w.spend : null} onChange={(x) => setW((c) => ({ ...c, spend: x ?? 0 }))} />}</Field>
        {s ? <Field label={`The salary due ${fmt.isoDay(s.due)} comes`} hint={s.allowed > 0 ? `You already allow for ${s.allowed} day${s.allowed === 1 ? '' : 's'} late` : 'You allow for it on its day'}>{(p) => (
          <select {...p} className="input" value={lateValue} onChange={(e) => { const x = e.target.value; setW((c) => ({ ...c, salaryLost: x === 'never', salaryLate: x === 'never' || x === 'as' ? 0 : Number(x) })) }}>
            <option value="as">{s.allowed > 0 ? `Up to ${s.allowed} day${s.allowed === 1 ? '' : 's'} late, as allowed` : 'On its day'}</option>
            {LATE.filter((d) => d > s.allowed && !s.clashes(d)).map((d) => <option key={d} value={d}>{d} days late</option>)}
            <option value="never">Never</option>
          </select>)}</Field>
          : <div className="field"><span className="legend">A late or lost salary</span><p className="hint">{l.assumptions.income > 0 ? `No salary is counted on in the ${n} days drawn, so none can be later here.` : 'No salary is recorded for this household.'}</p></div>}
        <Field label="A bill or instalment is larger" hint={picked ? `${fmt.money(-picked.amount, true)} as recorded, due ${dayName(picked.date)}` : choices.bills.length ? 'Which one' : `None is named in the ${n} days drawn`}>{(p) => (
          <select {...p} className="input" value={bill} onChange={(e) => setBill(e.target.value)} disabled={choices.bills.length === 0}>
            <option value="">None</option>
            {choices.bills.map((x) => <option key={`${x.date}|${x.label}`} value={`${x.date}|${x.label}`}>{x.label}, {dayName(x.date)}</option>)}
          </select>)}</Field>
        <Field label="Larger by" hint={picked ? 'How much more it could be' : 'Choose which one first'}>{(p) => <MoneyInput {...p} value={more} onChange={setMore} />}</Field>
        <Field label="A new cost each month" hint="On the same day each month">{(p) => <MoneyInput {...p} value={w.monthly?.amount ?? null} onChange={(x) => setW((c) => ({ ...c, monthly: x ? { amount: x, day: c.monthly?.day ?? 1 } : null }))} />}</Field>
        <Field label="On day" hint="1 to 28">{(p) => <select {...p} className="input" value={w.monthly?.day ?? 1} onChange={(e) => setW((c) => ({ ...c, monthly: c.monthly ? { ...c.monthly, day: Number(e.target.value) } : null }))} disabled={!w.monthly}>{DAYS.map((d) => <option key={d} value={d}>{d}</option>)}</select>}</Field>
      </form>

      {r.changed ? <WhatIfResultView r={r} l={l} beyond={beyond} /> : <p className="hm-wi-idle">Nothing is changed yet. Set any of these to see that month on the chart.</p>}

      <details className="disclose hm-wi-more">
        <summary>What a what-if changes, and what it leaves alone</summary>
        <ul className="small muted">
          <li>It only makes the case harder: it adds to what leaves the bank or delays what arrives. To allow for more or less in earnest, change what the figure allows for, on <Link to="/safeguards">Safeguards</Link>; your passkey confirms allowing for less.</li>
          <li>It moves only the first salary the worst case counts on. Later salaries, and income other than your salary, stay as recorded.</li>
          <li>It can make a bill or instalment QED knows of larger, and add one cost on a day of each month; it cannot add a bill on a date of its own or change one QED does not know of.</li>
          <li>It looks at the {n} days drawn. QED looks {l.horizonDays} days ahead for what must stay.</li>
          <li>It does not change what your instructions may do. They may use only what is free, and a run that would take what must stay is refused. A purchase is also refused if it would take your worst case below your floor.</li>
          <li>Prices and holdings are not in this worst case: a fall in markets is your floor's question, on <Link to="/safeguards#floor">Safeguards</Link>.</li>
          <li>Nothing is kept: leave this page and it is gone.</li>
        </ul>
      </details>
    </section>
  )
}

function WhatIfResultView({ r, l, beyond }: { r: WhatIfResult; l: Liquidity; beyond: { date: string; free: number } | null }) {
  const sum = whatIfSum(r.recordedLow.low, r.low.low)
  // when the hardest day is after the days drawn, the lowest point drawn is not what is free: say what it is
  const name = (x: number, as: string) => (x < 0 ? `Short${as}` : beyond ? `Lowest in the days drawn${as}` : `Free to use${as}`)
  return (
    <div className="hm-wi-result">
      <Suspense fallback={<p className="loading-line">Working it out…</p>}>
        <Terms label="The what-if, as a subtraction" terms={[
          { k: name(r.recordedLow.low, ', as recorded'), v: fmt.money(sum.first, true), tone: r.recordedLow.low < 0 ? 'short' : undefined, s: `Lowest on ${dayName(r.recordedLow.date)}` },
          { op: sum.op, k: 'What this takes', v: fmt.money(sum.takes, true), s: r.low.k === r.recordedLow.k ? 'At the same lowest day' : `Counted at the what-if's lowest day, ${dayName(r.low.date)}` },
          { op: '=', hero: true, k: name(r.low.low, ', if this happens'), v: <Paise paise={sum.last} />, tone: r.low.low < 0 ? 'short' : undefined, s: r.firstShort ? `Something due could not be paid from ${dayName(r.firstShort.date)}` : `Lowest on ${dayName(r.low.date)}. A what-if: nothing in your account changes` },
        ]} />
      </Suspense>
      {r.salary ? <p className="hm-wi-note">{r.salary.now === null
        ? `The salary due ${fmt.isoDay(r.salary.due)} is not counted on at all; as recorded, it is counted on from ${dayName(r.salary.counted)}.`
        : r.salary.now > (l.path[l.path.length - 1]?.date ?? '')
          ? `The salary due ${fmt.isoDay(r.salary.due)} is counted on only after the ${l.path.length} days drawn; as recorded, from ${dayName(r.salary.counted)}.`
          : `The salary due ${fmt.isoDay(r.salary.due)} is counted on from ${dayName(r.salary.now)}; as recorded, from ${dayName(r.salary.counted)}.`}</p> : null}
      {beyond ? <p className="hm-wi-note">The hardest day QED found, {fmt.isoDay(beyond.date)}, is after the days drawn, so these are the lowest points in the days drawn, not what is free.</p> : null}
      <p className="hm-wi-note">The chart above shows this what-if while it is set. Clear it to see your recorded line.</p>
    </div>
  )
}

const setupDone = (hasPasskey: boolean | undefined, vault: { setUp: boolean } | null, instructions: number, needs: NeedsYou[]): boolean =>
  !!hasPasskey && !needs.some((n) => n.type === 'account-safety') && (vault === null || vault.setUp) && instructions > 0

/** Inside an example household: in place of "Finish setting up", the step that works (R17 H-CLEAR; src/ui/example-exit.tsx). */
function OwnAccountStep() {
  return (
    <section className="panel hm-start hm-own" aria-labelledby="own-h">
      <h2 id="own-h">Make it yours</h2>
      <p className="small muted">Your own account starts with your own figures and your own passkey.</p>
      <CreateOwnAccount />
    </section>
  )
}

/** What is left of opening the account properly: shown until done, each step one click from where it is done. */
function SetupSteps({ hasPasskey, wallet, instructions, secondWay }: { hasPasskey: boolean; wallet: boolean | null | 'closed'; instructions: number; secondWay: boolean }) {
  const steps = [
    { done: hasPasskey, to: '/security', label: 'Add a passkey' },
    { done: hasPasskey && secondWay, to: '/security#recovery', label: 'Add a second way back in' },
    ...(wallet === 'closed' ? [] : [{ done: wallet === null ? true : wallet, to: '/vault', label: 'Set up your wallet' }]),
    { done: instructions > 0, to: '/save/auto/new', label: 'Start saving automatically' },
  ]
  const todo = steps.filter((s) => !s.done).length
  if (todo === 0) return null
  return (
    <section className="panel hm-start" aria-labelledby="setup-h">
      <h2 id="setup-h">Finish setting up <span className="faint">{steps.length - todo} of {steps.length} done</span></h2>
      <ol className="hm-steps">{steps.map((s) => <li key={s.label} className={s.done ? 'done' : ''}>{s.done ? <><Check aria-hidden="true" /><span>{s.label}</span></> : <Link to={s.to}><i aria-hidden="true" /><span>{s.label}</span><ChevronRight aria-hidden="true" /></Link>}</li>)}</ol>
    </section>
  )
}

/**
 * Ways to do better, worked out by QED's fixed rules from the owner's own records (never by a model), only when asked.
 * Each opens as an unsigned draft: nothing runs until it is signed.
 */
function Better({ col, list, reload }: { col?: '2'; list: Proposal[]; reload: () => void }) {
  const work = useAction(async () => { await api('POST', '/api/proposals/suggest'); reload() })
  const draft = useAction(async (id: string) => {
    const r = await api<{ drafted: { programId: string }[]; skipped: { reason: string }[] }>('POST', '/api/proposals/drafts', { ids: [id] })
    if (r.drafted[0]) navigate(`/instructions/${r.drafted[0].programId}`); else reload()
  })
  return (
    <section data-col={col} className={`panel hm-better ${list.length ? 'has' : 'none'}`} aria-labelledby="better-h">
      <div className="hm-better-head">
        <h2 id="better-h">Ways to do better</h2>
        <p>{list.length ? 'Nothing changes until you approve.' : 'Cheaper ways to carry debts, idle cash and bills. Nothing changes until you approve.'}</p>
        <Btn small busy={work.busy} onClick={() => void work.run()}>{list.length ? 'Check again' : 'Find savings'}</Btn>
      </div>
      {list.length ? (
        <ul className="hm-better-list">{list.map((p) => {
          const f = p.analysis?.figures?.[0]
          return (
            <li key={p.id}>
              {f ? <p className="fig">{f.value}<small>{f.label}</small></p> : null}
              <h3>{p.title}</h3>
              <Reveal label="Why">{p.rationale}</Reveal>
              <Btn small busy={draft.busy} onClick={() => void draft.run(p.id)}>Open as a draft</Btn>
            </li>
          )
        })}</ul>
      ) : null}
      <Problem error={work.error ?? draft.error} />
    </section>
  )
}

function HomeSkeleton() {
  return (
    <div className="home" aria-busy="true">
      <Loading what="Opening your money" />
      <div className="skel" style={{ height: 520, borderRadius: 16, marginTop: 24 }} />
    </div>
  )
}
