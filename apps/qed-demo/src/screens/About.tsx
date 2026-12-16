/**
 * About this version (/about): what paper money means, in three plain lines, with one quiet link to
 * the path to real money (/readiness; R17 H-CLEAR) and, behind one disclosure, what each source
 * label beside a figure means (R16: the one place for it). Reached from the bottom of the account menu only; it is not a
 * section of the product and carries no scores.
 */
import { Link, Sources, useSession } from '../ui/kit.tsx'
import { useMoneyWords } from '../ui/money-mode.tsx'

export function AboutScreen() {
  const { session } = useSession()
  const modeWords = useMoneyWords() // R17 (ADR-1): the money mode's words, from the session; none in live
  return (
    <div className="more">
      <header className="page-head"><div><h1>About this version</h1><p>{modeWords ? `QED here runs on ${modeWords.toLowerCase()}, on a test chain.` : 'QED here runs on a test chain.'}</p></div></header>
      <ul className="about-lines">
        {modeWords ? <li><strong>No real money moves.</strong> The bank account is {modeWords.toLowerCase()} and the wallet holds test tokens of no value.</li> : null}
        <li><strong>Prices may be generated.</strong> {session.presentation ? 'Here they are generated on this installation, and each is labelled as such.' : 'Where a price is generated on this installation, it is labelled as such, with its source and time.'}</li>
        <li><strong>An AI suggestion moves nothing.</strong> Nothing happens until you approve it.</li>
      </ul>
      <p className="small"><Link to="/readiness">The path to real money</Link></p>
      <Sources />
    </div>
  )
}
