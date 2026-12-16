/**
 * R17 H-DEMO: "Try QED with an example household", one tap and no typing, for a visitor or a judge.
 *
 * The design, and why it is the smallest sound one. An example is an ACCOUNT OF ITS OWN KIND ('example'), opened by one request
 * (POST /api/auth/example) with the household already set up from QED's example figures (household.ts exampleSetup) and its
 * practice history, on paper money. Being its own kind is what isolates it, and it fails closed:
 *  - Nobody can find it or get into it. Every lookup of another account by handle, and every sign-in (passkey, Google, email,
 *    recovery, the signed-out pause), asks for kind 'person' (a workspace looked up by its code, for the desk's netting and a model
 *    offer, for 'person' or 'business'; R17 H-DEMO4); its handle starts with '~', outside the handle pattern, so nobody
 *    can type it or sign up as it. It has no password ('!'), no passkey, no address and no recovery contact.
 *  - It reaches nothing outside itself. Its session may read its own household and change only what stays inside it
 *    (EXAMPLE_WRITES: preparing, checking and drafting, its figures, payees, goals, notices, Ask). Everything else, including
 *    every credential, address, member, workspace, wallet, approval and every route that names another person, is refused for
 *    it with one sentence (exampleRefusal, called by the dispatcher in api.ts before the route runs). A route added later is
 *    refused for it until it is added to the list.
 *  - R17 H-DEMO3: it approves its own payments, orders and rules with the example's own approval (approveInExample, POST
 *    /api/approvals/:id/example), no passkey, recorded as method 'example' and said on the receipt. approval-proof.ts
 *    exampleApprovalProof accepts that method only for a live example account, on paper money, for its own payment, order or
 *    rule; every other account kind is refused at the route and its row would prove nothing, so nothing real is loosened.
 *  - R17 H-DEMO3: it opens lived-in through QED's own paths (livedIn: the payees the paper bank knows, and a bill due), so a
 *    judge's first payment is chosen, not typed.
 *  - R17 K-EXAMPLE (the owner, 16 Dec: "like someone used it properly end to end for 6 months"): it opens EXAMPLE_MONTHS months ago
 *    (example-months.ts exampleOpening), its fixed deposit with it, and its months until now are written when it opens
 *    (seedExampleMonths): salary, bills paid by its bills instruction, card spending and the card paid in full, instalments, five
 *    monthly fund instructions and three shares bought once, each at the price recorded for its own day, and the goal set aside
 *    month by month. Each record is dated when it happened, says it is the example's history, and is written through the functions
 *    the engine's own records go through; its payees were added at the opening, so a payee added today is the only new one.
 *  - R17 I-GROW: Grow opens with holdings (investIn). Each is bought when the example opens through QED's own paper order path
 *    (the order sheet, the example's own approval, the engine carrying it out as it does a person's order, a receipt), and only
 *    where the desk's own rules complete it at once, so nothing is left waiting: the Nifty 50 ETF at the paper exchange's price
 *    while the exchange is open, and a liquid fund at a NAV already on record (its NAV day is the one before the business day its
 *    money arrives before 1:30 pm). At an hour when neither can complete (an evening, a weekend), nothing is bought and Grow
 *    opens empty, inviting the first order (the lead, 15 Dec: no crypto as a household's only holding). An order the sheet's own
 *    checks would refuse now, or a fund whose NAV day is not
 *    yet published, is never placed. No rule is loosened for these purchases made at the opening: what the desks will not do now is
 *    not done. (Its months before today are the example's history, written as R17 K-EXAMPLE says above.)
 *  - It is time-limited: EXAMPLE_MS (two hours) from the tap. Its session ends then, and the engine ends the account
 *    (endDueExamples, engine.ts): the account is erased as a deleted account is (records.ts eraseAccount: sessions, memberships,
 *    notices and everything personal deleted, free text overwritten, its key destroyed, the account stopped), and with nothing
 *    to keep (an invented household on paper money) its paper records may be purged at once (retain_until = erased_at).
 *  - It is limited, fairly (R17 H-DEMO3, H-DEMO4): on the installation, EXAMPLE_PER_HOUR (60) opened an hour, ended ones counted;
 *    from one address, EXAMPLE_PER_ADDRESS (ten) opened an hour and EXAMPLE_LIVE_PER_ADDRESS
 *    (three) open at once, so one address holds at most a twentieth of the installation's EXAMPLE_LIVE_MAX (60) at once; an IPv6 address is
 *    counted by its /64 (exampleAddressKey); and a request refused or failed costs the address nothing (charged in the opening's own
 *    transaction). The address is the visitor's: behind the deployment's one proxy hop (QED_TRUST_PROXY_HOPS=1, docs/DEPLOY.md) it
 *    is the entry the proxy appends, so a forwarding entry the visitor sends does not get round it, and visitors behind one proxy
 *    are counted apart.
 *  - It is offered only where QED runs on paper money (an example's balances are typed paper figures, refused in every other
 *    money mode by server/mode.ts).
 *  - Nothing is loosened for a real account: the rule reads the kind, which only this file writes, at the account's creation.
 *
 * Why not keep it: keeping an example would make a real household that its person never filled in, and a real household starts
 * empty and is filled by its person (G-SETUP). So no passkey is ever made for an example; "Create your own account" is the
 * way on, and it starts empty.
 */
