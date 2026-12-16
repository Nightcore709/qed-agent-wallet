/**
 * What the household is worth now, what is committed, and the worst case the protection floor is measured against.
 * What is free to use is worked out in liquidity.ts: bank money beyond what everything already due will need.
 *
 * Valuation uses the price a sale would actually get: the bid for traded instruments, the latest published NAV for
 * funds. Every value carries the age of the price behind it. The worst case applies each holding's limit (the
 * largest fall allowed for between checks), subtracts card debt and the commitments due in the next 30 days.
 * A limit marked "modelled" has not been calibrated; the result is then labelled illustrative (D-048).
 */
import { cnhkHeldCount, cnhkHoldings, cnhkValueIn } from './cn-hk-holdings.ts'
import { allowedSql } from './deployment.ts'
import { holdingPricedByDenied, instrumentsPricedByDenied, PRICED_BY_DENIED } from './fill-provenance.ts'
import { usPriceState, type UsPriceState } from './us-prices.ts'
import { pausedFor } from './dispute-pause.ts'
import { addDays, type Db, parse } from './core.ts'
import { countedValue, foreignHeldWorst } from './foreign-worst.ts'
import { type CurrencyBalance, pricedTotal } from './fx.ts'
import { rateUnusable, referenceRates } from './fx-rates.ts'
import { householdHome } from './home-currency.ts'
import { countedUsd, translateUsd } from './us-money.ts'
import { isUsVenue } from './us-equities.ts'
import { getProfile, nextMonthly, type Profile, zoneOf } from './household.ts'
import { account, available, balance, heldAmount, openCost } from './ledger.ts'
import { dateText, HORIZON_DAYS, instalmentsNotTaken, type Liquidity, liquidity } from './liquidity.ts'
import { type Freshness, freshness, type Market, type PriceType, type Tick } from './market.ts'
import type { HoldingStory } from './performance.ts'
import { type Instrument, instrument, term, termValue, isCalibrated } from './registry.ts'
import { allSetAside, onItsWay, setAside } from './setaside.ts'
import { authorityOrNull, readAuthority, tryReadAuthority } from './document-versions.ts' // R17 EXCHANGE (review M2): the one door for an authority
import { fromAmountText, numberOrNull } from '../shared/amount-text.ts'
import { fraction, mulDiv, notional, parseDec, parsePrice, pow10, PRICE_SCALE, quantityFor } from '../shared/fixed.ts'
import { dayIn, dayStartIn, dayStartIst, istDate } from '../shared/period.ts'
import { IN_PART_FILL_PAISE, securityCosts } from './securities.ts'
import { homeMoneyExact } from '../shared/home-money.ts'
import { convertMinor, CURRENCY_NAMES, FOREIGN_CURRENCIES, minorUnit, money, moneyText, type Currency } from '../shared/currency.ts'
import { pairRate, pairRefusal } from './pair-table.ts'
import { DEFAULT_ZONE, isZone, zonedInstant, zonedParts } from '../shared/zone.ts'

export interface HoldingView {
  /** qtyAtoms: the holding in base atoms as a number when a JavaScript number holds it exactly, else null; qtyAtomsText is always exact. */
  instrumentId: string; name: string; kind: string; asset: string; qty: string; qtyAtoms: number | null; qtyAtomsText: string; baseScale: number
  priceType: PriceType | null; price: string | null; priceSourceTs: number | null; priceRecvTs: number | null; provider: string | null
  fresh: Freshness
  value: number | null          // paise, at the bid or NAV
  cost: number                  // paise, open lots
  /** Set on a public installation when a lot of this holding was priced by a source it may not display: the cost, the "bought at" price and the gain are not shown or computed (fill-provenance.ts). */
  costHidden?: string
  limit: number                 // fraction of value assumed lost in the worst case
  limitStatus: string           // 'verified' | 'modelled' | ...
  limitNote: string
  worst: number | null          // value after the limit, paise
  held: string                  // quantity reserved by open orders
  /** A holding quoted in another currency (a US share): its currency, its value in it in minor units, and how it was turned into the home currency (value and worst are in the home currency). */
  quoteCurrency?: string; nativeValue?: number | null; nativeCost?: number
  translation?: { rate: string | null; source: string | null; label: string | null; observedAt: number | null; why: string | null }
  /** Why `value` is null when a price was received but could not be used (a rate that is synthetic or out of date). */
  why?: string | null
  /** What it was bought at, why it changed and its annual rate (server/performance.ts); added where a screen shows them (/api/home). */
  story?: HoldingStory
  /** Today's change in its value, with the earlier price it is measured from, or null with the reason (dayChanges below); added by overview(). */
  dayChange?: DayChange
}

const fmtQty = (atoms: bigint, scale: number): string => {
  const s = atoms.toString().padStart(scale + 1, '0')
  const out = scale ? `${s.slice(0, -scale)}.${s.slice(-scale)}` : s
  return scale ? out.replace(/0+$/, '').replace(/\.$/, '') : out
}

/** The price a holder would be paid: bid for a venue with a book, NAV for a fund. */
export function exitPrice(market: Market, inst: Instrument): { tick: Tick | undefined; type: PriceType } {
  const type: PriceType = inst.kind === 'mutual_fund' ? 'nav' : 'bid'
  return { tick: market.get(inst.id, type), type }
}

export function limitFor(db: Db, inst: Instrument): { fall: number; status: string; note: string } {
  const t = term(db, inst.meta.limitTerm ?? `limit.${inst.id}`)
  const fall = Number(t?.value.fall ?? 1)
  return { fall: Number.isFinite(fall) && fall >= 0 && fall <= 1 ? fall : 1, status: t?.status ?? 'modelled', note: t ? `${t.source}${t.value.window ? `; window: ${String(t.value.window)}` : ''}` : 'No limit on record: treated as a total loss' }
}

const pickState = (s: UsPriceState): { label: string; source: string; sourceTs: number | null; exchange: string; text: string } => ({ label: s.label, source: s.source, sourceTs: s.sourceTs, exchange: s.exchange, text: s.text })
export function holdings(db: Db, market: Market, userId: string, now: number): HoldingView[] {
  const home = householdHome(db, userId)
  const rows = db.all<{ code: string; amount: string }>(`SELECT a.code, b.amount_text amount FROM accounts a JOIN balances b ON b.account_id = a.id WHERE a.user_id = ? AND LOWER(a.code) LIKE LOWER('pos:%') AND b.amount_text != '0'`, userId)
  const out: HoldingView[] = []
  for (const r of rows) {
    const inst = instrument(db, r.code.slice(4))
    if (!inst) continue
    const qty = fromAmountText(r.amount, `the holding ${r.code}`)
    const { tick, type } = exitPrice(market, inst)
    const fresh = freshness(tick, inst, now)
    const lim = limitFor(db, inst)
    const nativeValue = tick ? notional(qty, inst.baseScale, parsePrice(tick.price), inst.quoteScale, 'down') : null
    // A US share is worth dollars. Its value is turned into the home currency at the reference rate (never at a price anyone can trade
    // at), and in the worst case also loses the foreign haircut, then its own limit (us-money.ts); no usable rate means no value.
    const us = isUsVenue(inst)
    const tr = us && nativeValue !== null ? translateUsd(market, now, nativeValue, home, 'floor') : null
    const value = us ? (tr?.home ?? null) : nativeValue
    const counted = us && nativeValue !== null ? countedUsd(market, now, nativeValue, home).counted : value
    const worst = value === null || counted === null ? null : counted - (counted * BigInt(Math.round(lim.fall * 1_000_000))) / 1_000_000n
    const nativeCost = openCost(db, userId, inst.id).cost
    const costHome = us ? (translateUsd(market, now, nativeCost, home, 'floor').home ?? 0n) : nativeCost
    out.push({
      instrumentId: inst.id, name: inst.name, kind: inst.kind, asset: inst.base_asset, qty: fmtQty(qty, inst.baseScale), qtyAtoms: numberOrNull(qty), qtyAtomsText: qty.toString(), baseScale: inst.baseScale,
      priceType: tick ? type : null, price: tick?.price ?? null, priceSourceTs: tick?.sourceTs ?? null, priceRecvTs: tick?.recvTs ?? null, provider: tick?.provider ?? null, fresh,
      value: value === null ? null : Number(value), cost: Number(costHome), ...(holdingPricedByDenied(db, userId, inst.id) ? { costHidden: PRICED_BY_DENIED } : {}), limit: lim.fall, limitStatus: lim.status, limitNote: lim.note,
      worst: worst === null ? null : Number(worst), held: fmtQty(heldAmount(db, userId, r.code), inst.baseScale),
      ...(us ? { quoteCurrency: inst.quote_asset, nativeValue: nativeValue === null ? null : Number(nativeValue), nativeCost: Number(nativeCost), usPrice: pickState(usPriceState(market, inst.id, now)), translation: tr ? { rate: tr.rate, source: tr.source, label: tr.label, observedAt: tr.observedAt, why: tr.why } : { rate: null, source: null, label: null, observedAt: null, why: null }, why: tr?.why ?? null } : {}),
    })
  }
  return out.sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
}

