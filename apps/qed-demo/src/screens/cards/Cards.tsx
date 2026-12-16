/**
 * Cards (R17 CARDS lane; the owner's answer 4: "the full sandbox programme with screens"): the household's card programme, under My
 * accounts. Enrol as the cardholder, get a virtual card, freeze it, see its purchases, answer an online purchase's 3-D Secure check, dispute a
 * purchase, see and remove wallet tokens; on paper and in the sandbox, try the card (a test purchase, a test check, a test wallet token).
 *
 * Sending is OFF in this build (`sending`, the server's): no route takes a card request until the outbox's fix lands, so every action is
 * shown and disabled with the reason, and nothing here calls a route that does not exist. When it is on (decision O-22), a protective request
 * (freezing, declining a check, removing a wallet token) needs only an approver signed in and is never held back by another on its way;
 * anything that can let money move is signed with a passkey on the shared approval sheet (DESIGN.md M8). The money mode is named in the
 * server's own words (`modeWords`). What a figure is: amounts are the card processor's, in US dollars; the card number is never here.
 * Layout: Meridian (DESIGN.md M4, R14 L3 and L6); styles in src/styles/cards.css (every class `cd-`).
 */
import { CreditCard, Flag, ShieldQuestionMark, Snowflake, Wallet } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { fmt, useData, useNow } from '../../lib/core.ts'
import { Btn, Crumb, EmptyState, Field, MoneyInput, Note, Problem, Stamp } from '../../ui/kit.tsx'
import '../../styles/cards.css'

/** The test merchants the server accepts (server/ports/card.ts TEST_MERCHANTS; the server refuses any other). */
const TEST_MERCHANTS = ['COFFEE SHOP', 'ELECTRONICS', 'CHALLENGE SHOP', 'GROCER', 'BOOK STORE', 'CINEMA', 'SHOE STORE', 'BIG TICKET', 'KIOSK', 'PLAIN SHOP', 'LATE SHOP', 'CHALLENGE ONE', 'CHALLENGE TWO', 'SMALL']

interface MoneyLine { currency: string; minor: string; text: string }
interface CardLine { cardId: string; last4: string; state: string; kind: string; limit: MoneyLine | null; period: string | null; issuedAt: number; working: string | null; reported: number | null }
interface PurchaseLine { authorisationId: string; cardId: string; last4: string | null; amount: MoneyLine; merchant: string; state: string; declineReason: string | null; at: string; madeOn: string; source: 'answer' | 'reported'; disputable: boolean }
interface ChallengeLine { challengeId: string; cardId: string; last4: string | null; amount: MoneyLine | null; merchant: string; state: string; expiresAt: string | null; startedAt: number; working: string | null }
interface Clock { id: string; party: 'you' | 'issuer'; label: string; from: string; dueDate: string; words: string; source: { cite: string; url: string; readOn: string } }
interface DisputeLine { disputeId: string; authorisationId: string; merchant: string | null; amount: MoneyLine; reason: string; state: string; resolution: string | null; openedAt: number; learnedOn: string | null; clocks: Clock[] }
interface TokenLine { tokenId: string; cardId: string; last4: string | null; wallet: string; state: string; working: string | null }
interface RequestLine { id: string; operation: string; state: string; at: number; updatedAt: number; error: string | null }
export interface CardView {
  mode: 'paper' | 'sandbox' | 'live'; modeWords: string | null; today: string; clocksNote: string; sending: { on: boolean; why: string | null }; offered: { ok: boolean; why: string | null }; processor: string | null
  cardholder: { state: string; cardholderId: string | null; since: number; working: string | null } | null
  cards: CardLine[]; purchases: PurchaseLine[]; challenges: ChallengeLine[]; disputes: DisputeLine[]; tokens: TokenLine[]; requests: RequestLine[]
}

