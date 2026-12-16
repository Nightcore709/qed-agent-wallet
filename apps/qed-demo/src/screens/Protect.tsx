/**
 * Protect: the security centre (R16, the owner's mandate of 29 November: "protection and security-related functionality";
 * "preserve Even if QED fails and Who enforces what"; "remove ordinary payments, investment management, unrelated
 * receipts and business functionality"). First a status row of four tiles, each a state and one action: your limits (the
 * floor and QED's spending limit), your passkeys and recovery, QED's state with its pause, and monitoring (what needs you
 * and the newest security event). Then who enforces what, in three stops (you approve with your passkey; QED's fixed code
 * checks inside your limits; the blockchain wallet's contract enforces its own limits even if QED's server is wrong), with
 * the rules in full behind one disclosure, beside what holds even if QED fails. Then one link each to the pages that hold
 * the detail: Your rules, Security and recovery, Safeguards, Your data and the blockchain wallet.
 *
 * Not here any more, each with its one home: the list of instructions and their pause (Your rules, /instructions), payees
 * (Spend), what is kept for what is due and the bank at scale (Safeguards, Home), who approves in a workspace (Workspace),
 * the wallet's mandate (the wallet's page) and the receipts (Safeguards, Activity).
 *
 * The one control that pauses QED is the shell's status control (App.tsx QedStatus, D-073). The QED tile's button presses
 * that control: one sheet, one confirmation; nothing of it is repeated here. The helpers at the top are shared by the
 * other Protect screens and by Home, Pay, Security and Workspace.
 */
import { useFeatures } from '../ui/closed.tsx'
import { CreateOwnAccount, EXAMPLE_APPROVES, inExample } from '../ui/example-exit.tsx'
import { Activity, Check, ChevronRight, Clock, Download, KeyRound, Link2, ListChecks, Minus, Power, Server, ShieldCheck, Wallet, X } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { api, ApiError, fmt, useData, useNow } from '../lib/core.ts'
import { withPasskeyIfAsked } from '../lib/stepup.ts'
import { atomsToPaise, nearDay } from '../lib/words.ts'
import type { AuthorityEnvelope, Home, Liquidity, ProgramSummary } from '../lib/types.ts'
import { How } from '../ui/enforced.tsx'
import { KindTag } from '../ui/kinds.tsx'
import { Btn, Link, Loading, Problem, Stamp, useSession } from '../ui/kit.tsx'
import { useMoneyWords } from '../ui/money-mode.tsx'
// ------------------------------------------------------------------------------------------------ shared by the Protect screens

// MODE_WORD, nearDay, clock and monthLeft have one definition each, in lib/words.ts (so a screen that needs them does not
// download this one); this page re-exports them for its other callers.
export { MODE_WORD, clock, monthLeft, nearDay } from '../lib/words.ts'
/** The same inside a sentence: "today", "tomorrow", "on Tue 24 Nov". */
export const nearDayIn = (ms: number, now: number): string => { const d = nearDay(ms, now); return ['Today', 'Tomorrow', 'Yesterday'].includes(d) ? d.toLowerCase() : `on ${d}` }

export const sellsOnly = (kind: string): boolean => kind === 'floor' || kind === 'exit'

/** A status mark: an icon with its meaning carried by the words beside it, never by colour alone (Security uses it). */
export function Mark({ tone }: { tone: 'ok' | 'wait' | 'void' | 'plain' }) {
  const I = tone === 'ok' ? Check : tone === 'wait' ? Clock : tone === 'void' ? X : Minus
  return <span className={`mark-p ${tone}`} aria-hidden="true"><I /></span>
}

/**
 * Resume one paused instruction. Resuming restores authority, so the server asks a session opened with a password for
 * a fresh passkey confirmation first (401 stepup_required): the passkey confirms and the request is tried once more.
 * An account without a passkey cannot confirm, and the server's own message is shown where the action was taken.
 */
export async function resumeInstruction(id: string, hasPasskey: boolean | undefined): Promise<void> {
  await withPasskeyIfAsked(() => api('POST', `/api/programs/${id}/resume`), hasPasskey)
}

/**
 * Makes a request; when the server asks for a fresh passkey confirmation (a session opened with a password pausing or
 * revoking an instruction that sells to protect, or declining one of its runs: the review of D-094, M3) and the
 * account has a passkey, confirms with it and tries once more. Otherwise the server's message is shown where it was
 * asked.
 */
export { withPasskeyIfAsked } from '../lib/stepup.ts'

