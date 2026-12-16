/**
 * Settle up (R15, /settle): what this household owes other households and is owed by them on the local test chain, what
 * a netting would cancel, what would remain to pay, and what each button does. The clearing contract (the release's
 * QEDClearing, server/clearing.ts, chain/rail/clearing.ts) checks every netting itself; QED only computes it.
 *
 * Every step but "Net our debts now" opens the wallet's approval sheet (useVaultApproval): the household's passkey signs
 * the vault service's exact terms. Netting needs no signature: the contract accepts only a netting that leaves each
 * household's overall position unchanged, cuts no debt below zero and is provably the largest possible.
 *
 * This is not paper netting (the Desk, server/netting.ts): that is record-keeping between workspaces, moves nothing and no contract checks it.
 */
import { ArrowRight, FlaskConical } from 'lucide-react'
import { useState } from 'react'
import type { Job } from '../../chain/types.ts'
import { api, fmt, useData } from '../lib/core.ts'
import { confirmWithPasskey } from '../lib/passkey.ts'
import { Btn, Crumb, Field, Link, Loading, Note, Problem, Stamp, useAction } from '../ui/kit.tsx'
import { useVaultApproval } from './Vault.tsx'

interface Obligation { id: string; role: 'debtor' | 'creditor'; counterpartyName: string; original: string; outstanding: string; dueTime: string; memo: string | null; open: boolean; issued: { tx: string }; paid: { tx: string; amount: string } | null; reductions: { round: string; cancelled: string; remaining: string; tx: string }[]; wouldCancel: string | null; wouldRemain: string | null }
interface Claim { claimHash: string; otherName: string; claim: { amount: string; memo: string }; dueTime: string; validUntilTime: string }
interface View {
  offered?: boolean; closed?: boolean; closedWords?: string; available: boolean; reason?: string; paper: string; member?: boolean; left?: boolean; leftWords?: string; sameToken?: boolean
  house?: { members: number; maxMembers: number; open: number; maxOpen: number; perHousehold: number; mine: number; minimum: string }
  terms?: { text: string }; token?: { symbol: string }
  obligations?: Obligation[]; claims?: { incoming: Claim[]; outgoing: Claim[] }
  totals?: { owe: string; owed: string; net: string } | null
  preview?: { wouldCancel: string; oweAfter: string; owedAfter: string; anything: boolean } | null
  nettings?: { round: string; tx: string; cancelledHere: string; obligations: string[] }[]
}