import { endPresented, type NewSession, sessionFor } from './auth.ts'
import { AppError, audit, type Db, ist, newId } from './core.ts'
import { EXAMPLE_APPROVAL } from './approval-proof.ts'
import { confirmApproval, getApproval } from './approvals.ts'
import { readApprovalDocument } from './document-versions.ts'
import { storeMode } from './mode.ts'
import { EXAMPLE_FD, exampleSetup, openHousehold } from './household.ts'
import { addBill, addPayee, previewAction, submitApprovedAction } from './owner.ts'
import { cancelUnsentAtEnd } from './execute.ts'
import { log } from './log.ts'
import { storageErrorKind } from './incidents.ts'
import { freshness } from './market.ts'
import { instrument } from './registry.ts'
import { isSecurity, sessionOf } from './securities.ts'
import { allotmentNav, fundEntitlement } from './venues.ts'
import type { Ctx } from './types.ts'
import { withHome } from './home-currency.ts'
import { NOT_HOUSE } from './owners.ts'
import type { MoneyMode } from './mode.ts'
import { openSession, securityEvent } from './passkeys.ts'
import { sha256hex } from './receipts.ts'
import { eraseAccount, moneyInFlight } from './records.ts'
import { actor } from './workspaces.ts'
import { EXAMPLE_BILL_NOW, EXAMPLE_GOAL, EXAMPLE_PAYEES, exampleOpening, seedExampleMonths } from './example-months.ts'
import { DEFAULT_ZONE, isZone } from '../shared/zone.ts'

export const EXAMPLE_KIND = 'example'
/** How long an example lasts from the tap: two hours. */
export const EXAMPLE_MS = 2 * 3600_000
/**
 * Examples one address may open in an hour: ten (R17 H-DEMO4, the second judge walk: a judge who ends the example and opens it again
 * is served). At most EXAMPLE_LIVE_PER_ADDRESS of them are open at once, and EXAMPLE_PER_HOUR bounds the installation's total.
 */
export const EXAMPLE_PER_ADDRESS = 10
/** Examples open at once on the installation: 60 (R17 round I: a cohort of judges in one hour is served). */
export const EXAMPLE_LIVE_MAX = 60
/**
 * R17 H-DEMO4 (SEC-H M1): examples opened on the whole installation in an hour, however many addresses ask: 60 (30 until round I,
 * raised after the judge's walk DELTA-I so that a cohort of judges in one hour is served). An example ended at
 * once still counts (ending one gives nothing back), so opening and ending in turn does not reopen the door. This is what bounds
 * what ended examples leave in the store: at most 60 an hour, about 95 rows each until the operator's purge (see endDueExamples).
 */
export const EXAMPLE_PER_HOUR = 60
/**
 * The installation's count of examples opened this hour, kept beside the addresses' counts (`example:<address>`; no address is
 * written '~installation'), so whatever clears the example counts (a test stack's) clears it too.
 */
const INSTALLATION_KEY = 'example:~installation'
/** Examples open at once from one address: three (a panel of judges on one office network may share an address). */
export const EXAMPLE_LIVE_PER_ADDRESS = 3
/**
 * The address an example is counted against: an IPv4 address as it is, an IPv4-mapped IPv6 address as its IPv4 address, and an IPv6
 * address by its /64, the block one host or one home is usually given (so a host cannot count itself as many visitors).
 */
