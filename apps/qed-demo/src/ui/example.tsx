/**
 * R17 H-DEMO: "Try QED with an example household", one tap and no typing (server/example-account.ts).
 *
 *   TryExample      the way in, on the sign-in page and the judges' page, wherever this installation offers it (paper money)
 *   ExampleBanner   on every page of an example: that it is one, on paper money, until when, and the way to an own account
 *   ExampleEnded    on the first screen after "End the example": one line that it has ended (R17 H-DEMO5, H-09)
 *
 * The example is an invented household on paper money, opened already set up. It lasts two hours and then closes for good (at
 * once when the visitor ends it, after asking once, or leaves it for an own account): server/example-account.ts erases it as a
 * deleted account is, so nothing in it runs again. It changes nothing outside itself, and it approves its own payments, orders
 * and rules with the example's own approval, recorded as the example's (R17 H-DEMO3).
 */
import { useState } from 'react'
import { FlaskConical } from 'lucide-react'
import { api, beginSignOut, endSignOut, fmt, navigate, setCsrf, useLocation, useNow } from '../lib/core.ts'
import { deviceZone } from './zone-choice.ts'
import { Btn, Link, Problem, type SessionInfo, useAction, useSession } from './kit.tsx'

type ExampleSession = SessionInfo & { example?: { endsAt: number }; exampleOffered?: boolean }

/** Open an example: the server makes it, sets it up and signs this browser in to it; a second tap gives the same one. */
async function openExample(): Promise<void> {
  const r = await api<{ csrf: string }>('POST', '/api/auth/example', { timeZone: deviceZone() })
  setCsrf(r.csrf)
}

/** The one-tap way in. Rendered only where the installation offers the example. */
export function TryExample({ compact = false }: { compact?: boolean }) {
  const { session, reload } = useSession()
  const go = useAction(async () => { await openExample(); navigate('/', true); await reload() })
  if (!(session as ExampleSession).exampleOffered) return null
  return (
    <div className={`try-example${compact ? ' is-compact' : ''}`} data-example="try">
      <Btn tone="fill" className={compact ? '' : 'lg'} busy={go.busy} onClick={() => void go.run()}><FlaskConical aria-hidden="true" />Try QED with an example household</Btn>
      {compact ? null : <p className="small muted">Opens at once, already set up: an invented household on paper money. Nothing to type; it closes for good after two hours.</p>}
      <Problem error={go.error} />
    </div>
  )
}

/**
 * On every page of an example. R17 J-NAV: it also leads back to the judge's tour ("QED in three minutes", /judge), from every page but
 * the tour's own: on a computer the tour was reached only from the foot of Home or from Proof, so a judge who left it for a step, or
 * wandered, had no visible way back.
 */
export function ExampleBanner() {
  const { session, reload } = useSession()
  const { path } = useLocation()
  const now = useNow(30_000)
  const ex = (session as ExampleSession).example
  const [asking, setAsking] = useState(false) // R17 H-DEMO5 (H-09): "End the example" asks once before ending
  // leaving ends the example at once (server/example-account.ts endExampleNow): nothing of it is kept for its remaining time
  const leave = useAction(async (to: string) => { beginSignOut(); try { await api('POST', '/api/auth/example/end') } catch (e) { endSignOut(); throw e } await reload(); navigate(to, true) })
  if (!ex) return null
  return (
    <div className="banner wait example-note" role="note" aria-label="Example household" data-example="banner">
      <p><strong>Example household.</strong> Invented figures on paper money; it changes nothing outside itself and closes for good {ex.endsAt > now ? `at ${fmt.time(ex.endsAt)} (${fmt.rel(ex.endsAt, now)})` : 'now'}.</p>
      <p className="example-note-acts">
        {path === '/judge' ? null : <Link to="/judge" className="linkish">QED in three minutes</Link>}
        <button type="button" className="linkish" disabled={leave.busy} onClick={() => void leave.run('/?start=new')}>Create your own account</button>
        {asking ? null : <button type="button" className="linkish" disabled={leave.busy} onClick={() => setAsking(true)}>End the example</button>}
      </p>
      {asking ? (
        <p className="example-note-acts" role="group" aria-label="End the example">
          <span>End the example now? It closes for good; nothing in it runs again.</span>
          <button type="button" className="linkish" disabled={leave.busy} onClick={() => void leave.run('/?ended=example')}>End it</button>
          {/* focus lands on the safe answer, so a second tap or Enter never ends it by accident */}
          <button type="button" className="linkish" disabled={leave.busy} autoFocus onClick={() => setAsking(false)}>Keep it</button>
        </p>
      ) : null}
      <Problem error={leave.error} />
    </div>
  )
}

/** The first screen after "End the example" ("/?ended=example"): one line that it has ended, and what that means. */
export function ExampleEnded() {
  const { query } = useLocation()
  return query.get('ended') === 'example' ? <p className="small muted" role="status" data-example="ended">The example has ended. It closed for good; nothing in it runs again.</p> : null
}
