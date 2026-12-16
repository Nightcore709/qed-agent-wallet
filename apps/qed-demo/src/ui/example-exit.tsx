/**
 * Inside an example household (R17 H-DEMO, src/ui/example.tsx; R17 H-CLEAR, the lead's item of 14 Dec): a prompt to a step an
 * example account is refused (adding a passkey, finishing setting up, approving) is not shown. The step that works is offered
 * instead: "Create your own account", which ends the example at once (POST /api/auth/example/end, nothing of it kept) and
 * opens account creation ("/?start=new"), exactly as the example's own banner does.
 */
import { api, beginSignOut, endSignOut, navigate } from '../lib/core.ts'
import { Btn, Problem, type SessionInfo, useAction, useSession } from './kit.tsx'

/** Whether this session is an example household's: GET /api/session gives `example.endsAt` inside one, and only there. */
export const inExample = (s: SessionInfo): boolean => typeof (s as SessionInfo & { example?: { endsAt?: unknown } | null }).example?.endsAt === 'number'

/**
 * R17 H-DEMO5 (DELTA-H2 N-01): how the example approves, in one short line, wherever a screen of an own account names the passkey.
 * True of src/ui/instrument.tsx: its payments, orders and rules are approved "in one step … in the example", and the receipt
 * records the example's approval (server/approval-proof.ts).
 */
export const EXAMPLE_APPROVES = "The example approves with one tap, recorded as the example's."

/** The one button: ends the example, then opens account creation. */
export function CreateOwnAccount() {
  const { reload } = useSession()
  const go = useAction(async () => {
    beginSignOut()
    try { await api('POST', '/api/auth/example/end') } catch (e) { endSignOut(); throw e }
    await reload()
    navigate('/?start=new', true)
  })
  return (
    <>
      <Btn small tone="fill" busy={go.busy} onClick={() => void go.run()}>Create your own account</Btn>
      <Problem error={go.error} />
    </>
  )
}