/** A length of time in words, in hours, minutes or seconds; never rounded to zero (test mode shortens delays to seconds). */
const dur = (ms: number): string => {
  const [n, unit] = ms >= 3600_000 ? [Math.round(ms / 3600_000), 'hour'] : ms >= 60_000 ? [Math.round(ms / 60_000), 'minute'] : [Math.max(1, Math.round(ms / 1000)), 'second']
  return `${n} ${unit}${n === 1 ? '' : 's'}`
}
/**
 * Every delay on these pages, the account's and the blockchain wallet's, is 72 hours unless an installation shortens it
 * for testing (server/passkeys.ts and chain/rail/config.ts both default to 72 hours).
 */
export const NORMAL_DELAY_MS = 72 * 3600_000
/** A delay in words; a shortened one says so, with what it normally is: "6 seconds here (72 hours normally)". */
export const delayWords = (ms: number): string => (ms < NORMAL_DELAY_MS ? `${dur(ms)} here (${dur(NORMAL_DELAY_MS)} normally)` : dur(ms))
/** A length of time without the comparison, for a sentence that already says the delay is shortened. */
export const durationWords = dur

// A session as a person names it: one definition, in lib/words.ts, so Safeguards need not download Security and this
// screen to name one (R12 perf); re-exported here for Security and the other callers.
export { sessionDevice } from '../lib/words.ts'

