/**
 * My accounts (R16): the one place to see and manage a household's money and its figures. Level one: net worth, what you
 * have and what you owe, three figures in a row. Level two: what you have (bank, deposits, investments, money on its way,
 * other currencies, the wallet), what you owe (card, loans), and beside them the household's figures QED plans around
 * (salary, everyday spending, instalments), edited with the one editor that already existed (Safeguards.tsx HouseholdForm:
 * one set of rules decides what applies at once and what waits; a waiting change shows here with its cancel). Then the
 * balances by currency and the practice exchange desk (Abroad.tsx AccountsCurrencies). Protection settings are Protect's:
 * one link. Balances follow the records (a payment, a transfer, an instalment): they are not typed over.
 */
import { ChevronRight } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { fmt, useData } from '../lib/core.ts'
import { homeCurrency } from '../../shared/home-money.ts'
import type { MoneyView } from './Abroad.tsx'
import type { Home } from '../lib/types.ts'
import { haveTotal, oweTotal } from '../lib/sheet.ts'
import { useFeatures } from '../ui/closed.tsx'
import { Btn, Link, Loading, Problem } from '../ui/kit.tsx'
import { HouseholdForm, WaitingChange } from './Safeguards.tsx'
const AccountsCurrencies = lazy(() => import('./Abroad.tsx').then((m) => ({ default: m.AccountsCurrencies })))
const ByCurrency = lazy(() => import('./Abroad.tsx').then((m) => ({ default: m.ByCurrency })))

const MINUS = '−'
const owed = (paise: number): string => `${MINUS}${fmt.money(Math.abs(paise), true)}`

/** "USD 525.00" held, "USD 500.00" in the account: ", of which USD 500.00 is in your account and USD 25.00 is on its way abroad"; nothing when the two agree. */
function partsOf(held: string, inAccount: string | undefined): string {
  if (!inAccount) return ''
  const num = (t: string): number => Number(t.replace(/[^0-9.\-]/g, ''))
  const code = /^[A-Z]{3}/.exec(held)?.[0]
  const places = (/\.(\d+)$/.exec(held)?.[1] ?? '').length
  const diff = num(held) - num(inAccount)
  if (!code || !Number.isFinite(diff) || diff <= 0) return ''
  return `, of which ${inAccount} is in your account and ${code} ${diff.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })} is on its way abroad`
}

function Row({ name, what, value, quiet }: { name: React.ReactNode; what: string; value: string; quiet?: boolean }) {
  return <li className="acc-row"><span className="acc-what"><span className="n">{name}</span><span className="w">{what}</span></span><span className={`acc-val ${quiet ? 'quiet' : ''}`}>{value}</span></li>
}