/** What the card processor is in each money mode; the mode's name itself is the server's (`modeWords`). */
const MODE_LINE: Record<CardView['mode'], string> = {
  paper: 'The card processor is a simulator on this computer. No real card is made and no money moves.',
  sandbox: 'The card processor is a simulator on this computer until a key for its test environment can be proved. No real card is made and no money moves.',
  live: 'Real cards and real money.',
}
const CARD_STATE: Record<string, [string, 'ok' | 'wait' | 'void' | 'plain' | 'info']> = { active: ['Active', 'ok'], frozen: ['Frozen', 'info'], cancelled: ['Cancelled', 'void'], pending: ['Not active yet', 'plain'], requested: ['Requested', 'plain'], unknown: ['State not known', 'wait'] }
const PURCHASE: Record<string, [string, 'ok' | 'wait' | 'void' | 'plain' | 'info']> = { approved: ['Approved', 'ok'], captured: ['Paid', 'ok'], declined: ['Declined', 'void'], reversed: ['Reversed', 'plain'], expired: ['Expired', 'plain'], pending: ['Pending', 'plain'], unknown: ['Not known', 'wait'] }
/** What follows a purchase's stamp: never the stamp's own word again. */
const PURCHASE_LINE: Record<string, string> = { approved: 'not yet taken by the merchant', captured: 'taken by the merchant', reversed: 'cancelled by the merchant; nothing taken', expired: 'never taken; the hold has ended', pending: 'waiting for the card issuer', unknown: 'a state QED does not know' }
const DECLINE: Record<string, string> = { 'card-frozen': 'the card was frozen', 'card-cancelled': 'the card is cancelled', 'over-limit': 'it was over the card\'s limit', 'insufficient-funds': 'there was not enough on the card', 'suspected-fraud': 'the issuer suspected fraud', 'account-paused': 'the card\'s account is paused', other: 'the card issuer declined it' }
const DISPUTE: Record<string, [string, 'ok' | 'wait' | 'void' | 'plain' | 'info']> = { opened: ['Opened', 'plain'], 'needs-information': ['The issuer needs more from you', 'wait'], submitted: ['Filed with the card network', 'plain'], contested: ['The merchant contests it', 'wait'], won: ['Won', 'ok'], closed: ['Closed', 'plain'], unknown: ['Not known', 'wait'] }
const REASONS: [string, string][] = [['not-recognised', 'I do not recognise it'], ['not-received', 'I did not receive what I paid for'], ['not-as-described', 'It is not as described'], ['duplicate', 'I was charged twice'], ['wrong-amount', 'I was charged the wrong amount'], ['cancelled', 'I cancelled and was still charged'], ['refund-not-processed', 'A refund has not arrived'], ['other', 'Another reason']]
const REASON_WORD = Object.fromEntries(REASONS) as Record<string, string>
const WALLETS: [string, string][] = [['apple-pay', 'Apple Pay'], ['google-pay', 'Google Pay'], ['samsung-pay', 'Samsung Pay']]
const WALLET_WORD = Object.fromEntries(WALLETS) as Record<string, string>
/** Where QED's request to the card processor stands, in the one vocabulary of DESIGN.md M12. */
const REQUEST: Record<string, [string, 'ok' | 'wait' | 'void' | 'plain' | 'info' | undefined]> = {
  pending: ['Being checked', undefined], sending: ['Submitted', undefined], accepted: ['Completed', 'ok'], settled: ['Completed', 'ok'],
  in_doubt: ['Needs attention', 'wait'], operator: ['Needs attention', 'wait'], failed: ['Rejected by the card processor', 'void'], refused: ['Refused by QED\'s checks', 'void'],
}
const OPERATION: Record<string, string> = {
  createCardholder: 'Enrol as cardholder', issueCard: 'Issue a card', freeze: 'Freeze the card', unfreeze: 'Unfreeze the card', approveChallenge: 'Approve an online check', declineChallenge: 'Decline an online check',
  openDispute: 'Dispute a purchase', removeToken: 'Remove from a wallet', testPurchase: 'Test purchase', testChallenge: 'Test online check', testWalletToken: 'Test wallet token',
}
const PERIOD: Record<string, string> = { transaction: 'each purchase', month: 'a month', year: 'a year', ever: 'in all' }
const when = (iso: string): string => { const t = Date.parse(iso); return Number.isFinite(t) ? fmt.dayTime(t) : '' }