export function exampleAddressKey(ip: string): string {
  const a = ip.trim().toLowerCase().replace(/%.*$/, '')
  const mapped = /^(?:::|(?:0{1,4}:){5})ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a) // ::ffff:1.2.3.4, or written out in full
  if (mapped) return mapped[1]!
  if (!a.includes(':')) return a
  // an IPv4 tail ("::1.2.3.4") is two groups
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a)
  const text = v4 ? a.slice(0, v4.index) + [((+v4[1]! << 8) | +v4[2]!).toString(16), ((+v4[3]! << 8) | +v4[4]!).toString(16)].join(':') : a
  const [head, tail] = text.includes('::') ? text.split('::', 2) as [string, string] : [text, null]
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : []
  const groups = tail === null ? h : [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t]
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return a
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`
}

/** The one sentence a refused step says in an example: what happened, what was kept, what to do now. */
export const EXAMPLE_ONLY = 'The example household keeps to itself, so this step is not taken in it and nothing was changed. Create your own account to use it.'
/** And the one a read of other households says. */
export const EXAMPLE_OWN_READS = 'The example household keeps to itself, so what other households publish here is not shown in it. Create your own account to see it.'
/** Reads of what other households publish on the installation (the work directory, the desk's netting and quotes): an example reads only its own. */
const OTHERS_READS = /^\/api\/(earn\/directory|desk\/(netting|rfq))(\/|$)/

/**
 * What an example's session may change: its own household and nothing else (method, path as requested). Reading is open, as every
 * read is of the workspace the request acts in, except what other households publish (OTHERS_READS). Anything not listed is refused
 * for an example, so a route added later is too.
 */
const EXAMPLE_WRITES: readonly [string, RegExp][] = [
  ['POST', /^\/api\/auth\/(logout|example|example\/end)$/],
  // leaving the example for an own account: these open a new session in place of the example's (endPresented) and act for no one else
  ['POST', /^\/api\/auth\/(signup|login|passkey\/(signup|login)\/(begin|finish)|google\/(begin|finish))$/],
  ['PATCH', /^\/api\/profile$/],
  ['POST', /^\/api\/(ask|ask\/draft)$/],
  ['POST', /^\/api\/proposals\/(drafts|suggest)$/],
  ['POST', /^\/api\/proposals\/[^/]+\/(open|dismiss|confirm-payee)$/],
  ['POST', /^\/api\/actions(\/preview)?$/],
  // R17 H-DEMO3: the example's own approval (approveInExample: refused for every other kind), and a rule previewed, drafted, asked for and put in force in it
  ['POST', /^\/api\/approvals\/[^/]+\/example$/],
  ['POST', /^\/api\/programs(\/preview)?$/],
  // R17 J-QA (QA-JOURNEYS M1, M2): and a new draft of its own instruction, so Amend and a contradiction accepted before signing work in it
  ['POST', /^\/api\/programs\/[^/]+\/(approval|activate|discard-draft|draft)$/],
  // a job on paper with the paper client, whom the household plays itself: it names and reaches no other account
  ['POST', /^\/api\/earn\/(terms\/preview|jobs)$/],
  ['POST', /^\/api\/earn\/milestones\/[^/]+\/(submit|client)$/],
  ['POST', /^\/api\/actions\/[^/]+\/cancel$/],
  ['POST', /^\/api\/payees(\/check)?$/],
  ['POST', /^\/api\/abroad\/(prepare|payees)$/],
  ['POST', /^\/api\/bills$/],
  ['POST', /^\/api\/bills\/[^/]+\/cancel$/],
  ['POST', /^\/api\/goals\/[^/]+\/release\/prepare$/],
  ['POST', /^\/api\/fx\/(quote|goals)$/],
  ['POST', /^\/api\/fx\/goals\/[^/]+\/remove$/],
  ['POST', /^\/api\/cnhk\/sheet$/],
  ['POST', /^\/api\/commerce\/quotes$/],
  ['POST', /^\/api\/watchlist(\/remove)?$/],
  ['POST', /^\/api\/ideas(\/read)?$/],
  ['POST', /^\/api\/ideas\/[^/]+\/decide$/],
  ['POST', /^\/api\/lab\/(certificates\/check|hedge|proposals\/rebalance)$/],
  ['POST', /^\/api\/notices\/[^/]+\/(read|dismiss|ack)$/],
  ['POST', /^\/api\/notify\/prefs$/],
  ['POST', /^\/api\/spending\/example-history\/remove$/],
]

const isExample = (db: Db, personId: string): boolean => db.get<{ kind: string }>('SELECT kind FROM users WHERE id = ?', personId)?.kind === EXAMPLE_KIND

/** The example's end, for the person signed in; null for every other account. */
export function exampleOf(db: Db, personId: string): { endsAt: number } | null {
  const u = db.get<{ kind: string; created_at: number }>('SELECT kind, created_at FROM users WHERE id = ?', personId)
  return u?.kind === EXAMPLE_KIND ? { endsAt: u.created_at + EXAMPLE_MS } : null
}

/** Whether this installation offers the example (paper money only). */
export const exampleOffered = (mode: MoneyMode): boolean => mode === 'paper'

/** The dispatcher's question for every request with a session: null, or the sentence that refuses it for an example. */
export function exampleRefusal(db: Db, personId: string, method: string, path: string): string | null {
  if (!isExample(db, personId)) return null
  if (method === 'GET') return OTHERS_READS.test(path) ? EXAMPLE_OWN_READS : null
  return EXAMPLE_WRITES.some(([m, re]) => m === method && re.test(path)) ? null : EXAMPLE_ONLY
}

/** Examples open now from one address (exampleAddressKey), read from each live example's opening in the audit (at most EXAMPLE_LIVE_MAX rows). */
function liveFromAddress(db: Db, key: string, now: number): number {
  return db.all<{ ip: string | null }>(`SELECT a.ip FROM users u JOIN audit a ON a.user_id = u.id AND a.action = 'example.start' WHERE ${NOT_HOUSE} AND u.kind = '${EXAMPLE_KIND}' AND u.created_at > ? AND u.stop_at IS NULL AND NOT EXISTS (SELECT 1 FROM erasures e WHERE e.person_id = u.id)`, now - EXAMPLE_MS)
    .filter((r) => exampleAddressKey(r.ip ?? '') === key).length
}
const HOUR = 3600_000
/** Examples opened from one address in this hour's window (the window starts at the first of them). */
function openedThisHour(db: Db, key: string, now: number): number {
  const r = db.get<{ window_start: number; count: number }>('SELECT window_start, count FROM rate_limits WHERE key = ?', key)
  return !r || now - r.window_start >= HOUR ? 0 : r.count
}
/** Count one more opened, for an address or the installation: in the opening's own transaction, so a refused request costs nothing. */
function charge(db: Db, key: string, now: number): void {
  db.tx(() => {
    if (openedThisHour(db, key, now) === 0) db.run('INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET window_start = excluded.window_start, count = 1', key, now)
    else db.run('UPDATE rate_limits SET count = count + 1 WHERE key = ?', key)
  })
}
const PER_HOUR_WORDS = 'Ten examples have been opened from this address in the last hour. Try again later, or create your own account.'
const BUSY_HOUR_WORDS = 'Many people have opened the example in the last hour, so no new one was opened. Try again later, or create your own account.'
const liveExamples = (db: Db, now: number): number => db.get<{ n: number }>(`SELECT COUNT(*) n FROM users u WHERE ${NOT_HOUSE} AND u.kind = '${EXAMPLE_KIND}' AND u.created_at > ? AND u.stop_at IS NULL AND NOT EXISTS (SELECT 1 FROM erasures e WHERE e.person_id = u.id)`, now - EXAMPLE_MS)!.n

/**
 * R17 H-DEMO3 (DELTA-H H-01, H-02): the example opens lived-in. Through QED's own paths (addPayee with the paper bank's name check,
 * addBill), its household holds three payees the paper bank knows (each a match, so none asks to be confirmed) and the electricity
 * bill of 2,450 rupees due in three days: the first payment is chosen, not typed, and it is small enough to need no wait.
 */
export { EXAMPLE_PAYEES } // R17 K-EXAMPLE: kept in example-months.ts with the example's months
/** R17 K-EXAMPLE: the payees are added at the opening, months ago, when the household began paying them; the bill on record now is this month's electricity. */
function livedIn(db: Db, personId: string, opened: number, now: number): void {
  const ids = EXAMPLE_PAYEES.map((p) => addPayee(db, personId, p, opened).id)
  const bill = EXAMPLE_PAYEES.findIndex((p) => p.handle === EXAMPLE_BILL_NOW.handle)
  addBill(db, personId, { payeeId: ids[bill], amount: EXAMPLE_BILL_NOW.amount, dueAt: now + EXAMPLE_BILL_NOW.inDays * 86_400_000, memo: EXAMPLE_BILL_NOW.memo }, now)
}

/**
 * R17 H-DEMO3 (H-01): the example's first history, made right after it opens through the very paths a person's requests take, each
 * approved with the example's own approval: a payment of 1,500 rupees to Meera Nair, sent (the engine pays it on paper and keeps its
 * receipt within seconds), and the rule "Pay bills up to 3,000 rupees each" for the electricity payee, signed and put in force (it
 * tells an hour before it pays; the bill on record falls due after the example has ended, so a judge pays it by hand). Everything
 * stays inside the example's own household.
 */
/**
 * R17 H-DEMO4 (the second judge walk, H-01): what the example saves. A fixed deposit of 18 lakh rupees at opening, so that with the
 * bank's 8 lakh it holds 26 lakh against 24.2 lakh owed (net worth about 1.8 lakh, where the example's own figures alone came to
 * minus 16.2 lakh), and a goal, "Holiday in Kerala" of 1.2 lakh a year away, signed as the example's and put in force (sized so its
 * monthly share fits what the example can spare: the lead, 15 Dec, after I-ASK found 2 lakh in ten months left it short each month),
 * with 60,000 rupees set aside for it now from the bank by the "sum now" payment (owner.ts purpose 'goal').
 */
export { EXAMPLE_FD } // R17 J-POLISH: kept in household.ts, where set-up's example figures read it too
export { EXAMPLE_GOAL } // R17 K-EXAMPLE: signed at the opening and set aside month by month (example-months.ts)

export async function seedExampleActivity(ctx: Ctx, personId: string): Promise<void> {
  if (!exampleOf(ctx.db, personId)) return
  // in the example's own home currency, as a request in its session runs
  await withHome(ctx.db, personId, () => seedIn(ctx, personId))
}
async function seedIn(ctx: Ctx, personId: string): Promise<void> {
  const { db } = ctx
  // R17 K-EXAMPLE: its months first, from the opening on record (the household's opening entry) until now
  const opened = db.get<{ t: number }>(`SELECT effective_ts t FROM entries WHERE user_id = ? AND ref = 'opening'`, personId)?.t ?? ctx.clock.now()
  await seedExampleMonths(ctx, personId, opened, approveInExample)
  const payee = (handle: string) => db.get<{ id: string }>('SELECT id FROM payees WHERE user_id = ? AND handle = ?', personId, handle)?.id
  const meera = payee('meera.nair@upi')
  if (meera) {
    const pv = await previewAction(ctx, personId, { kind: 'payment', purpose: 'spend', payeeId: meera, amount: 150_000 })
    approveInExample(db, personId, personId, pv.approvalId, pv.docHash, undefined, ctx.clock.now())
    submitApprovedAction(ctx, personId, pv.approvalId)
  }
  await investIn(ctx, personId)
}

/**
 * R17 I-GROW: what the example buys when it opens, in rupees (paise), each a market order (a fund's at its NAV), each only when
 * its desk completes it at once.
 */
export const EXAMPLE_INVESTMENTS = {
  etf: { instrumentId: 'xchg:NIFTYBEES', amount: 2_500_000 },
  fund: { instrumentId: 'amfi:118701', amount: 5_000_000 },
} as const
/** How long after the opening the desk's rule must still hold: the engine carries the order out at its next passes, within seconds. */
const STILL_SO_FOR_MS = 60_000

/**
 * Whether the desk completes this purchase at once, by its own rules. The order sheet's own checks (previewAction runs the engine's
 * decide on it: the exchange open, the price fresh and agreeing with its independent source, the money there) are asked by placing
 * it; a fund's units are allotted at once only when its NAV day's NAV is already published (venues.ts allotmentNav, the fund desk's
 * own query), which nothing else checks, so it is asked here; and the exchange is still open a minute on, when the engine fills it.
 */
function completesAtOnce(ctx: Ctx, instrumentId: string, now: number): boolean {
  const inst = instrument(ctx.db, instrumentId)
  if (!inst || !inst.tradable) return false
  if (inst.kind === 'mutual_fund') {
    const day = fundEntitlement(inst, 'buy', now).minNavDate
    return fundEntitlement(inst, 'buy', now + STILL_SO_FOR_MS).minNavDate === day && !!allotmentNav(ctx.db, inst.id, day, ist(now).date)
  }
  if (isSecurity(inst)) return sessionOf(inst, now).open && sessionOf(inst, now + STILL_SO_FOR_MS).open
  // the paper crypto venue trades at every hour; its sheet fetches an order book (owner.ts buildOrder), so it is asked only with a
  // price for it already on record and fresh enough to fill on: an installation with no feed for it makes no call for the example
  return inst.kind === 'crypto_spot' && freshness(ctx.market.get(inst.id, 'ask'), inst, now).usableForExecution
}

/**
 * Buy one holding as a person would: the order sheet, then the example's own approval, then the order made. Not placed, and the
 * reason kept, when the sheet says the engine would refuse it now or when the example would be accepting a risk knowingly (below its
 * floor, into what its bank must keep): an example never signs that on its own. A failure leaves this holding out; the example opens.
 */
async function buyFor(ctx: Ctx, personId: string, item: { instrumentId: string; amount: number }): Promise<string | null> {
  const inst = instrument(ctx.db, item.instrumentId)!
  try {
    const pv = await previewAction(ctx, personId, { kind: 'order', instrumentId: item.instrumentId, side: 'buy', amount: item.amount, ...(inst.kind === 'mutual_fund' ? {} : { type: 'market' }) })
    if (pv.refusal) return pv.refusal
    // what the sheet would have the example accept, read through the one door for a stored document (document-versions.ts)
    const sheet = getApproval(ctx.db, personId, pv.approvalId)
    if (!sheet) return 'Its order sheet was not kept.'
    const knowingly = readApprovalDocument<{ acknowledged?: Record<string, unknown> }>(sheet).doc.acknowledged ?? {}
    if (Object.values(knowingly).some(Boolean)) return 'It would take the example below its floor or into what its bank must keep.'
    approveInExample(ctx.db, personId, personId, pv.approvalId, pv.docHash, undefined, ctx.clock.now())
    submitApprovedAction(ctx, personId, pv.approvalId)
    return null
  } catch (e) { return e instanceof Error ? e.message : String(e) }
}

/** The example's holdings, bought at its opening (header, R17 I-GROW). Said in its audit: what was bought, and why anything was not. */
async function investIn(ctx: Ctx, personId: string): Promise<void> {
  const now = ctx.clock.now()
  const bought: string[] = [], notBought: { instrumentId: string; why: string }[] = []
  const tryBuy = async (item: { instrumentId: string; amount: number }): Promise<void> => {
    const why = completesAtOnce(ctx, item.instrumentId, now) ? await buyFor(ctx, personId, item) : 'Its desk would not complete it at once now.'
    if (why === null) bought.push(item.instrumentId); else notBought.push({ instrumentId: item.instrumentId, why })
  }
  await tryBuy(EXAMPLE_INVESTMENTS.etf)
  await tryBuy(EXAMPLE_INVESTMENTS.fund)
  audit(ctx.db, now, personId, 'owner', 'example.invest', personId, { bought, notBought })
}

export interface StartedExample { session: NewSession; personId: string; endsAt: number; fresh: boolean }

/**
 * Open an example: the account, its household and a session that ends when it does, in the request's one transaction. A browser
 * that presents a live example's session is given that one again (a second tap makes no second example).
 */
export function startExample(db: Db, mode: MoneyMode, meta: { ip: string; ua: string; replaces?: string; timeZone?: unknown }, now: number): StartedExample {
  if (!exampleOffered(mode)) throw new AppError(409, 'example_unavailable', 'The example household is offered where QED runs on paper money. Create your own account to start.')
  const presented = sessionFor(db, meta.replaces, now)
  const mine = presented ? exampleOf(db, presented.userId) : null
  if (presented && mine && mine.endsAt > now) return { session: { token: meta.replaces!, csrf: presented.csrf, userId: presented.userId, expiresAt: presented.expiresAt }, personId: presented.userId, endsAt: mine.endsAt, fresh: false }
  endDueExamples(db, now, 20) // the ended ones go before the open ones are counted
  // R17 H-DEMO3: the bound is fair. The address is the visitor's (an IPv6 one by its /64); at most three opened from it an hour and at
  // most three open from it at once; and a request refused here, or one that fails, costs the address nothing (charged below, in the
  // opening's own transaction)
  const addr = exampleAddressKey(meta.ip), key = `example:${addr}`
  if (openedThisHour(db, key, now) >= EXAMPLE_PER_ADDRESS) throw new AppError(429, 'too_many', PER_HOUR_WORDS)
  if (liveFromAddress(db, addr, now) >= EXAMPLE_LIVE_PER_ADDRESS) throw new AppError(429, 'too_many', 'Three examples are open from this address now. End one to open another, or create your own account.')
  if (liveExamples(db, now) >= EXAMPLE_LIVE_MAX) throw new AppError(429, 'too_many', 'Many people are trying the example right now. Try again in a few minutes, or create your own account.')
  if (openedThisHour(db, INSTALLATION_KEY, now) >= EXAMPLE_PER_HOUR) throw new AppError(429, 'too_many', BUSY_HOUR_WORDS)
  const personId = newId('usr', now)
  const endsAt = now + EXAMPLE_MS
  // the household's days are counted in this device's zone, as set-up does; India's when the device gives none
  const timeZone = typeof meta.timeZone === 'string' && isZone(meta.timeZone) ? meta.timeZone : DEFAULT_ZONE
  // R17 H-DEMO4 (SEC-H m3): everything the opening writes is written as the example, never as whoever presented a session
  return actor.run({ personId, workspaceId: personId, role: 'owner', authMethod: EXAMPLE_KIND }, () => db.tx(() => {
    // asked again under the write
    if (openedThisHour(db, key, now) >= EXAMPLE_PER_ADDRESS) throw new AppError(429, 'too_many', PER_HOUR_WORDS)
    if (openedThisHour(db, INSTALLATION_KEY, now) >= EXAMPLE_PER_HOUR) throw new AppError(429, 'too_many', BUSY_HOUR_WORDS)
    charge(db, key, now)
    charge(db, INSTALLATION_KEY, now)
    db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES (?, ?, ?, '!', ?, '${EXAMPLE_KIND}')`, personId, `~example-${personId.slice(4).toLowerCase()}`, 'Example household', now)
    db.run(`INSERT INTO memberships (workspace_id, person_id, role, created_at, added_by) VALUES (?, ?, 'owner', ?, ?)`, personId, personId, now, personId)
    // R17 H-DEMO4 (the second judge walk, H-01): the example's figures with savings of its own in a fixed deposit (EXAMPLE_FD), so
    // Save opens with something in it and the household is worth more than it owes, as most households that borrow for a home are
    // R17 K-EXAMPLE: opened EXAMPLE_MONTHS months ago, its fixed deposit with it; its months are written after the opening (seedIn)
    const opened = exampleOpening(now, timeZone)
    const ex = exampleSetup('INR', { opening: { fd: EXAMPLE_FD } })
    openHousehold(db, personId, ex.opening, { ...ex.profile, timeZone, jurisdiction: 'IN' }, opened, mode)
    // R17 K-FIX-EXAMPLE (F9): no practice history before its months: its six months are its history, so Spend counts from its opening
    livedIn(db, personId, opened, now)
    endPresented(db, meta.replaces, meta.ip, now)
    const s = openSession(db, personId, { ua: meta.ua, method: 'example', credentialId: null, ip: meta.ip }, now)
    const expiresAt = Math.min(endsAt, s.expiresAt)
    db.run('UPDATE sessions SET expires_at = ? WHERE id_hash = ?', expiresAt, sha256hex(s.token))
    securityEvent(db, personId, 'account-created', { method: 'example' }, now)
    audit(db, now, personId, 'owner', 'example.start', personId, { endsAt, opened }, meta.ip)
    audit(db, now, personId, 'owner', 'household.open', null, { example: true, homeCurrency: 'INR', opened }, meta.ip)
    return { session: { ...s, expiresAt }, personId, endsAt, fresh: true }
  }))
}