export function AccountsScreen() {
  const features = useFeatures()
  const home = useData<Home>('/api/home', ['action', 'bill', 'profile', 'program', 'nav'])
  // money held in another currency is shown in its parts where its total is shown: what is in the account, and what is on its way
  const money = useData<MoneyView>(homeCurrency() === 'INR' ? '/api/money' : null)
  // the practice exchange desk opens in place, under the balances by currency; a link to #currencies or #exchange arrives with it open
  const [desk, setDesk] = useState(() => /^#(currencies|exchange)/.test(window.location.hash))
  const head = (
    <header className="page-head acc-head">
      <div>
        <h1>My accounts</h1>
        <p>What you have, what you owe and your household's figures.</p>
      </div>
    </header>
  )
  if (!home.data) return <div className="acc">{head}{home.error ? <Problem error={home.error} /> : <Loading what="Reading your accounts" />}</div>
  const h = home.data, o = h.overview, p = h.profile
  const day = (d: number): string => `${d}${d % 10 === 1 && d !== 11 ? 'st' : d % 10 === 2 && d !== 12 ? 'nd' : d % 10 === 3 && d !== 13 ? 'rd' : 'th'}`
  return (
    <div className="acc">
      {head}
      <WaitingChange />
      <dl className="panel acc-sum" aria-label={`Your position, practice money, as of ${fmt.time(o.asOf)}`}>
        <div><dt>Net worth</dt><dd>{o.netWorth < 0 ? owed(o.netWorth) : fmt.money(o.netWorth, true)}</dd><dd className="s">A home is not counted, only its loan</dd></div>
        <div><dt>You have</dt><dd>{fmt.money(haveTotal(o), true)}</dd><dd className="s">Practice money, {fmt.time(o.asOf)}</dd></div>
        <div><dt>You owe</dt><dd>{owed(oweTotal(o))}</dd><dd className="s">{o.loans > 0 ? `Instalments ${fmt.money(p.personalLoanEmi + p.homeLoanEmi, true)} a month, on the ${day(p.emiDay)}` : 'No loan on record'}</dd></div>
      </dl>
      <div className="acc-grid">
        {/* what you have beside what you owe, in one card: neither list is stretched to the other's length */}
        <section className="panel acc-books" aria-label="What you have and what you owe">
          <div className="acc-side">
            <div className="panel-head"><h2 id="acc-have">What you have</h2><Link to="/passbook" className="small">Every entry<ChevronRight aria-hidden="true" /></Link></div>
            <ul className="acc-list" aria-labelledby="acc-have">
              <Row name={<Link to="/activity">Bank account</Link>} what="Payments and transfers change it" value={fmt.money(o.bank, true)} />
              {o.deposits > 0 ? <Row name="Fixed deposit" what="At your bank" value={fmt.money(o.deposits, true)} /> : null}
              {o.holdings.length || o.holdingsValue > 0 ? <Row name={<Link to="/holdings">Investments</Link>} what={`${o.holdings.length} holding${o.holdings.length === 1 ? '' : 's'}`} value={fmt.money(o.holdingsValue, true)} /> : null}
              {o.inTransit > 0 ? <Row name={<Link to="/holdings#funds-waiting">With the fund house</Link>} what="Fund money on its way" value={fmt.money(o.inTransit, true)} /> : null}
              {o.setAside > 0 ? <Row name={<Link to="/save#goals">Set aside for goals</Link>} what="Only you can release it" value={fmt.money(o.setAside, true)} /> : null}
              {o.paymentsInProgress > 0 ? <Row name={<Link to="/activity">Payments in progress</Link>} what="Sent, not yet delivered; returned if one fails" value={fmt.money(o.paymentsInProgress, true)} /> : null}
              {o.taxCredit + (o.taxCollected ?? 0) > 0 ? <Row name="Tax already deducted" what="A credit against your tax" value={fmt.money(o.taxCredit + (o.taxCollected ?? 0), true)} /> : null}
              {(o.foreign?.lines ?? []).filter((l) => l.counted !== null).map((l) => <Row key={l.currency} name={<a href="#currencies">Money in another currency</a>} what={`${l.heldText}${partsOf(l.heldText, money.data?.balances.find((b) => b.currency === l.currency)?.text)}, at the reference rate`} value={fmt.money(l.counted!, true)} />)}
              {features.closed.includes('vault') ? null : <Row name={<Link to="/vault">Blockchain wallet</Link>} what="Test tokens: no value, not counted" value="Open" quiet />}
            </ul>
          </div>
          <div className="acc-side">
            <div className="panel-head"><h2 id="acc-owe">What you owe</h2></div>
            <ul className="acc-list" aria-labelledby="acc-owe">
              {o.card > 0 ? <Row name="Credit card" what="No minimum payment is asked here" value={owed(o.card)} /> : null}
              {o.loans > 0 ? <Row name="Loans" what="Home and personal, paid by instalment" value={owed(o.loans)} /> : null}
              {o.card <= 0 && o.loans <= 0 ? <Row name="Nothing owed" what="No card balance or loan" value="" quiet /> : null}
            </ul>
          </div>
        </section>

        {/* the household's figures: what they are for on the left, the one editor on the right */}
        <section className="panel acc-household" aria-labelledby="acc-hh-h">
          <div className="acc-hh-head">
            <h2 id="acc-hh-h">Your household's figures</h2>
            <p>What QED plans around: income, everyday spending and instalments.</p>
            <Link to="/safeguards#floor" className="small">Your floor, in Protect<ChevronRight aria-hidden="true" /></Link>
          </div>
          <HouseholdForm profile={p} onSaved={() => home.reload()} />
        </section>

        {homeCurrency() === 'INR' ? (
          <Suspense fallback={<section className="panel ccy acc-ccy" aria-busy="true"><p className="loading-line">Reading your balances in each currency…</p></section>}>
            {desk ? <div className="acc-ccy"><AccountsCurrencies /></div> : (
              <div className="acc-ccy">
                <div className="ccy-save" id="currencies"><ByCurrency variant="save" money={money.data ?? undefined} /></div>
                <p className="acc-desk"><Btn onClick={() => setDesk(true)}>Change money between currencies</Btn><span className="small muted">Practice exchange desk</span></p>
              </div>
            )}
          </Suspense>
        ) : null}
      </div>
    </div>
  )
}
