/**
 * Your data, in Protect (register N-007): take everything QED holds about you as a file; see who used your account over the
 * last year; read what deleting the account does to each table and for how long records are kept, with the source of each
 * period; and ask for the account to be deleted (a passkey confirmation, then a wait you can cancel in). Deleting is refused
 * while money is in flight. It never claims physical erasure: the page says what it does not reach.
 */
import { Download } from 'lucide-react'
import { useState } from 'react'
import { api, fmt, useData, useNow } from '../lib/core.ts'
import { withPasskeyIfAsked } from '../lib/stepup.ts'
import { sessionDevice } from '../lib/words.ts'
import { Btn, Field, Link, Loading, Note, Problem, Stamp, useAction, useSession } from '../ui/kit.tsx'
import { Fold } from '../ui/enforced.tsx'
import { useMoneyWords } from '../ui/money-mode.tsx'
import { HelpLink } from '../ui/help-link.tsx'

interface View {
  delayMs: number; deletion: { pending: { id: string; requestedAt: number; effectiveAt: number } | null; erased: { erasedAt: number; retainUntil: number } | null }
  inFlight: string[]; accessLogDays: number
  schedule: { table: string; what: 'deleted' | 'overwritten' | 'kept'; detail: string; period: string | null }[]
  retention: { financialYears: number; logDays: number; sources: { id: string; claim: string; where: string; status: string }[]; backups: string; physical: string }
  accessLog: { ts: number; kind: string; ip: string | null; device: string | null; method: string | null }[]
}
const KIND: Record<string, string> = { 'sign-in': 'Signed in', 'step-up': 'Confirmed with a passkey', export: 'Exported your data', 'deletion-requested': 'Asked to delete the account', 'deletion-cancelled': 'Cancelled the deletion' }
const days = (ms: number): string => { const d = Math.round(ms / 86_400_000); return d >= 1 ? `${d} day${d === 1 ? '' : 's'}` : `${Math.max(1, Math.round(ms / 1000))} seconds` }

/** The Your data page (Protect's fourth tab): the whole of it, under its own heading. */
export function YourDataScreen() { return <div className="yd-page"><YourData page /></div> }

