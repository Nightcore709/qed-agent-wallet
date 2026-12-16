/**
 * How each real-money route opens (register N-022; server/legal.ts): every capability in every jurisdiction of the
 * compliance research, closed unless a recorded licence or partner agreement covers it, with what each one needs in the
 * research's own words. Shown on the path to real money (/readiness), so the build never implies a permission it does not
 * hold. R17 H-CLEAR: it says how each route opens, never a count of what is closed; what QED's design leaves to the
 * household's bank (client money, deposits) is said as such. R17 H-PUBFIX (DELTA-H H-05): the foot says what each route needs
 * in plain words (routeNeeds), never the research's own words or its statuses; an operator reads those at GET /api/legal.
 * A table from 760 px; below that, one block per capability (a six-column table does not fit a phone).
 */
import { useData } from '../lib/core.ts'
import { Problem } from './kit.tsx'
import { useMoneyWords } from './money-mode.tsx'

interface Cell { jurisdiction: string; open: boolean; verdicts: string[]; missing: string; labels: string[] }
interface View { researched: string; status: string; jurisdictions: { id: string; name: string }[]; capabilities: { id: string; name: string; cells: Cell[] }[]; agreements: number; open: number; pairs: number }

const WORD: Record<string, string> = { P: 'partner', L: 'licence', C: 'counsel', X: 'your bank\'s', O: 'display only', build: 'architecture' }
/** What QED's design leaves to the household's bank (verdict X), said in place of the research's own words for it. */
const BANKS = 'By design, QED never holds client money or takes deposits: your bank does.'
const wordOf = (c: Cell): string => {
  const w = c.open ? 'open' : c.verdicts.map((v) => WORD[v] ?? v).join(' or ') || 'unknown'
  return w.charAt(0).toUpperCase() + w.slice(1)
}
const PARTNER = 'an agreement with a licensed partner', OWN = 'a licence or registration of QED\'s own', COUNSEL = 'or counsel\'s confirmation of how the law classifies it'
const first = (w: string): string => w.charAt(0).toUpperCase() + w.slice(1)
/** What one route needs, in plain words: from its kind (partner, licence, counsel, the bank's, display only, software), never a research status. */
export function routeNeeds(c: Pick<Cell, 'open' | 'verdicts'>): string {
  if (c.open) return 'Open under a recorded agreement.'
  const v = c.verdicts
  if (v.includes('X')) return BANKS
  if (v.includes('build')) return 'QED\'s own software, the same in every country.'
  const ways = [...(v.includes('L') ? [OWN] : []), ...(v.includes('P') ? [PARTNER] : [])]
  if (ways.length) return `${first(ways.join(', or '))}${v.includes('C') ? `, ${COUNSEL}` : ''}.`
  if (v.includes('C')) return 'Counsel\'s confirmation of how the law classifies it.'
  if (v.includes('O')) return 'Shown to its owner only, under the provider\'s terms.'
  return 'Counsel\'s confirmation of the route.'
}
const kindOf = (c: Cell): string => (c.open ? 'open' : c.verdicts.includes('X') ? 'none' : c.verdicts.includes('C') && !c.verdicts.includes('P') ? 'counsel' : c.verdicts.includes('L') && !c.verdicts.includes('P') ? 'licence' : 'partner')
const TITLE = 'How each route opens, by country'

/** A country code for the eye, its name for a screen reader. */
function Code({ id, name }: { id: string; name: string }) {
  return <><span aria-hidden="true">{id}</span><span className="sr">{name}</span></>
}

export function LegalRoutes() {
  const r = useData<View>('/api/legal')
  const modeWords = useMoneyWords() // R17 review: the money mode in the server's words, or none
  if (!r.data) return r.error ? <section className="panel lg-routes" aria-labelledby="lg-h"><h2 id="lg-h">{TITLE}</h2><Problem error={r.error} /></section> : null
  const v = r.data
  const nameOf = (id: string) => v.jurisdictions.find((j) => j.id === id)?.name ?? id
  return (
    <section className="panel lg-routes" aria-labelledby="lg-h">
      <div className="lg-head">
        <h2 id="lg-h">{TITLE}</h2>
        <p>In each country, each capability opens with an agreement with a licensed partner, or a licence of QED's own.{v.open ? ` Open now: ${v.open} of ${v.pairs}.` : modeWords ? ` Until then, each runs on ${modeWords.toLowerCase()}.` : ''}</p>
      </div>
      <div className="lg-scroll" role="region" aria-labelledby="lg-h" tabIndex={0}>
        <table className="ledger lg-table">
          <caption className="sr">What each real-money route needs, by capability and country</caption>
          <thead><tr><th scope="col">Capability</th>{v.jurisdictions.map((j) => <th key={j.id} scope="col"><Code id={j.id} name={j.name} /></th>)}</tr></thead>
          <tbody>
            {v.capabilities.map((c) => (
              <tr key={c.id}>
                <th scope="row">{c.name}</th>
                {c.cells.map((cell) => <td key={cell.jurisdiction}><span className={`lg-v ${kindOf(cell)}`}>{wordOf(cell)}</span></td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="lg-list" aria-labelledby="lg-h">
        {v.capabilities.map((c) => (
          <li key={c.id}>
            <h3>{c.name}</h3>
            <dl>{c.cells.map((cell) => <div key={cell.jurisdiction}><dt><Code id={cell.jurisdiction} name={nameOf(cell.jurisdiction)} /></dt><dd className={`lg-v ${kindOf(cell)}`}>{wordOf(cell)}</dd></div>)}</dl>
          </li>
        ))}
      </ul>
      <p className="lg-key"><b>Partner</b>: opens through a licensed partner, with counsel to confirm. <b>Licence</b>: opens with a licence or registration of QED's own. <b>Counsel</b>: opens once counsel confirms how the law classifies it. <b>Your bank's</b>: {BANKS}</p>
      <details className="lg-more">
        <summary>What each one needs</summary>
        <ul>
          {v.capabilities.map((c) => (
            <li key={c.id}><b>{c.name}</b>
              <ul>{c.cells.map((cell) => <li key={cell.jurisdiction}><span className="lg-j">{nameOf(cell.jurisdiction)}</span> {routeNeeds(cell)}</li>)}</ul>
            </li>
          ))}
        </ul>
      </details>
      <p className="lg-source">From QED's compliance research of {v.researched}: research, not legal advice.{v.agreements ? ` Partner agreements on record: ${v.agreements}.` : ''}</p>
    </section>
  )
}
