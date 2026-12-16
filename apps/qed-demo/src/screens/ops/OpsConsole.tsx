/**
 * The operator console (R17 OPS; docs/handoff/r17/ops-console.md). Reached only at /ops/: no household screen links here, and every
 * answer it reads refuses anyone who is not an enrolled, identity-checked operator with a role (server/ops/access.ts). It is its own page,
 * outside the household's shell: no dock, no Ask, no household money.
 *
 * Sections, each shown only to the roles that see it: Four eyes (the queue of sensitive actions: propose, approve, withdraw), Claims,
 * Households, Operators, the Audit log. Proposing and approving are each signed with the passkey recorded at enrolment, over the action's
 * hash: the prompt is the device's own, and nothing moves until a second operator signs.
 */
import { type FormEvent, type ReactNode, useState } from 'react'
import { api, type ApiError, fmt, useData, useLocation } from '../../lib/core.ts'
import { Btn, Field, Link, Loading, Logo, Note, Problem, Stamp, useAction, useStackedTables } from '../../ui/kit.tsx'
import { Claims, Households, Recovery } from './OpsWork.tsx'
import { type Begin, signWithPasskey } from './ops-sign.ts'
import { KIND_WORDS, MISSING_WORDS, modeLabel, reasonOk, ROLE_WORDS, rolesText, STATE_WORDS, stateTone, TABS, tabOf } from './ops-words.ts'
import '../../styles/ops.css'

export type Me =
  | { operator: false; missing: string[]; identity: string | null; roles: string[]; mode: string }
  | { operator: true; personId: string; roles: string[]; designations: string[]; mode: string; recovery: 'on' | 'off'; sees: string[]; does: string[]; proposes: string[]; approves: string[] }
type Operator = Extract<Me, { operator: true }>
interface Proposal { id: string; kind: string; what: string; target: string; summary: string; why: string; proposer: string; createdAt: number; expiresAt: number; state: string; outcome: string | null; approver: string | null; decidedAt: number | null; hash: string; proof: string[]; mine: boolean; cannotApprove: string | null }

export function OpsConsole() {
  const me = useData<Me>('/api/ops/me')
  const { path } = useLocation()
  useStackedTables(path) // a table becomes labelled rows on a phone (components.css stack-table): each cell is a label-and-value grid, so a cell holds ONE element
  if (!me.data && me.loading) return <main className="solo"><Loading what="Opening the operator console" /></main>
  if (me.error || !me.data) return <Closed error={me.error} />
  if (!me.data.operator) return <NotYet me={me.data} />
  const op = me.data
  const tabs = TABS.filter((t) => op.sees.includes(t.view))
  const tab = tabs.find((t) => t.to === tabOf(path).to) ?? tabs[0]!
  return (
    <div className="ops">
      <a className="skip-link" href="#ops-main">Skip to the console</a>
      <header className="ops-top">
        <Link to="/ops" className="ops-brand"><Logo /><span>Operations</span></Link>
        <p className="ops-who"><span className="sr">Signed in as </span>{op.personId}<span className="ops-roles">{rolesText(op.roles)}{op.designations.length ? `; ${op.designations.map((d) => d.replace('-', ' ')).join(', ')}` : ''}</span></p>
        {modeLabel(op.mode) ? <Stamp tone="info">{modeLabel(op.mode)}</Stamp> : null}
      </header>
      <nav className="ops-tabs" aria-label="Console sections">
        {tabs.map((t) => <Link key={t.to} to={t.to} current={t.to === tab.to}>{t.label}</Link>)}
      </nav>
      <main id="ops-main" className="ops-main">
        {tab.view === 'proposals' ? <Queue op={op} /> : tab.view === 'claims' ? <Claims op={op} /> : tab.view === 'households' ? <Households op={op} /> : tab.view === 'recovery' ? <Recovery op={op} /> : tab.view === 'operators' ? <Operators /> : <AuditLog />}
        <Installation />
      </main>
    </div>
  )
}

/**
 * This installation, for operators only (G-WALK W-13): what the household's Readiness page leaves out. Why the installation counts
 * as local or public (the address the API is bound to), which market data providers that allows, money written with no
 * household's currency in scope by call site, and each evidence run by its file. Read from GET /api/ops/readiness.
 */