export interface Commitment { kind: 'bill' | 'emi' | 'program' | 'card'; label: string; amount: number; dueAt: number; subject?: string; certain: boolean; runMode?: string; by?: { id: string; runMode?: string; title: string }; unpaid?: string }

/**
 * Who will pay a bill. An active bills instruction pays it only if it names the payee and the bill is within its cap;
 * otherwise nobody will, and the owner should know that before the due date, not after.
 */
export function billCover(db: Db, userId: string, handle: string, amount: number): { id: string; title: string; runMode: string } | { reason: string } {
  // While QED is paused no instruction pays anything, so no bill is covered (R7-111 F4): the owner must see it as theirs.
  const paused = db.get<{ stop_at: number | null }>('SELECT stop_at FROM users WHERE id = ?', userId)?.stop_at != null
  // A reported problem on the rail holds QED's own payments there too (dispute-pause.ts)
  const problem = pausedFor(db, userId, 'paper-rail')
  const progs = db.all<{ id: string; title: string; params_json: string; authority_json: string }>(
    `SELECT p.id, p.title, v.params_json, v.authority_json FROM programs p JOIN program_versions v ON v.program_id = p.id AND v.version = p.live_version WHERE p.user_id = ? AND p.state = 'active' AND p.kind = 'bills'`, userId)
  let cap: number | null = null
  for (const g of progs) {
    const prm = parse<{ payeeHandles?: string[]; capPerBill?: number }>(g.params_json, {})
    if (!prm.payeeHandles?.includes(handle)) continue
    if (amount <= (prm.capPerBill ?? 0)) return paused ? { reason: `QED is paused, so "${g.title}" will not pay it until you resume QED.` } : problem ? { reason: `You reported a problem on this account, so "${g.title}" will not pay it until you release the pause.` } : { id: g.id, title: g.title, runMode: authorityOrNull(g.authority_json)?.runMode ?? 'auto' }
    cap = Math.max(cap ?? 0, prm.capPerBill ?? 0)
  }
  return { reason: cap === null ? 'No instruction pays this payee.' : `It is above the ${homeMoneyExact(cap)} cap on your bills instruction, so QED will not pay it.` }
}

/** How far the worst case looks for what is due: its "due in the next 30 days", to the millisecond. */
export const FLOOR_DUE_MS = 30 * 86_400_000
const LOAN_FIGURES = [['loan:personal', 'personalLoanEmi', 'Personal loan instalment'], ['loan:home', 'homeLoanEmi', 'Home loan instalment']] as const
/**
 * The zone the floor's dues are read in (P4): the household's own when its record holds a zone this build knows, else India's. A
 * record whose zone cannot be read is read as India's, as the reserve reads it (home-currency.ts zoneOfJson), so the worst case
 * never fails on it: until R17 the worst case read India's zone for every household and could not fail on a zone.
 */
const duesZone = (p: Profile): string => { const z = zoneOf(p); return isZone(z) ? z : DEFAULT_ZONE }
/**
 * The instant the worst case's 30 days weigh an instalment at: the earlier of 09:00 on its day in the household's zone (when the paper
 * bank takes it) and 09:00 on the same day in India's (how the worst case read every instalment until R17). So a due counts if it falls
 * within the window in EITHER zone: India's count is a lower bound, and a household west of India is never counted less than before.
 */
const countedAt = (at: number, zone: string): number => Math.min(at, zonedInstant(zonedParts(at, zone).date, '09:00', DEFAULT_ZONE))

/**
 * Money already promised in the coming days: registered bills, loan instalments, and what active programs will move.
 *
 * Loan instalments (R17, the floor lane). The worst case subtracts these, so each loan is counted as it will in fact be asked for:
 *   - each instalment counts as the larger of the household's instalment figure and what the paper bank will take, which is more than
 *     the figure when the month's interest is (P3). Never less than the figure;
 *   - "09:00 on the instalment day" is read in the household's own time zone, as the paper bank reads it (P4). A household that chose
 *     none is read in India's, so for every household opened before this nothing changes;
 *   - a loan's instalments are the larger of two counts (P2). (A) As before R17: every instalment day up to the horizon while anything
 *     is owed on the loan. (B) The paper bank's own schedule (liquidity.ts instalmentsNotTaken, the reserve's list): one that fell due
 *     and was not taken first, then those to come, until the loan is repaid. Until R17 an instalment the bank could not take left this
 *     list the minute it fell due. Counting (B)'s untaken ones on top of (A) instead would count a loan's last instalment twice, more
 *     than the loan can ask (found by the property, seed 20261210): the larger of the two never does, and is never less than (A).
 */
export function commitments(db: Db, userId: string, now: number, horizonMs: number, p: Profile = getProfile(db, userId)): Commitment[] {
  const out: Commitment[] = []
  const until = now + horizonMs
  const bills = db.all<{ id: string; amount: number; due_at: number; name: string; handle: string }>(
    `SELECT b.id, b.amount, b.due_at, y.name, y.handle FROM bills b JOIN payees y ON y.id = b.payee_id WHERE b.user_id = ? AND b.state IN ('due', 'scheduled') AND b.due_at <= ? ORDER BY b.due_at`, userId, until)
  for (const b of bills) { const cover = billCover(db, userId, b.handle, b.amount); out.push({ kind: 'bill', label: b.name, amount: b.amount, dueAt: b.due_at, subject: b.id, certain: true, ...('id' in cover ? { by: cover } : { unpaid: cover.reason }) }) }
  const zone = duesZone(p)
  let asTaken: ReturnType<typeof instalmentsNotTaken> | null = null
  for (const [code, field, label] of LOAN_FIGURES) {
    const emi = p[field]
    if (emi <= 0 || balance(db, userId, code) <= 0n) continue
    asTaken ??= instalmentsNotTaken(db, userId, now, p, zone)
    const schedule = asTaken.filter((i) => i.code === code), bankTakes = new Map(schedule.map((i) => [i.at, i.amount]))
    const byDay: Commitment[] = [], byBank: Commitment[] = []
    // (A): the household's zone's days, each weighed at the earlier of its two instants (countedAt); then India's own days that fall in
    // the window and that no day of the household's already covers (east of India a day can fall in India's window alone)
    const seen = new Set<string>()
    for (let at = nextMonthly(now, p.emiDay, '09:00', zone); countedAt(at, zone) <= until; at = nextMonthly(at, p.emiDay, '09:00', zone)) {
      const c = countedAt(at, zone)
      seen.add(zonedParts(at, zone).date)
      byDay.push({ kind: 'emi', label, amount: Math.max(emi, bankTakes.get(at) ?? 0), dueAt: c, certain: true })
    }
    for (let at = nextMonthly(now, p.emiDay, '09:00', DEFAULT_ZONE); at <= until; at = nextMonthly(at, p.emiDay, '09:00', DEFAULT_ZONE)) {
      if (!seen.has(zonedParts(at, DEFAULT_ZONE).date)) byDay.push({ kind: 'emi', label, amount: Math.max(emi, bankTakes.get(at) ?? 0), dueAt: at, certain: true })
    }
    for (const i of schedule) if (countedAt(i.at, zone) <= until) byBank.push({ kind: 'emi', label, amount: Math.max(emi, i.amount), dueAt: countedAt(i.at, zone), certain: true })
    const total = (xs: Commitment[]): number => xs.reduce((s, c) => s + c.amount, 0)
    out.push(...(total(byBank) >= total(byDay) ? byBank : byDay)) // on a tie, the bank's schedule: the untaken instalment is the real one
  }
  const progs = db.all<{ id: string; title: string; kind: string; next_due_at: number | null; params_json: string; authority_json: string }>(
    `SELECT p.id, p.title, p.kind, p.next_due_at, v.params_json, v.authority_json FROM programs p JOIN program_versions v ON v.program_id = p.id AND v.version = p.live_version
     WHERE p.user_id = ? AND p.state = 'active' AND p.next_due_at IS NOT NULL AND p.next_due_at <= ?`, userId, until)
  for (const g of progs) {
    const prm = parse<{ amount?: number; target?: number; name?: string }>(g.params_json, {})
    // how it runs, so Coming up does not call a run QED's that waits for the owner's approval (walkthrough F31)
    const runMode = authorityOrNull(g.authority_json)?.runMode
    if (g.kind === 'invest' && typeof prm.amount === 'number') out.push({ kind: 'program', label: g.title, amount: prm.amount, dueAt: g.next_due_at!, subject: g.id, certain: false, ...(runMode ? { runMode } : {}) })
    // a goal's next contribution: its monthly figure, or what is left to reach the target when that is less
    if (g.kind === 'goal' && typeof prm.amount === 'number' && typeof prm.target === 'number') {
      const left = prm.target - setAside(db, userId, g.id) - onItsWay(db, userId, g.id)
      if (left > 0) out.push({ kind: 'program', label: `Set aside for ${prm.name ?? g.title}`, amount: Math.min(prm.amount, left), dueAt: g.next_due_at!, subject: g.id, certain: false, ...(runMode ? { runMode } : {}) })
    }
  }
  return out.sort((a, b) => a.dueAt - b.dueAt)
}

