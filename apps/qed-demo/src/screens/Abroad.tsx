/**
 * Money in other currencies on the screens (R13 section 7; Meridian, DESIGN.md M4, M8, M10, M12).
 *
 * - Home and Save: the household's balances, each in its own currency at its own precision, and one total in rupees only
 *   with a priced conversion for every line: each line names its rate, the rate's kind and source, and when it was
 *   observed (server/fx.ts pricedTotal). A currency without a usable rate means no total, and says why.
 * - Save: the paper desk's executable quote (rate, spread, fee, expiry, source), approved with the passkey on the same
 *   sheet as every payment, filled once, with rate, spread and fee kept apart on the fill; and a goal in another currency.
 * - My accounts, for a home that is not the rupee (R17 FIX-X): the same desk, read from the exchange's own entry
 *   (GET /api/fx/exchange) and priced by server/exchange.ts, its figures in the home's money.
 * - Spend: a payee abroad, and a payment on a paper route with its quote, fee, value date and what the payee receives; a
 *   route QED does not offer is refused with the server's reason, never rerouted; a duplicate is held for confirmation.
 *
 * Every figure and every sentence about money comes from the server, which works in integer minor units; the screen
 * only places them. Paper only: no real money moves.
 */
import { Globe, Plus, Target } from 'lucide-react'
import { type FormEvent, type ReactNode, useEffect, useState } from 'react'
import { api, ApiError, fmt, useData } from '../lib/core.ts'
import { entryFormat } from '../lib/money-entry.ts'
import { ActionDoc, ApprovalSheet } from '../ui/instrument.tsx'
import { Btn, EmptyState, Field, Note, Problem, StateStamp, useAction } from '../ui/kit.tsx'
import { Suggest, SubmitRefusal, useRefusalFocus } from '../ui/form-check.tsx'
import { isPaperCurrency, nameWithCode } from '../../shared/currency.ts'

// ------------------------------------------------------------------------------------------------ what the server sends

interface Line { label: string; value: string; basis: string; note?: string }
interface Preview { approvalId: string; docHash: string; document: string; expiresAt: number; summary: string; lines: Line[]; warnings?: string[] }
interface Reference { midText: string; source: string; label: string }
interface Fill { fillId: string; duplicate: boolean; sellText: string; buyText: string; rate: string; spreadBps: number; spreadText: string; feeText: string; reference: Reference & { base: string }; filledAt: number; bankText: string; bankWay: 'out' | 'in' }
interface PricedLine { currency: string; balanceText: string; rate: string | null; source: string | null; label: string | null; observedText: string | null; valueText: string | null }
interface FxGoal { id: string; name: string; currency: string; currencyName: string; targetText: string; byText: string; heldText: string; leftText: string; progressPermille: number; monthsLeft: number; perMonthText: string; status: 'reached' | 'date-passed' | 'on-the-way'; words: string
  leftInRupees: { text: string; rate: string; source: string; label: string; observedText: string } | null; perMonthInRupees: { text: string } | null }
export interface MoneyView {
  zone: string; zoneLabel: string; jurisdiction: string; atText: string
  currencies: { code: string; name: string; minorUnit: number; precisionSource?: string; rateUnavailable?: string | null; rateUnavailableShort?: string | null }[]
  balances: { currency: string; name: string; minorUnit: number; precisionSource?: string; minor: string; text: string; availableText: string }[]
  total: { text: string | null; why: string | null; rule: string; lines: PricedLine[] }
  desk: { name: string; feeText: string; spreadBps: Record<string, number>; words: string; ttlSeconds: number; rounding: string }
  lrs: { usedText: string; leftText: string; ceilingText: string; fyStartText: string; source: string; url: string; label: string; heldNote: string }
  fills: Fill[]
  goals: FxGoal[]
}
interface Payee { id: string; name: string; country: string; countryName: string; currency: string; scheme: string; account: string }
interface Route { id: string; name: string; currency: string; countries: { code: string; name: string }[]; feeText: string; valueDays: number; cutoff: string; calendar: string; calendarWords: string }
interface Payment {
  id: string; duplicateOf: string | null; state: 'in_transit' | 'credited'; stateWords: string; finality: string
  payee: { name: string; countryName: string; account: string }; route: { name: string; calendar: string; calendarWords: string }
  purposeWords: string; amountText: string; fundedFrom: string; debitText: string; feeText: string; tcsText: string | null; tcsWhy: string | null
  rate: string | null; spreadBps: number | null; spreadText: string | null; reference: Reference | null
  sentText: string; valueDateText: string; creditedText: string | null; reconciliation: { state: 'reconciled' | 'break'; checks: string[]; breaks: string[] }
}
interface AbroadView { payees: Payee[]; countries: { code: string; name: string; scheme: 'iban' | 'aba' | 'bic-account'; ibanNote?: string }[]; routes: Route[]; purposes: { id: string; words: string }[]; refusedPurposes: { id: string; why: string }[]; payments: Payment[]; tcs: { computed: boolean; why: string }; duplicateWindowHours: number }

const KIND_WORDS: Record<string, string> = { historical: 'recorded reference', synthetic: 'synthetic reference', observation: 'reference', fixture: 'test reference' }
const kindWords = (label: string | null): string => (label ? KIND_WORDS[label] ?? `${label} reference` : '')
/**
 * An amount typed as text for the server to read (it works in the currency's own minor units), with the currency's sign
 * standing in the field as it does in MoneyInput (R14 layout rule L4): never a bare field whose currency is only in its label.
 */
function Amount({ currency, children }: { currency: string; children: ReactNode }) {
  const sign = entryFormat(currency).sign
  return <div className="money" data-sign={sign} data-sign-len={sign.length > 1 ? 'code' : 'one'} data-currency={currency}>{children}</div>
}
const pending = (p: Preview | null) => (p ? { approvalId: p.approvalId, docHash: p.docHash, expiresAt: p.expiresAt, requiresStepUp: true } : null)

// ------------------------------------------------------------------------------------------------ balances by currency

/**
 * Each currency apart, and one total only with a priced conversion: the total names every rate, its kind, its source and
 * when it was observed (Home: holdings by currency; Save: balances by currency).
 */
