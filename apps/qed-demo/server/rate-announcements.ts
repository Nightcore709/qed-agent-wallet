/**
 * R17 G-RATES (the owner's decisions of 14 Dec 2026): two changes that move a household's figures are ANNOUNCED IN THE APP.
 *
 *   1. The reference set. Every conversion on paper and every figure stated in another currency is priced from ONE set, the European
 *      Central Bank's euro reference rates (server/fx-rates.ts EURO_REF_RECORDED; ADR-5 A12). Told to every household that existed before
 *      the change, ONCE, with its date.
 *   2. The haircut. A rupee household's money in another currency counts toward its worst case at the reference rate less the fall
 *      MEASURED for that currency (server/foreign-worst.ts FOREIGN_HAIRCUTS_BPS), in place of one 10%. Told to the households that
 *      hold those currencies, with what changes for them: each balance's count before and now, in exact paise. R17 G-WORDS (CLAIMS-G):
 *      "before" is what the household was shown before the change, FBIL's recorded rate then in force less the single 10% (the set in
 *      force just before the European Central Bank's file was observed: recordedSetAt), and "now" is the set in force now less the
 *      measured allowance; the difference is the two changes together, and the notice says so.
 *
 * ONCE is the notices table's own rule: one row for a household and a dedupe key, never written twice (execute.ts notice). Both are
 * decided at the same moment, the first time the household is seen after the change: a balance bought later never earns a notice of
 * what it "counted before". A household made on or after the day of the change is told nothing: nothing changed for it.
 * Called where a household's notices are read (views.ts noticesView), so nobody is missed and no pass over every household is needed.
 * WHEN IT IS SEEN is the household's own choice, as for every notice (notify.ts): a warning at once outside its quiet hours, an
 * information notice with its next digest.
 * A notice is words for a person: no file, no command, no internal code; and no rate of the set that was replaced (a balance's count
 * before is what the household itself was shown, not a rate).
 */
import type { Db } from './core.ts'
import { notice } from './execute.ts'
import { FOREIGN_HAIRCUTS_SINCE, foreignHeldWorst, haircutBps } from './foreign-worst.ts'
import { EURO_REF_RECORDED, rateUnusable, REFERENCE_SET_SINCE, referenceRates } from './fx-rates.ts'
import { householdHome } from './home-currency.ts'
import { convertMinor, type Currency, money, moneyText } from '../shared/currency.ts'
import { divRound } from '../shared/instrument.ts'

export const SET_NOTICE = 'reference-set-changed'
export const HAIRCUT_NOTICE = 'foreign-haircut-changed'
const SET_DEDUPE = `reference-set:euro-ref-${EURO_REF_RECORDED.fileDate}`
const HAIRCUT_DEDUPE = `foreign-haircut:${FOREIGN_HAIRCUTS_SINCE}`
/** The single allowance the measured table replaced, in basis points: only for the "counted before" figure of the announcement. */
const EARLIER_HAIRCUT_BPS = 1000n
/**
 * An instant at which the set households were shown before the change is the one in force (recordedSetAt): FBIL's recorded set, the
 * last before the European Central Bank's file was observed. Until 14 Dec 2026 QED knew no later recorded set, so where no fresh day was
 * received (the public site: no Frankfurter permission) it priced every figure they saw.
 */
const SHOWN_BEFORE_AT = EURO_REF_RECORDED.observedAt - 1
/** The start, in India, of the day the changes are dated: a household made from then on never knew the earlier rule. */
const CHANGED_AT = Date.parse(`${REFERENCE_SET_SINCE}T00:00:00+05:30`)
const day = (iso: string): string => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(Date.parse(`${iso}T00:00:00Z`))
/** The six currencies the measured table names, as a sentence names them. */
const NAMES: Partial<Record<Currency, string>> = { USD: 'US dollars', HKD: 'Hong Kong dollars', BHD: 'Bahraini dinars', GBP: 'pounds', EUR: 'euros', JPY: 'yen' }
const list = (xs: string[]): string => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

export const SET_TITLE = 'QED\'s reference rates are now the European Central Bank\'s'
export const setWords = (): string => [
  // R17 G-WORDS: how the one set is chosen (server/fx-rates.ts referenceRates, freshSet), never one dated file named as if it priced everything
  `From ${day(REFERENCE_SET_SINCE)} QED prices every conversion on paper, and every figure it states in another currency, from one day's euro foreign exchange reference rates of the European Central Bank, never a mix of days: the latest day QED has received, if it has every rate of that day it uses and that day falls within the last four days; otherwise the day QED keeps on record, ${day(EURO_REF_RECORDED.fileDate)}.`,
  'A record made before then keeps the rate it was made at.',
  'Six currencies are priced from that day\'s US dollar rate by the same rule as before, so their values change with it: the Bahraini dinar by its fixed peg, the Hong Kong dollar from the Hong Kong Monetary Authority\'s figure, and UAE dirhams, Singapore dollars and both renminbi as QED\'s own illustrative figures.',
  'A reference rate is not a price anyone can trade at. Nothing was moved in your accounts.',
].join(' ')