/** One bill or instalment that falls due after the worst case's 30 days and inside the reserve's view (dueLater). */
export interface LaterDue { kind: 'bill' | 'emi'; label: string; amount: number; dueAt: number; subject?: string }
export interface DueLater {
  /** Everything in `items`, added up: what the second floor check subtracts from the worst case. */
  total: number
  items: LaterDue[]
  /** The instant after which a due is "later" (30 days from now: the edge of the worst case's own term), and the last day counted (the last day of the reserve's view). */
  after: number; through: string
}
/** The first instant outside the reserve's view: the start of day 150, counted in the household's own zone. */
const viewEnd = (now: number, zone: string): number => zonedInstant(addDays(zonedParts(now, zone).date, HORIZON_DAYS), '00:00', zone)

/**
 * R17 (the floor lane, P8): what is on record to fall due AFTER the 30 days the worst case counts and INSIDE the 150 days the reserve
 * looks at: a registered bill still owed, at its amount; a loan instalment on the paper bank's own schedule (liquidity.ts
 * instalmentsNotTaken, the reserve's list: none once the loan would be repaid), at the larger of the household's figure and what the bank
 * will take, as the worst case will count it when it comes into its 30 days. It is the reserve's own list of what is due, gross: no
 * income is set against it and everyday spending is not in it. (The worst case's 30 days can also count an instalment day after the
 * schedule has repaid a loan, its rule from before R17, kept so that nothing is counted less than it was: that is not a due, and it is
 * not listed here.)
 *
 * The second floor check (policy.ts) makes the worst case's comparison once more with this taken off. The edge between the two terms is
 * one instant, 30 days from now, so a due is never in both and nothing in the reserve's view is in neither. A bill is listed until it
 * is paid, as in the worst case's own term (commitments, above).
 */
export function dueLater(db: Db, userId: string, now: number, profile: Profile = getProfile(db, userId)): DueLater {
  const zone = duesZone(profile), after = now + FLOOR_DUE_MS, end = viewEnd(now, zone)
  const items: LaterDue[] = []
  for (const b of db.all<{ id: string; amount: number; due_at: number; name: string }>(
    `SELECT b.id, b.amount, b.due_at, y.name FROM bills b JOIN payees y ON y.id = b.payee_id WHERE b.user_id = ? AND b.state IN ('due', 'scheduled') AND b.due_at > ? AND b.due_at < ? ORDER BY b.due_at`, userId, after, end)) items.push({ kind: 'bill', label: b.name, amount: b.amount, dueAt: b.due_at, subject: b.id })
  if (LOAN_FIGURES.some(([code, field]) => profile[field] > 0 && balance(db, userId, code) > 0n)) {
    for (const i of instalmentsNotTaken(db, userId, now, profile, zone)) {
      const c = countedAt(i.at, zone) // the instant the worst case will weigh it at: it is in view when that is (found by the property, seed 271828)
      if (c > after && c < end) items.push({ kind: 'emi', label: i.label, amount: Math.max(profile[LOAN_FIGURES.find(([code]) => code === i.code)![1]], i.amount), dueAt: i.at })
    }
  }
  items.sort((a, b) => a.dueAt - b.dueAt)
  return { total: items.reduce((s, i) => s + i.amount, 0), items, after, through: addDays(zonedParts(now, zone).date, HORIZON_DAYS - 1) }
}

/**
 * R17 (P7, finding D5): what the floor counts as due under a given set of household figures. `within`: the certain dues of the worst
 * case's own 30 days (what worstCase subtracts). `total`: those and what falls due after them inside the reserve's view (what the second
 * floor check subtracts as well). A change to the figures, or the removal of a bill, that lowers either gives QED's instructions more
 * room under the floor, so it is a loosening like a lower floor: it needs the passkey and waits out the delay (loosening.ts).
 */
export function floorDues(db: Db, userId: string, now: number, profile: Profile = getProfile(db, userId)): { within: number; total: number } {
  const within = commitments(db, userId, now, FLOOR_DUE_MS, profile).filter((c) => c.certain).reduce((s, c) => s + c.amount, 0)
  return { within, total: within + dueLater(db, userId, now, profile).total }
}

/**
 * R17 (P8), for the floor's screens: what the second floor check counts and where it leaves the household, with the one line that says
 * so. The worst case, the floor and the room above it are shown as they were; this is beside them, and it is what QED's own purchases
 * are sized by: `above` is the room they have under BOTH checks (the smaller of the two, since nothing is ever added back here).
 */
export interface FloorLater { due: number; through: string; worst: number; above: number; items: LaterDue[]; line: string }
export function floorLater(db: Db, userId: string, now: number, w: Pick<WorstCase, 'gHat' | 'line'>, profile: Profile = getProfile(db, userId)): FloorLater {
  const later = dueLater(db, userId, now, profile)
  const worst = w.gHat - later.total, above = worst - w.line
  const line = later.total > 0
    ? `When QED decides, it also counts ${homeMoneyExact(later.total)} on record that falls due after the next 30 days and by ${dateText(later.through)}: with that counted, your worst case is ${homeMoneyExact(worst)}, ${above >= 0 ? `${homeMoneyExact(above)} above` : `${homeMoneyExact(-above)} below`} your floor.`
    : `Nothing on record falls due after the next 30 days and by ${dateText(later.through)}, so QED decides on the worst case as it stands.`
  return { due: later.total, through: later.through, worst, above, items: later.items, line }
}

/**
 * R17 (P1): which of the floor's two terms holds a registered bill, if either. 'within': the worst case's own 30 days, so the worst
 * case subtracts it already and paying it changes nothing. 'later': what falls due after them inside the reserve's view (dueLater), so
 * the second check's figure subtracts it already, and the worst case itself does not. Neither: a bill that is not this household's, is
 * no longer owed, is due beyond the reserve's view, or is being paid for more than it is. Paying that one is a payment like any other.
 * Until R17 every payment that named a bill was taken as "counted already", whenever the bill fell due (finding K1).
 */
export function billCounted(db: Db, userId: string, billId: string, amount: bigint, now: number, profile: Profile = getProfile(db, userId)): 'within' | 'later' | null {
  const b = db.get<{ amount: number; due_at: number; state: string }>(`SELECT b.amount, b.due_at, b.state FROM bills b JOIN payees y ON y.id = b.payee_id WHERE b.id = ? AND b.user_id = ?`, billId, userId)
  if (!b || (b.state !== 'due' && b.state !== 'scheduled') || amount > BigInt(b.amount)) return null
  if (b.due_at <= now + FLOOR_DUE_MS) return 'within'
  return b.due_at < viewEnd(now, duesZone(profile)) ? 'later' : null
}

/** What a buy puts at risk under its instrument's limit: its size times the limit's fall, rounded up (the engine's own figure; policy.ts re-exports it). */
export const atRiskUnderLimit = (size: bigint, fall: number): bigint => mulDiv(size, BigInt(Math.round(fall * 1_000_000)), 1_000_000n, 'up')

/**
 * D-243 (b), R15-FA-24: what a buy puts at risk toward the floor. Its charges and the spread (what it pays above what the holding is
 * then valued at, the bid) are lost for certain, so they count in full; only the rest falls under the instrument's limit. One function:
 * decide() for an immediate buy, waitingOrders for what is set aside or in transit, the fill gate with a fill's own figures, and so
 * maxOrder (which asks decide()). Every part rounds up, against the household.
 *
 * Before a fill the spread is not known: the estimate takes the spread as it stands (bid and ask now) and the charges on the whole size
 * (never less than on what will be bought). The fill gate decides again with the fill's actual figures, so a wrong estimate can only leave
 * an order resting, never take the household below its floor. A US, Chinese or Hong Kong share counts as nothing toward the floor, so the
 * money for it is taken off whole elsewhere (policy.ts, waitingOrders, the desk): its charges and spread are inside that already.
 */
/** `short`: the book as it stands cannot fill this size at all (crypto); the engine refuses such an order with that reason (R15-FA-26). */
export interface BuyRisk { atRisk: bigint; charges: bigint; spread: bigint; afterLimit: bigint; rounding?: bigint; short?: string }
/** The stamp duty on a fund purchase of `size` paise: 0.005% of the amount net of the duty. 'half' is what a purchase is told and charged
 *  (the manual sheet, owner.ts buildOrder, and the idea tester); 'up', the default, is the floor's bound (buyAtRisk), never below it. One function. */
export function fundStamp(db: Db, size: bigint, rounding: 'up' | 'half' = 'up'): bigint {
  const r = parseDec(termValue(db, 'mf.stamp', 'rate', '0.00005'), 12)
  return mulDiv(size, r, pow10(12) + r, rounding)
}

/**
 * R15-FA-27: one figure for an order at placement, in the capacity line and at its fills. `order` is the order the money belongs to, when
 * part of it has already been charged: its charges are then what its terms charge on its whole size less what it has been charged so far
 * (never a second order's charges on what is left). A stated rounding allowance, 5 paise for each half of the desk's part size (50,000.00) in
 * the order plus 15, of which each part filled spends 5, covers each part's own rounding (units valued at the bid rounded down, its spread
 * and its limit each rounded up). The inequality the engine keeps, tested as a property in floor-d243.r15-finfix.test.ts:
 *   buyAtRisk(size) >= buyAtRisk(0, fill = this part's actual figures) + buyAtRisk(rest, order = { size, charged so far })
 * at the same prices, as long as the desk charges a part no more than the order's terms (FIN-A's FA-22 is where it charges more; the gate
 * then says so, see policy.ts fillBlocker).
 */
