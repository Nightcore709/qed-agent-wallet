/**
 * About this version (/about): the revision and what practice money means, in three plain lines, with one quiet link to
 * the engineering record for reviewers (/readiness, whole and unchanged) and, behind one disclosure, what each source
 * label beside a figure means (R16: the one place for it). Reached from the bottom of the account menu only; it is not a
 * section of the product and carries no scores.
 */
import { useData } from '../lib/core.ts'
import { Link, Sources, useSession } from '../ui/kit.tsx'

export function AboutScreen() {
  const { session } = useSession()
  const r = useData<{ build?: { revision: string | null; dirty: boolean | null } }>('/api/readiness')
  const rev = r.data?.build?.revision
  return (
    <div className="more">
      <header className="page-head"><div><h1>About this version</h1><p>QED here runs on practice money, on a test chain.</p></div></header>
      <ul className="about-lines">
        <li><strong>No real money moves.</strong> The bank account is paper money and the wallet holds test tokens of no value.</li>
        <li><strong>Prices may be generated.</strong> {session.presentation ? 'Here they are generated on this installation, and each is labelled as such.' : 'Where a price is generated on this installation, it is labelled as such, with its source and time.'}</li>
        <li><strong>An AI suggestion moves nothing.</strong> Nothing happens until you sign it with your passkey.</li>
      </ul>
      <p className="small muted">Revision <span className="code">{rev ? rev.slice(0, 12) : r.error ? 'not known' : '…'}</span></p>
      <p className="small"><Link to="/readiness">Technical records for reviewers</Link></p>
      <Sources />
    </div>
  )
}