export function ByCurrency({ variant, money }: { variant: 'home' | 'save'; money?: MoneyView | null }) {
  const own = useData<MoneyView>(money === undefined ? '/api/money' : null)
  const m = money ?? own.data
  const id = `ccy-${variant}-h`
  if (!m) return <section data-col={variant === 'home' ? 'auto' : '2'} className="panel ccy" aria-labelledby={id} aria-busy={!own.error}><div className="panel-head"><h2 id={id}>{variant === 'home' ? 'Holdings by currency' : 'Balances by currency'}</h2></div>{own.error ? <Problem error={own.error} /> : <p className="loading-line">Reading your balances…</p>}</section>
  const foreign = m.balances.filter((b) => b.currency !== 'INR')
  return (
    <section data-col={variant === 'home' ? 'auto' : '2'} className="panel ccy" aria-labelledby={id} data-testid={`by-currency-${variant}`}>
      <div className="panel-head"><h2 id={id}>{variant === 'home' ? 'Holdings by currency' : 'Balances by currency'}</h2><p>At the paper bank, each in its own currency</p></div>
      {/* R14: where the panel is wide (Save), the total leads on the left and each currency's row runs beside it */}
      <div className="ccy-body"><div className="ccy-lead">
      {m.total.text
        ? <p className="ccy-total"><span className="ccy-total-k">{foreign.length ? 'All of it in rupees, at the reference rates below' : 'In rupees'}</span><span className="ccy-total-v" data-testid="ccy-total">{foreign.length ? `about ${m.total.text}` : m.total.text}</span></p>
        : <Note tone="wait" title="No total in rupees">{m.total.why}</Note>}
      </div><div className="ccy-rows">
      <ul className="ccy-list">
        {m.balances.map((b) => {
          const line = m.total.lines.find((l) => l.currency === b.currency)
          return (
            <li key={b.currency} className="ccy-row" data-currency={b.currency}>
              <span className="ccy-code">{b.currency}</span>
              <span className="ccy-name">{b.name}<small>{b.minorUnit === 0 ? 'No decimal places' : `${b.minorUnit} decimal places`} ({b.precisionSource ?? 'ISO 4217'})</small></span>
              <span className="ccy-bal">{b.text}</span>
              {b.currency !== 'INR' ? <span className="ccy-val">{line?.rate ? <>{line.valueText} at ₹{line.rate} per {b.currency}<small>{kindWords(line.label)}, observed {line.observedText}</small></> : <small>{m.currencies.find((c) => c.code === b.currency)?.rateUnavailableShort ?? 'No usable rate: not counted in a total'}</small>}</span> : null}
            </li>
          )
        })}
      </ul>
      {foreign.length ? <p className="small muted ccy-rule">{m.total.rule}</p> : <p className="small muted ccy-rule">You hold rupees only. Change some into another currency here, or pay someone abroad under Spend.</p>}
      {foreign.length ? <details className="disclose ccy-src"><summary>Where each rate comes from</summary><ul>{m.total.lines.filter((l) => l.source).map((l) => <li key={l.currency}><b>{l.currency}</b>: {l.source}</li>)}</ul></details> : null}
      </div></div>
    </section>
  )
}

// ------------------------------------------------------------------------------------------------ the paper desk (Save)

/** What the conversion moved on the bank account, as the sheet's "You pay" or "You receive" stated it: the fee in it (R17 G-FX, W-09). */
function BankLine({ f }: { f: { bankText: string; bankWay: 'out' | 'in' } }) {
  return f.bankWay === 'in'
    ? <div><dt>Into your bank</dt><dd>{f.bankText}<small>What reached your bank account, after the fee</small></dd></div>
    : <div><dt>From your bank</dt><dd>{f.bankText}<small>What left your bank account, the fee included</small></dd></div>
}

/** Rate, spread and fee kept apart, as the fill records them (R7-038). */
function FillCard({ f }: { f: Fill }) {
  return (
    <article className="fx-fill" aria-label="The conversion">
      <div className="fx-fill-head"><StateStamp state="done" /><span>{f.sellText} changed into <b>{f.buyText}</b></span></div>
      <dl className="fx-facts">
        <div><dt>Filled at</dt><dd>₹{f.rate} per {f.reference.base.replace(/^[a-z0-9]+:/, '')}<small>The quote's executable rate, as approved</small></dd></div>
        <div><dt>Reference</dt><dd>₹{f.reference.midText}<small>{kindWords(f.reference.label)}: {f.reference.source}. Nobody can trade at it.</small></dd></div>
        <div><dt>Spread</dt><dd>{(f.spreadBps / 100).toFixed(2)}%<small>The paper desk's own modelled spread: cost {f.spreadText} against the reference</small></dd></div>
        <div><dt>Fee</dt><dd>{f.feeText}<small>Charged apart from the rate</small></dd></div>
        <BankLine f={f} />
      </dl>
    </article>
  )
}

/** R17 G-FORMS2: what "Get a quote" says, beside the field and by the button, when it is pressed with no amount. */
const AMOUNT_NEEDED = 'Enter the amount to change.'
const amountRefusal = (code: string): string => `No quote was asked for. Enter the amount in ${code}: the field is marked above.`