export function buyAtRisk(db: Db, market: Market | null, inst: Instrument, size: bigint, fill?: { gross: bigint; charges: bigint; valueAtBid: bigint }, order?: { size: bigint; charged: bigint; parts: number }): BuyRisk {
  const fall = limitFor(db, inst).fall
  if (fill) {
    const spread = fill.gross > fill.valueAtBid ? fill.gross - fill.valueAtBid : 0n
    const afterLimit = atRiskUnderLimit(fill.valueAtBid, fall)
    return { atRisk: fill.charges + spread + afterLimit, charges: fill.charges, spread, afterLimit }
  }
  if (size <= 0n) return { atRisk: 0n, charges: 0n, spread: 0n, afterLimit: 0n }
  let charges = 0n
  if (inst.kind === 'mutual_fund') {
    // the stamp duty, and the units' rounding down to the scheme's smallest unit: both lost for certain (one unit at the latest NAV, and a paisa)
    charges = fundStamp(db, size)
    const nav = market?.get(inst.id, 'nav')
    if (nav) charges += notional(1n, inst.baseScale, parsePrice(nav.price), inst.quoteScale, 'up') + 1n
  }
  else if (inst.kind === 'crypto_spot') charges = fraction(size, termValue(db, 'fee.paper-crypto.taker', 'rate', '0.005'), 'up')
  else {
    const c = securityCosts(db, inst, 'buy', order ? order.size : size)
    charges = c.fee + c.tax - (order ? order.charged : 0n)
    if (charges < 0n) charges = 0n
  }
  if (charges > size) charges = size
  // the rounding allowance: 5 paise for each part the order may fill in (fund units' rounding is counted above, crypto's per level below)
  // a budget for the order's whole life: 5 paise for each half of the desk's part size in the order, plus 15; each part filled spends 5 of
  // it (a part's own rounding is at most 4 paise), so what is left for the rest is the budget less 5 for each part already filled. The desk's
  // parts are at least half its part size except the last, so the budget never runs out before the order does.
  const budget = 5n * ((2n * (order ? order.size : size)) / IN_PART_FILL_PAISE + 3n) - (order ? 5n * BigInt(order.parts) : 0n)
  const rounding = inst.kind === 'mutual_fund' || budget < 0n ? 0n : budget
  let spread = 0n
  // R15-FA-26: a crypto buy walks the book; its spread is taken over the depth this size will take at the book as it stands, valued at the
  // best bid. If the whole book cannot fill it, it is all at risk and the order is refused (policy.ts), so the capacity line sizes it down.
  const book = inst.kind === 'crypto_spot' && market ? market.book(inst.id) : undefined
  if (book && book.asks.length && book.bids.length) {
    let left = size - charges, qty = 0n
    for (const lv of book.asks) {
      if (left <= 0n) break
      const p = parsePrice(lv.price), q = parseDec(lv.qty, inst.baseScale, 'down')
      if (p <= 0n || q <= 0n) continue
      const all = notional(q, inst.baseScale, p, inst.quoteScale, 'up')
      if (all <= left) { qty += q; left -= all } else { qty += quantityFor(left, inst.quoteScale, p, inst.baseScale, 'down'); left = 0n }
    }
    if (left > 0n) return { atRisk: size, charges, spread: size - charges, afterLimit: 0n, short: 'the order book as it stands cannot fill it' }
    const value = notional(qty, inst.baseScale, parsePrice(book.bids[0]!.price), inst.quoteScale, 'down')
    spread = size - charges > value ? size - charges - value : 0n
    const afterLimit = atRiskUnderLimit(value, fall)
    return { atRisk: charges + spread + afterLimit + rounding, charges, spread, afterLimit, rounding }
  }
  if (inst.kind !== 'mutual_fund' && market) {
    const bid = market.get(inst.id, 'bid'), ask = market.get(inst.id, 'ask')
    if (bid && ask) { const b = parsePrice(bid.price), a = parsePrice(ask.price); if (a > 0n && a > b) spread = mulDiv(size - charges, a - b, a, 'up') }
  }
  const afterLimit = atRiskUnderLimit(size - charges - spread, fall)
  return { atRisk: charges + spread + afterLimit + rounding, charges, spread, afterLimit, rounding }
}

/** One buy resting at a desk, as the worst case counts it (D-236 (a)). */
export interface WaitingOrder { ref: string; instrumentId: string; name: string; account: string; held: string; lowers: number; why: string }
/**
 * D-236 (a), R15-L1: from the moment a buy rests, the worst case counts it as filled at what is still set aside for it. That money
 * stops counting as bank money and counts as the holding it may become, at that holding's worst: a rupee instrument less the fall
 * under its limit (atRiskUnderLimit, as the engine applies to an immediate buy); a US, Chinese or Hong Kong share as nothing, so
 * the whole counted value of the money set aside (countedValue, the one rate rule). What is set aside is the hold, which every fill
 * consumes by exactly what it took and every cancel, expiry or end releases: so a part fill moves exactly the filled part to
 * "held", and nothing is counted twice or dropped. `exceptRef` leaves one order's hold out (the engine deciding that order's fill).
 */
export function waitingOrders(db: Db, market: Market | null, userId: string, now: number, exceptRef?: string): { total: bigint; orders: WaitingOrder[] } {
  const rows = db.all<{ ref: string; t: string; code: string }>(`SELECT h.ref, h.amount_text t, a.code FROM holds h JOIN accounts a ON a.id = h.account_id
    WHERE h.user_id = ? AND h.released_at IS NULL AND (LOWER(h.ref) LIKE LOWER('act:%') OR LOWER(h.ref) LIKE LOWER('cnhk:%')) AND LOWER(a.code) LIKE LOWER('bank%') ORDER BY h.created_at, h.id`, userId)
  let refs: ReturnType<typeof referenceRates> | null = null
  let home: Currency | null = null
  const counted = (code: string, held: bigint): bigint => {
    if (code === 'bank') return held // the home currency's own bank money, counted in full as the bank is
    refs ??= referenceRates(market, now)
    // R17 (ADR-5 A2): what the money set aside counted for in THIS household's worst case (foreign-worst.ts): for a home that is not the
    // rupee that is nothing, so the order lowers the figure by nothing; before, rupee paise were taken off a figure in the home currency
    home ??= householdHome(db, userId)
    return countedValue(refs, code.slice(5) as Exclude<Currency, 'INR'>, held, now, home).counted
  }
  const orders: WaitingOrder[] = []
  let total = 0n
  for (const r of rows) {
    if (r.ref === exceptRef) continue
    const held = fromAmountText(r.t, `the reservation ${r.ref}`)
    let instrumentId = '', name = '', lowers = 0n, why = ''
    if (r.ref.startsWith('act:')) {
      const a = db.get<{ kind: string; state: string; params_json: string }>('SELECT kind, state, params_json FROM actions WHERE id = ? AND user_id = ?', r.ref.slice(4), userId)
      const p = parse<{ instrumentId?: string; side?: string }>(a?.params_json, {})
      if (!a || a.kind !== 'order' || p.side !== 'buy' || !p.instrumentId) continue // a payment's or a sale's reservation is not a buy
      const inst = instrument(db, p.instrumentId)
      if (!inst) continue
      instrumentId = inst.id; name = inst.name
      // a US share counts as nothing toward the floor, so all the money set aside for it goes; a home-currency instrument counts after its limit
      if (isUsVenue(inst) || r.code !== 'bank') { lowers = counted(r.code, held); why = 'a US share counts as nothing toward your floor' }
      else {
        // the rest of THIS order (R15-FA-27): its terms' charges less what it has been charged so far, as the gate counts it
        const o = parse<{ amount?: string }>(a.params_json, {})
        const vo = db.get<{ id: string }>('SELECT o.id FROM pv_orders o JOIN actions x ON x.economic_id = o.client_ref WHERE x.id = ? AND o.user_id = ?', r.ref.slice(4), userId)
        const charged = (vo ? db.all<{ fee: string; tax: string }>('SELECT CAST(fee AS TEXT) fee, CAST(tax AS TEXT) tax FROM pv_fills WHERE order_id = ?', vo.id) : []).reduce((t, f) => t + BigInt(f.fee) + BigInt(f.tax), 0n)
        const size = o.amount ? BigInt(o.amount) : 0n
        const parts = vo ? db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills WHERE order_id = ?', vo.id)!.n : 0
        lowers = buyAtRisk(db, market, inst, held, undefined, size > 0n && parts > 0 ? { size, charged, parts } : undefined).atRisk
        why = `counted as ${inst.name}: its charges and spread in full, the rest after the fall under its limit`
      }
    } else {
      instrumentId = r.ref.slice(5); name = 'a China or Hong Kong order'
      lowers = counted(r.code, held); why = 'a Chinese or Hong Kong share counts as nothing toward your floor'
    }
    total += lowers
    orders.push({ ref: r.ref, instrumentId, name, account: r.code, held: held.toString(), lowers: Number(lowers), why })
  }
  // D-243 (a), R15-FA-25: money paid to a fund and waiting for its units (clear:mf, per purchase) is committed to that fund: it counts as
  // the fund at its worst, by the same function, until the units are allotted (the allotment takes it out of clear:mf and the holding
  // counts instead), so nothing is counted twice and nothing drops out between the two
  const transit = new Map<string, bigint>()
  for (const r of db.all<{ id: string | null; t: string }>(`SELECT json_extract(e.meta_json, '$.actionId') id, p.amount_text t FROM postings p JOIN entries e ON e.id = p.entry_id JOIN accounts a ON a.id = p.account_id
      WHERE e.user_id = ? AND a.user_id = ? AND a.code = 'clear:mf'`, userId, userId)) {
    if (!r.id) continue
    transit.set(r.id, (transit.get(r.id) ?? 0n) + fromAmountText(r.t, 'a fund payment in transit'))
  }
  for (const [actionId, amount] of transit) {
    if (amount <= 0n || `act:${actionId}` === exceptRef) continue
    const a = db.get<{ params_json: string }>(`SELECT params_json FROM actions WHERE id = ? AND user_id = ? AND kind = 'order'`, actionId, userId)
    const inst = a ? instrument(db, parse<{ instrumentId?: string }>(a.params_json, {}).instrumentId ?? '') : undefined
    if (!inst || inst.kind !== 'mutual_fund') continue
    const lowers = buyAtRisk(db, market, inst, amount).atRisk
    total += lowers
    orders.push({ ref: `mf:${actionId}`, instrumentId: inst.id, name: inst.name, account: 'clear:mf', held: amount.toString(), lowers: Number(lowers), why: `paid to ${inst.name} and waiting for its units: counted as the fund at its worst` })
  }
  return { total, orders }
}