/** Names joined as a person would list them: "A", "A and B", "A, B and C". */
export const listed = (names: string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

// ------------------------------------------------------------------------------------------------ the page's parts

type Tone = 'ok' | 'wait' | 'void'

/** A link to where something is done, at the foot of its tile. */
const Go = ({ to, children }: { to: string; children: ReactNode }) => <Link to={to} className="pr-go">{children}<ChevronRight aria-hidden="true" /></Link>

/** One tile of the status row: what it is, where it stands (a figure or a mark with its words), one line, one action. */
function Status({ id, title, icon, state, line, act, tone }: { id: string; title: string; icon: ReactNode; state: ReactNode; line: ReactNode; act: ReactNode; tone?: Tone | undefined }) {
  return (
    <li className="pr-st" id={id} data-tone={tone === 'wait' || tone === 'void' ? tone : undefined}>
      <h2 className="pr-st-h"><span aria-hidden="true">{icon}</span>{title}</h2>
      <div className="pr-st-v">{state}</div>
      <p className="pr-st-d">{line}</p>
      <div className="pr-st-act">{act}</div>
    </li>
  )
}

/**
 * QED's one pause control is the status button in the bar at the top of every page (App.tsx QedStatus, D-073). The tile's
 * button presses that control: the same sheet, the same choices, the same passkey to resume. Nothing of it is repeated
 * here, and pressing this pauses nothing by itself.
 */
function pressQedStatus(): void {
  const all = [...document.querySelectorAll<HTMLButtonElement>('button.autonomy')]
  ;(all.find((b) => b.offsetParent !== null) ?? all[0])?.click()
}

// ------------------------------------------------------------------------------------------------ the screen

interface SecurityBrief {
  passkeys: { name: string; removedAt: number | null; suspendedAt: number | null; current: boolean }[]
  contacts: { handle: string; active: boolean; acceptedAt: number | null; hasPasskey?: boolean }[]
  sessions: { current: boolean; method: string; device: string | null }[]
  recoveryCodesLeft: number
  /** R14: whether saved codes were ever made (none is at sign-up), so "none yet" is not said as "none left". */
  codesMade?: boolean
  recoveries: { started_at: number; available_at: number; cancelled_at: number | null; completed_at: number | null }[]
  scheduled: { kind: string; effective_at: number }[]
  secondMethod: { contacts: number; password: boolean }
  delays: { recoveryMs: number; protectionMs: number; testMode: boolean }
  /** The security history, newest first (the Security page lists all of it). */
  events?: { ts: number; kind: string; detail: Record<string, unknown> }[]
}
type Raw = string
interface VaultBrief {
  available: boolean; setUp: boolean
  workspace: { asset: { decimals: number }; threshold: number | null; signers: { role: string }[] } | null
  state: {
    provisioned: boolean
    treasury: { paused: boolean; worstCaseLoss24h: Raw }
    roles: { cosignerIsolation: string }
    venues: unknown[]
    mandate: { status: string; fields: { requireCosign: boolean }; usage: { period: { remaining: Raw }; lifetime: { limit: Raw; remaining: Raw }; validity: { validUntil: number } } } | null
  } | null
}
interface EngineView { running: boolean; lastBeat: number | null }
/** One fault and how it went (server/incidents.ts): when it opened, what happened, what it affected, how and when it ended. */
export interface IncidentBrief { id: string; key: string; title: string; openedAt: number; resolvedAt: number | null; resolution: string | null; affected: { missedRuns?: number; missedTicks?: number; differences?: number; failedRequests?: number }; events: { ts: number; event: string; detail: string | null }[] }
export interface IncidentsBrief { open: IncidentBrief[]; recent: IncidentBrief[] }

/** What an incident cost, in words: missed runs, missed ticks, differences, refused requests. */
export function affectedWords(a: IncidentBrief['affected']): string {
  const out: string[] = []
  const one = (n: number | undefined, w: string, many = `${w}s`) => { if (n) out.push(`${n} ${n === 1 ? w : many}`) }
  one(a.missedRuns, 'missed run'); one(a.missedTicks, 'missed wallet tick'); one(a.differences, 'difference with a venue'); one(a.failedRequests, 'request not saved', 'requests not saved')
  return out.length ? out.join(', ') : 'Nothing lost'
}
type Chain = VaultBrief['state']

/** Where the account stands, in one sentence, from what QED observes (the strictest rule first). */
function verdict(sec: SecurityBrief | null): { text: string; tone: Tone; keys: number } | null {
  if (!sec) return null
  const keys = sec.passkeys.filter((p) => !p.removedAt && !p.suspendedAt).length
  const issuer = sec.contacts.find((c) => c.active && c.hasPasskey)
  const noSecond = !issuer && !sec.secondMethod.password
  const open = sec.recoveries.some((r) => !r.cancelled_at && !r.completed_at)
  const [text, tone]: [string, Tone] = open ? ['Someone may be recovering this account', 'void']
    : keys === 0 ? ['No passkey can sign for you yet', 'void']
    : keys === 1 && noSecond ? ['One lost device would lose this account', 'wait']
    : noSecond ? ['A saved code alone cannot recover this account', 'wait']
    : sec.recoveryCodesLeft === 0 ? [sec.codesMade === false ? 'No saved recovery codes yet' : 'No saved recovery codes are left', 'wait']
    : keys === 1 ? ['You can get back in if you lose your device', 'ok']
    : ['You can get back in if you lose a device', 'ok']
  return { text, tone, keys }
}

/**
 * What needs the owner, each with the tile it is about or the page where it is done. Inside an example household (R17 H-DEMO;
 * R17 H-CLEAR2) no step an example account is refused is listed (a passkey, saved codes or a contact, a recovery key for the
 * blockchain wallet): the passkeys tile offers the step that works, an own account. Every alarm about the money still shows.
 */
export function needsOf({ sec, engine, home, chain, recoveryKeys, example = false }: { sec: SecurityBrief | null; engine: EngineView | null; home: Home | null; chain: Chain; recoveryKeys: number; example?: boolean }): { to: string; text: string; tone: Tone; href?: string }[] {
  const out: { to: string; text: string; tone: Tone; href?: string }[] = []
  if (engine && !engine.running) out.push({ to: 'pr-engine', text: "QED's engine is not running", tone: 'void' })
  if (sec) {
    const keys = sec.passkeys.filter((p) => !p.removedAt && !p.suspendedAt).length
    const issuer = sec.contacts.find((c) => c.active && c.hasPasskey)
    const open = sec.recoveries.some((r) => !r.cancelled_at && !r.completed_at)
    if (open) out.push({ to: 'pr-recovery', href: '/security#recovery', text: 'A recovery has started: stop it if it was not you', tone: 'void' })
    if (example) { /* an example account adds no passkey, codes or contact: its own account does */ }
    else if (keys === 0) out.push({ to: 'pr-passkeys', href: '/security#passkeys', text: 'Add a passkey: nothing can be approved yet', tone: 'void' })
    else if (keys === 1) out.push({ to: 'pr-passkeys', href: '/security#passkeys', text: 'Add a backup sign-in', tone: 'wait' })
    if (!example && !open && !(sec.recoveryCodesLeft > 0 && (issuer || sec.secondMethod.password))) out.push({ to: 'pr-recovery', href: '/security#recovery', text: sec.recoveryCodesLeft === 0 ? (sec.codesMade === false ? 'Save recovery codes' : 'Make new recovery codes') : 'Add a trusted contact', tone: 'wait' })
    if (sec.scheduled.length) out.push({ to: 'pr-waiting', href: '/security', text: `Check ${sec.scheduled.length === 1 ? 'the change' : `the ${sec.scheduled.length} changes`} waiting to take effect`, tone: 'wait' })
    const byPassword = sec.sessions.filter((x) => x.method === 'password').length
    if (byPassword && sec.sessions.length > 1) out.push({ to: 'pr-sessions', href: '/security#sessions', text: `Check ${byPassword === 1 ? 'the session' : `the ${byPassword} sessions`} opened with a password`, tone: 'wait' })
  }
  if (home && !home.receipts.ok) out.push({ to: 'pr-records', href: '/safeguards#records', text: 'Your receipt chain is broken: see where', tone: 'void' })
  if (home?.overview.worst.valid && home.overview.worst.cushion < 0) out.push({ to: 'pr-floor', text: 'You are below your floor', tone: 'void' })
  if (chain?.treasury.paused) out.push({ to: 'pr-chain', text: "Your blockchain wallet's contract is paused", tone: 'wait' })
  // R7-036: an operation a reorganisation of the chain undid is not done; it is told on Home too (vault-watch.ts)
  const undone = home?.notices.filter((n) => n.kind === 'vault-job-reorged').length ?? 0
  if (undone) out.push({ to: 'pr-chain', href: '/vault', text: undone === 1 ? 'An operation on your blockchain wallet is not done: a chain reorganisation undid it' : `${undone} operations on your blockchain wallet are not done: a chain reorganisation undid them`, tone: 'void' })
  if (!example && chain && recoveryKeys === 0) out.push({ to: 'pr-wallet-signers', href: '/security#wallet-signers', text: 'Add a recovery key to your blockchain wallet', tone: 'wait' })
  return out
}

/** The security history's words for an event (Security.tsx eventWords), fetched after the first draw so this page stays light. */
function useEventWords(): ((e: { kind: string; detail: Record<string, unknown> }) => string) | null {
  const [say, setSay] = useState<((e: { kind: string; detail: Record<string, unknown> }) => string) | null>(null)
  useEffect(() => { let on = true; void import('./Security.tsx').then((m) => { if (on) setSay(() => m.eventWords) }).catch(() => {}); return () => { on = false } }, [])
  return say
}

export function ProtectScreen() {
  const now = useNow(10_000)
  const { session } = useSession()
  // a household whose home currency the blockchain wallet does not work in (the session's features): no panel, no column and no link offer it
  const walletClosed = useFeatures().closed.includes('vault')
  const progs = useData<{ programs: ProgramSummary[] }>('/api/programs', ['program', 'run', 'stop'])
  const liq = useData<{ liquidity: Liquidity; envelope: AuthorityEnvelope }>('/api/liquidity', ['action', 'run', 'program', 'bill', 'profile'])
  const home = useData<Home>('/api/home', ['action', 'run', 'program', 'recon', 'profile'])
  const sec = useData<SecurityBrief>('/api/security', ['security'])
  const vault = useData<VaultBrief>('/api/vault', ['vault'])
  const engine = useData<{ engine: EngineView }>('/api/engine', ['beat', 'engine'])
  const incidents = useData<IncidentsBrief>('/api/incidents', ['beat', 'engine'])
  const say = useEventWords()
  const chain = vault.data?.available && vault.data.setUp && vault.data.state?.provisioned ? vault.data.state : null

  const head = (
    <header className="page-head pr-head">
      <div>
        <h1>Protect</h1>
        <p>What guards your money, and who enforces it.</p>
      </div>
    </header>
  )
  // One draw: the requests that shape the page settle first (an answer or an error), so a part arriving late does not
  // push the parts below it (drawn in pieces, the page's lab layout shift was 0.12, over the 0.1 budget).
  const settled = (r: { data: unknown; error: unknown }) => r.data !== null || r.error !== null
  if (![progs, liq, home, sec, vault, engine].every(settled)) return <div className="pr">{head}<div className="page-wait"><Loading what="Opening Protect" /></div></div>

  const list = progs.data?.programs.filter((p) => p.state === 'active' || p.state === 'paused') ?? []
  const month = progs.data && list.length === 0 ? 0 : liq.data?.envelope.windows.find((w) => w.days === 30)?.most ?? null
  const eng = engine.data?.engine ?? session.engine ?? null
  const recoveryKeys = (vault.data?.workspace?.signers ?? []).filter((s) => s.role === 'recovery').length
  const example = inExample(session)
  const needs = needsOf({ sec: sec.data, engine: eng, home: home.data, chain, recoveryKeys, example })
  const v = verdict(sec.data)
  const worst = home.data?.overview.worst ?? null
  const below = !!worst?.valid && worst.cushion < 0
  const stop = session.stop
  const down = !!eng && !eng.running
  const faults = incidents.data?.open ?? []
  const past = incidents.data?.recent ?? []
  const newest = sec.data?.events?.[0] ?? null
  const codes = sec.data?.recoveryCodesLeft ?? 0

  return (
    <div className="pr">
      {head}
      {needs.length ? (
        <nav className="pr-needs" aria-label="Things to finish">
          <span className="count" aria-hidden="true">{needs.length}</span>
          <span className="pr-needs-k">{needs.length === 1 ? 'One thing to finish:' : `${needs.length} things to finish:`}</span>
          <ul>{needs.map((n) => <li key={n.to + n.text} data-tone={n.tone}>{n.href ? <Link to={n.href}>{n.text}</Link> : <a href={`#${n.to}`}>{n.text}</a>}</li>)}</ul>
        </nav>
      ) : null}

      <ul className="pr-status" aria-label="Where your protection stands">
        <Status id="pr-floor" title="Your limits" icon={<ShieldCheck />} tone={below ? 'void' : undefined}
          state={worst ? <>{fmt.money(worst.line)}<small>your floor</small></> : home.error ? <span className="pr-st-w">Not known now</span> : '…'}
          line={below ? `You are ${fmt.money(Math.abs(worst!.cushion), true)} below your floor.`
            : month === null ? (liq.error ?? progs.error ? "QED's spending limit could not be read." : '')
            : month ? `QED's spending limit: ${fmt.money(month)} in 30 days.` : list.length ? 'QED can spend nothing: your rules only sell, to protect you.' : 'QED can spend nothing: you have signed no rule.'}
          act={<Go to="/safeguards">Change limits</Go>} />
        {example ? (
          <Status id="pr-passkeys" title="Passkeys and recovery" icon={<KeyRound />}
            state={<Stamp tone="wait">Example</Stamp>}
            line="The example approves on paper with one tap, without a passkey. Your own account approves with its passkey."
            act={<CreateOwnAccount />} />
        ) : (
          <Status id="pr-passkeys" title="Passkeys and recovery" icon={<KeyRound />} tone={v?.tone}
            state={v ? <>{plural(v.keys, 'passkey')}<small>{codes} of 10 saved codes</small></> : <span className="pr-st-w">Not known now</span>}
            line={v ? `${v.text}.` : sec.error ? `Your passkeys could not be read: ${sec.error.message}` : ''}
            act={<Go to="/security#passkeys">{v && v.keys < 2 ? 'Add a passkey' : 'Manage passkeys'}</Go>} />
        )}
        <Status id="pr-engine" title="QED" icon={<Power />} tone={down ? 'void' : stop ? 'wait' : faults.length ? 'void' : undefined}
          state={down ? <Stamp tone="void">Not running</Stamp> : stop ? <Stamp tone="wait">{stop.protectiveContinues ? 'Paused, protection on' : 'Paused'}</Stamp> : eng ? <Stamp tone="ok">Running</Stamp> : <span className="pr-st-w">Not known now</span>}
          line={down ? `${eng!.lastBeat ? `Last heartbeat ${fmt.rel(eng!.lastBeat, now)}.` : 'No heartbeat on record.'} Nothing is watched or carried out.`
            : stop ? `Since ${fmt.dayTime(stop.at)}. ${stop.protectiveContinues ? 'Only protective selling can run.' : 'Nothing runs.'}`
            : faults.length ? `${plural(faults.length, 'fault')} open: ${faults[0]!.title}.`
            : `${plural(list.filter((p) => p.state === 'active').length, 'rule')} in force. Pausing stops them all at once.`}
          act={down ? <Go to="/safeguards#engine">What QED depends on</Go> : <Btn small onClick={pressQedStatus}>{stop ? 'Resume QED' : 'Pause QED'}</Btn>} />
        <Status id="pr-monitor" title="Monitoring" icon={<Activity />} tone={needs.some((n) => n.tone === 'void') ? 'void' : needs.length ? 'wait' : undefined}
          state={needs.length ? <Stamp tone={needs.some((n) => n.tone === 'void') ? 'void' : 'wait'}>{needs.length} to check</Stamp> : <Stamp tone="ok">Nothing needs you</Stamp>}
          line={newest ? <>Latest: {say ? say(newest) : 'a security event'}, {fmt.dayTime(newest.ts)}.</> : 'No security event yet.'}
          act={<Go to="/security#history">Security events</Go>} />
      </ul>

      <div className={`pr-top pr-core${walletClosed ? ' one' : ''}`}>
        <WhoEnforces sec={sec.data} vault={vault.data} chain={chain} error={vault.error} closed={walletClosed} />
        {walletClosed ? null : <EvenIfFails vault={vault.data} chain={chain} error={vault.error} />}
      </div>

      <nav className="pr-links" aria-label="More in Protect">
        <ul>
          {([
            ['/instructions', 'Your rules', 'What QED may do, and its limits', ListChecks],
            ['/security', 'Security and recovery', 'Passkeys, sessions, ways back in', KeyRound],
            ['/safeguards', 'Safeguards', 'Your floor, what is kept, your records', ShieldCheck],
            ['/your-data', 'Your data', 'Download, review or delete it', Download],
            ...(walletClosed ? [] : [['/vault', 'Blockchain wallet', 'Its balance, limits and pause', Wallet] as const]),
          ] as const).map(([to, t, d, I]) => <li key={to}><Link to={to}><I aria-hidden="true" /><span><strong>{t}</strong><small>{d}</small></span><ChevronRight aria-hidden="true" /></Link></li>)}
        </ul>
      </nav>

      {faults.length || past.length ? (
        <How className="pr-faults" title={`Faults and how they ended (${faults.length + Math.min(3, past.length)})`}>
          <ul className="pr-incidents" aria-label="Recent faults">
            {[...faults, ...past.slice(0, 3)].map((i) => (
              <li key={i.id} data-open={i.resolvedAt === null ? 'true' : undefined}>
                <p className="pr-inc-t"><strong>{i.title}</strong> <span>{i.resolvedAt === null ? `open since ${fmt.dayTime(i.openedAt)}` : `${fmt.dayTime(i.openedAt)} to ${fmt.dayTime(i.resolvedAt)}`}</span></p>
                <p className="pr-inc-a">{affectedWords(i.affected)}.{i.resolution ? ` ${i.resolution}` : ''}</p>
              </li>
            ))}
          </ul>
        </How>
      ) : null}
    </div>
  )
}

/**
 * Who enforces what, as three stops a person can read at a glance: you approve (your passkey), QED checks (fixed code,
 * every action, inside your limits), and the wallet's contract enforces its own limits on the chain, even if QED's server
 * is wrong. Where the wallet is not offered there are two stops, and nothing is said of a wallet. The rules in full sit
 * behind one disclosure.
 */
function WhoEnforces({ sec, vault, chain, error, closed }: { sec: SecurityBrief | null; vault: VaultBrief | null; chain: Chain; error: ApiError | null; closed: boolean }) {
  const modeWords = useMoneyWords() // R17 (ADR-1): the money mode's words, from the session; none in live
  const example = inExample(useSession().session) // R17 H-DEMO5 (N-01): the example approves with one tap, never a passkey
  const m = chain?.mandate?.status === 'active' ? chain.mandate : null
  const noWallet = error ? 'The blockchain wallet could not be read just now.' : !vault?.available ? "The blockchain wallet's service is not running now." : 'Optional: you have no blockchain wallet yet.'
  const stops: { key: string; off?: boolean; icon: ReactNode; name: string; tag: ReactNode; does: string }[] = [
    { key: 'you', icon: <KeyRound />, name: 'You approve', tag: <KindTag kind="set" />, does: example ? `${EXAMPLE_APPROVES} Ask only suggests.` : 'Your passkey signs the exact terms shown. Ask only suggests.' },
    { key: 'server', icon: <Server />, name: 'QED checks', tag: <KindTag kind="enforced" by="server" />, does: 'Fixed code checks every action against your limits. No model decides.' },
    { key: 'chain', off: !chain, icon: <Link2 />, name: "The wallet's contract enforces", tag: chain ? <KindTag kind="enforced" by="chain" /> : <Stamp tone="plain">Optional</Stamp>, does: chain ? `It refuses anything outside ${m ? 'your mandate' : 'a mandate'}, even if QED's server is wrong.` : noWallet },
  ]
  const shown = closed ? stops.filter((s) => s.key !== 'chain') : stops
  return (
    <section className="panel pr-ladder" id="enforced" aria-labelledby="pr-ladder-h">
      <div className="pr-ladder-head"><h2 id="pr-ladder-h">Who enforces what</h2>{modeWords ? <p>{modeWords}</p> : null}</div>
      <ol className="pr-steps" data-n={shown.length}>
        {shown.map((s) => (
          <li key={s.key} data-stop={s.key} data-off={s.off || undefined}>
            <span className="pr-node" aria-hidden="true">{s.icon}</span>
            <p className="pr-step-n">{s.name}</p>
            <span className="pr-step-c">{s.tag}</span>
            <p className="pr-step-d">{s.does}</p>
          </li>
        ))}
      </ol>
      <How className="pr-rules-how" title="The rules in full"><Enforced sec={sec} vault={vault} error={error} chain={chain} /></How>
    </section>
  )
}

/**
 * Even if QED fails: the most that could leave the blockchain wallet if QED and its co-signer were both taken over,
 * which the chain enforces, and what holds there, each with its mark.
 */
function EvenIfFails({ vault, chain, error }: { vault: VaultBrief | null; chain: Chain; error: ApiError | null }) {
  const dec = vault?.workspace?.asset.decimals ?? 2
  const worst = chain ? atomsToPaise(chain.treasury.worstCaseLoss24h, dec) : null
  const mandate = chain?.mandate?.status === 'active'
  const cosign = chain?.mandate?.fields.requireCosign !== false
  return (
    <section className={`panel pr-fails${chain ? ' wide' : ''}`} id="pr-chain" aria-labelledby="pr-fails-h">
      <div className="pr-may-head"><h2 id="pr-fails-h">{chain ? 'Even if QED fails' : 'Extra protection'}</h2>{chain ? <KindTag kind="enforced" by="chain" /> : <Stamp tone="plain">Optional</Stamp>}</div>
      {!vault ? <p className="pr-hero words">{error ? 'Not known now' : '…'}</p>
        : chain && worst !== null && mandate ? <p className="pr-hero" data-resolve="">{fmt.money(worst, true)}</p>
        : <p className="pr-hero words">{chain ? 'Nothing can leave the wallet' : vault.available ? 'Not set up' : 'Not available now'}</p>}
      <p className="pr-hero-sub">{!vault ? (error ? 'The blockchain wallet could not be read.' : '')
        : chain && mandate ? 'The most that could leave your blockchain wallet in 24 hours if QED and its co-signer were both taken over. Price moves inside your venues are not counted.'
        : chain ? 'No mandate is in force, so the agent can pay no one from the wallet.'
        : !vault.available ? "The blockchain wallet's service is not running now."
        : "A blockchain wallet keeps your limits in force even if QED's servers fail. Here it holds test tokens of no value."}</p>
      {chain ? (
        <>
          {chain.treasury.paused ? <p className="pr-fails-paused"><Stamp tone="wait">Paused</Stamp> Nothing can be paid from it until you resume it.</p> : null}
          <ul className="pr-holds marks" aria-label="What holds on the chain">
            <li><Check aria-hidden="true" />{mandate ? "Your mandate's limits and payees" : 'No payment without a mandate'}</li>
            <li>{cosign ? <Check aria-hidden="true" /> : <Minus aria-hidden="true" />}{cosign ? 'A second signature on each payment' : 'No second signature asked for'}</li>
            <li><Check aria-hidden="true" />The best price on each conversion</li>
            <li><Check aria-hidden="true" />Only your passkeys sign for it</li>
          </ul>
        </>
      ) : null}
      <p className="pr-fails-go">{chain ? <Link className="pr-go" to="/vault">Blockchain wallet<ChevronRight aria-hidden="true" /></Link> : vault?.available ? <Link className="pr-go" to="/vault">Set it up<ChevronRight aria-hidden="true" /></Link> : null}<Stamp tone="plain">Test tokens, test chain</Stamp></p>
    </section>
  )
}

// ------------------------------------------------------------------------------------------------ the rules in full (behind the disclosure)

function Enforced({ sec, vault, error, chain }: { sec: SecurityBrief | null; vault: VaultBrief | null; error: ApiError | null; chain: Chain }) {
  const modeWords = useMoneyWords() // R17 review: the money mode in the server's words ("Test money" stood here in paper mode)
  const keys = sec ? sec.passkeys.filter((p) => !p.removedAt && !p.suspendedAt).length : null
  const features = useFeatures()
  const closed = features.closed.includes('vault')
  return (
    <>
      <div className="pr-group">
        <div className="pr-group-head"><h3><Server aria-hidden="true" />On QED's server, whatever you set</h3><p>Fixed code, on every action. If QED's server failed these would not hold{closed ? '.' : '; what is enforced on the chain, below, still would.'}</p></div>
        <ul className="pr-rules" data-n="5">
          <li><span className="pr-rule-t">Approvals need your passkey</span>{keys === 0 ? <Stamp tone="void">No passkey yet</Stamp> : null}<span className="pr-rule-d">Every approval is your passkey signing the exact terms shown. It covers that one document and is spent when used.</span></li>
          <li><span className="pr-rule-t">A recovery waits</span><span className="pr-rule-d">{sec ? delayWords(sec.delays.recoveryMs) : '72 hours'} before a new passkey can be added. Any of your passkeys can stop it.</span></li>
          <li><span className="pr-rule-t">Weakening your account waits</span><span className="pr-rule-d">Removing a passkey, allowing a suspended one again, a new recovery contact, or fewer signatures in a workspace: each waits {sec ? delayWords(sec.delays.protectionMs) : '72 hours'} and can be cancelled meanwhile.</span></li>
          <li><span className="pr-rule-t">Two price sources</span><span className="pr-rule-d">A digital-asset order is refused if the venue's price and an independent price disagree by more than 3%.</span></li>
          <li><span className="pr-rule-t">Records stay as written</span><span className="pr-rule-d">Ledger entries cannot be edited or deleted; the database refuses. Each receipt seals the one before it.</span></li>
        </ul>
      </div>
      {closed ? <p className="pr-empty" data-testid="wallet-closed">The blockchain wallet works in rupees, and your household runs in {features.homeName}.</p> : (
        <div className="pr-group">
          <div className="pr-group-head"><h3><Link2 aria-hidden="true" />On the chain, even if QED fails</h3><p>Your blockchain wallet's contract, its co-signer and its own account hold these even if QED's server is wrong or taken over.{modeWords ? ` ${modeWords}, on a chain on this QED installation.` : ''}</p></div>
          <OnChain vault={vault} error={error} chain={chain} />
        </div>
      )}
    </>
  )
}

function OnChain({ vault, error, chain }: { vault: VaultBrief | null; error: ApiError | null; chain: Chain }) {
  if (!vault) return error ? <Problem error={error} /> : null
  if (!vault.available) return <p className="pr-empty">The blockchain wallet's service is not running, so nothing on the chain can be read now.</p>
  if (!vault.setUp || !chain) {
    return (
      <div className="pr-empty">
        <p><b>{vault.setUp ? 'Your blockchain wallet is waiting for you to accept it.' : 'Not set up.'}</b> A blockchain wallet's contract holds its limits outside QED's server, so they hold even if QED is wrong or taken over.</p>
        <Link className="btn sm" to="/vault">{vault.setUp ? 'Accept it' : 'Set up the blockchain wallet'}</Link>
      </div>
    )
  }
  const dec = vault.workspace?.asset.decimals ?? 2
  const paise = (raw: Raw) => atomsToPaise(raw, dec)
  const m = chain.mandate?.status === 'active' ? chain.mandate : null
  const members = (vault.workspace?.signers ?? []).filter((s) => s.role === 'member').length
  const keys = (vault.workspace?.signers ?? []).filter((s) => s.role === 'recovery').length
  const threshold = vault.workspace?.threshold ?? 1
  const own = chain.roles.cosignerIsolation === 'separate-process'
  return (
    <ul className="pr-rules" data-n="4">
      <li><span className="pr-rule-t">Payments from your blockchain wallet</span><span className="pr-rule-d">{m ? `Only to the payees your signed mandate names, within its limits, until it ends: ${fmt.money(paise(m.usage.lifetime.remaining), true)} left of ${fmt.money(paise(m.usage.lifetime.limit), true)} in all, ${fmt.money(paise(m.usage.period.remaining), true)} left today, until ${fmt.dayYear(m.usage.validity.validUntil * 1000)}. The contract refuses anything else.` : 'No mandate is in force, so the contract lets the agent pay no one from the wallet.'} <Link to="/vault">The wallet's page</Link></span></li>
      <li><span className="pr-rule-t">A second signature on every payment</span><span className="pr-rule-d">{m?.fields.requireCosign === false ? 'Your mandate in force does not ask for its signature.' : "Every payment and conversion from the wallet also needs the co-signer's signature; the contract refuses what it has not signed."} {own ? 'The co-signer runs as its own process on this QED installation, with its own key.' : 'The co-signer runs inside the wallet service, with its own key.'}</span></li>
      <li><span className="pr-rule-t">The best price on every conversion</span><span className="pr-rule-d">A conversion at a worse price than your named venues offer is refused on the chain, not made. The check covers simple pools and the {plural(chain.venues.length, 'venue')} you name, nothing else.</span></li>
      <li id="pr-wallet-signers"><span className="pr-rule-t">Who can sign for the wallet</span>{keys ? null : <Stamp tone="wait">No recovery key</Stamp>}<span className="pr-rule-d">{plural(members, 'passkey')}, {plural(threshold, 'signature')} for each request{keys ? `, ${plural(keys, 'recovery key')}` : ''}. Its own account on the chain takes only your passkeys' signatures; QED holds no key that can sign as you. <Link to="/security#wallet-signers">Who signs, and its recovery key</Link></span></li>
    </ul>
  )
}