function Convert({ m, onDone }: { m: MoneyView; onDone: () => void }) {
  const held = m.balances.filter((b) => b.currency !== 'INR' && b.minor !== '0').map((b) => b.currency)
  const [sell, setSell] = useState('INR')
  const [buy, setBuy] = useState('USD')
  const [fixed, setFixed] = useState<'buy' | 'sell'>('buy')
  const [amount, setAmount] = useState('')
  const [pv, setPv] = useState<Preview | null>(null)
  const [done, setDone] = useState<Fill | null>(null)
  const buyChoices = sell === 'INR' ? m.currencies.filter((c) => c.code !== 'INR') : m.currencies.filter((c) => c.code === 'INR')
  const target = buyChoices.some((c) => c.code === buy) ? buy : buyChoices[0]!.code
  const amountIn = fixed === 'buy' ? target : sell
  const unit = m.currencies.find((c) => c.code === amountIn)?.minorUnit ?? 2
  const quote = useAction(async () => { setDone(null); setPv(await api<Preview>('POST', '/api/fx/quote', { sell, buy: target, amount, fixed })) })
  // R17 G-FORMS2: "Get a quote" is never disabled without a reason: pressed with no amount, it says why by the button and beside
  // the field, and focus moves to the field
  const [formRef, refuse] = useRefusalFocus<HTMLFormElement>()
  const [asked, setAsked] = useState(false)
  const noAmount = asked && !amount.trim()
  const submit = (e: FormEvent) => { e.preventDefault(); if (!amount.trim()) { setAsked(true); refuse(); return } void quote.run() }
  return (
    <section data-col="1" className="panel fx-desk" aria-labelledby="fx-h">
      <div className="panel-head"><h2 id="fx-h">Change money between currencies</h2><p>{m.desk.name}: an executable quote for {m.desk.ttlSeconds} seconds</p></div>
      <form ref={formRef} className="fx-form" onSubmit={submit} aria-describedby="fx-rule">
        <div className="form-grid cols-2 fields fx-fields">
        <Field label="From">{(p) => <select {...p} className="input" value={sell} onChange={(e) => { setSell(e.target.value); if (e.target.value !== 'INR') setBuy('INR'); else if (buy === 'INR') setBuy('USD') }}>
          <option value="INR">Rupees (INR)</option>{held.map((c) => <option key={c} value={c}>{m.currencies.find((x) => x.code === c)?.name} ({c})</option>)}
        </select>}</Field>
        <Field label="Into">{(p) => <select {...p} className="input" value={target} onChange={(e) => setBuy(e.target.value)}>{buyChoices.map((c) => <option key={c.code} value={c.code}>{c.name} ({c.code})</option>)}</select>}</Field>
        {m.currencies.find((c) => c.code === (sell === 'INR' ? target : sell))?.rateUnavailable ? <p className="small muted fx-norate" role="note" data-testid="fx-no-rate">{m.currencies.find((c) => c.code === (sell === 'INR' ? target : sell))?.rateUnavailable}</p> : null}
        <div className="field"><span className="legend" id="fx-fixed-l">The amount is what you</span>
          <div className="seg fill" role="group" aria-labelledby="fx-fixed-l">
            <button type="button" aria-pressed={fixed === 'buy'} onClick={() => setFixed('buy')}>Receive</button>
            <button type="button" aria-pressed={fixed === 'sell'} onClick={() => setFixed('sell')}>Pay</button>
          </div>
        </div>
        <Field label={`Amount in ${amountIn}`} hint={`${amountIn} has ${unit === 0 ? 'no decimal places' : `${unit} decimal places`} (${m.currencies.find((c) => c.code === amountIn)?.precisionSource ?? 'ISO 4217'})`} error={noAmount ? AMOUNT_NEEDED : quote.error?.fields.amount}>{(p) => <Amount currency={amountIn}><input {...p} className="input" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} /></Amount>}</Field>
        </div>
        <div className="fx-go"><Btn tone="fill" type="submit" busy={quote.busy}>Get a quote</Btn>
          <SubmitRefusal>{noAmount ? amountRefusal(amountIn) : ''}</SubmitRefusal>
          <p className="small muted" id="fx-rule">Spread {(m.desk.spreadBps[target === 'INR' ? sell : target] ?? 0) / 100}% over the reference (the paper desk's own modelled spread), fee {m.desk.feeText}, each shown apart.{sell === 'INR' ? ' Rupees changed count towards the Liberalised Remittance Scheme at once.' : ''}</p></div>
      </form>
      {quote.error && !quote.error.fields.amount ? <Problem error={quote.error} /> : null}
      {done ? <FillCard f={done} /> : null}
      <details className="disclose fx-more"><summary>How the rate is rounded, the desk's spread, and what counts towards the scheme</summary>
        <p>{m.desk.rounding}</p>
        <p>{m.desk.words}</p>
        <p data-testid="lrs-held-note">Liberalised Remittance Scheme: {m.lrs.heldNote}</p>
      </details>
      {m.fills.length ? <details className="disclose fx-past"><summary>Conversions so far ({m.fills.length})</summary><ul>{m.fills.map((f) => <li key={f.fillId}><span>{f.sellText} into <b>{f.buyText}</b></span><span>at ₹{f.rate}, spread {(f.spreadBps / 100).toFixed(2)}%, fee {f.feeText}</span><span className="faint">{fmt.dayTime(f.filledAt)}</span></li>)}</ul></details> : null}
      <ApprovalSheet approval={pending(pv)} title="Approve this conversion" action="Approve and convert" onClose={() => setPv(null)}
        onApproved={async (approvalId) => { const f = await api<Fill>('POST', '/api/fx/convert', { approvalId }); setPv(null); setDone(f); setAmount(''); onDone() }}>
        {pv ? <ActionDoc summary={pv.summary} lines={pv.lines} warnings={pv.warnings ?? []} document={pv.document} /> : null}
      </ApprovalSheet>
    </section>
  )
}

// ------------------------------------------------------------------------------------------------ a goal in another currency (Save)