export interface WorstCase {
  /** setAside: every goal's set-aside together (R12, gap 5): the household's own money, counted as cash. */
  cash: number; deposits: number; setAside: number; inTransit: number; holdingsValue: number; holdingsWorst: number; card: number; reserves: number
  /** Money held in other currencies, counted at its reference rate less a stated haircut (foreign-worst.ts); 0 when none is held. */
  foreign: number
  /** What US shares are worth in the home currency now: shown, but counted as zero in gHat, because the floor cannot sell them (owner's ruling, 26 Nov 2026). */
  usShares?: number
  gHat: number; line: number; cushion: number
  /** D-236 (a): what the buys resting at the desks lower it by, counted as filled at their worst; and those orders. */
  waiting: number; waitingOrders: WaitingOrder[]
  valid: boolean; invalidReasons: string[]
  illustrative: boolean
  parts: { label: string; amount: number; note: string }[]
}

/**
 * D-243 (a): money committed to a holding is never counted as cash. Every in-between state the books can hold, and what it counts as here:
 *
 *   state                                         | account(s)               | counts as                                     | why
 *   ----------------------------------------------+--------------------------+-----------------------------------------------+------------------------------------------------
 *   a buy resting at a desk (Indian, gsec, US,     | hold on bank / bank:<c>  | the holding at its worst (buyAtRisk; a US,    | it may fill at any moment for up to what is set
 *     China and Hong Kong)                         |                          |   Chinese or Hong Kong share: nothing)         |   aside (D-236 a; waitingOrders)
 *   a fund purchase awaiting allotment             | clear:mf, per purchase   | the fund at its worst (buyAtRisk)             | the money is the fund's once paid; the units
 *                                                  |                          |                                               |   then replace it exactly (waitingOrders)
 *   a redemption whose NAV is not yet struck,      | units on hold in pos:<f>  | the fund at its worst (as a holding)          | the amount is not known: it is still the fund
 *     a sale not yet filled                        |                          |                                               |
 *   sale or redemption proceeds at a known amount  | recv:mf (Indian desks    | cash, in full                                 | the amount is fixed by the fill and the paper
 *     awaiting settlement, in rupees               |   and funds)             |                                               |   desk pays it on its settlement day: no market
 *                                                  |                          |                                               |   risk is left
 *   proceeds in another currency awaiting          | recv:<c> beside bank:<c> | that currency at its reference rate less its measured haircut, | D-233 (c): proceeds are that currency's money,
 *     settlement (US, China and Hong Kong)         |   (recv:USD, recv:HKD,   |   with its balance (foreign-worst.ts); nothing | counted as its balance is; a dollar household
 *                                                  |   recv:CNH)              |   where the currency has no usable rate        |   counts recv:USD in full as money in transit
 *   a conversion in flight                         | none                     | (no such state)                               | a paper conversion is booked whole at once
 *                                                  |                          |                                               |   (fx.ts bookConversion)
 *   money on its way abroad                        | xb:<c>                   | nothing                                       | it has left the household (foreign-worst.ts)
 *   a payment in progress                          | clear:pay                | nothing                                       | it has left the bank; if it fails it returns
 *                                                  |                          |                                               |   and counts again (cautious meanwhile)
 *   a payment waiting (a new payee's wait, a       | hold on bank             | cash, in full, as the bank                    | not committed to a holding: a payment, decided
 *     repeat awaiting confirmation)                |                          |                                               |   on its release by the floor check again
 *   an Earn escrow                                 | on the test chain only   | nothing                                       | chain test money is outside the paper books;
 *                                                  |                          |                                               |   the paper escrow pays from the bank on release
 *   a goal's set-aside                             | goal:<id>                | cash, in full                                 | the household's own money in its own bank,
 *                                                  |                          |                                               |   released only by the owner
 *   an instruction's purchase queued for a later    | none until its run       | nothing until decided                         | its run's action is decided by the floor check
 *     run                                          |                          |                                               |   at that time, against this figure
 */
export function worstCase(db: Db, market: Market, userId: string, now: number, hs: HoldingView[] = holdings(db, market, userId, now), profile: Profile = getProfile(db, userId), opts: { exceptHoldRef?: string } = {}): WorstCase {
  const cash = Number(balance(db, userId, 'bank')) // R17 LEDGER (ADR-2 decision 14): never throws here, the floor's protective check reads it; the non-protective decisions refuse inexact figures first (server/exact-figures.ts)
  const deposits = Number(balance(db, userId, 'fd'))
  const setAsideAll = allSetAside(db, userId)
  // money in transit: fund and securities proceeds on their way; and, for every home but the rupee, the proceeds on their way in the
  // household's OWN currency (recv:<home>: US-share proceeds for a dollar home, the China and Hong Kong desk's for an HKD or a CNH home),
  // which are its own money like its bank. R17 EXCHANGE (ADR-5 A2; the lead's finding 3): a dollar home counted recv:USD; every home counts its own now
  const own = householdHome(db, userId)
  const inTransit = Number(balance(db, userId, 'recv:mf') + balance(db, userId, 'clear:mf') + (own !== 'INR' && account(db, userId, `recv:${own}`) ? balance(db, userId, `recv:${own}`) : 0n))
  const card = Number(balance(db, userId, 'card'))
  const reserves = commitments(db, userId, now, 30 * 86_400_000).filter((c) => c.certain).reduce((s, c) => s + c.amount, 0)
  const invalidReasons: string[] = []
  let holdingsValue = 0, holdingsWorst = 0, illustrative = false, usShares = 0
  for (const h of hs) {
    // A US share is never protected reserve: US orders are owner-only, so the floor cannot sell it, settle it and free the money within
    // its authority and deadlines. It is valued everywhere else, counts zero here, and its price cannot make the worst case invalid.
    if (h.quoteCurrency === 'USD') { usShares += h.value ?? 0; holdingsValue += h.value ?? 0; continue }
    if (h.value === null || h.worst === null) { invalidReasons.push(`${h.name}: ${h.why ?? 'no price received yet'}`); continue }
    if (h.fresh.stale) invalidReasons.push(`${h.name}: the price is stale, so its limit no longer bounds the fall`)
    if (!isCalibrated(h.limitStatus)) illustrative = true
    holdingsValue += h.value
    holdingsWorst += h.worst
  }
  // R17 (ADR-5 A2): in the household's OWN home currency (foreign-worst.ts): only a rupee household's balance in another currency counts
  const fw = foreignHeldWorst(db, market, userId, now, householdHome(db, userId))
  const foreign = Number(fw.total)
  const wo = waitingOrders(db, market, userId, now, opts.exceptHoldRef)
  const waiting = Number(wo.total)
  const gHat = cash + deposits + setAsideAll + inTransit + holdingsWorst + foreign - card - reserves - waiting
  const parts = [
    { label: 'Bank account', amount: cash, note: 'Ledger balance' },
    { label: 'Fixed deposit', amount: deposits, note: 'At book value' },
    ...(setAsideAll > 0 ? [{ label: 'Set aside for goals', amount: setAsideAll, note: 'Ledger balance; only you can release it' }] : []),
    { label: 'Fund money in transit', amount: inTransit, note: 'Purchases awaiting units and redemptions awaiting payout' },
    { label: 'Holdings after their limits', amount: holdingsWorst, note: `Valued at ${hs.length ? 'bid or NAV' : 'nothing held'}, then reduced by each limit` },
    ...(fw.lines.length ? [{ label: 'Money held in other currencies', amount: foreign, note: `${fw.words}${fw.lines.some((l) => l.why) ? ` Not counted: ${fw.lines.filter((l) => l.why).map((l) => `${l.currency} (${l.why})`).join('; ')}.` : ''}` }] : []),
    ...fw.abroad.map((a) => ({ label: `Money on its way abroad in ${a.currency}: not counted`, amount: 0, note: `${moneyText(money(a.currency as Currency, a.amount))} has left your ${a.currency} balance for a payment abroad and is left out here, the cautious side, as a payment in progress from your bank account is; it is not counted until it arrives` })),
    ...(cnhkHeldCount(db, userId, now) > 0 ? [{ label: 'China and Hong Kong shares: not counted toward your floor (the floor cannot sell them)', amount: 0, note: 'They are valued on Grow, and in your net position where their currency has a usable reference rate, but count as zero here, so a purchase lowers this figure by the money it spends' }] : []),
    ...(usShares > 0 ? [{ label: 'US shares: not counted toward your floor (the floor cannot sell them)', amount: 0, note: 'They are valued on Grow and in your holdings, but count as zero here, so a purchase lowers this figure by the dollars it spends' }] : []),
    ...(wo.orders.length ? [{ label: 'Orders waiting to fill', amount: -waiting, note: `Includes ${homeMoneyExact(waiting)} for ${wo.orders.length === 1 ? 'an order' : `${wo.orders.length} orders`} waiting to fill: each counted as if it had filled, at its worst (a holding in your home currency less the fall under its limit; a US, Chinese or Hong Kong share as nothing)` }] : []),
    { label: 'Credit card owed', amount: -card, note: 'Ledger balance' },
    { label: 'Due in the next 30 days', amount: -reserves, note: 'Registered bills and loan instalments' },
  ]
  return { cash, deposits, setAside: setAsideAll, inTransit, holdingsValue, holdingsWorst, foreign, ...(usShares > 0 ? { usShares } : {}), card, reserves, gHat, line: profile.line, cushion: gHat - profile.line, waiting, waitingOrders: wo.orders, valid: invalidReasons.length === 0, invalidReasons, illustrative, parts }
}

