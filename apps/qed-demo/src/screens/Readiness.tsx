/**
 * The path to real money (/readiness; R7-088, R7-098; R17 H-CLEAR, the owner's final push of 14 Dec): the money mode
 * QED runs on today, what is built, and the steps that open real money (licensed partners, QED's own registrations where
 * its design needs one, an independent review, one route at a time), then the build and the release it derives from,
 * and where each route stands by country (LegalRoutes). Read from the server each time the page opens
 * (server/readiness.ts personReadiness). It never says "ready": nothing here moves real money, and the money mode is
 * named in the first sentence. The operator's whole record (every open risk, requirement and evidence run, and their
 * counts) stays with the operator's own readiness answer and console (server/readiness.ts); a person's page shows none of it.
 */
import { useData } from '../lib/core.ts'
import { Crumb, Link, Loading, Problem, useMasonry } from '../ui/kit.tsx'
import { LegalRoutes } from '../ui/legal-routes.tsx'
import { useMoneyWords } from '../ui/money-mode.tsx'

interface Point { title: string; says: string }
interface View {
  ready: boolean; says: string
  built: Point[]; steps: Point[]
}

/**
 * The first sentence: the money mode in the session's own words (server/mode.ts MODE_TABLE; none in live), then the server's
 * sentence. Paper and test money are named wherever they run.
 */
export const todayWords = (modeWords: string | null, says: string): string =>
  `${modeWords ? `QED runs on ${modeWords.toLowerCase()} today, with every money task working end to end.` : 'Every money task works end to end.'} ${says}`
/** The last step names the money mode a route runs on until its agreement is recorded. */
export const stepWords = (modeWords: string | null, x: Point): string =>
  x.title === 'One route at a time' && modeWords ? `${x.says} Until then it runs on ${modeWords.toLowerCase()}, labelled as such.` : x.says

export function ReadinessScreen() {
  const r = useData<View>('/api/readiness')
  const board = useMasonry()
  const modeWords = useMoneyWords()
  const head = <header className="page-head"><div><Crumb to="/about">About this version</Crumb><h1>The path to real money</h1><p>What QED does today, and the steps that open real money.</p></div></header>
  if (!r.data) return <div className="pr pr-rd">{head}{r.error ? <Problem error={r.error} /> : <div className="page-wait"><Loading what="Reading" /></div>}</div>
  const v = r.data
  return (
    <div className="pr pr-rd">
      {head}
      <section className="panel pr-rd-part" aria-labelledby="rd-today">
        <h2 id="rd-today" className="sr">Today</h2>
        <p className="pr-rd-why">{todayWords(modeWords, v.says)}</p>
      </section>

      <div className="pr-rd-board board" ref={board}>
        <section data-col={1} className="panel pr-rd-part" aria-labelledby="rd-built">
          <div className="pr-rd-head"><h2 id="rd-built">What QED does</h2></div>
          <ul className="pr-rd-rows">
            {v.built.map((x) => <li key={x.title}><p className="pr-rd-t">{x.title}</p><p className="pr-rd-d">{x.says}</p></li>)}
          </ul>
        </section>

        <section data-col={2} className="panel pr-rd-part" aria-labelledby="rd-steps">
          <div className="pr-rd-head"><h2 id="rd-steps">The next steps</h2></div>
          <ol className="pr-rd-rows">
            {v.steps.map((x, i) => <li key={x.title}><p className="pr-rd-t"><span aria-hidden="true">{i + 1}. </span>{x.title}</p><p className="pr-rd-d">{stepWords(modeWords, x)}</p></li>)}
          </ol>
        </section>

        <section data-col={2} className="panel pr-rd-part" aria-labelledby="rd-build">
          <div className="pr-rd-head"><h2 id="rd-build">This build</h2></div>
          <dl className="pr-rd-kv">
            <div><dt>Built from</dt><dd>An approved release. Its contracts and engines are copied unchanged and checked against that release's manifest when the vault service starts.</dd></div>
            <div><dt>The release's own record</dt><dd>Its transactions on the public test network, kept as historical evidence under <Link to="/evidence">Proof</Link>.</dd></div>
          </dl>
        </section>
      </div>
      <LegalRoutes />
    </div>
  )
}