/**
 * R17 H-DEMO4 (SEC-H m2, m3): open an example and make its first payment and rule (seedExampleActivity), all as the example: whoever
 * presented a session, a signed-in real person included, is the example from the start, so no row the opening writes names them.
 * When the first payment and rule fail, the whole start is undone: the address is given back what it was charged, the example's
 * session is revoked, and the example is ended at once (or, with money already on its way on paper, by its time once that has
 * settled). The installation's count is not given back: the example's rows stay in the store until the purge.
 */
export async function openExample(ctx: Ctx, mode: MoneyMode, meta: { ip: string; ua: string; replaces?: string; timeZone?: unknown }, now: number, seed: (ctx: Ctx, personId: string) => Promise<void> = seedExampleActivity): Promise<StartedExample> {
  const out = startExample(ctx.db, mode, meta, now)
  if (!out.fresh) return out
  try {
    await actor.run({ personId: out.personId, workspaceId: out.personId, role: 'owner', authMethod: EXAMPLE_KIND, session: sha256hex(out.session.token).slice(0, 12) }, () => seed(ctx, out.personId))
  } catch (e) {
    const { db } = ctx, key = `example:${exampleAddressKey(meta.ip)}`
    db.tx(() => {
      db.run('UPDATE rate_limits SET count = count - 1 WHERE key = ? AND window_start <= ? AND ? - window_start < ? AND count > 0', key, now, now, HOUR)
      db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', now, out.personId)
      audit(db, now, out.personId, 'system', 'example.start-undone', out.personId, {})
    })
    endOne(db, out.personId, now, now, 'undone')
    throw e
  }
  return out
}