/** One foreign currency in the net position: held (bank balance and money on its way abroad), and what it counts for. */
export interface ForeignInNet { currency: string; held: string; heldText: string; counted: number | null; rate: string | null; source: string | null; observedAt: number | null; why: string | null; /** R17 EXCHANGE (A2): the household's OWN currency's holdings on the China and Hong Kong desk, counted at face (home money: no rate) */ own?: true }
export interface ForeignNet { counted: number; lines: ForeignInNet[]; rule: string; leftOut: string | null }

/**
 * R15-FA-07: foreign money in the net position. Each foreign currency's balance and its money on its way abroad (bank:<c>
 * and xb:<c>) count at the dated reference rate, through the one cross-currency total (fx.ts pricedTotal: converted
 * exactly, the sum rounded once to the paisa). A currency with no usable recorded rate (none recorded, a synthetic one,
 * one out of date, or one filed for another currency) is listed as held and NOT counted, with the reason; `leftOut` says
 * so in one short line. The worst case is separate (foreign-worst.ts) and keeps counting such a balance as nothing.
 */
export function foreignInNet(db: Db, market: Market | null, userId: string, now: number): ForeignNet {
  const held: CurrencyBalance[] = []
  const lines: ForeignInNet[] = []
  let refs: ReturnType<typeof referenceRates> | null = null
  const usable = new Map<Exclude<Currency, 'INR'>, NonNullable<ReturnType<ReturnType<typeof referenceRates>['get']>>>()
  const home = householdHome(db, userId)
  let ownCnhk: ForeignInNet | null = null
  let otherHomes = 0n // what a household of another home holds in other currencies, in its own smallest units
  for (const c of FOREIGN_CURRENCIES as readonly Exclude<Currency, 'INR'>[]) {
    // the home currency's own money: its bank and its proceeds on their way are counted already (bank; worstCase's inTransit). R17 EXCHANGE
    // (ADR-5 A2's net-position bullet; the lead's finding 3): its own holdings on the China and Hong Kong desk were counted nowhere: here, at face
    if (c === home) { const v = cnhkValueIn(db, userId, c, now); if (v !== 0n) ownCnhk = { currency: c, held: v.toString(), heldText: moneyText(money(c, v)), counted: Number(v), rate: null, source: null, observedAt: null, why: null, own: true }; continue }
    const codes = [`bank:${c}`, `xb:${c}`, `recv:${c}`].filter((code) => account(db, userId, code))
    if (!codes.length && cnhkValueIn(db, userId, c, now) === 0n) continue
    // R15 CNHK: the holdings on the China and Hong Kong desk are counted with the money beside them, at the same reference, or left out with it
    const amount = codes.reduce((s, code) => s + balance(db, userId, code), 0n) + cnhkValueIn(db, userId, c, now)
    if (amount === 0n) continue
    refs ??= referenceRates(market, now)
    const r = refs.get(c)
    const m = money(c, amount)
    // R17 G-RATES (walk faults W-17, W-17b): a household whose home is another currency. With one reference set there IS a rate from
    // every currency into its home: the pair table's (pair-table.ts: the same set and the same rule the exchange prices from), at its
    // reference middle, rounded down. A pair that cannot be priced, or whose rate is only synthetic, is left out with the reason, as a
    // rupee household's is. Before, every such balance was left out ("no usable reference rate") and net worth fell by all of it.
    if (home !== 'INR') {
      const refusal = pairRefusal(refs, c, home, { at: now })
      const p = refusal ? null : pairRate(refs, c, home, { at: now })
      const whyNot = refusal ? refusal.words : p!.kind === 'synthetic' ? 'its rate is synthetic, not a published one' : null
      if (whyNot || !p) { lines.push({ currency: c, held: amount.toString(), heldText: moneyText(m), counted: null, rate: null, source: null, observedAt: null, why: whyNot }); continue }
      const worth = convertMinor(amount, c, home, p.mid, 'floor')
      otherHomes += worth
      lines.push({ currency: c, held: amount.toString(), heldText: moneyText(m), counted: Number(worth), rate: p.midText, source: p.label, observedAt: p.observedAt, why: null })
      continue
    }
    const why = rateUnusable(r, c, now)
    if (why) { lines.push({ currency: c, held: amount.toString(), heldText: moneyText(m), counted: null, rate: null, source: null, observedAt: null, why }); continue }
    usable.set(c, r!)
    held.push({ currency: c, name: CURRENCY_NAMES[c], minorUnit: minorUnit(c), account: `bank:${c}`, balance: m, available: m })
  }
  const t = pricedTotal(held, usable as never, now)
  for (const l of t.lines) lines.push({ currency: l.currency, held: l.balance.minor.toString(), heldText: l.balanceText, counted: l.value === null ? null : Number(l.value.minor), rate: l.rate, source: l.source, observedAt: l.observedAt, why: null })
  if (ownCnhk) lines.push(ownCnhk)
  const out = lines.filter((l) => l.why)
  return {
    counted: (t.total === null ? 0 : Number(t.total.minor)) + (ownCnhk?.counted ?? 0) + Number(otherHomes), lines,
    rule: home === 'INR' ? t.rule : 'Each balance in another currency counts at its reference rate into your own currency, rounded down. A reference rate is not a price anyone can trade at.',
    leftOut: out.length ? `Leaves out ${out.map((l) => l.currency).join(', ')} held: ${out.length === 1 ? 'it has' : 'they have'} no usable reference rate.` : null,
  }
}

// ------------------------------------------------------------------------------------------------ today's change

/** The earlier price a day's change is measured from: what it was, and when, so a screen can say so. */
export interface DayChangeBasis {
  /**
   * 'last-price-before-today': the last price on record before the household's day began, the price type the holding is valued at.
   * 'nav-of-the-day-before': a fund's NAV of the last NAV day on record before the day of the NAV in force.
   * 'last-purchase-before-today': the household's own last purchase before today, at its own price and time, where the last price on
   * record is older than that purchase (the earlier price is never older than the last purchase made before today).
   */
  rule: 'last-price-before-today' | 'nav-of-the-day-before' | 'last-purchase-before-today'
  /** The earlier price, as recorded. */
  price: string
  /** When it was received; for a fund's NAV, the start of its NAV day in India (as priceSourceTs states the day of the NAV in force). */
  at: number
  /** A fund's earlier NAV day, YYYY-MM-DD; null for anything else. */
  navDate: string | null
}
/** Today's change in one holding's value. `amount` is a whole number of the home currency's minor unit, or null with `why`: never a guess, and never zero for "not known". */
export interface DayChange {
  amount: number | null
  /** Why there is no figure, in a few words; null when there is one. */
  why: string | null
  /** The household's home currency, which `amount` is in. */
  currency: string
  basis: DayChangeBasis | null
  /** How many of today's purchases and sales are in it, each counted at its own price. */
  bought: number; sold: number
}
/** Today's change over every holding. `held` is the sum of the holdings' own figures; `soldInFull` is what the day made on holdings sold in full today, which have no line. */
export interface DayChangeTotal {
  /** held + soldInFull, or null when no figure could be worked out (`why` says so). When `complete` is false it leaves out what `leftOut` lists. */
  amount: number | null
  why: string | null
  currency: string
  held: number; soldInFull: number
  /** How many figures are in it. */
  counted: number
  /** False when a holding has no figure: `leftOut` names each with its reason, and none of them is counted as zero. */
  complete: boolean
  leftOut: { instrumentId: string; name: string; why: string }[]
  /** The earliest and the latest of the earlier prices' times among the figures counted; null when none is. */
  basisFrom: number | null; basisTo: number | null
}