export function YourData({ page = false }: { page?: boolean }) {
  const { session } = useSession()
  const modeWords = useMoneyWords() // R17 review: the money mode in the server's words, or none
  const now = useNow(30_000)
  const v = useData<View>('/api/data', ['security'])
  const [text, setText] = useState('')
  const [all, setAll] = useState(false)
  const exp = useAction(async () => {
    const x = await api<unknown>('GET', '/api/data/export')
    const url = URL.createObjectURL(new Blob([JSON.stringify(x, null, 2)], { type: 'application/json' }))
    const a = document.createElement('a'); a.href = url; a.download = 'qed-my-data.json'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000)
    v.reload()
  })
  const ask = useAction(async () => { await withPasskeyIfAsked(() => api('POST', '/api/data/deletion', { confirm: text }), session.hasPasskey); setText(''); v.reload() })
  const cancel = useAction(async () => { await api('POST', '/api/data/deletion/cancel'); v.reload() })

  const d = v.data
  const log = d ? (all ? d.accessLog : d.accessLog.slice(0, 8)) : []
  return (
    <section className="panel yd" id="data" aria-labelledby="yd-h">
      <header className="yd-head">{page ? <h1 id="yd-h">Your data</h1> : <h2 id="yd-h">Your data</h2>}<p>Download it, see who used your account, or delete the account.</p></header>
      <HelpLink topic="my-data" />
      {!d ? (v.error ? <><Problem error={v.error} /><Btn small onClick={v.reload}>Try again</Btn></> : <Loading what="Reading your data rights" />) : (
        <>
          <div className="yd-block" id="take-data">
            <h3>Take your data</h3>
            <p className="yd-note">One JSON file with every row QED holds that names you, from every table that does. Secrets such as password hashes and passkey keys are left out, and the file lists them.</p>
            <Btn small busy={exp.busy} onClick={() => void exp.run()}><Download aria-hidden="true" />Download my data (JSON)</Btn>
            <Problem error={exp.error} />
          </div>

          <div className="yd-block" id="sign-ins">
            <h3>Who used your account, last {d.accessLogDays} days</h3>
            {d.accessLog.length ? (
              <>
                <div className="yd-scroll" tabIndex={0} role="region" aria-label="Access log; scroll sideways on a narrow screen">
                  <table className="ledger yd-table">
                    <caption className="sr">Uses of your account in the last year, newest first</caption>
                    <thead><tr><th scope="col">When</th><th scope="col">What</th><th scope="col">How</th><th scope="col">Address</th><th scope="col">Device</th></tr></thead>
                    <tbody>{log.map((e, i) => <tr key={i}><th scope="row">{fmt.full(e.ts)}</th><td>{KIND[e.kind] ?? e.kind}</td><td>{e.method ?? 'Not recorded'}</td><td>{e.ip ? <details className="yd-raw"><summary>Recorded</summary><span className="code">{e.ip}</span></details> : 'Not recorded'}</td><td>{e.device ? <details className="yd-raw"><summary>{sessionDevice(e.device)}</summary><span className="code">{e.device}</span></details> : 'Not recorded'}</td></tr>)}</tbody>
                  </table>
                </div>
                {d.accessLog.length > 8 ? <Btn small tone="quiet" aria-expanded={all} onClick={() => setAll((x) => !x)}>{all ? 'Show fewer' : `Show all ${d.accessLog.length}`}</Btn> : null}
              </>
            ) : <p className="yd-note">Nothing recorded yet. Sign-ins, passkey confirmations and exports are written here from now on.</p>}
            <p className="yd-note">Where a sign-in came from is sealed under a key of yours. Passkey sign-ins record the device but not the address.</p>
            <p className="yd-note">Not you? <Link to="/security#sessions">End that session under Security</Link>.</p>
          </div>

          <div className="yd-block" id="delete-account">
            <h3>Delete the account</h3>
            {d.deletion.pending ? (
              <>
                <Note tone="wait" title={`Deletion is scheduled for ${fmt.full(d.deletion.pending.effectiveAt)}`}>
                  <p>It is {days(Math.max(0, d.deletion.pending.effectiveAt - now))} away. Until then you can cancel and nothing changes. It is refused if money is still in flight when the time comes.</p>
                </Note>
                <Btn small busy={cancel.busy} onClick={() => void cancel.run()}>Cancel the deletion</Btn>
                <Problem error={cancel.error} />
              </>
            ) : (
              <>
                <div className="yd-del">
                  <div className="yd-del-info">
                    <section aria-labelledby="yd-what"><h4 id="yd-what">What happens</h4>
                      <ul className="yd-list"><li>You are signed out everywhere.</li><li>Your sign-in methods, contact details and notices are removed.</li><li>Names and notes in the records that stay are overwritten.</li><li>Paper balances are not paid out.</li></ul></section>
                    <section aria-labelledby="yd-stays"><h4 id="yd-stays">What stays</h4>
                      <p className="yd-note">Your financial records stay under a pseudonymous id for {d.retention.financialYears} years, as the retention schedule below says.</p></section>
                    <section aria-labelledby="yd-cancel"><h4 id="yd-cancel">How to cancel</h4>
                      <p className="yd-note">Deleting needs a confirmation with your passkey, then waits {days(d.delayMs)}, and you can cancel in that time.</p></section>
                  </div>
                  <div className="yd-del-act">
                    <h4>What blocks it</h4>
                    {d.inFlight.length ? <Note tone="void" title="Not while money is in flight"><ul className="yd-list">{d.inFlight.map((x) => <li key={x}>{x}</li>)}</ul></Note> : <p className="yd-note">Nothing blocks it now: no money is in flight. It is checked again when the wait ends.</p>}
                    <Field label="Type delete my account to confirm">{(p) => <input {...p} type="text" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />}</Field>
                    <Btn tone="void" small busy={ask.busy} disabled={text !== 'delete my account' || d.inFlight.length > 0} onClick={() => void ask.run()}>Delete my account</Btn>
                    <Problem error={ask.error} />
                  </div>
                </div>
              </>
            )}
          </div>

          <Fold className="yd-block yd-schedule" summary={<><h3>Retention schedule: what deleting does to each table</h3></>}>
            <div className="yd-body">
            <ul className="yd-list">
              {d.retention.sources.map((s) => <li key={s.id}><b>{s.id}.</b> {s.claim}. <span className="yd-src">{s.where}. <Stamp tone="plain">{s.status}</Stamp></span></li>)}
              <li>{d.retention.physical}</li>
              <li>{d.retention.backups}</li>
            </ul>
            <div className="yd-scroll" tabIndex={0} role="region" aria-label="Retention schedule; scroll sideways on a narrow screen">
              <table className="ledger yd-table">
                <caption className="sr">What happens to each table that names you when the account is deleted</caption>
                <thead><tr><th scope="col">Table</th><th scope="col">What happens</th><th scope="col">Detail</th><th scope="col">Kept for</th></tr></thead>
                <tbody>{d.schedule.map((r) => <tr key={r.table}><th scope="row">{r.table}</th><td>{r.what === 'kept' ? 'Kept' : r.what === 'deleted' ? 'Deleted' : 'Overwritten'}</td><td>{r.detail}</td><td>{r.period ?? '—'}</td></tr>)}</tbody>
              </table>
            </div>
            </div>
          </Fold>

          <div className="yd-block">
            <h3>If your data is exposed</h3>
            <p className="yd-note">QED has a written procedure: contain it, keep the evidence, find out whose data was reached, and tell you without delay, through your account or a contact you registered: what happened and when, what it may mean for you, what was done about it, what you can do, and whom to contact. It also reports to the authorities in the times the rules set (CERT-In: within 6 hours; the Data Protection Board: without delay, then a detailed report within 72 hours, under rules not yet in force and read in the Gazette on 24 Nov 2026). This is not legal advice. The procedure has not been run{modeWords ? <>: this is {modeWords.toLowerCase()}, and QED holds no real person&rsquo;s data here</> : null}.</p>
          </div>
        </>
      )}
    </section>
  )
}