/** R17 J-POLISH (RISK-236): the longest the opening waits for the engine to take up what it made. */
export const EXAMPLE_SETTLE_MS = 4_000
/**
 * R17 J-POLISH (RISK-236, DELTA-I N-I-01): wait until the engine has taken up every action the opening made (none left 'planned' or
 * 'submitting'), at most `waitMs`, and only while `running()` says an engine runs. The engine works in its own process and takes
 * them up at its next pass: returning first, the session showed Home the household as it was before them and Home redrew it a
 * moment later. Nothing is done here but reading: the engine alone carries them out. True when nothing is left to take up.
 */
export async function settleOpening(db: Db, personId: string, running: () => boolean, waitMs = EXAMPLE_SETTLE_MS): Promise<boolean> {
  const until = Date.now() + waitMs
  for (;;) {
    const left = db.get<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE user_id = ? AND state IN ('planned', 'submitting')`, personId)?.n ?? 0
    if (left === 0) return true
    if (!running() || Date.now() >= until) return false
    await new Promise((done) => setTimeout(done, 100))
  }
}

/**
 * End every example whose time is up (the engine, on each pass; and before a new one is opened): erased as a deleted account is,
 * each in its own transaction, once. Reads the kind in every statement, so it can touch no other account.
 *
 * What stays (measured 14 Dec: 94 rows written by an example, 95 left after its end): its stopped, credential-less account row, its
 * invented paper books and register entries (append-only; the house books are built from the register), its practice history, the
 * audit and the sealed logs. retain_until is set to the end, so the operator's purge (records.ts runPurge, a named approver with a
 * passkey) may remove them at once. Removing them automatically would lift append-only triggers without an approver: that is the
 * lead's decision, not this lane's.
 */
export function endDueExamples(db: Db, now: number, max = 200): number {
  let ended = 0
  const end = (u: { id: string; created_at: number }): void => {
    // one that fails is said and passed over: it never holds up those after it (a full or failing disk is the engine's, as before)
    try { if (endOne(db, u.id, Math.min(u.created_at + EXAMPLE_MS, now), now, 'time')) ended++ }
    catch (e) {
      if (storageErrorKind(e)) throw e
      log('engine', 'error', 'an example could not be ended; the next pass tries again', { personId: u.id, error: e instanceof Error ? e.message.slice(0, 200) : String(e) })
    }
  }
  // R17 H-SECFIX (SEC-I Major 2): first those whose time is up and that have not been ended. Each is ended here (erased; or, with money
  // still at a provider, stopped with its unsent actions cancelled), so it leaves this set and none is read here twice.
  for (const u of db.all<{ id: string; created_at: number }>(`SELECT u.id, u.created_at FROM users u WHERE ${NOT_HOUSE} AND u.kind = '${EXAMPLE_KIND}' AND u.created_at <= ? AND COALESCE(u.stop_reason, '') <> '${ENDED}' AND NOT EXISTS (SELECT 1 FROM erasures e WHERE e.person_id = u.id) ORDER BY u.created_at, u.id LIMIT ?`, now - EXAMPLE_MS, max)) end(u)
  // then those ended (by the visitor, or at their time) while money was in flight, erased once it has settled (SEC-H m1): visited in
  // turn from where the last pass stopped, so however many wait, each is visited within ceil(waiting / (4 * max)) passes and stuck
  // ones never starve the others (they filled the one LIMIT before: 800 waiting examples hid every later one)
  const from = waitingCursor.get(db) ?? { createdAt: Number.MIN_SAFE_INTEGER, id: '' }
  const waiting = db.all<{ id: string; created_at: number }>(`SELECT u.id, u.created_at FROM users u WHERE ${NOT_HOUSE} AND u.kind = '${EXAMPLE_KIND}' AND u.stop_reason = '${ENDED}' AND NOT EXISTS (SELECT 1 FROM erasures e WHERE e.person_id = u.id) AND (u.created_at > ? OR (u.created_at = ? AND u.id > ?)) ORDER BY u.created_at, u.id LIMIT ?`, from.createdAt, from.createdAt, from.id, max * 4)
  let last: { id: string; created_at: number } | undefined
  for (const u of waiting) { if (ended >= max) break; end(u); last = u }
  if (!waiting.length || (last === waiting[waiting.length - 1] && waiting.length < max * 4)) waitingCursor.delete(db) // the end of the list: the next pass starts again from the first
  else if (last) waitingCursor.set(db, { createdAt: last.created_at, id: last.id })
  // else none was visited (this pass's budget went to examples whose time is up): the next pass starts where this one would have
  return ended
}
/** The stop reason of an ended example (its rows erased, or waiting for money in flight to settle). */
const ENDED = 'Example ended'
/** Where the last pass stopped among the ended examples waiting for money in flight (per store; a new process starts from the first). */
const waitingCursor = new WeakMap<Db, { createdAt: number; id: string }>()


/** "End the example": the visitor ends their own example at once, as its time would. False when the person is not a live example. */
export function endExampleNow(db: Db, personId: string, now: number): boolean {
  const live = db.get(`SELECT 1 FROM users WHERE id = ? AND kind = '${EXAMPLE_KIND}' AND stop_at IS NULL AND NOT EXISTS (SELECT 1 FROM erasures e WHERE e.person_id = users.id)`, personId)
  if (!live) return false
  // R17 H-DEMO4 (SEC-H m1; the lead, H1): with money still on its way on paper, the example ends now all the same, as at its time:
  // stopped (nothing runs for it, records.ts eraseAccount's rule), its sessions deleted, its approval refused, and (H-SECFIX) what
  // nothing has sent cancelled. Its rows are erased by the engine's pass (endDueExamples) once nothing is in flight, never mid-flight.
  endOne(db, personId, now, now, 'visitor')
  return true
}

/**
 * One example ended, in one transaction: erased as a deleted account is, its paper records purgeable at once, and said in the audit.
 * R17 H-SECFIX (SEC-I Major 2): first, what nothing has sent is cancelled (a payment waiting, one planned or awaiting its approval:
 * execute.ts cancelUnsentAtEnd), so a wait never holds the erasure back and nothing queued runs after the end.
 * R17 H-DEMO4 (SEC-H m1): never erased with money in flight (records.ts moneyInFlight, read in the same transaction): then it is
 * stopped and said ended (once), its sessions deleted, and false; a later pass erases it once that money has settled or been refused.
 */
function endOne(db: Db, id: string, requestedAt: number, now: number, by: 'time' | 'visitor' | 'undone'): boolean {
  return db.tx(() => {
    // erased already (the API's pass and the engine's may meet on one): nothing more to do
    if (!isExample(db, id) || db.get('SELECT 1 FROM erasures WHERE person_id = ?', id)) return false
    const cancelled = cancelUnsentAtEnd(db, id, now, 'Cancelled when the example ended, before it was sent. Nothing was sent, and any money set aside for it is free again.')
    if (moneyInFlight(db, id).length) {
      // ended once: a later pass that finds money still in flight writes nothing more (hundreds may wait, each visited in turn)
      const was = db.get<{ r: string | null; s: number | null }>('SELECT stop_reason r, stop_at s FROM users WHERE id = ?', id)
      const already = was?.r === ENDED && was.s !== null
      if (!already) {
        db.run(`UPDATE users SET stop_at = COALESCE(stop_at, ?), stop_reason = '${ENDED}' WHERE id = ? AND kind = '${EXAMPLE_KIND}'`, now, id)
        db.run('DELETE FROM sessions WHERE user_id = ?', id)
      }
      if (!already || cancelled) audit(db, now, id, 'system', 'example.ended', id, { by, erased: 'once nothing is in flight', ...(cancelled ? { cancelled } : {}) })
      return false
    }
    eraseAccount(db, id, requestedAt, now)
    db.run(`UPDATE users SET stop_reason = 'Example ended' WHERE id = ? AND kind = '${EXAMPLE_KIND}'`, id)
    // an invented household on paper money: nothing to keep, so its paper records may be purged at once
    db.run(`UPDATE erasures SET retain_until = erased_at WHERE person_id = ? AND EXISTS (SELECT 1 FROM users WHERE id = ? AND kind = '${EXAMPLE_KIND}')`, id, id)
    audit(db, now, id, 'system', 'example.ended', id, { by, ...(cancelled ? { cancelled } : {}) })
    return true
  })
}

/** What the example's approval is refused with, for every account that is not a live example: approving takes a passkey. */
export const EXAMPLE_APPROVAL_ONLY = 'Only the example household approves without a passkey. Nothing was approved: approve it with your passkey.'

/**
 * R17 H-DEMO3: "Approve in the example". The example household approves its own payment, order or rule with this one tap, no
 * passkey, recorded on the approval as the example's (method 'example', evidence { example: true, personId }); approval-proof.ts
 * exampleApprovalProof is what every spending path then checks. Refused, with nothing recorded, unless the person asking is a live
 * example account acting in its own household on paper money: the kind is read here, from the account, and again by the proof.
 */
export function approveInExample(db: Db, personId: string, userId: string, approvalId: string, docHash: string, sessionHash: string | undefined, now: number): { id: string; confirmedAt: number | null; method: typeof EXAMPLE_APPROVAL; complete: true } {
  const live = db.get(`SELECT 1 FROM users u WHERE u.id = ? AND u.kind = '${EXAMPLE_KIND}' AND u.stop_at IS NULL AND NOT EXISTS (SELECT 1 FROM erasures e WHERE e.person_id = u.id)`, personId)
  if (!live || personId !== userId || storeMode(db) !== 'paper') throw new AppError(403, 'example_approval_only', EXAMPLE_APPROVAL_ONLY)
  const a = getApproval(db, userId, approvalId)
  if (!a) throw new AppError(404, 'not_found', 'That approval request was not found.')
  if (a.purpose !== 'action' && a.purpose !== 'program-version') throw new AppError(403, 'example_approval_only', 'The example household approves its payments, orders and rules. This one takes your own account and its passkey; nothing was approved.')
  // confirmed and said in the audit together, or neither
  const done = db.tx(() => {
    const c = confirmApproval(db, userId, approvalId, { method: EXAMPLE_APPROVAL, docHash, evidence: { example: true, personId }, sessionHash }, now)
    audit(db, now, personId, 'owner', 'example.approve', a.subject, { approvalId, docHash: a.doc_hash })
    return c
  })
  return { id: done.id, confirmedAt: done.confirmed_at, method: EXAMPLE_APPROVAL, complete: true }
}