/** The reasons a holding has no figure for today. */
export const DAY_CHANGE_WHY = {
  foreign: 'priced in another currency',
  noPrice: 'no price received yet',
  noEarlier: 'no earlier price on record',
  afterPurchase: 'no price on record after your last purchase',
  unpriced: 'a change today that is not a purchase or a sale at a price',
  later: 'a trade at a later price than the one in force',
  unreconciled: 'its record for today does not add up',
  large: 'too large to state exactly',
  failed: 'could not be worked out from its record',
} as const

const DAY_BUYS = new Set(['buy', 'fund-units-allotted']), DAY_SELLS = new Set(['sell', 'fund-units-redeemed'])
/** Most stored prices looked through for the last one this installation may use. */
const EARLIER_LOOKBACK = 64

/**
 * The earlier price. A fund's NAV is published once for a stated day, so its earlier price is the NAV of the last NAV day on record
 * before the day of the NAV in force (daily_values, keyed by the publisher's date). Anything else: the last price of the type the
 * holding is valued at that was received before `dayStart` (quote_history, keyed by the time received, as the price chart reads it);
 * when nothing has been received today, the price in force is itself that price. Stored prices are read as the views read them: only
 * rows of providers this installation may use (deployment.ts allowedSql), each asked of the store's own rule (Market.allows) as well.
 */
function earlierPrice(db: Db, market: Market, inst: Instrument, type: PriceType, tick: Tick, dayStart: number): DayChangeBasis | null {
  if (inst.kind === 'mutual_fund') {
    if (tick.sourceTs === null) return null
    const rows = db.all<{ value_date: string; value: string; source: string }>(`SELECT value_date, value, source FROM daily_values WHERE instrument_id = ? AND value_date < ? AND ${allowedSql('source')} ORDER BY value_date DESC LIMIT ${EARLIER_LOOKBACK}`, inst.id, istDate(tick.sourceTs))
    const r = rows.find((x) => market.allows(x.source))
    return r ? { rule: 'nav-of-the-day-before', price: r.value, at: dayStartIst(r.value_date), navDate: r.value_date } : null
  }
  const rows = db.all<{ price: string; recv_ts: number; provider: string | null }>(`SELECT price, recv_ts, provider FROM quote_history WHERE instrument_id = ? AND price_type = ? AND recv_ts < ? AND ${allowedSql('provider')} ORDER BY recv_ts DESC LIMIT ${EARLIER_LOOKBACK}`, inst.id, type, dayStart)
  const r = rows.find((x) => market.allows(x.provider ?? ''))
  if (tick.recvTs < dayStart && (!r || tick.recvTs >= r.recv_ts)) return { rule: 'last-price-before-today', price: tick.price, at: tick.recvTs, navDate: null }
  return r ? { rule: 'last-price-before-today', price: r.price, at: r.recv_ts, navDate: null } : null
}

/**
 * Today's change in one holding of `qtyNow` units (0 for one sold in full), and whether it was traded today.
 *
 *   units held when the day began x (price now - earlier price)
 *   + for each purchase today, its units x (price now - its own price)
 *   + for each sale today, its units x (its own price - the earlier price; or - its purchase price, for units bought today)
 *
 * which is, whichever units a sale is taken from: units now x price now - units then x earlier price - what today's purchases cost
 * at their prices + what today's sales fetched at theirs. So money put in or taken out is never a gain or a loss. Charges (fees, stamp
 * duty, tax deducted) are not in it: it is a change of price. Worked in whole numbers at full precision and rounded once, to the
 * nearest minor unit (half away from zero). "Today" is from `dayStart`, by the fill's own time; for a fund, the fills at a NAV day
 * after the earlier one. The units and the fills are the ledger's (each fill posted once by execute.ts bookFill, with its price).
 * The earlier price is never older than the household's last purchase before today: see where it is chosen below.
 */
function dayChangeOf(db: Db, market: Market, userId: string, inst: Instrument, qtyNow: bigint, home: Currency, dayStart: number, hidden: boolean): DayChange & { traded: boolean } {
  const fund = inst.kind === 'mutual_fund'
  const acc = account(db, userId, `pos:${inst.id}`)
  const entries = acc ? db.all<{ kind: string; effective_ts: number; meta_json: string | null; units: string | null }>(
    `SELECT e.kind, e.effective_ts, e.meta_json, amount_sum(p.amount_text) units FROM postings p JOIN entries e ON e.id = p.entry_id
     WHERE p.account_id = ? AND e.user_id = ?${fund ? '' : ' AND e.effective_ts >= ?'} GROUP BY e.id ORDER BY e.seq`, ...(fund ? [acc.id, userId] : [acc.id, userId, dayStart])) : []
  const moves = entries.map((e) => ({ kind: e.kind, at: e.effective_ts, meta: parse<{ price?: string; navDate?: string | null }>(e.meta_json ?? undefined, {}), units: fromAmountText(e.units ?? '0', `the units of ${inst.id}`) })).filter((m) => m.units !== 0n)
  const { tick, type } = exitPrice(market, inst)
  const inForce = fund && tick && tick.sourceTs !== null ? istDate(tick.sourceTs) : null
  const navDay = (m: { at: number; meta: { navDate?: string | null } }): string => m.meta.navDate ?? istDate(m.at)
  // traded today, as far as can be told without an earlier price: a fund's fills at the NAV day in force or later
  let traded = fund ? inForce !== null && moves.some((m) => navDay(m) >= inForce) : moves.length > 0
  const none = (why: string, basis: DayChangeBasis | null = null): DayChange & { traded: boolean } => ({ amount: null, why, currency: home, basis, bought: 0, sold: 0, traded })
  // nothing held and nothing traded today (a holding sold in full on an earlier day): there is nothing to work out
  if (qtyNow === 0n && !fund && !traded) return none(DAY_CHANGE_WHY.noPrice)
  if (inst.quote_asset !== home) return none(DAY_CHANGE_WHY.foreign)
  if (hidden) return none(PRICED_BY_DENIED)
  if (!tick) return none(DAY_CHANGE_WHY.noPrice)
  const recorded = earlierPrice(db, market, inst, type, tick, dayStart)
  if (!recorded) return none(DAY_CHANGE_WHY.noEarlier)
  let basis: DayChangeBasis = recorded
  // The earlier price is never older than the household's own last purchase before today. Where the last price on record predates that
  // purchase (the store recorded nothing between it and the day's start), the purchase's own price, at its own time, is the earlier price
  // for every unit held when the day began: the rule for a purchase today, one day earlier. So no unit shows a movement from before it
  // was bought. If that purchase's price cannot be read there is no figure. (A fund's fills are at its NAV days, and are counted so above.)
  if (!fund && acc) {
    const last = db.get<{ effective_ts: number; meta_json: string | null }>(
      `SELECT e.effective_ts, e.meta_json FROM postings p JOIN entries e ON e.id = p.entry_id
       WHERE p.account_id = ? AND e.user_id = ? AND e.kind = 'buy' AND LOWER(p.amount_text) NOT LIKE LOWER('-%') AND e.effective_ts > ? AND e.effective_ts < ? ORDER BY e.effective_ts DESC, e.seq DESC LIMIT 1`, acc.id, userId, recorded.at, dayStart)
    if (last) {
      const own = parse<{ price?: string }>(last.meta_json ?? undefined, {}).price
      let readable = false
      try { readable = !!own && parsePrice(own) > 0n } catch { readable = false }
      if (!own || !readable) return none(DAY_CHANGE_WHY.afterPurchase)
      basis = { rule: 'last-purchase-before-today', price: own, at: last.effective_ts, navDate: null }
    }
  }
  const today = fund ? moves.filter((m) => navDay(m) > basis.navDate!) : moves
  traded = today.length > 0
  if (fund && today.some((m) => inForce === null || navDay(m) > inForce)) return none(DAY_CHANGE_WHY.later, basis)
  let boughtUnits = 0n, boughtWorth = 0n, soldUnits = 0n, soldWorth = 0n, bought = 0, sold = 0
  for (const m of today) {
    const side = DAY_BUYS.has(m.kind) && m.units > 0n ? 'buy' : DAY_SELLS.has(m.kind) && m.units < 0n ? 'sell' : null
    let p: bigint | null = null
    try { p = m.meta.price ? parsePrice(m.meta.price) : null } catch { p = null }
    if (!side || p === null || p <= 0n) return none(DAY_CHANGE_WHY.unpriced, basis)
    if (side === 'buy') { boughtUnits += m.units; boughtWorth += m.units * p; bought++ } else { soldUnits -= m.units; soldWorth += -m.units * p; sold++ }
  }
  const unitsThen = qtyNow - boughtUnits + soldUnits
  if (unitsThen < 0n) return none(DAY_CHANGE_WHY.unreconciled, basis)
  // exact, in units x price; one rounding to the minor unit
  const exact = qtyNow * parsePrice(tick.price) - unitsThen * parsePrice(basis.price) - boughtWorth + soldWorth
  const amount = numberOrNull(mulDiv(exact, pow10(inst.quoteScale), pow10(inst.baseScale + PRICE_SCALE), 'half'))
  if (amount === null) return none(DAY_CHANGE_WHY.large, basis)
  return { amount, why: null, currency: home, basis, bought, sold, traded }
}