/** Test rupees on the chain (tINR has two decimals: one unit is one paisa). */
const rs = (raw: string | number): string => fmt.inr(Number(raw), true)
const day = (iso: string): string => fmt.day(Date.parse(iso))
const uuidKey = (): string => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`)
const sayJob = (j: Job): { tone: 'ok' | 'void' | 'wait'; text: string } => {
  const s = j.result?.summary ?? j.error ?? ''
  const text = s.replace(/\s*\(?0x[0-9a-fA-F]{6,}…?\)?/g, '').replace(/(\d[\d,]*\.\d{2}) tINR/g, (_x, n: string) => fmt.inr(Math.round(Number(n.replace(/,/g, '')) * 100), true))
  return { tone: j.status === 'failed' || j.result?.outcome === 'refused' ? 'void' : j.result?.outcome === 'no-action' ? 'wait' : 'ok', text }
}

/** Settle up needs the blockchain wallet: without one there is nothing to read, so nothing is asked of the chain and the page says what to do. */
export function SettleUpScreen() {
  const wallet = useData<{ setUp?: boolean }>('/api/vault', ['vault'])
  if (wallet.data?.setUp === false) {
    return (
      <div className="settle">
        <header className="page-head"><div><Crumb to="/business">Business and advanced</Crumb><h1>Settle up with other households</h1></div></header>
        <Note tone="wait" title="Set up the blockchain wallet first">
          <p>Settle up cancels what households owe each other in a circle, on the test chain, so most of it needs no money to move. It uses your blockchain wallet.</p>
          <p><Link to="/vault" className="btn sm">Set up the blockchain wallet<ArrowRight aria-hidden="true" /></Link></p>
        </Note>
      </div>
    )
  }
  if (!wallet.data && !wallet.error) return <div className="settle"><div className="page-wait"><Loading what="Opening Settle up" /></div></div>
  return <SettleUpBody />
}

function SettleUpBody() {
  const view = useData<View>('/api/clearing')
  const va = useVaultApproval({ stay: true, onDone: () => view.reload() })
  const [form, setForm] = useState({ debtor: '', amount: '', dueInDays: '14', memo: '' })
  const [last, setLast] = useState<[string, string, string, unknown] | null>(null)
  const confirm = useAction(async () => { await confirmWithPasskey(); if (last) { va.clear(); await va.start(last[0], last[3], { title: last[1], intro: last[2] }) } })
  const net = useAction(async () => { va.clear(); const a = await api<{ jobId: string }>('POST', '/api/clearing/net', { key: uuidKey() }); va.watch(a.jobId) })
  const head = (
    <header className="page-head">
      <div>
        <Crumb to="/business">Business and advanced</Crumb>
        <h1>Settle up with other households</h1>
        <p>When households owe each other in a circle, most of it can be cancelled without any money moving. Each debt here is one you or they accepted with a passkey, and the clearing contract checks every netting itself, so nobody has to trust QED's arithmetic.</p>
      </div>
      <span className="stamp"><FlaskConical aria-hidden="true" />Test chain on this QED installation; test rupees of no value</span>
    </header>
  )
  if (!view.data) return <div className="settle">{head}{view.error ? <><Problem error={view.error} /><Btn small onClick={view.reload}>Try again</Btn></> : <div className="page-wait"><Loading what="Reading what households owe" /></div>}</div>
  const v = view.data
  const start = (path: string, title: string, intro: string, body: unknown = {}) => { setLast([path, title, intro, body]); va.clear(); return va.start(path, body, { title, intro }) }
  // joining and leaving need a passkey confirmation within the last five minutes: asked for here, then the request is repeated
  const stepUp = va.error?.code === 'stepup_required'
  const outcome = va.job ? sayJob(va.job) : null
  const paper = (
    <details className="disclose">
      <summary>Is this the same as paper netting?</summary>
      <p>{v.paper}</p>
    </details>
  )
  if (v.offered === false && !v.closed) return <div className="settle">{head}<Note tone="wait" title="Settling up"><p>{v.reason}</p></Note>{paper}</div>
  if (!v.available) return <div className="settle">{head}<Note tone="wait" title="Settle up through the blockchain wallet"><p>{v.reason}</p><p><Link to="/vault" className="btn sm">Open the blockchain wallet<ArrowRight aria-hidden="true" /></Link></p></Note>{paper}</div>
  const obligations = v.obligations ?? []
  const t = v.totals
  const h = v.house
  const due = (iso: string) => `due ${day(iso)} (a reminder only: the clearing house does not enforce it)`
  const unwind = (va.job?.result?.evidence as { unwind?: { kind: string; params: { amount: string } } } | undefined)?.unwind
  // F-9: switched off on this installation, a member may still pay what it owes and leave; nothing new
  const canAsk = !v.left && v.sameToken !== false && !v.closed
  return (
    <div className="settle">
      {head}
      {outcome ? <Note tone={outcome.tone} title={outcome.tone === 'void' ? 'Refused' : outcome.tone === 'wait' ? 'Nothing to do' : 'Done'}><p>{outcome.text}</p></Note> : null}
      {unwind ? <Note tone="wait" title="Some money is waiting outside your wallet"><p>Less was owed than you approved, so {fmt.inr(Math.round(Number(unwind.params.amount) * 100), true)} stayed in your account on the chain, outside the wallet. Put it back with your passkey.</p><p><Btn small busy={va.busy} onClick={() => void start('/api/vault/proposals', 'Approve: put it back in your wallet', 'Your passkey moves this money from your account on the chain back into your wallet.', { kind: 'deposit', params: unwind.params })}>Put it back in your wallet</Btn></p></Note> : null}
      {stepUp ? <Note tone="wait" title="Confirm it is you"><p>{va.error?.message}</p><p><Btn tone="fill" busy={confirm.busy} onClick={() => void confirm.run()}>Confirm with your passkey</Btn></p></Note> : <Problem error={va.error ?? net.error} />}
      <Problem error={confirm.error} />
      {v.left ? <Note tone="wait" title="You left Settle up"><p>{v.leftWords}</p></Note> : null}
      {v.closed ? <Note tone="wait" title="Settle up is closed on this installation"><p>{v.closedWords}</p></Note> : null}
      {h ? (
        <section className="panel" aria-labelledby="settle-house">
          <div className="panel-head"><h2 id="settle-house">The clearing house on this installation</h2><Stamp tone="plain">Read from the chain now</Stamp></div>
          <dl className="kv">
            <dt>Households</dt><dd>{h.members} of {h.maxMembers} have joined. The limit is fixed and a place is never given back.</dd>
            <dt>Open debts</dt><dd>{h.open} of {h.maxOpen}, for every household together.</dd>
            <dt>Yours</dt><dd>You are party to {h.mine} of the {h.perHousehold} open debts a household may have at once. A debt is at least {rs(h.minimum)}.</dd>
          </dl>
          <p>These limits keep one household from taking all the room, but enough households acting together could still fill it; whoever runs this installation can turn Settle up off.</p>
        </section>
      ) : null}
      {!v.member && !v.left ? (
        <section className="panel" aria-labelledby="settle-join">
          <div className="panel-head"><h2 id="settle-join">How you take part</h2></div>
          <p>You join the clearing house when you first ask a household for money, or accept what one asks of you: your passkey signs its rules in that same step. Opening this page joins nothing. Your first request takes one of the 64 places for good, even if nobody accepts it. Once you have joined, anyone may apply a netting to the debts you accepted without asking you again, but only one the contract checks:</p>
          <ul>
            <li>what you owe overall, minus what you are owed, stays exactly the same;</li>
            <li>no debt is cut below zero and no new debt is created;</li>
            <li>no larger netting exists (it checks a mathematical certificate of that).</li>
          </ul>
          <details className="disclose"><summary>The rules you sign, word for word</summary><p>{v.terms?.text}</p></details>
          {v.sameToken === false ? <Note tone="void" title="This wallet holds another currency">The clearing house settles debts in test rupees only, never across currencies. This wallet's treasury holds another token, so it cannot take part.</Note> : null}
        </section>
      ) : null}
      {v.member ? (
        <>
          <section className="panel" aria-labelledby="settle-sum">
            <div className="panel-head"><h2 id="settle-sum">Where you stand</h2></div>
            <dl className="kv">
              <dt>You owe</dt><dd>{rs(t?.owe ?? 0)}</dd>
              <dt>You are owed</dt><dd>{rs(t?.owed ?? 0)}</dd>
              <dt>Overall</dt><dd>{Number(t?.net ?? 0) >= 0 ? `${rs(t?.net ?? 0)} in your favour` : `${rs(-Number(t?.net ?? 0))} against you`}. Netting never changes this figure.</dd>
            </dl>
          </section>
          {v.closed ? null : <section className="panel" aria-labelledby="settle-net">
            <div className="panel-head"><h2 id="settle-net">Net our debts now</h2></div>
            {v.preview?.anything ? (
              <>
                <p>A netting now would cancel {rs(v.preview.wouldCancel)} of your debts and credits. After it you would owe {rs(v.preview.oweAfter)} and be owed {rs(v.preview.owedAfter)}.</p>
                <p>Pressing the button asks QED to work out the largest netting of every open debt in the clearing house, by its one fixed rule, and send it to the contract, which checks it before it cancels anything. No passkey is needed and no money moves.</p>
                <p><Btn tone="fill" busy={net.busy} onClick={() => void net.run()}>Net our debts now</Btn></p>
              </>
            ) : <p>None of your debts is part of a circle just now, so a netting would cancel nothing. What you owe is paid below.</p>}
          </section>}
        </>
      ) : null}
      {v.claims?.incoming.length ? (
        <section className="panel" aria-labelledby="settle-in">
          <div className="panel-head"><h2 id="settle-in">Asked of you</h2></div>
          <ul className="plain-list">
            {v.claims.incoming.map((c) => (
              <li key={c.claimHash}>
                <span><strong>{c.otherName}</strong> says you owe {rs(c.claim.amount)} for "{c.claim.memo}", {due(c.dueTime)}. You can accept until {day(c.validUntilTime)}.</span>
                <Btn small busy={va.busy} onClick={() => void start(`/api/clearing/claims/${c.claimHash}/accept`, 'Approve: accept this debt', `Your passkey accepts that this household owes ${c.otherName} ${rs(c.claim.amount)}, exactly as they asked${v.member ? '' : ', and joins the clearing house on its rules'}. No money moves now; a netting may reduce it, and you pay the rest yourself.`)}>Accept with your passkey</Btn>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {v.member ? (
        <section className="panel" aria-labelledby="settle-list">
          <div className="panel-head"><h2 id="settle-list">Your debts and credits</h2></div>
          {obligations.length ? (
            <ul className="plain-list">
              {obligations.map((o) => (
                <li key={o.id}>
                  <span>
                    <strong>{o.role === 'debtor' ? `You owe ${o.counterpartyName}` : `${o.counterpartyName} owes you`}</strong> {rs(o.outstanding)}{o.outstanding !== o.original ? ` (was ${rs(o.original)})` : ''}{o.memo ? ` for "${o.memo}"` : ''}, {due(o.dueTime)}.
                    {' '}{!o.open ? (o.paid ? 'Paid.' : 'Cancelled in full by netting.') : o.wouldCancel && o.wouldCancel !== '0' ? `Netting now would cancel ${rs(o.wouldCancel)}, leaving ${rs(o.wouldRemain ?? o.outstanding)}.` : ''}
                    {o.reductions.length ? ` Netted ${o.reductions.map((r) => `${rs(r.cancelled)} in round ${r.round}`).join(', ')}.` : ''}
                  </span>
                  {o.open && o.role === 'debtor' ? <Btn small busy={va.busy} onClick={() => void start(`/api/clearing/obligations/${o.id}/pay`, 'Approve: pay this debt', `Your passkey pays ${rs(o.outstanding)} to ${o.counterpartyName} from your wallet's free money. If a netting changes this debt before it is sent, nothing is sent and you are asked again.`)}>Pay {rs(o.outstanding)}</Btn> : o.open ? <Stamp tone="wait">They pay</Stamp> : <Stamp tone="ok">Settled</Stamp>}
                </li>
              ))}
            </ul>
          ) : <p>No debts yet. Ask a household that owes you below, or accept what one asks of you.</p>}
        </section>
      ) : null}
      {canAsk ? (
        <section className="panel" aria-labelledby="settle-ask">
          <div className="panel-head"><h2 id="settle-ask">Ask a household that owes you</h2></div>
          <p>Your passkey signs the request{v.member ? '' : ', and joins the clearing house on its rules: that takes one of its 64 places for good, even if nobody accepts the request'}. It is not a debt until they accept it with theirs.</p>
          <form className="form-grid" onSubmit={(e) => { e.preventDefault(); void start('/api/clearing/claims', 'Approve: ask for this money', `Your passkey signs that ${form.debtor || 'this household'} owes you ${form.amount ? `${form.amount} test rupees` : 'this amount'}${v.member ? '' : ', and joins the clearing house on its rules'}. No debt exists until they accept it.`, { debtor: form.debtor, amount: form.amount, dueInDays: Number(form.dueInDays), memo: form.memo }) }}>
            <Field label="Household" hint="Their handle, for example @asha">{(p) => <input className="input" {...p} value={form.debtor} onChange={(e) => setForm({ ...form, debtor: e.target.value })} autoComplete="off" />}</Field>
            <Field label="Amount in test rupees" hint="At least 1.00, for example 10.12">{(p) => <input className="input" {...p} inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />}</Field>
            <Field label="Due in days" hint="A reminder only: nothing happens on the date">{(p) => <input className="input" {...p} inputMode="numeric" value={form.dueInDays} onChange={(e) => setForm({ ...form, dueInDays: e.target.value })} />}</Field>
            <Field label="What it is for">{(p) => <input className="input" {...p} maxLength={120} value={form.memo} onChange={(e) => setForm({ ...form, memo: e.target.value })} />}</Field>
            <p><Btn tone="fill" busy={va.busy} type="submit">Sign the request</Btn></p>
          </form>
          {v.claims?.outgoing.length ? <ul className="plain-list">{v.claims.outgoing.map((c) => <li key={c.claimHash}><span>Waiting for {c.otherName} to accept {rs(c.claim.amount)} for "{c.claim.memo}" (until {day(c.validUntilTime)}).</span><Stamp tone="wait">Not a debt yet</Stamp></li>)}</ul> : null}
        </section>
      ) : null}
      {v.nettings?.length ? (
        <section className="panel" aria-labelledby="settle-rounds">
          <div className="panel-head"><h2 id="settle-rounds">Nettings that changed your debts</h2></div>
          <ul className="plain-list">{v.nettings.map((n) => <li key={n.round}><span>Round {n.round}: {rs(n.cancelledHere)} cancelled across your debts {n.obligations.map((x) => `#${x}`).join(', ')}. No money moved.</span><Stamp tone="ok">Checked by the contract</Stamp></li>)}</ul>
        </section>
      ) : null}
      {v.member && !v.left ? (
        <details className="disclose">
          <summary>Stop taking part</summary>
          <p>Leaving is permanent on this clearing house: the contract has no exit, so your place is not given back and you cannot take part again. You can leave only with nothing open, because open debts stay owed and can still be netted. After you leave, no household can ask you for money here and you cannot ask them.</p>
          <p><Btn small tone="void" busy={va.busy} onClick={() => void start('/api/clearing/leave', 'Approve: leave the clearing house for good', 'Your passkey signs that this household stops taking part, permanently. Nothing is paid.')}>Leave the clearing house</Btn></p>
        </details>
      ) : null}
      <details className="disclose">
        <summary>How each netting is checked</summary>
        <p>QED works out the netting with the release's own solver, by one fixed rule, and attaches a certificate. The contract then refuses it unless it covers every open debt at its current amount, leaves each household's overall position unchanged, cuts no debt below zero, and its total equals the certificate's bound, which proves no larger netting exists.</p>
        <p>More than one netting can be the largest. Every one of them leaves each household's overall position the same; they differ only in who stays owed by whom. The contract accepts any of them from anyone; this wallet always sends QED's, and nobody using it chooses.</p>
        <p>A netting cancels debts; it never pays anyone and never adds to what QED's agent may spend.</p>
      </details>
      {paper}
      {va.sheet}
    </div>
  )
}