export function CardsScreen() {
  const view = useData<CardView>('/api/cards', ['card'])
  const now = useNow(5000)
  const [open, setOpen] = useState<string | null>(null)
  // while a request is on its way, its answer is read again every few seconds (the worker sends it; nothing here waits on the processor)
  const working = !!view.data?.requests.some((r) => r.state === 'pending' || r.state === 'sending' || r.state === 'in_doubt')
  useEffect(() => { if (working) view.reload() }, [now]) // eslint-disable-line react-hooks/exhaustive-deps

  const head = (
    <header className="page-head cd-head">
      <div>
        <Crumb to="/accounts">My accounts</Crumb>
        <h1>Cards</h1>
        <p>A US card in US dollars, for a household in the United States.</p>
        {view.data ? <div className="cd-mode">{view.data.modeWords ? <Stamp tone="info">{view.data.modeWords}</Stamp> : null}<span>{MODE_LINE[view.data.mode]}</span></div> : null}
      </div>
    </header>
  )
  // the parts table closes the programme to a household that is not a US-dollar one in the United States: its sentence, not an error box
  const closed = view.error && (view.error.status === 403 || view.error.status === 409) ? view.error.message : null
  if (!view.data) return <div className="cd-page">{head}{closed ? <Note tone="void" title="Cards are for households in the United States"><p>{closed}</p></Note> : view.error ? <Problem error={view.error} /> : <p className="loading-line" aria-busy="true">Reading your cards…</p>}</div>
  const v = view.data
  const off = !v.sending.on
  const offNote = off ? 'cd-off-why' : undefined
  const tryable = v.mode !== 'live'
  const cards = v.cards.filter((c) => !c.cardId.startsWith('request:'))
  const live = cards.filter((c) => c.state !== 'cancelled')
  const waiting = v.challenges.filter((c) => c.state === 'awaiting-cardholder')
  const enrolled = v.cardholder?.state === 'accepted'
  // no route takes a card request in this build (sending is off): every action below is disabled, with the reason, and nothing is called
  const go = (_body: Record<string, unknown>): void => undefined
  const coming = v.cards.some((c) => c.cardId.startsWith('request:'))
  /** Before there is a card: enrol, wait for the enrolment, get a card, wait for it. */
  const firstCard = (): ReactNode =>
    v.cardholder === null || v.cardholder.state === 'rejected' ? (
      open === 'enrol' ? <EnrolForm off={off} offNote={offNote} onCancel={() => setOpen(null)} onSubmit={go} /> : (
        <EmptyState icon={<CreditCard />} title="No card yet" across action={<Btn tone="fill" onClick={() => setOpen('enrol')}>Get a card</Btn>}>
          {v.cardholder?.state === 'rejected' ? 'The card processor did not accept the enrolment. Check your details and enrol again.' : 'Enrol as the cardholder, then get a virtual card in US dollars.'}
        </EmptyState>
      )
    ) : !enrolled ? <EmptyState icon={<CreditCard />} title="Enrolment on its way" across>The card processor has your enrolment. This page updates when it answers.</EmptyState>
    : open === 'issue' ? <IssueForm off={off} offNote={offNote} onCancel={() => setOpen(null)} onSubmit={go} />
    : coming ? <EmptyState icon={<CreditCard />} title="Your card is on its way" across>The card processor is making it. This page updates when it answers.</EmptyState>
    : <EmptyState icon={<CreditCard />} title="Enrolled. No card yet" across action={<Btn tone="fill" onClick={() => setOpen('issue')}>Get a virtual card</Btn>}>You are the cardholder. A virtual card works online at once.</EmptyState>

  if (!v.offered.ok) return (
    <div className="cd-page">{head}
      <Note tone="void" title="Cards are for households in the United States"><p>{v.offered.why}</p></Note>
      <HowItWorks />
    </div>
  )

  return (
    <div className="cd-page">
      {head}
      {off ? <Note tone="wait" title="Requests are not sent yet"><p id="cd-off-why">{v.sending.why}</p></Note> : null}

      {waiting.length ? (
        <section className="panel cd-needs" aria-labelledby="cd-needs-h">
          <div className="panel-head"><h2 id="cd-needs-h">Is this you paying?</h2><p>An online purchase asks for your answer</p></div>
          <ul className="cd-list">{waiting.map((c) => {
            const end = c.expiresAt ? Date.parse(c.expiresAt) : c.startedAt + 10 * 60_000
            return (
              <li key={c.challengeId} className="cd-row cd-check">
                <span className="cd-what"><b>{c.merchant || 'A merchant'}</b><span>Card ending {c.last4 ?? '····'} · {Number.isFinite(end) && end > now ? `answer within ${fmt.rel(end, now).replace(/^in /, '')}` : 'answer now'}</span></span>
                <span className="cd-fig">{c.amount?.text ?? 'No amount'}</span>
                <span className="cd-act">
                  <Btn tone="fill" small disabled={off || !!c.working} aria-describedby={offNote} onClick={() => go({ operation: 'approveChallenge', challengeId: c.challengeId })}>Yes, it is me</Btn>
                  {/* declining is protective: an approval on its way never holds it back */}
                  <Btn small disabled={off} aria-describedby={offNote} onClick={() => go({ operation: 'declineChallenge', challengeId: c.challengeId })}>No, decline it</Btn>
                </span>
              </li>
            )
          })}</ul>
          <p className="small muted">Your answer goes to the card issuer and the merchant is told. Then go back to the merchant's page.</p>
        </section>
      ) : null}

      {cards.length === 0 ? (<>
        <section className="panel cd-cards cd-start" aria-labelledby="cd-cards-h">
          <div className="panel-head"><h2 id="cd-cards-h">Your card</h2><p>Virtual, in US dollars</p></div>
          {firstCard()}
        </section>
        <ul className="cd-tiles" aria-label="What the card does">
          <li className="tile"><Snowflake aria-hidden="true" /><b>Freeze it at any time</b><span>Every purchase is declined until you unfreeze it.</span></li>
          <li className="tile"><ShieldQuestionMark aria-hidden="true" /><b>Answer online checks</b><span>When a shop asks whether it is you paying, you answer here.</span></li>
          <li className="tile"><Flag aria-hidden="true" /><b>Dispute a purchase</b><span>The card issuer investigates and decides, with deadlines shown.</span></li>
        </ul>
      </>) : (
      <div className="cd-grid">
        <div className="cd-main">
          <section className="panel cd-cards" aria-labelledby="cd-cards-h">
            <div className="panel-head"><h2 id="cd-cards-h">Your card</h2>{enrolled && live.length && live.length < 5 ? <button type="button" className="linkish small" onClick={() => setOpen(open === 'issue' ? null : 'issue')} aria-expanded={open === 'issue'}>Add a card</button> : <p>Virtual, in US dollars</p>}</div>
            {open === 'issue' ? <IssueForm off={off} offNote={offNote} onCancel={() => setOpen(null)} onSubmit={go} /> : null}
            {coming && open !== 'issue' ? <p className="small muted cd-coming">Another card is on its way.</p> : null}
            {open !== 'issue' ? (
              <ul className="cd-faces">{cards.map((c) => (
                <li key={c.cardId} className="cd-card">
                  <CardFace c={c} />
                  <div className="cd-card-act">
                    {/* a freeze is protective: nothing on its way holds it back, an unfreeze in doubt included */}
                    {c.state === 'active' || (c.state !== 'cancelled' && c.working === 'unfreezing') ? <Btn disabled={off} aria-describedby={offNote} onClick={() => go({ operation: 'freeze', cardId: c.cardId })}><Snowflake aria-hidden="true" />{c.state === 'active' ? 'Freeze' : 'Freeze again'}</Btn> : null}
                    {c.state === 'frozen' ? <Btn tone="fill" disabled={off || !!c.working} aria-describedby={offNote} onClick={() => go({ operation: 'unfreeze', cardId: c.cardId })}>{c.working === 'unfreezing' ? 'Unfreezing…' : 'Unfreeze'}</Btn> : null}
                    <span className="small muted">{c.state === 'frozen' ? 'Every purchase is declined until you unfreeze it.' : c.state === 'active' ? 'Freezing declines every purchase; unfreeze it whenever you like.' : ''}</span>
                    {c.reported ? <span className="small muted">The card processor reported a change to this card on {fmt.dayTime(c.reported)}. The state shown is QED's last answer from it.</span> : null}
                  </div>
                </li>
              ))}</ul>
            ) : null}
            <p className="cd-foot small muted">The card's number and security code are shown only by the card issuer, never by QED.</p>
          </section>

          <section className="panel cd-purchases" aria-labelledby="cd-p-h">
            <div className="panel-head"><h2 id="cd-p-h">Purchases</h2><p>As the card processor reports them</p></div>
            {v.purchases.length === 0 ? (
              <EmptyState icon={<CreditCard />} title="No purchases yet" compact action={tryable && live.length ? <Btn onClick={() => { setOpen('try'); document.getElementById('cd-try')?.scrollIntoView({ block: 'nearest' }) }}>Make a test purchase</Btn> : undefined}>
                {live.length ? 'Purchases with the card appear here, with what became of each.' : 'Purchases appear here once you have a card.'}
              </EmptyState>
            ) : (
              <ul className="cd-list">{v.purchases.map((p) => (
                <li key={p.authorisationId} className="cd-row">
                  <span className="cd-what"><b>{p.merchant || 'A merchant'}</b><span>{when(p.at)} · card ending {p.last4 ?? '····'}</span>
                    <span className={`cd-state ${p.state}`}><Stamp tone={(PURCHASE[p.state] ?? PURCHASE.unknown!)[1]}>{(PURCHASE[p.state] ?? PURCHASE.unknown!)[0]}</Stamp> {p.state === 'declined' ? `because ${DECLINE[p.declineReason ?? 'other'] ?? DECLINE.other}` : PURCHASE_LINE[p.state] ?? ''}</span></span>
                  <span className={`cd-fig ${p.state === 'declined' || p.state === 'reversed' || p.state === 'expired' ? 'quiet' : ''}`}>{p.amount.text}</span>
                  {p.disputable ? <span className="cd-act"><Btn small onClick={() => setOpen(open === `dispute:${p.authorisationId}` ? null : `dispute:${p.authorisationId}`)} aria-expanded={open === `dispute:${p.authorisationId}`}>Dispute</Btn></span> : null}
                  {open === `dispute:${p.authorisationId}` ? <DisputeForm p={p} today={v.today} off={off} offNote={offNote} onCancel={() => setOpen(null)} onSubmit={go} /> : null}
                </li>
              ))}</ul>
            )}
          </section>

          {v.disputes.length ? (
            <section className="panel cd-disputes" aria-labelledby="cd-d-h">
              <div className="panel-head"><h2 id="cd-d-h">Disputes</h2><p>The card issuer decides</p></div>
              <ul className="cd-list">{v.disputes.map((d) => (
                <li key={d.disputeId} className="cd-row cd-dispute">
                  <span className="cd-what"><b>{d.merchant ?? 'A purchase'}</b><span>{REASON_WORD[d.reason] ?? 'Another reason'} · opened {fmt.dayYear(d.openedAt)}</span>
                    <span className="cd-state"><Stamp tone={(DISPUTE[d.state] ?? DISPUTE.unknown!)[1]}>{(DISPUTE[d.state] ?? DISPUTE.unknown!)[0]}</Stamp>{d.resolution ? ` ${d.resolution}` : ''}</span></span>
                  <span className="cd-fig">{d.amount.text}</span>
                  {d.state !== 'won' && d.state !== 'closed' ? (
                    <dl className="cd-clocks">{d.clocks.map((c) => <div key={c.id}><dt>{c.label}</dt><dd>{c.dueDate < v.today ? 'passed' : 'by'} {fmt.isoDay(c.dueDate)} <span className="muted">(from {fmt.isoDay(c.from)}; {c.source.cite})</span></dd></div>)}</dl>
                  ) : null}
                </li>
              ))}</ul>
              <p className="small muted cd-clocks-note"><Stamp tone="wait">QED's reading</Stamp> {v.clocksNote}</p>
            </section>
          ) : null}
        </div>

        <div className="cd-side">
          {tryable && live.length ? (
            <section className="panel cd-try" id="cd-try" aria-labelledby="cd-try-h">
              <div className="panel-head"><h2 id="cd-try-h">Try the card</h2><p>Never with real money</p></div>
              <TryForm cards={live} off={off} offNote={offNote} onSubmit={go} />
            </section>
          ) : null}

          <section className="panel cd-tokens" aria-labelledby="cd-t-h">
            <div className="panel-head"><h2 id="cd-t-h">Wallets</h2><p>Apple Pay, Google Pay</p></div>
            {v.tokens.length === 0 ? (
              <EmptyState icon={<Wallet />} title="Not in a wallet" compact>{tryable && live.length ? 'Try the card adds it to a test wallet.' : 'A wallet that holds this card shows here.'}</EmptyState>
            ) : (
              <ul className="cd-list">{v.tokens.map((t) => (
                <li key={t.tokenId} className="cd-row">
                  <span className="cd-what"><b>{WALLET_WORD[t.wallet] ?? 'A wallet'}</b><span>Card ending {t.last4 ?? '····'}</span></span>
                  <span className="cd-state"><Stamp tone={t.state === 'active' ? 'ok' : t.state === 'removed' ? 'plain' : 'wait'}>{t.state === 'active' ? 'In use' : t.state === 'removed' ? 'Removed' : t.state === 'paused' ? 'Paused' : t.state === 'pending' ? 'Being set up' : 'Not known'}</Stamp></span>
                  {/* removing a token is protective: one on its way never holds back another */}
                  {t.state === 'active' || t.state === 'paused' ? <span className="cd-act"><Btn small disabled={off} aria-describedby={offNote} onClick={() => go({ operation: 'removeToken', tokenId: t.tokenId })}>{t.working ? 'Remove again' : 'Remove'}</Btn></span> : null}
                </li>
              ))}</ul>
            )}
          </section>

          {v.challenges.some((c) => c.state !== 'awaiting-cardholder') ? (
            <section className="panel cd-checks" aria-labelledby="cd-c-h">
              <div className="panel-head"><h2 id="cd-c-h">Online checks</h2><p>3-D Secure</p></div>
              <ul className="cd-list">{v.challenges.filter((c) => c.state !== 'awaiting-cardholder').map((c) => (
                <li key={c.challengeId} className="cd-row">
                  <span className="cd-what"><b>{c.merchant || 'A merchant'}</b><span>{fmt.dayTime(c.startedAt)} · card ending {c.last4 ?? '····'}</span></span>
                  <span className="cd-state"><Stamp tone={c.state === 'approved' ? 'ok' : c.state === 'declined' ? 'void' : 'plain'}>{c.state === 'approved' ? 'You approved it' : c.state === 'declined' ? 'Declined' : c.state === 'expired' ? 'No answer in time' : 'Not known'}</Stamp></span>
                  <span className="cd-fig">{c.amount?.text ?? ''}</span>
                </li>
              ))}</ul>
            </section>
          ) : null}

          {v.requests.length ? (
            <section className="panel cd-requests" aria-labelledby="cd-r-h">
              <div className="panel-head"><h2 id="cd-r-h">Your requests</h2><p>To the card processor</p></div>
              <ul className="cd-list">{v.requests.slice(0, 6).map((r) => (
                <li key={r.id} className="cd-row">
                  <span className="cd-what"><b>{OPERATION[r.operation] ?? r.operation}</b><span>{fmt.dayTime(r.at)}{r.error ? ` · ${r.error}` : ''}</span></span>
                  <span className="cd-state"><Stamp tone={(REQUEST[r.state] ?? REQUEST.operator!)[1]}>{(REQUEST[r.state] ?? REQUEST.operator!)[0]}</Stamp></span>
                </li>
              ))}</ul>
              {v.requests.some((r) => r.state === 'in_doubt') ? <p className="small muted">Needs attention: QED is asking the card processor whether it was done. A request is never sent twice.</p> : null}
            </section>
          ) : null}
        </div>
      </div>
      )}

      <HowItWorks />
    </div>
  )
}

/** The card as an object: kind, the last four digits (all QED ever has), its state and its limit. Nothing here is a card number. */
function CardFace({ c }: { c: CardLine }) {
  const [word, tone] = CARD_STATE[c.state] ?? CARD_STATE.unknown!
  return (
    <article className={`cd-face ${c.state}`} aria-label={`${c.kind === 'physical' ? 'Physical' : 'Virtual'} card ending ${c.last4}, ${word.toLowerCase()}`}>
      <div className="cd-face-top"><span className="cd-face-brand">QED</span><span className="cd-face-kind">{c.kind === 'physical' ? 'Physical' : 'Virtual'} · US dollars</span></div>
      <div className="cd-face-num" aria-hidden="true"><span>••••</span><span>••••</span><span>••••</span><b>{c.last4}</b></div>
      <div className="cd-face-foot">
        <Stamp tone={tone}>{word}</Stamp>
        <span className="cd-face-limit">{c.limit ? `Up to ${c.limit.text} ${PERIOD[c.period ?? ''] ?? ''}`.trim() : 'No limit set by you'}</span>
      </div>
    </article>
  )
}

interface FormProps { off: boolean; offNote: string | undefined; onSubmit: (b: Record<string, unknown>) => void; error?: { fields?: Record<string, string> } | null }
function Submit({ off, offNote, children }: { off: boolean; offNote: string | undefined; children: ReactNode }) {
  return <Btn tone="fill" type="submit" disabled={off} aria-describedby={offNote}>{children}</Btn>
}

function EnrolForm({ off, offNote, onSubmit, onCancel, error }: FormProps & { onCancel: () => void }) {
  const [f, setF] = useState({ givenName: '', familyName: '', email: '', phone: '', line1: '', line2: '', city: '', region: '', postalCode: '', country: 'USA' })
  const [consent, setConsent] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const err = (k: string): string | undefined => error?.fields?.[k]
  const input = (k: keyof typeof f, label: string, o: { hint?: string; auto?: string; mode?: 'email' | 'tel' | 'text' } = {}) => (
    <Field label={label} hint={o.hint} error={err(k)}>{(p) => <input {...p} className="input" type={o.mode === 'email' ? 'email' : o.mode === 'tel' ? 'tel' : 'text'} autoComplete={o.auto ?? 'off'} value={f[k]} onChange={set(k)} />}</Field>
  )
  return (
    <form className="cd-form" aria-label="Enrol as the cardholder" onSubmit={(e) => { e.preventDefault(); onSubmit({ operation: 'createCardholder', givenName: f.givenName, familyName: f.familyName, email: f.email, phone: f.phone, address: { line1: f.line1, line2: f.line2, city: f.city, region: f.region, postalCode: f.postalCode, country: f.country }, consent }) }}>
      <p className="small">The card processor needs these to make a prepaid card in your name. It receives no password, passkey or bank details.</p>
      <div className="form-grid cols-2">{input('givenName', 'First name', { auto: 'given-name' })}{input('familyName', 'Family name', { auto: 'family-name' })}</div>
      <div className="form-grid cols-2">{input('email', 'Email', { auto: 'email', mode: 'email' })}{input('phone', 'Phone', { hint: 'With + and the country code', auto: 'tel', mode: 'tel' })}</div>
      <div className="form-grid cols-2">{input('line1', 'Address', { auto: 'address-line1' })}{input('line2', 'Flat or unit (optional)', { auto: 'address-line2' })}</div>
      <div className="form-grid cols-2">{input('city', 'City', { auto: 'address-level2' })}{input('region', 'State', { hint: 'Two letters, as NY', auto: 'address-level1' })}</div>
      <div className="form-grid cols-2">{input('postalCode', 'Postal code', { auto: 'postal-code' })}{input('country', 'Country', { hint: 'Three letters, as USA', auto: 'country' })}</div>
      <label className="cd-consent"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> <span>I ask for a card to be issued in my name.</span></label>
      {err('consent') ? <p className="err small">{err('consent')}</p> : null}
      <div className="cd-form-act"><Submit off={off} offNote={offNote}>Review and approve</Submit><Btn onClick={onCancel}>Not now</Btn></div>
    </form>
  )
}

function IssueForm({ off, offNote, onSubmit, onCancel, error }: FormProps & { onCancel: () => void }) {
  const [limit, setLimit] = useState<number | null>(null)
  const [period, setPeriod] = useState('transaction')
  return (
    <form className="cd-form" aria-label="Get a virtual card" onSubmit={(e) => { e.preventDefault(); onSubmit({ operation: 'issueCard', limitCents: limit, ...(limit ? { period } : {}) }) }}>
      <p className="small">A virtual card in US dollars, in your name. It works online at once; you can freeze it at any time.</p>
      <div className="form-grid cols-2">
        <Field label="Spending limit (optional)" hint="The most the card approves" error={error?.fields?.limitCents}>{(p) => <MoneyInput {...p} currency="USD" value={limit} onChange={setLimit} />}</Field>
        <Field label="For" error={error?.fields?.period}>{(p) => <select {...p} className="input" value={period} onChange={(e) => setPeriod(e.target.value)} disabled={!limit}><option value="transaction">Each purchase</option><option value="month">Each month</option><option value="year">Each year</option></select>}</Field>
      </div>
      <div className="cd-form-act"><Submit off={off} offNote={offNote}>Review and approve</Submit><Btn onClick={onCancel}>Not now</Btn></div>
    </form>
  )
}

function DisputeForm({ p, today, off, offNote, onSubmit, onCancel, error }: FormProps & { p: PurchaseLine; today: string; onCancel: () => void }) {
  const [reason, setReason] = useState('')
  const [amount, setAmount] = useState<number | null>(Number(p.amount.minor))
  const [note, setNote] = useState('')
  const [learnedOn, setLearnedOn] = useState('')
  return (
    <form className="cd-form cd-inline" aria-label={`Dispute ${p.amount.text} at ${p.merchant}`} onSubmit={(e) => { e.preventDefault(); onSubmit({ operation: 'openDispute', authorisationId: p.authorisationId, amountCents: amount, reason, note, ...(reason === 'not-recognised' ? { learnedOn } : {}) }) }}>
      <fieldset className="cd-reasons"><legend>Why do you dispute it?</legend>
        {REASONS.map(([k, label]) => <label key={k}><input type="radio" name={`reason-${p.authorisationId}`} value={k} checked={reason === k} onChange={() => setReason(k)} /> {label}</label>)}
      </fieldset>
      {error?.fields?.reason ? <p className="err small">{error.fields.reason}</p> : null}
      {/* asked only for a purchase not recognised: the two-business-day clock runs from this day, as the household gives it */}
      {reason === 'not-recognised' ? (
        <div className="form-grid cols-2">
          <Field label="When did you learn of it?" hint="The day you first noticed it" error={error?.fields?.learnedOn}>{(q) => <input {...q} className="input" type="date" min={p.madeOn} max={today} value={learnedOn} onChange={(e) => setLearnedOn(e.target.value)} />}</Field>
        </div>
      ) : null}
      <div className="form-grid cols-2">
        <Field label="Amount disputed" hint={`At most ${p.amount.text}`} error={error?.fields?.amountCents}>{(q) => <MoneyInput {...q} currency="USD" value={amount} onChange={setAmount} />}</Field>
        <Field label="A note for yourself (optional)" hint="Kept in your records and never sent to the issuer" error={error?.fields?.note}>{(q) => <input {...q} className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      </div>
      <p className="small muted">The card issuer investigates and decides, and files a chargeback with the card network. QED does not decide it.</p>
      <div className="cd-form-act"><Submit off={off} offNote={offNote}>Review and approve</Submit><Btn onClick={onCancel}>Not now</Btn></div>
    </form>
  )
}

function TryForm({ cards, off, offNote, onSubmit, error }: FormProps & { cards: CardLine[] }) {
  const [kind, setKind] = useState<'testPurchase' | 'testChallenge' | 'testWalletToken'>('testPurchase')
  const [cardId, setCardId] = useState(cards[0]?.cardId ?? '')
  const [merchant, setMerchant] = useState('COFFEE SHOP')
  const [amount, setAmount] = useState<number | null>(12_50)
  const [wallet, setWallet] = useState('apple-pay')
  useEffect(() => { if (!cards.some((c) => c.cardId === cardId)) setCardId(cards[0]?.cardId ?? '') }, [cards, cardId])
  const pick = (k: typeof kind): void => { setKind(k); setMerchant(k === 'testChallenge' ? 'CHALLENGE SHOP' : 'COFFEE SHOP') }
  return (
    <form className="cd-form" aria-label="Try the card" onSubmit={(e) => { e.preventDefault(); onSubmit(kind === 'testWalletToken' ? { operation: kind, cardId, wallet } : { operation: kind, cardId, merchant, amountCents: amount }) }}>
      <div className="seg fill" role="group" aria-label="What to try">
        <button type="button" aria-pressed={kind === 'testPurchase'} onClick={() => pick('testPurchase')}>Purchase</button>
        <button type="button" aria-pressed={kind === 'testChallenge'} onClick={() => pick('testChallenge')}>Check</button>
        <button type="button" aria-pressed={kind === 'testWalletToken'} onClick={() => pick('testWalletToken')}>Wallet</button>
      </div>
      <p className="small muted">{kind === 'testPurchase' ? 'A test merchant asks the card for money. Your balances do not change.' : kind === 'testChallenge' ? 'A test merchant asks the issuer to check it is you. A name with the word CHALLENGE asks for your answer.' : 'A test wallet asks for a token for the card.'}</p>
      {cards.length > 1 ? <Field label="Card">{(p) => <select {...p} className="input" value={cardId} onChange={(e) => setCardId(e.target.value)}>{cards.map((c) => <option key={c.cardId} value={c.cardId}>Ending {c.last4}</option>)}</select>}</Field> : null}
      {kind === 'testWalletToken' ? (
        <Field label="Wallet" error={error?.fields?.wallet}>{(p) => <select {...p} className="input" value={wallet} onChange={(e) => setWallet(e.target.value)}>{WALLETS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select>}</Field>
      ) : (
        <div className="form-grid cols-2">
          <Field label="Merchant" error={error?.fields?.merchant}>{(p) => <select {...p} className="input" value={merchant} onChange={(e) => setMerchant(e.target.value)}>{TEST_MERCHANTS.map((m) => <option key={m} value={m}>{m}</option>)}</select>}</Field>
          <Field label="Amount" error={error?.fields?.amountCents}>{(p) => <MoneyInput {...p} currency="USD" value={amount} onChange={setAmount} />}</Field>
        </div>
      )}
      <div className="cd-form-act"><Submit off={off} offNote={offNote}>Review and approve</Submit></div>
    </form>
  )
}

/** What is simulated, what QED never holds and who decides, one press away (little text on the page itself). */
function HowItWorks() {
  return (
    <details className="disclose cd-how">
      <summary>How cards work here</summary>
      <ul className="plain-list small">
        <li>The card processor is Lithic, a US issuer-processor. On paper a simulator of its Sandbox runs on this computer; in the sandbox its own test environment is used once a key is placed and proved. With real money, cards open under a card issuer's agreement.</li>
        <li>QED never receives the card's number, its security code or its PIN: only the last four digits.</li>
        <li>Card spending is the card processor's record.</li>
        <li>A dispute is decided by the card issuer, which files a chargeback with the card network. The dates shown are QED's reading of Regulation E; the card network sets its own deadlines too.</li>
        <li>Once requests are sent, freezing the card, declining an online check and removing the card from a wallet will need only you signed in, as the emergency stop does: they can only stop money moving. Anything that can let money move (a card, unfreezing, approving a check, a dispute) will need your passkey.</li>
      </ul>
    </details>
  )
}