/**
 * Today's change for each holding in `hs` (as holdings() made them), and over all of them. The day is the household's own: it begins at
 * 00:00 in its time zone (shared/period.ts dayIn and dayStartIn, the boundary the statement's days use). The total is the sum of the
 * figures that could be worked out, plus what the day made on holdings sold in full today (which have no line of their own); a holding
 * with no figure is named in `leftOut` with its reason and is not counted as zero, and `complete` is then false. A holding on the China
 * and Hong Kong desk is priced in another currency and is always left out. With nothing held, nothing sold in full today and nothing
 * left out there is no total (null). Nothing here is a forecast: every figure is a record.
 */
export function dayChanges(db: Db, market: Market, userId: string, now: number, hs: HoldingView[], profile: Profile = getProfile(db, userId)): { holdings: HoldingView[]; total: DayChangeTotal | null } {
  const home = householdHome(db, userId), zone = zoneOf(profile)
  const dayStart = dayStartIn(dayIn(now, zone), zone)
  const strip = ({ traded: _traded, ...d }: DayChange & { traded: boolean }): DayChange => { void _traded; return d }
  const leftOut: DayChangeTotal['leftOut'] = []
  const at: number[] = []
  let held = 0, soldInFull = 0, counted = 0
  const count = (d: DayChange): number => { counted++; if (d.basis) at.push(d.basis.at); return d.amount! }
  // a record that cannot be read (a stored price or amount that is not a number) gives no figure, with that reason: it never takes the view down
  const of = (inst: Instrument, qty: bigint, hidden: boolean): DayChange & { traded: boolean } => {
    try { return dayChangeOf(db, market, userId, inst, qty, home, dayStart, hidden) } catch { return { amount: null, why: DAY_CHANGE_WHY.failed, currency: home, basis: null, bought: 0, sold: 0, traded: true } }
  }
  const out = hs.map((h) => {
    const inst = instrument(db, h.instrumentId)
    const d: DayChange = inst ? strip(of(inst, BigInt(h.qtyAtomsText), h.costHidden !== undefined)) : { amount: null, why: DAY_CHANGE_WHY.noPrice, currency: home, basis: null, bought: 0, sold: 0 }
    if (d.amount === null) leftOut.push({ instrumentId: h.instrumentId, name: h.name, why: d.why ?? DAY_CHANGE_WHY.noPrice })
    else held += count(d)
    return { ...h, dayChange: d }
  })
  for (const c of cnhkHoldings(db, userId, now)) leftOut.push({ instrumentId: c.listing.instrumentId, name: c.listing.name, why: DAY_CHANGE_WHY.foreign })
  // holdings sold in full today: no line of their own, so what the day made on them is carried here
  const closed = db.all<{ code: string }>(`SELECT a.code FROM accounts a JOIN balances b ON b.account_id = a.id WHERE a.user_id = ? AND LOWER(a.code) LIKE LOWER('pos:%') AND b.amount_text = '0'`, userId)
  const hiddenIds = closed.length ? instrumentsPricedByDenied(db, userId) : new Map<string, string>()
  for (const r of closed) {
    const inst = instrument(db, r.code.slice(4))
    if (!inst) continue
    const d = of(inst, 0n, hiddenIds.has(inst.id))
    if (!d.traded) continue
    if (d.amount === null) leftOut.push({ instrumentId: inst.id, name: inst.name, why: `no longer held: ${d.why ?? DAY_CHANGE_WHY.noPrice}` })
    else soldInFull += count(d)
  }
  // nothing held, nothing sold in full today and nothing left out: there is no total to state, and none is sent
  if (hs.length === 0 && leftOut.length === 0 && counted === 0) return { holdings: out, total: null }
  return {
    holdings: out,
    total: {
      amount: counted > 0 ? held + soldInFull : null, why: counted > 0 ? null : 'no holding has a figure for today', currency: home, held, soldInFull, counted,
      complete: leftOut.length === 0, leftOut, basisFrom: at.length ? Math.min(...at) : null, basisTo: at.length ? Math.max(...at) : null,
    },
  }
}


export interface Overview {
  asOf: number
  bank: number; bankAvailable: number; bankHeld: number
  /** Every goal's set-aside together: in the household's own paper bank, not free to use, and only the owner releases it. */
  deposits: number; setAside: number; holdingsValue: number; inTransit: number; paymentsInProgress: number
  card: number; loans: number
  /**
   * Tax already deducted at source (on a sale of a digital asset): the household's own money, a credit against its tax.
   * The net position counts it; it is named here so that a screen listing what the household has can show it, and the
   * parts add up to the net position (R13: reconcile to total assets).
   */
  taxCredit: number
  /** R15-FA-07: tax collected at source (on money sent abroad): a credit against the household's tax, counted as tds is. */
  taxCollected: number
  /** R15-FA-07: foreign balances, foreign sale proceeds due and money on its way abroad, in home money at dated reference rates; what has no usable rate is listed, not counted. */
  foreign: ForeignNet
  /**
   * Net position: bank, deposits, set-asides, investments (a US share at the dollar's reference rate, as holdings() values it),
   * fund money in transit, payments on the rail, the tax credits and foreign money at its reference rate, less the card and
   * loans. Since the dollars a US share is bought with count at the same rate (R15-FA-07), a US trade moves it only by the
   * price, the fees and the rounding, as the US lane required when both were left out.
   */
  netWorth: number
  /** Bank money not needed for anything already due before income is certain to arrive (liquidity.free). */
  freeToUse: number
  liquidity: Liquidity
  worst: WorstCase
  holdings: HoldingView[]
  upcoming: Commitment[]
  /** R17 (P8): what falls due after the worst case's 30 days and is counted when QED decides, with the one line for the floor's screens. */
  floorLater: FloorLater
  /** Today's change over the holdings (dayChanges); each holding carries its own in `dayChange`. Absent when nothing is held and nothing was sold in full today. */
  dayChange?: DayChangeTotal
}

export function overview(db: Db, market: Market, userId: string, now: number): Overview {
  const hs = holdings(db, market, userId, now)
  const profile = getProfile(db, userId)
  const worst = worstCase(db, market, userId, now, hs, profile)
  const bank = Number(balance(db, userId, 'bank'))
  const bankAvailable = Number(available(db, userId, 'bank'))
  const loans = Number(balance(db, userId, 'loan:personal') + balance(db, userId, 'loan:home'))
  const upcoming = commitments(db, userId, now, 30 * 86_400_000)
  const liq = liquidity(db, userId, now, {}, profile)
  const paymentsInProgress = Number(balance(db, userId, 'clear:pay'))
  const tds = Number(balance(db, userId, 'tds')), tcs = Number(balance(db, userId, 'tcs'))
  const foreign = foreignInNet(db, market, userId, now)
  // today's change, for each holding and over all of them: added to what is returned, after every figure above is made
  // an additive figure: were it ever to fail as a whole, every figure above is still returned, without it
  let day: { holdings: HoldingView[]; total: DayChangeTotal | null }
  try { day = dayChanges(db, market, userId, now, hs, profile) } catch { day = { holdings: hs, total: null } }
  return {
    asOf: now, bank, bankAvailable, bankHeld: bank - bankAvailable, deposits: worst.deposits, setAside: worst.setAside, holdingsValue: worst.holdingsValue, inTransit: worst.inTransit, paymentsInProgress,
    card: worst.card, loans, taxCredit: tds, taxCollected: tcs, foreign, netWorth: bank + worst.deposits + worst.setAside + worst.holdingsValue + worst.inTransit + paymentsInProgress + tds + tcs + foreign.counted - worst.card - loans,
    freeToUse: liq.free, liquidity: liq, worst, floorLater: floorLater(db, userId, now, worst, profile), holdings: day.holdings, upcoming, ...(day.total ? { dayChange: day.total } : {}),
  }
}

/** Value in paise of `qty` atoms at a price given as decimal text, rounded down. */
export function valueAt(qty: bigint, inst: Instrument, price: string): bigint {
  return notional(qty, inst.baseScale, parsePrice(price), inst.quoteScale, 'down')
}
export const paiseFromText = (s: string): bigint => parseDec(s, 2, 'half')