interface Installation {
  verdict: string; because: string
  marketData?: { mode: 'local' | 'public'; why: string; allowed: string[] | 'all'; denied: string[] }
  homeContext?: { total: number; sites: { site: string; count: number; where: string }[] }
  evidence: { file: string; passed: number; failed: number; producedAt: string | null }[]
}
function Installation() {
  const d = useData<Installation>('/api/ops/readiness')
  const v = d.data
  return (
    <details className="ops-install">
      <summary>This installation</summary>
      {!v ? (d.error ? <Problem error={d.error} /> : <Loading what="Reading the installation" />) : <>
        <p><b>{v.verdict}.</b> {v.because}</p>
        {v.marketData ? <p data-testid="market-data-mode">Market data: this installation is {v.marketData.mode === 'public' ? 'a public address' : 'the owner\'s own local review'} ({v.marketData.why}). {v.marketData.mode === 'public' ? `Providers used: ${v.marketData.allowed === 'all' ? 'all' : v.marketData.allowed.join(', ') || 'none'}; not used, their markets are generated: ${v.marketData.denied.join(', ') || 'none'}.` : 'Every provider the existing gates allow is used.'}</p> : null}
        {v.homeContext ? <p data-testid="home-context">Money written with no household's currency in scope since this server started: {v.homeContext.total}.{v.homeContext.total ? ` Call sites: ${v.homeContext.sites.map((x) => `${x.site} (${x.count})`).join(', ')}.` : ''}</p> : null}
        <div className="ops-table-wrap"><table className="ops-table stack-table">
          <thead><tr><th scope="col">Evidence run</th><th scope="col">Produced</th><th scope="col" className="num">Passed</th><th scope="col" className="num">Failed</th></tr></thead>
          <tbody>{v.evidence.map((e) => <tr key={e.file}><td data-label="Evidence run"><span className="wrap-any">{e.file}</span></td><td data-label="Produced"><span>{e.producedAt ? (/^\d{4}-\d{2}-\d{2}T/.test(e.producedAt) ? fmt.dayTime(Date.parse(e.producedAt)) : e.producedAt) : 'Not recorded'}</span></td><td data-label="Passed" className="num"><span>{e.passed}</span></td><td data-label="Failed" className="num"><span>{e.failed}</span></td></tr>)}</tbody>
        </table></div>
      </>}
    </details>
  )
}

/** Anyone the console refuses: the same few words, nothing about its rules. */
function Closed({ error }: { error: ApiError | null }) {
  const passkey = error?.code === 'passkey_session_needed'
  return (
    <main className="solo"><div className="solo-card stack">
      <Logo />
      <h1>{passkey ? 'Sign in with your passkey' : 'This page is for QED\'s operators'}</h1>
      <p className="muted">{passkey ? 'The operator console opens only in a session signed in with a passkey that can approve.' : error && error.status !== 403 ? error.message : 'Nothing here is part of your household.'}</p>
      <div><Link to="/" className="btn">Go to QED</Link></div>
    </div></main>
  )
}

/** A person on the owner's list who does not stand yet: what is still missing, in order. */
function NotYet({ me }: { me: Extract<Me, { operator: false }> }) {
  return (
    <main className="solo"><div className="solo-card stack">
      <Logo />
      <h1>Not an operator yet</h1>
      <p className="muted">You are on the owner's list of operators. The console opens when all of these are done:</p>
      <ul className="ops-missing">{me.missing.map((m) => <li key={m}>{MISSING_WORDS[m] ?? m}{m === 'identity' && me.identity ? <span className="muted"> ({me.identity})</span> : null}</li>)}</ul>
      <div><Link to="/" className="btn">Go to QED</Link></div>
    </div></main>
  )
}

function Head({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="ops-head"><h1>{title}</h1>{children ? <p className="muted">{children}</p> : null}</div>
}

// ------------------------------------------------------------------------------------------------ four eyes

function Queue({ op }: { op: Operator }) {
  const list = useData<{ proposals: Proposal[] }>('/api/ops/proposals')
  const open = list.data?.proposals.filter((p) => p.state === 'open') ?? []
  const done = list.data?.proposals.filter((p) => p.state !== 'open') ?? []
  return (
    <>
      <Head title="Four eyes">A sensitive action waits here until a second operator approves it with their passkey. Neither may belong to the household it concerns.</Head>
      {op.proposes.length ? <Propose op={op} done={list.reload} /> : null}
      <section className="panel ops-panel" aria-labelledby="q-open">
        <h2 id="q-open">Waiting <span className="ops-count">{open.length}</span></h2>
        {list.loading && !list.data ? <Loading what="Reading the queue" /> : <Problem error={list.error} />}
        {list.data && !open.length ? <p className="muted">Nothing is waiting.</p> : null}
        <ul className="ops-list">{open.map((p) => <ProposalRow key={p.id} p={p} done={list.reload} />)}</ul>
      </section>
      {done.length ? (
        <section className="panel ops-panel" aria-labelledby="q-done">
          <h2 id="q-done">Decided</h2>
          <ul className="ops-list">{done.map((p) => <ProposalRow key={p.id} p={p} done={list.reload} />)}</ul>
        </section>
      ) : null}
    </>
  )
}

function ProposalRow({ p, done }: { p: Proposal; done: () => void }) {
  const [withdrawing, setWithdrawing] = useState(false)
  const [why, setWhy] = useState('')
  const approve = useAction(async () => {
    const b = await api<Begin>('POST', `/api/ops/proposals/${p.id}/approve/begin`)
    await api('POST', `/api/ops/proposals/${p.id}/approve`, { challengeId: b.challengeId, response: await signWithPasskey(b) })
    done()
  })
  const withdraw = useAction(async () => { await api('POST', `/api/ops/proposals/${p.id}/withdraw`, { why }); done() })
  return (
    <li className="ops-item">
      <div className="ops-item-top"><h3>{KIND_WORDS[p.kind] ?? p.what}</h3><Stamp tone={stateTone(p.state)}>{STATE_WORDS[p.state] ?? p.state}</Stamp></div>
      <p className="ops-summary">{p.summary}</p>
      <dl className="ops-facts">
        <div><dt>Why</dt><dd>{p.why}</dd></div>
        <div><dt>Proposed by</dt><dd>{p.mine ? 'You' : p.proposer}, {fmt.at(p.createdAt)}</dd></div>
        {p.state === 'open' ? <div><dt>Open until</dt><dd>{fmt.at(p.expiresAt)}</dd></div> : <div><dt>Decided</dt><dd>{p.approver ? `${p.approver}, ` : ''}{p.decidedAt ? fmt.at(p.decidedAt) : ''}</dd></div>}
        {p.outcome ? <div><dt>Outcome</dt><dd>{p.outcome}</dd></div> : null}
        <div><dt>Fingerprint</dt><dd><span className="code">{p.hash.slice(0, 16)}</span></dd></div>
      </dl>
      {p.proof.length ? <Note tone="void" title="Its signatures do not verify">{p.proof.join('. ')}.</Note> : null}
      {p.state === 'open' ? (
        <div className="ops-actions">
          {p.cannotApprove === null ? <Btn tone="fill" busy={approve.busy} onClick={() => void approve.run()}>Approve with your passkey</Btn> : <p className="small muted">You cannot approve this: {p.cannotApprove}.</p>}
          {p.mine && !withdrawing ? <Btn onClick={() => setWithdrawing(true)}>Withdraw</Btn> : null}
        </div>
      ) : null}
      {withdrawing ? (
        <form className="ops-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void withdraw.run() }}>
          <Field label="Why withdraw it" hint="Kept in the audit log.">{(f) => <input {...f} className="input" value={why} onChange={(e) => setWhy(e.target.value)} />}</Field>
          <div className="ops-actions"><Btn tone="fill" type="submit" busy={withdraw.busy} disabled={!reasonOk(why)}>Withdraw it</Btn><Btn onClick={() => setWithdrawing(false)}>Keep it</Btn></div>
        </form>
      ) : null}
      <Problem error={approve.error ?? withdraw.error} />
    </li>
  )
}

/** Propose a sensitive action: the server writes the document; your passkey signs its hash. */
function Propose({ op, done }: { op: Operator; done: () => void }) {
  const kinds = op.proposes.filter((k) => k === 'grant-role' || k === 'remove-operator')
  const [kind, setKind] = useState(kinds[0] ?? '')
  const [person, setPerson] = useState('')
  const [role, setRole] = useState('support')
  const [designation, setDesignation] = useState('')
  const [appointment, setAppointment] = useState('')
  const [why, setWhy] = useState('')
  const [made, setMade] = useState<string | null>(null)
  const send = useAction(async () => {
    const params = kind === 'grant-role' ? { role, ...(designation ? { designation, appointment } : {}) } : role === 'all' ? {} : { role }
    const b = await api<Begin & { proposal: { id: string } }>('POST', '/api/ops/proposals/begin', { kind, target: `operator:${person.trim()}`, params, why })
    await api('POST', '/api/ops/proposals', { challengeId: b.challengeId, response: await signWithPasskey(b) })
    setMade(b.proposal.id); setPerson(''); setWhy(''); setDesignation(''); setAppointment(''); done()
  })
  if (!kinds.length) return null
  return (
    <section className="panel ops-panel" aria-labelledby="q-new">
      <h2 id="q-new">Propose</h2>
      <form className="ops-form" onSubmit={(e: FormEvent) => { e.preventDefault(); setMade(null); void send.run() }}>
        <Field label="Action">{(f) => <select {...f} className="input" value={kind} onChange={(e) => { setKind(e.target.value); setRole(e.target.value === 'grant-role' ? 'support' : 'all') }}>{kinds.map((k) => <option key={k} value={k}>{KIND_WORDS[k]}</option>)}</select>}</Field>
        <Field label="Operator's person id" hint="Never a handle: the owner names operators by person id.">{(f) => <input {...f} className="input" value={person} onChange={(e) => setPerson(e.target.value)} autoComplete="off" spellCheck={false} />}</Field>
        <Field label="Role">{(f) => (
          <select {...f} className="input" value={role} onChange={(e) => { setRole(e.target.value); if (e.target.value !== 'compliance') setDesignation('') }}>
            {kind === 'remove-operator' ? <option value="all">Every role</option> : null}
            {['support', 'finance', 'compliance'].map((r) => <option key={r} value={r}>{ROLE_WORDS[r]}</option>)}
          </select>
        )}</Field>
        {kind === 'grant-role' && role === 'compliance' ? (
          <>
            <Field label="Officer designation" hint="Only for an officer the owner has appointed.">{(f) => <select {...f} className="input" value={designation} onChange={(e) => setDesignation(e.target.value)}><option value="">None</option><option value="principal-officer">Principal Officer</option><option value="designated-director">Designated Director</option></select>}</Field>
            {designation ? <Field label="The owner's appointment reference">{(f) => <input {...f} className="input" value={appointment} onChange={(e) => setAppointment(e.target.value)} />}</Field> : null}
          </>
        ) : null}
        <Field label="Why" hint="Kept in the audit log, with both signatures.">{(f) => <input {...f} className="input" value={why} onChange={(e) => setWhy(e.target.value)} />}</Field>
        <div className="ops-actions"><Btn tone="fill" type="submit" busy={send.busy} disabled={!person.trim() || !reasonOk(why)}>Sign the proposal with your passkey</Btn></div>
        {made ? <Note tone="ok">Proposed. It waits for a second operator.</Note> : null}
        <Problem error={send.error} />
      </form>
    </section>
  )
}

// ------------------------------------------------------------------------------------------------ operators and the audit log

interface OperatorRow { personId: string; roles: string[]; stands: boolean; missing: string[]; identity: { verified: boolean; provider: string | null; decidedAt: number | null; why: string | null }; grants: { role: string; designation: string | null; appointment: string | null; grantedAt: number; grantedBy: string }[] }
function Operators() {
  const d = useData<{ operators: OperatorRow[] }>('/api/ops/operators')
  return (
    <>
      <Head title="Operators">Admins come from the owner's configuration. Every other role is given or ended under four eyes.</Head>
      <section className="panel ops-panel" aria-labelledby="op-h">
        <h2 id="op-h" className="sr">Every operator</h2>
        {d.loading && !d.data ? <Loading what="Reading the operators" /> : <Problem error={d.error} />}
        {d.data ? (
          <div className="ops-table-wrap"><table className="ops-table stack-table">
            <thead><tr><th scope="col">Person id</th><th scope="col">Roles</th><th scope="col">Identity check</th><th scope="col">Stands</th></tr></thead>
            <tbody>{d.data.operators.map((o) => (
              <tr key={o.personId}>
                <td><span className="code">{o.personId}</span></td>
                <td><span>{o.roles.length ? rolesText(o.roles) : 'None'}{o.grants.filter((g) => g.designation).map((g) => <span key={g.grantedBy} className="small muted"> ({g.designation!.replace('-', ' ')}, {g.appointment})</span>)}</span></td>
                <td>{o.identity.verified ? `Passed${o.identity.decidedAt ? `, ${fmt.dayYear(o.identity.decidedAt)}` : ''}` : (o.identity.why ?? 'Not passed')}</td>
                <td>{o.stands ? 'Yes' : `No: ${o.missing.map((m) => MISSING_WORDS[m] ?? m).join(' ')}`}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : null}
      </section>
    </>
  )
}

interface AuditRow { id: number; seq: number; at: number; who: string; role: string; action: string; subject: string | null; why: string; hash: string }
function AuditLog() {
  const d = useData<{ chain: { ok: boolean; rows: number; head: { seq: number; hash: string }; problems: string[]; checkedFrom: number }; next: number | null; rows: AuditRow[] }>('/api/ops/audit')
  const [older, setOlder] = useState<AuditRow[]>([])
  const [cursor, setCursor] = useState<number | null | undefined>(undefined) // undefined: the first page's own cursor
  const more = useAction(async () => {
    const from = cursor === undefined ? d.data?.next : cursor
    if (!from) return
    const page = await api<{ next: number | null; rows: AuditRow[] }>('GET', `/api/ops/audit?before=${from}`)
    setOlder((o) => [...o, ...page.rows]); setCursor(page.next)
  })
  const next = cursor === undefined ? d.data?.next ?? null : cursor
  return (
    <>
      <Head title="Audit log">Every console action and every look at a person's data, with who, when and why. Each row carries the one before it, so a change or a gap shows.</Head>
      {d.loading && !d.data ? <Loading what="Reading the audit log" /> : <Problem error={d.error} />}
      {d.data ? (
        <>
          {d.data.chain.ok
            ? <Note tone="ok" title="The chain is whole">{d.data.chain.rows} rows, each following the one before it, checked from number {d.data.chain.checkedFrom} on. The last is number {d.data.chain.head.seq}, fingerprint <span className="code">{d.data.chain.head.hash.slice(0, 16)}</span>.</Note>
            : <Note tone="void" title="The chain is broken">{d.data.chain.problems.join('. ')}.</Note>}
          <section className="panel ops-panel" aria-labelledby="au-h">
            <h2 id="au-h" className="sr">Rows</h2>
            <div className="ops-table-wrap"><table className="ops-table stack-table">
              <thead><tr><th scope="col" className="num">No.</th><th scope="col">When</th><th scope="col">Who</th><th scope="col">What</th><th scope="col">About</th><th scope="col">Why</th></tr></thead>
              <tbody>{[...d.data.rows, ...older].map((r) => (
                <tr key={r.id}><td className="num">{r.seq}</td><td>{fmt.at(r.at)}</td><td><span><span className="code">{r.who}</span> <span className="small muted">{r.role}</span></span></td><td>{r.action.replace(/^ops\./, '')}</td><td>{r.subject ? <span className="code">{r.subject}</span> : null}</td><td>{r.why}</td></tr>
              ))}</tbody>
            </table></div>
            {next ? <div className="ops-actions"><Btn type="button" busy={more.busy} onClick={() => void more.run()}>Show older rows</Btn></div> : <p className="small muted">That is the first row.</p>}
            <Problem error={more.error} />
          </section>
        </>
      ) : null}
    </>
  )
}