function FxGoals({ m, onChanged }: { m: MoneyView; onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const [g, setG] = useState({ name: '', currency: 'JPY', target: '', by: '' })
  const add = useAction(async () => { await api('POST', '/api/fx/goals', g); setOpen(false); setG({ name: '', currency: 'JPY', target: '', by: '' }); onChanged() })
  const remove = useAction(async (id: string) => { await api('POST', `/api/fx/goals/${id}/remove`); onChanged() })
  const unit = m.currencies.find((c) => c.code === g.currency)?.minorUnit ?? 2
  const E = (k: string) => add.error?.fields[k]
  return (
    <section data-col="2" className="panel fx-goals" aria-labelledby="fxg-h">
      {/* R14: with goals listed, the way to add another is in the heading's row (as Saving for goals has it), never a
          button alone on a row under the list */}
      <div className="panel-head fxg-head"><div><h2 id="fxg-h">A goal in another currency</h2><p>Counted from your balance in that currency</p></div>
        {m.goals.length && !open ? <Btn small onClick={() => setOpen(true)}><Plus aria-hidden="true" />Add a goal in another currency</Btn> : null}</div>
      {m.goals.length === 0 && !open ? <EmptyState across compact icon={<Target />} title="No goal in another currency yet" action={<Btn onClick={() => setOpen(true)}><Plus aria-hidden="true" />Add a goal in another currency</Btn>}>A goal in rupees is set up under Saving for a goal.</EmptyState> : m.goals.length === 0 ? null : (
        <ul className="fxg-list">
          {m.goals.map((x) => (
            <li key={x.id} className="fxg" data-currency={x.currency}>
              <div className="fxg-lead">
              <div className="fxg-top"><b>{x.name}</b><span>{x.targetText} by {x.byText}</span></div>
              <div className="fxg-bar" aria-hidden="true"><i style={{ width: `${x.progressPermille / 10}%` }} /></div>
              <p className="fxg-fig"><b>{x.heldText}</b> held of {x.targetText} ({(x.progressPermille / 10).toFixed(1)}%){x.status === 'reached' ? '. Reached.' : x.status === 'date-passed' ? '. The date has passed.' : ''}</p>
              <Btn small onClick={() => void remove.run(x.id)} busy={remove.busy}>Stop this goal<span className="sr">: {x.name}</span></Btn>
              </div>
              <div className="fxg-says">
              {x.status === 'on-the-way' ? <p className="small">{x.leftText} left: {x.perMonthText} a month over {x.monthsLeft} month{x.monthsLeft === 1 ? '' : 's'}{x.leftInRupees ? <>; about {x.leftInRupees.text} in rupees{x.perMonthInRupees ? ` (about ${x.perMonthInRupees.text} a month)` : ''} at ₹{x.leftInRupees.rate} per {x.currency}, a {kindWords(x.leftInRupees.label)} observed {x.leftInRupees.observedText}</> : null}.</p> : null}
              <p className="small faint">{x.words}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
      {remove.error ? <Problem error={remove.error} /> : null}
      {open ? (
        <form className="fxg-form" onSubmit={(e) => { e.preventDefault(); void add.run() }}>
          <div className="form-grid cols-2 fields fxg-fields">
          <Field label="What it is for" error={E('name')}>{(p) => <input {...p} className="input" value={g.name} onChange={(e) => setG({ ...g, name: e.target.value })} />}</Field>
          <Field label="Currency" error={E('currency')}>{(p) => <select {...p} className="input" value={g.currency} onChange={(e) => setG({ ...g, currency: e.target.value })}>{m.currencies.filter((c) => c.code !== 'INR').map((c) => <option key={c.code} value={c.code}>{c.name} ({c.code})</option>)}</select>}</Field>
          <Field label={`Target in ${g.currency}`} hint={`${unit === 0 ? 'No decimal places' : `${unit} decimal places`} (ISO 4217)`} error={E('target')}>{(p) => <Amount currency={g.currency}><input {...p} className="input" inputMode="decimal" value={g.target} onChange={(e) => setG({ ...g, target: e.target.value })} /></Amount>}</Field>
          <Field label="By" error={E('by')}>{(p) => <input {...p} className="input" type="date" value={g.by} onChange={(e) => setG({ ...g, by: e.target.value })} />}</Field>
          </div>
          <div className="fxg-acts"><Btn tone="fill" type="submit" busy={add.busy}>Add the goal</Btn><Btn onClick={() => setOpen(false)}>Not now</Btn></div>
          {add.error && !Object.keys(add.error.fields).length ? <Problem error={add.error} /> : null}
        </form>
      ) : null}
    </section>
  )
}

/** My accounts' part (Accounts.tsx): balances by currency and the paper desk that changes money between them. A goal in another currency stays on Save. */
export function AccountsCurrencies({ onConverted }: { onConverted?: () => void } = {}) {
  const m = useData<MoneyView>('/api/money')
  if (!m.data) return <section className="panel ccy" aria-busy={!m.error}>{m.error ? <Problem error={m.error} /> : <p className="loading-line">Reading your balances in each currency…</p>}</section>
  return (
    <div className="ccy-save" id="currencies">
      <ByCurrency variant="save" money={m.data} />
      <Convert m={m.data} onDone={() => { m.reload(); onConverted?.() }} />
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ the exchange for every other home (R17)

/** The exchange's entry for a household whose home is not the rupee (GET /api/fx/exchange; server/exchange.ts exchangeDeskView). */
interface ExchangePair { other: string; name: string; spreadBps: number; closed: string | null; freeText: string | null }
/** What the household holds in another currency, as its net position counts it (server/valuation.ts foreignInNet). */
interface HeldLine { currency: string; name: string; text: string; valueText: string | null; rateText: string | null; why: string | null }
interface ExchangeEntry { home: string; name: string; feeText: string; ttlSeconds: number; rounding: string; words: string; pairs: ExchangePair[]; held?: HeldLine[] }
/** The exchange's fill (server/exchange.ts ExchangeFill): the cost from the reference in percent and in the home's money, the fee apart. */
interface ExchangeFill { fillId: string; duplicate: boolean; sellText: string; buyText: string; rate: string; spreadBps: number; spreadText: string; costPercentText: string; feeText: string; reference: Reference & { base: string }; filledAt: number; bankText: string; bankWay: 'out' | 'in' }
const named = (c: string): string => (isPaperCurrency(c) ? nameWithCode(c) : c)

/** The fill, in the home's money: the rate, the reference, the full cost from it and the fee, each apart, as the sheet showed them. */
function ExchangeFillCard({ f, home }: { f: ExchangeFill; home: string }) {
  const other = f.reference.base.replace(/^[a-z0-9]+:/, '')
  return (
    <article className="fx-fill" aria-label="The conversion">
      <div className="fx-fill-head"><StateStamp state="done" /><span>{f.sellText} changed into <b>{f.buyText}</b></span></div>
      <dl className="fx-facts">
        <div><dt>Filled at</dt><dd>{home} {f.rate} per {other}<small>The quote's executable rate, as approved</small></dd></div>
        <div><dt>Reference</dt><dd>{home} {f.reference.midText}<small>{f.reference.source}. Nobody can trade at it.</small></dd></div>
        <div><dt>Cost from the reference</dt><dd>{f.costPercentText} ({f.spreadText})<small>The end of the reference used and the desk's spread of {(f.spreadBps / 100).toFixed(2)}%, apart from the fee</small></dd></div>
        <div><dt>Fee</dt><dd>{f.feeText}<small>Charged apart from the rate</small></dd></div>
        <BankLine f={f} />
      </dl>
    </article>
  )
}

/**
 * The exchange for a household whose home is not the rupee (R17 FIX-X; docs/handoff/r17/exchange-interface.md): the rupee desk's form,
 * read from the exchange's own entry and priced by server/exchange.ts. It changes the home currency and one other, never two others,
 * and every conversion is approved with the passkey on the sheet the rupee desk uses.
 */
function Exchange({ e, onDone }: { e: ExchangeEntry; onDone: () => void }) {
  const home = e.home
  const pairOf = (c: string): ExchangePair | undefined => e.pairs.find((p) => p.other === c)
  const held = e.pairs.filter((p) => p.freeText !== null).map((p) => p.other)
  const [sell, setSell] = useState(home)
  // first a pair that can be priced now: the dollar, else the euro (a dollar home has no dollar pair), else the first open one, the
  // rupee last, so that a household whose home is not the rupee is not shown rupees before it asks for them
  const [buy, setBuy] = useState(() => ['USD', 'EUR', ...e.pairs.map((p) => p.other).filter((c) => c !== 'INR'), 'INR'].find((c) => pairOf(c)?.closed === null) ?? e.pairs[0]?.other ?? home)
  const [fixed, setFixed] = useState<'buy' | 'sell'>('buy')
  const [amount, setAmount] = useState('')
  const [pv, setPv] = useState<Preview | null>(null)
  const [done, setDone] = useState<ExchangeFill | null>(null)
  const from = sell === home || held.includes(sell) ? sell : home
  const buyChoices = from === home ? e.pairs.map((p) => p.other) : [home]
  const target = buyChoices.includes(buy) ? buy : buyChoices[0]!
  const pair = pairOf(from === home ? target : from)
  const amountIn = fixed === 'buy' ? target : from
  const places = entryFormat(amountIn).places
  const quote = useAction(async () => { setDone(null); setPv(await api<Preview>('POST', '/api/fx/quote', { sell: from, buy: target, amount, fixed })) })
  // R17 G-FORMS2: as the rupee desk: never disabled without a reason by the button
  const [formRef, refuse] = useRefusalFocus<HTMLFormElement>()
  const [asked, setAsked] = useState(false)
  const noAmount = asked && !amount.trim()
  const submit = (ev: FormEvent) => { ev.preventDefault(); if (!amount.trim()) { setAsked(true); refuse(); return } void quote.run() }
  return (
    <section data-col="1" className="panel fx-desk" aria-labelledby="fx-h">
      <div className="panel-head"><h2 id="fx-h">Change money between currencies</h2><p>{e.name}: an executable quote for {e.ttlSeconds} seconds</p></div>
      <form ref={formRef} className="fx-form" onSubmit={submit} aria-describedby="fx-rule">
        <div className="form-grid cols-2 fields fx-fields">
        <Field label="From">{(p) => <select {...p} className="input" value={from} onChange={(ev) => { setSell(ev.target.value); if (ev.target.value !== home) setBuy(home) }}>
          {[home, ...held].map((c) => <option key={c} value={c}>{named(c)}</option>)}
        </select>}</Field>
        <Field label="Into">{(p) => <select {...p} className="input" value={target} onChange={(ev) => setBuy(ev.target.value)}>{buyChoices.map((c) => <option key={c} value={c}>{named(c)}</option>)}</select>}</Field>
        {pair?.closed ? <p className="small muted fx-norate" role="note" data-testid="fx-no-rate">{pair.closed}</p> : null}
        <div className="field"><span className="legend" id="fx-fixed-l">The amount is what you</span>
          <div className="seg fill" role="group" aria-labelledby="fx-fixed-l">
            <button type="button" aria-pressed={fixed === 'buy'} onClick={() => setFixed('buy')}>Receive</button>
            <button type="button" aria-pressed={fixed === 'sell'} onClick={() => setFixed('sell')}>Pay</button>
          </div>
        </div>
        <Field label={`Amount in ${amountIn}`} hint={`${amountIn} has ${places === 0 ? 'no decimal places' : `${places} decimal places`}`} error={noAmount ? AMOUNT_NEEDED : quote.error?.fields.amount}>{(p) => <Amount currency={amountIn}><input {...p} className="input" inputMode="decimal" autoComplete="off" value={amount} onChange={(ev) => setAmount(ev.target.value)} /></Amount>}</Field>
        </div>
        <div className="fx-go"><Btn tone="fill" type="submit" busy={quote.busy}>Get a quote</Btn>
          <SubmitRefusal>{noAmount ? amountRefusal(amountIn) : ''}</SubmitRefusal>
          <p className="small muted" id="fx-rule">Spread {(pair?.spreadBps ?? 0) / 100}% over the end of the reference range that is against you (the paper desk's own modelled spread), fee {e.feeText}, each shown apart.{from === 'INR' ? ' Rupees changed count towards the Liberalised Remittance Scheme at once.' : ''}</p></div>
      </form>
      {quote.error && !quote.error.fields.amount ? <Problem error={quote.error} /> : null}
      {done ? <ExchangeFillCard f={done} home={home} /> : null}
      <details className="disclose fx-more"><summary>How the rate is rounded, and the desk's spread</summary>
        <p>{e.rounding}</p>
        <p>{e.words}</p>
      </details>
      <ApprovalSheet approval={pending(pv)} title="Approve this conversion" action="Approve and convert" onClose={() => setPv(null)}
        onApproved={async (approvalId) => { const f = await api<ExchangeFill>('POST', '/api/fx/convert', { approvalId }); setPv(null); setDone(f); setAmount(''); onDone() }}>
        {pv ? <ActionDoc summary={pv.summary} lines={pv.lines} warnings={pv.warnings ?? []} document={pv.document} /> : null}
      </ApprovalSheet>
    </section>
  )
}

/** My accounts' part for a household whose home is not the rupee (Accounts.tsx): the exchange, from its own entry. */
export function AccountsExchange({ onConverted }: { onConverted?: () => void } = {}) {
  const x = useData<{ exchange: ExchangeEntry | null }>('/api/fx/exchange')
  if (!x.data) return <section className="panel ccy" aria-busy={!x.error}>{x.error ? <Problem error={x.error} /> : <p className="loading-line">Reading the exchange desk…</p>}</section>
  if (!x.data.exchange) return null
  const e = x.data.exchange, held = e.held ?? []
  return (
    <div className="ccy-save" id="currencies">
      {/* R17 G-RATES (W-17): money held in another currency is listed, with what it is worth at the reference; before, it was nowhere on the page */}
      {held.length ? (
        <section className="panel ccy" aria-labelledby="ccy-held-h" data-testid="by-currency-held">
          <div className="panel-head"><h2 id="ccy-held-h">Balances by currency</h2><p>At the paper bank, each in its own currency</p></div>
          <ul className="ccy-list">
            {held.map((b) => (
              <li key={b.currency} className="ccy-row" data-currency={b.currency}>
                <span className="ccy-code">{b.currency}</span>
                <span className="ccy-name">{b.name}</span>
                <span className="ccy-bal">{b.text}</span>
                <span className="ccy-val">{b.valueText ? <>about {b.valueText}<small>at the reference rate of {b.rateText} {e.home} per {b.currency}; not a price anyone can trade at</small></> : <small>Held and shown as it is; not counted in your net worth: {b.why}.</small>}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <Exchange e={e} onDone={() => { x.reload(); onConverted?.() }} />
    </div>
  )
}

/** Save's part (R15 final): a goal in another currency. The balances by currency and the paper desk are on My accounts. */
export function SaveInCurrencies() {
  const m = useData<MoneyView>('/api/money')
  if (!m.data) return <section className="panel ccy" aria-busy={!m.error}>{m.error ? <Problem error={m.error} /> : <p className="loading-line">Reading your goals in other currencies…</p>}</section>
  return (
    <div className="ccy-save" id="currencies">
      <FxGoals m={m.data} onChanged={() => m.reload()} />
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ payments abroad (Spend)

/** R17 I-MINOR: the form starts empty. The United States and dollars are only QED's suggestion (when QED offers them), beside the fields. */
export function abroadStart(v: { countries: { code: string }[]; routes: { currency: string }[] }) {
  return {
    form: { name: '', country: '', currency: '', account: '', routing: '', bank: '' },
    suggest: { country: v.countries.some((c) => c.code === 'US') ? 'US' : null, currency: v.routes.some((r) => r.currency === 'USD') ? 'USD' : null },
  }
}

function AddAbroadPayee({ v, onAdded, onClose }: { v: AbroadView; onAdded: (id: string) => void; onClose: () => void }) {
  const start = abroadStart(v)
  const [f, setF] = useState(start.form)
  const scheme = v.countries.find((c) => c.code === f.country)?.scheme ?? 'iban'
  const [checked, setChecked] = useState(false)
  const add = useAction(async () => { const p = await api<{ id: string }>('POST', '/api/abroad/payees', { name: f.name, country: f.country, currency: f.currency, account: f.account, ...(scheme === 'aba' ? { routing: f.routing } : {}), ...(scheme === 'bic-account' ? { bank: f.bank } : {}), ...(checked ? { confirmLookalike: true } : {}) }); onAdded(p.id) })
  // a payee that looks like one the owner already pays: the server's words, and the owner's confirmation that they checked
  const look = add.error?.code === 'lookalike' ? add.error : null
  const E = (k: string) => add.error?.fields[k]
  return (
    <form className="ab-add" onSubmit={(e) => { e.preventDefault(); void add.run() }} aria-label="Add a payee abroad">
      <div className="ab-add-head"><h3>Add a payee abroad</h3><Btn small tone="quiet" onClick={onClose}>Not now</Btn></div>
      <div className="form-grid cols-2 fields ab-add-fields">
      <Field label="Payee's name" error={E('name')}>{(p) => <input {...p} className="input" autoComplete="off" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
      <Field label="Country" error={E('country')}>{(p) => <><select {...p} className="input" value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })}><option value="">Choose a country</option>{v.countries.map((c) => <option key={c.code} value={c.code}>{c.name.replace(/^the /, '').replace(/^./, (x) => x.toUpperCase())}</option>)}</select>{start.suggest.country && f.country !== start.suggest.country ? <Suggest what="QED's suggested place, the United States" onUse={() => setF({ ...f, country: start.suggest.country! })}>QED suggests the United States.</Suggest> : null}</>}</Field>
      <Field label="Currency they receive" error={E('currency')}>{(p) => <><select {...p} className="input" value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}><option value="">Choose a currency</option>{[...new Set(v.routes.map((r) => r.currency))].map((c) => <option key={c} value={c}>{c}</option>)}</select>{start.suggest.currency && f.currency !== start.suggest.currency ? <Suggest what="QED's suggested money, US dollars" onUse={() => setF({ ...f, currency: start.suggest.currency! })}>QED suggests USD.</Suggest> : null}</>}</Field>
      {scheme === 'aba' ? <Field label="Routing number" hint="Nine digits; its checksum is checked" error={E('routing')}>{(p) => <input {...p} className="input" inputMode="numeric" autoComplete="off" value={f.routing} onChange={(e) => setF({ ...f, routing: e.target.value })} />}</Field> : null}
      {scheme === 'bic-account' ? <Field label="Bank's BIC" hint="8 or 11 characters; its country is checked" error={E('bank')}>{(p) => <input {...p} className="input" autoComplete="off" value={f.bank} onChange={(e) => setF({ ...f, bank: e.target.value })} />}</Field> : null}
      <Field label={scheme === 'iban' ? 'IBAN' : 'Account number'} hint={scheme === 'iban' ? `Its check digits, country, length and layout are checked. ${v.countries.find((c) => c.code === f.country)?.ibanNote ?? ''}` : undefined} error={E('account')}>{(p) => <input {...p} className="input" autoComplete="off" value={f.account} onChange={(e) => setF({ ...f, account: e.target.value })} />}</Field>
      </div>
      {look ? <Note tone="wait" title="This payee looks like one you already have">
        <p>{look.message}</p>
        <label className="check"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> I have checked this payee's account with them directly, and no message or call asked me to add it.</label>
      </Note> : null}
      <div className="ab-go"><Btn tone="fill" type="submit" busy={add.busy} disabled={!!look && !checked}>{look ? 'Add it, I have checked' : 'Add this payee abroad'}</Btn></div>
      {add.error && !look && !Object.keys(add.error.fields).length ? <Problem error={add.error} /> : null}
    </form>
  )
}

function PaymentCard({ p }: { p: Payment }) {
  return (
    <article className="ab-sent" aria-label={`Payment abroad: ${p.amountText} to ${p.payee.name}`} data-testid="abroad-receipt">
      <div className="ab-sent-head"><StateStamp state={p.state === 'credited' ? 'done' : 'working'} recon={p.reconciliation.state} /><span><b>{p.amountText}</b> to {p.payee.name}, {p.payee.countryName}</span></div>
      <dl className="fx-facts">
        <div><dt>Where it stands</dt><dd>{p.stateWords}<small>{p.finality}</small></dd></div>
        <div><dt>Route</dt><dd>{p.route.name}<small>Value date {p.valueDateText} in the {p.route.calendar} calendar. {p.route.calendarWords}</small></dd></div>
        <div><dt>From you</dt><dd>{p.debitText}<small>{p.fundedFrom === 'INR' ? 'From your rupees, changed at the quote' : `From your ${p.fundedFrom} balance`}</small></dd></div>
        {p.rate ? <div><dt>Rate, spread</dt><dd>₹{p.rate}, {((p.spreadBps ?? 0) / 100).toFixed(2)}%<small>Spread cost {p.spreadText} against the {kindWords(p.reference?.label ?? null)} of ₹{p.reference?.midText}</small></dd></div> : null}
        <div><dt>Fee</dt><dd>{p.feeText}<small>The route's fee, charged apart</small></dd></div>
        <div><dt>Tax collected at source</dt><dd>{p.tcsText ?? 'Collected by the bank'}{p.tcsWhy ? <small>On a real payment your bank collects it, at the rates the Income-tax Act sets.</small> : null}</dd></div>
        <div><dt>The books</dt><dd>{p.reconciliation.state === 'reconciled' ? 'Match this payment\'s record' : 'Do not match its record'}<small>{(p.reconciliation.state === 'reconciled' ? p.reconciliation.checks : p.reconciliation.breaks).join('. ')}</small></dd></div>
      </dl>
    </article>
  )
}

/** Spend's part: a payee abroad, and a payment on a paper route with its quote. */
/**
 * `inline`: drawn inside Spend's pay flow, as the Abroad side of choosing a payee (no card and no heading of its own).
 * `add`: the person was adding a payee when they chose Abroad, so the form to add one abroad is open; with no payee abroad
 * yet it opens by itself (one form to add a payee, with the switch above it).
 */
export function PayAbroad({ inline = false, add = false }: { inline?: boolean; add?: boolean } = {}) {
  const v = useData<AbroadView>('/api/abroad')
  const m = useData<MoneyView>('/api/money')
  const [payeeId, setPayeeId] = useState<string | null>(null)
  const [adding, setAdding] = useState(add)
  useEffect(() => { if (inline && v.data && v.data.payees.length === 0) setAdding(true) }, [inline, v.data])
  // "Add a payee abroad" on the pay journey above opens this form (one place to add a payee, in India or abroad)
  useEffect(() => { const open = () => { setAdding(true); requestAnimationFrame(() => document.querySelector<HTMLElement>('#abroad form.ab-add input')?.focus({ preventScroll: true })) }; window.addEventListener('qed-add-abroad-payee', open); return () => window.removeEventListener('qed-add-abroad-payee', open) }, [])
  const [amount, setAmount] = useState('')
  const [purpose, setPurpose] = useState('family')
  const [from, setFrom] = useState('INR')
  const [pv, setPv] = useState<Preview | null>(null)
  const [held, setHeld] = useState<ApiError | null>(null)
  const [sent, setSent] = useState<Payment | null>(null)
  const payee = v.data?.payees.find((p) => p.id === payeeId) ?? null
  const route = payee ? v.data?.routes.find((r) => r.currency === payee.currency && r.countries.some((c) => c.code === payee.country)) ?? null : null
  const heldIn = payee ? m.data?.balances.find((b) => b.currency === payee.currency && b.minor !== '0') ?? null : null
  const unit = payee ? m.data?.currencies.find((c) => c.code === payee.currency)?.minorUnit ?? 2 : 2
  // R17 H-FIX: "See the quote and the route" is never disabled without a reason: pressed with no amount, it says why by the button
  // and beside the field, and focus moves to the field (as "Get a quote" does)
  const [payRef, refusePay] = useRefusalFocus<HTMLFormElement>()
  const [askedPay, setAskedPay] = useState(false)
  useEffect(() => { setAskedPay(false) }, [amount, payeeId])
  const prepare = useAction(async (confirmDuplicateOf?: string) => {
    setHeld(null); setSent(null)
    try { setPv(await api<Preview>('POST', '/api/abroad/prepare', { payeeId, amount, purpose, from: heldIn ? from : 'INR', ...(confirmDuplicateOf ? { confirmDuplicateOf } : {}) })) } catch (e) {
      if (e instanceof ApiError && e.code === 'held_duplicate') { setHeld(e); return }
      throw e
    }
  })
  if (!v.data) return <section className={inline ? 'ab ab-inline' : 'panel ab'} aria-busy={!v.error}>{v.error ? <Problem error={v.error} /> : <p className="loading-line">Reading payees abroad…</p>}</section>
  const d = v.data
  return (
    <section className={inline ? 'ab ab-inline' : 'panel ab'} aria-labelledby={inline ? undefined : 'ab-h'} aria-label={inline ? 'A payee abroad' : undefined} id="abroad">
      {inline ? <p className="ab-paper">On a paper route: the payee receives nothing real.</p> : <div className="panel-head"><h2 id="ab-h">Pay someone abroad</h2><p>On a paper route: the payee receives nothing real</p></div>}
      <div className={`ab-grid ${adding ? 'adding' : ''}`}>
        <div className="ab-form">
          <fieldset className="ab-payees">
            <legend className="legend">Who</legend>
            {d.payees.length ? d.payees.map((p) => (
              <label key={p.id} className={`ab-payee ${payeeId === p.id ? 'on' : ''}`}>
                <input type="radio" name="abroad-payee" value={p.id} checked={payeeId === p.id} onChange={() => { setPayeeId(p.id); setFrom('INR'); setPv(null); setHeld(null) }} />
                <span><b>{p.name}</b><small>{p.countryName.replace(/^the /, '')}, {p.currency}, {p.account}</small></span>
              </label>
            )) : adding ? null : <EmptyState across compact icon={<Globe />} title="No payee abroad yet" action={<Btn onClick={() => setAdding(true)}><Plus aria-hidden="true" />Add a payee abroad</Btn>}>Add one to see its route, its fee and its value date.</EmptyState>}
            {adding || !d.payees.length ? null : <Btn onClick={() => setAdding(true)}><Plus aria-hidden="true" />Add a payee abroad</Btn>}
          </fieldset>
          {adding ? <AddAbroadPayee v={d} onAdded={(id) => { setAdding(false); setPayeeId(id); v.reload() }} onClose={() => setAdding(false)} /> : null}
          {payee ? <form ref={payRef} noValidate className="ab-pay" onSubmit={(e) => { e.preventDefault(); if (!amount.trim()) { setAskedPay(true); refusePay(); return } void prepare.run() }}>
            <div className="form-grid cols-2 fields ab-pay-fields">
            <Field label={`Amount they receive, in ${payee.currency}`} error={prepare.error?.fields.amount ?? (askedPay && !amount.trim() ? AMOUNT_NEEDED : undefined)}>{(p) => <Amount currency={payee.currency}><input {...p} className="input" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} /></Amount>}</Field>
            <Field label="Purpose">{(p) => <select {...p} className="input" value={purpose} onChange={(e) => setPurpose(e.target.value)}>
              {d.purposes.map((x) => <option key={x.id} value={x.id}>{x.words}</option>)}
              <option value="margin">Margin for trading on an overseas exchange</option>
              <option value="investment">An investment abroad</option>
            </select>}</Field>
            </div>
            {heldIn ? <div className="field"><span className="legend" id="ab-from-l">Pay from</span>
              <div className="seg fill" role="group" aria-labelledby="ab-from-l">
                <button type="button" aria-pressed={from === 'INR'} onClick={() => setFrom('INR')}>Rupees, at a quote</button>
                <button type="button" aria-pressed={from !== 'INR'} onClick={() => setFrom(payee.currency)}>My {payee.currency} balance ({heldIn.text})</button>
              </div></div> : null}
            <div className="ab-go"><Btn tone="fill" type="submit" busy={prepare.busy}>See the quote and the route</Btn>
              <SubmitRefusal>{askedPay && !amount.trim() ? `No quote was asked for. Enter the amount in ${payee.currency}: the field is marked above.` : ''}</SubmitRefusal></div>
          </form> : null}
          {prepare.error && !prepare.error.fields.amount ? <Problem error={prepare.error} /> : null}
          {held ? <Note tone="wait" title="Held for your confirmation">
            <p>{held.message}</p>
            <div className="ab-held-acts"><Btn onClick={() => void prepare.run(held.fields.duplicateOf)}>It is a second payment: send it</Btn><Btn onClick={() => setHeld(null)}>Do not send it</Btn></div>
          </Note> : null}
          {sent ? <PaymentCard p={sent} /> : null}
        </div>
        <aside className="ab-facts" aria-label="The route, and this year's limit">
          {route ? <dl className="fx-facts">
            <div><dt>Route</dt><dd>{route.name}<small>Fee {route.feeText}; credited {route.valueDays} business day{route.valueDays === 1 ? '' : 's'} after it is sent (cut-off {route.cutoff} IST), in the {route.calendar} calendar</small></dd></div>
            <div><dt>Holidays</dt><dd>{route.calendar}<small>{route.calendarWords}</small></dd></div>
          </dl> : payee ? <Note tone="void" title="No paper route for this payee">QED has no paper route that sends {payee.currency} to {payee.countryName}. Ask for a quote to see the reason in full: nothing is rerouted.</Note> : <p className="small muted">Choose who to pay to see the route, its fee and its value date.</p>}
          {m.data ? <div className="ab-lrs" data-testid="abroad-lrs">
            <p className="ab-lrs-k">Liberalised Remittance Scheme, this financial year (since {m.data.lrs.fyStartText.replace(', 00:00 IST', '')})</p>
            <p className="ab-lrs-v"><b>{m.data.lrs.usedText}</b> of {m.data.lrs.ceilingText} changed out of rupees</p>
          </div> : null}
          <details className="disclose ab-rules"><summary>How QED counts this, tax collected at source, and a repeated payment</summary>
            {m.data ? <p data-testid="abroad-lrs-rule">{m.data.lrs.source}. {m.data.lrs.heldNote} {m.data.lrs.label}</p> : null}
            <p>{d.tcs.why}</p>
            <p>A payment to the same payee for the same amount within {d.duplicateWindowHours} hours is held until you confirm it.</p>
          </details>
        </aside>
      </div>
      {d.payments.length ? <details className="disclose ab-past" open={!sent}><summary>Payments abroad ({d.payments.length})</summary><ul>{d.payments.map((p) => <li key={p.id}><StateStamp state={p.state === 'credited' ? 'done' : 'working'} recon={p.reconciliation.state} /><span><b>{p.amountText}</b> to {p.payee.name}</span><span className="faint">{p.stateWords}</span></li>)}</ul></details> : null}
      <ApprovalSheet approval={pending(pv)} title="Approve this payment abroad" action="Approve and send" onClose={() => setPv(null)}
        onApproved={async (approvalId) => { const p = await api<Payment>('POST', '/api/abroad/pay', { approvalId }); setPv(null); setSent(p); setAmount(''); v.reload(); m.reload() }}>
        {pv ? <ActionDoc summary={pv.summary} lines={pv.lines} warnings={pv.warnings ?? []} document={pv.document} /> : null}
      </ApprovalSheet>
    </section>
  )
}