/**
 * Write the announcements a household is owed, if it has not had them. Cheap when there is nothing to do: one indexed read.
 * `now` is the instant of the visit. Returns how many notices were written (0, 1 or 2).
 */
export function announceRateChanges(db: Db, userId: string, now: number): number {
  if (now < CHANGED_AT) return 0
  if (db.get('SELECT 1 AS x FROM notices WHERE user_id = ? AND dedupe = ?', userId, SET_DEDUPE)) return 0
  const made = db.get<{ created_at: number }>('SELECT created_at FROM users WHERE id = ?', userId)
  if (!made || Number(made.created_at) >= CHANGED_AT) return 0
  const haircut = haircutWords(db, userId, now)
  // written whole or not at all: the first notice is the mark that both were decided, so a failure between the two must leave neither
  db.tx(() => {
    notice(db, userId, { level: 'info', kind: SET_NOTICE, title: SET_TITLE, body: setWords(), dedupe: SET_DEDUPE }, now)
    if (haircut) notice(db, userId, { level: 'warning', kind: HAIRCUT_NOTICE, title: 'QED now allows for a larger fall in the money you hold in other currencies', body: haircut, dedupe: HAIRCUT_DEDUPE }, now)
  })
  return haircut ? 2 : 1
}

/** What the measured haircuts change for this household, or null when it holds nothing they apply to (only a rupee household's foreign money counts: ADR-5 A2). */
function haircutWords(db: Db, userId: string, now: number): string | null {
  const home = householdHome(db, userId)
  if (home !== 'INR') return null
  const refs = referenceRates(null, now), shown = referenceRates(null, SHOWN_BEFORE_AT)
  const lines: { c: Exclude<Currency, 'INR'>; held: bigint; before: bigint; counted: bigint; bps: number }[] = []
  for (const l of foreignHeldWorst(db, null, userId, now, home).lines) {
    const c = l.currency as Exclude<Currency, 'INR'>, bps = haircutBps(c), r = refs.get(c), was = shown.get(c)
    if (bps === null || !r || rateUnusable(r, c, now) || l.why !== null) continue
    // what the household was shown before (R17 G-WORDS): the same conversion the worst case made then (foreign-worst.ts countedValue), at
    // the set then in force: to paise at the reference, down; then the single 10%, down. A currency with no usable rate then counted nothing.
    const before = !was || rateUnusable(was, c, SHOWN_BEFORE_AT) ? 0n : divRound(convertMinor(l.balance, c, home, was, 'floor') * (10_000n - EARLIER_HAIRCUT_BPS), 10_000n, 'floor')
    lines.push({ c, held: l.balance, before, counted: BigInt(l.counted), bps })
  }
  if (!lines.length) return null
  const lower = lines.reduce((t, l) => t + (l.before - l.counted), 0n)
  const asRupees = (paise: bigint): string => moneyText(money('INR', paise))
  // the dinar has no measure of its own: it takes the dollar's, to which it is fixed (foreign-worst.ts FOREIGN_HAIRCUTS_BPS)
  const named = (c: Exclude<Currency, 'INR'>): string => (c === 'BHD' ? `${NAMES.BHD} (the US dollar's figure: the dinar is fixed to the dollar)` : NAMES[c] ?? c)
  const since = day(FOREIGN_HAIRCUTS_SINCE)
  return [
    `From ${since} your worst case counts each balance in another currency at its reference rate less an allowance for a fall against the rupee, in place of one 10% for all: the largest fall within a year QED measured in 99 of 100 one-year periods since 2009, ${list(lines.map((l) => `${l.bps / 100}% for ${named(l.c)}`))}.`, // rupee-ok: this notice is written only for a rupee household (ADR-5 A2: only its money in another currency counts)
    `For you, before ${since} and now: ${lines.map((l) => `${moneyText(money(l.c, l.held))} counted ${asRupees(l.before)} and counts ${asRupees(l.counted)} now`).join('; ')}.`,
    lower === 0n
      ? 'Your worst case is unchanged by it.'
      : `Your worst case is ${asRupees(lower < 0n ? -lower : lower)} ${lower < 0n ? 'higher' : 'lower'} than before ${since}: the new reference rates and the new allowance together.`,
    'Nothing was sold or moved, and the balances themselves are unchanged. The measure is of the past: it is not a promise that a larger fall cannot happen. Home shows your worst case beside your floor.',
  ].join(' ')
}
