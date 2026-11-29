/**
 * The rules of the China and Hong Kong paper desk, from the research file docs/research/qed-fin-infra-compliance/
 * 20261128-china-hk-rules.json (read 28 Nov 2026) and the lead's first-hand HKEX checks. Every rule the desk applies is a row
 * here with the status the research gave it. A Verified rule is applied as stated. A Hypothesis or Conflict rule is applied as
 * a named, dated, configurable value (CONFIG) and carried to the screen as NOT VERIFIED. Where the file has nothing the desk
 * refuses with "not modelled" and the case is listed in NOT_MODELLED. Nothing is invented to fill a gap.
 */
export type RuleStatus = 'Verified' | 'Hypothesis' | 'Conflict'
export interface RuleRow { id: string; area: string; text: string; status: RuleStatus; source: string; fileRule?: string }

export const RULES_AS_OF = '2026-11-28'

/** Named, dated, configurable values for rules the research could not verify. Changing one changes what the desk does, and its row says NOT VERIFIED. */
export const CONFIG = {
  /** Conflict (rules row 110): HKEX lists 12:00-13:00 as continuous; a press report says the lunch break remains. Default: closed (refuse). */
  hkExtendedMorning: 'closed' as 'closed' | 'continuous',
  /** Hypothesis (row 126): the second phase of the Hong Kong spread reduction is live. */
  hkPhase2Live: true,
  /** Hypothesis (row 17, 47): risk-warning shares have a 10% limit. */
  riskWarningLimitPct: 10,
  /** Conflict (row 91): the exchange handling fee on a Connect ETF is 0.004% against 0.00341% for an A-share. The higher figure is used. */
  etfHandlingPpb: 40_000,
  /** Hypothesis: Hong Kong's ETP spread table is not in the file; the equity table is used as a placeholder. */
  hkEtpUsesEquityTable: true,
  /** Hypothesis (row 76): a buy the remaining quota cannot cover is refused. */
  quotaRefusesBuy: true,
  /** The paper desk's own cap on one order, in the settlement currency's minor units: QED's safety figure, not a rule. */
  orderCapMinor: 50_000_000n, // 500,000.00
} as const

export const RULES: readonly RuleRow[] = [
  { id: 'nb.sessions', area: 'Sessions', status: 'Verified', source: 'HKEX trading hours (S2)', fileRule: 'CN-DOM-SSE-MAIN session.*', text: 'Mainland sessions: opening call auction 09:15-09:25, continuous 09:30-11:30 and 13:00-14:57, closing call auction 14:57-15:00. Northbound orders may be entered 09:10-11:30 and 12:55-15:00 (Hong Kong time).' },
  { id: 'nb.cancel', area: 'Sessions', status: 'Verified', source: 'HKEX trading hours (S2)', fileRule: 'CN-DOM-SSE-MAIN cancel.refused_windows', text: 'A cancellation is refused 09:20-09:25 and 14:57-15:00. At other times an unfilled order may be cancelled.' },
  { id: 'nb.afterhours', area: 'Sessions', status: 'Hypothesis', source: 'press (S24, S25)', fileRule: 'session.after_hours_fixed_price', text: 'A fixed-price after-hours session 15:05-15:30 exists on the mainland. Not modelled for Northbound: the desk is closed after 15:00.' },
  { id: 'nb.types', area: 'Order types', status: 'Verified', source: 'HKEX rules (S8, S9)', fileRule: 'NB-SHANGHAI order.types', text: 'Northbound takes limit orders with a specified price only.' },
  { id: 'nb.lot', area: 'Lots', status: 'Verified', source: 'SSE and SZSE rules (S8, S9)', fileRule: 'buy.board_lot, odd_lot.rule', text: 'Buy in multiples of 100 shares or units. An odd lot can only be sold: the sub-100 remainder in one order (an ETF: only when it sells every unit held).' },
  { id: 'nb.star', area: 'Lots', status: 'Verified', source: 'SSE rules (S8)', fileRule: 'CN-DOM-SSE-STAR buy.min_quantity', text: 'STAR Market: at least 200 shares, then steps of 1; fewer than 200 can be sold only if it clears the whole holding. (A household cannot trade STAR by Northbound.)' },
  { id: 'nb.max', area: 'Lots', status: 'Verified', source: 'SSE and SZSE rules (S8, S9)', fileRule: 'order.max_quantity', text: 'One order: at most 1,000,000 shares (main boards and ETFs), 100,000 (STAR), 300,000 (ChiNext).' },
  { id: 'nb.tick', area: 'Ticks', status: 'Verified', source: 'SSE and SZSE rules (S8, S9)', fileRule: 'tick', text: 'Price step 0.01; 0.001 for ETFs.' },
  { id: 'nb.limit', area: 'Price limits', status: 'Verified', source: 'SSE and SZSE rules (S8, S9)', fileRule: 'price_limit.normal', text: 'Within 10% of the previous close (20% on STAR and ChiNext). Rounding of the limit to a tick is not stated: QED rounds to the nearest tick, half up (NOT VERIFIED).' },
  { id: 'nb.limit.st', area: 'Price limits', status: 'Hypothesis', source: 'two press reports (S24, S25)', fileRule: 'price_limit.risk_warning_st', text: 'A risk-warning (ST) share has a 10% limit from 6 July 2026.' },
  { id: 'nb.band', area: 'Price limits', status: 'Verified', source: 'SSE and SZSE rules (S8, S9)', fileRule: 'dynamic_price_band', text: 'In continuous trading a buy may not be above the higher of 102% of the benchmark or benchmark plus 10 ticks (Shanghai main); sells likewise below. Shenzhen main: within 2% or 10 ticks, whichever is wider. Benchmark here: the last synthetic price. Rounding to a tick is QED\'s (NOT VERIFIED).' },
  { id: 'nb.resale', area: 'Settlement', status: 'Verified', source: 'Investor Education Centre (S18)', fileRule: 'NB-SHANGHAI same_day_resale', text: 'A-shares bought today cannot be sold today (T+1). Turnaround trading is prohibited.' },
  { id: 'nb.settle', area: 'Settlement', status: 'Verified', source: 'Investor Education Centre (S18)', fileRule: 'NB-SHANGHAI settlement.securities_and_cash', text: 'Securities settle on T, cash on T+1. Northbound keeps this timetable even though Hong Kong plans T+1 for its own market.' },
  { id: 'nb.settle.cal', area: 'Settlement', status: 'Hypothesis', source: 'not read (S12)', fileRule: 'calendar.2026.published', text: 'The Northbound settlement calendar (settlement banks) was not read. QED counts T+1 as the next day on which both markets are open.' },
  { id: 'nb.quota', area: 'Quota', status: 'Verified', source: 'HKEX Stock Connect (S10, S27)', fileRule: 'quota.daily', text: 'A daily quota of RMB 52 billion for each Connect, on a net-buy basis; no carry-over; sales and cancellations are always allowed.' },
  { id: 'nb.quota.buy', area: 'Quota', status: 'Hypothesis', source: 'HKEX (S10)', fileRule: 'quota.exhausted.buys', text: 'A buy the remaining quota cannot cover is refused with the reason quota-exhausted. The remaining quota is synthetic: no real quota figure was read.' },
  { id: 'nb.eligible', area: 'Eligibility', status: 'Verified', source: 'HKEX lists, read 28 Nov 2026 (S11)', fileRule: 'NB-* status.sell_only, board.*', text: 'Eligibility is read from HKEX\'s four Stock Connect lists updated 27 Nov 2026. STAR and ChiNext codes are open to institutional professional investors only. B-shares are not in Stock Connect.' },
  { id: 'nb.cal', area: 'Calendar', status: 'Verified', source: 'HKEX (S10, S27)', fileRule: 'calendar.trading_day, calendar.2026-12-25', text: 'A Northbound trading day needs both the mainland and Hong Kong markets open. 25 Dec 2026 is closed in both directions. The 2027 calendars are not published, so dates in 2027 are refused.' },
  { id: 'nb.fee.stamp', area: 'Costs', status: 'Verified', source: 'HKEX fees (S6)', fileRule: 'fee.stamp_duty', text: 'Mainland stamp duty 0.05% of the value, seller only; ETFs exempt.' },
  { id: 'nb.fee.handling', area: 'Costs', status: 'Conflict', source: 'HKEX fees (S6) against the domestic row (S22)', fileRule: 'fee.handling', text: 'Handling fee 0.00341% each side for an A-share; for an ETF 0.004% is stated (conflicts with the A-share rate). QED uses 0.004% for an ETF.' },
  { id: 'nb.fee.csrc', area: 'Costs', status: 'Verified', source: 'HKEX fees (S6)', fileRule: 'fee.csrc_management, fee.china_clear_transfer', text: 'CSRC management fee 0.002% and China Clear transfer fee 0.001%, each side; waived for ETFs.' },
  { id: 'nb.fee.hkscc', area: 'Costs', status: 'Verified', source: 'HKEX clearing fees (S7)', fileRule: 'fee.hkscc_transfer', text: 'HKSCC stock transfer fee 0.002% of the value, payable by the clearing participant; the paper desk passes it on (QED\'s choice). The HKD 0.5 money-settlement fee per item is not charged: it is in a different currency (not modelled).' },
  { id: 'nb.fee.round', area: 'Costs', status: 'Hypothesis', source: 'not stated in the file', text: 'Mainland fee lines are rounded half up to the smallest unit of the settlement currency, each line on its own. The file gives no mainland rounding rule.' },
  { id: 'hk.sessions', area: 'Sessions', status: 'Verified', source: 'HKEX trading hours (S2)', fileRule: 'HK-MAIN session.*', text: 'Pre-opening 09:00-09:30, morning continuous 09:30-12:00, afternoon 13:00-16:00, closing auction session 16:00-16:10 (reference price 16:00-16:01, input 16:01-16:06, no cancellation 16:06-16:08, random close 16:08-16:10).' },
  { id: 'hk.preopen', area: 'Sessions', status: 'Hypothesis', source: 'search extract; sub-times from memory (S2)', fileRule: 'session.pre_opening.order_input', text: 'Pre-opening: input and cancellation 09:00-09:15, then no cancellation until 09:30. Only at-auction and at-auction limit orders are taken.' },
  { id: 'hk.lunch', area: 'Sessions', status: 'Conflict', source: 'HKEX against a press report (S2)', fileRule: 'session.extended_morning', text: '12:00-13:00: HKEX lists it as continuous trading; a press report says the lunch break remains. The desk treats it as closed (configurable).' },
  { id: 'hk.cas', area: 'Sessions', status: 'Hypothesis', source: 'HKEX (S26)', fileRule: 'cas.eligible', text: 'Which securities take part in the closing auction session is not verified: the desk refuses orders in 16:00-16:10 (not modelled).' },
  { id: 'hk.types', area: 'Order types', status: 'Verified', source: 'HKEX trading mechanism (S1)', fileRule: 'HK-MAIN order.types', text: 'Limit, enhanced limit, special limit, at-auction, at-auction limit, and an All-or-Nothing qualifier exist. The paper desk models limit, at-auction and at-auction limit; the others are refused as not modelled.' },
  { id: 'hk.lot', area: 'Lots', status: 'Verified', source: 'HKEX quote pages, read 28 Nov 2026', text: 'Board lot per listing: 700 is 100, 5 is 400, 941 and 16 and 80016 and 2800 are 500. Trades below one lot go through a separate odd-lot operation, which the paper desk does not model.' },
  { id: 'hk.max', area: 'Lots', status: 'Verified', source: 'HKEX trading mechanism (S1)', fileRule: 'order.max_lots', text: 'One order: at most 3,000 board lots.' },
  { id: 'hk.tick', area: 'Ticks', status: 'Verified', source: 'HKEX spread reduction (S4)', fileRule: 'tick.phase1, tick.phase2', text: 'Spread table: 0.01 for HKD 10-20, 0.02 for 20-50, and (second phase) 0.005 for 0.50-10.' },
  { id: 'hk.tick.other', area: 'Ticks', status: 'Hypothesis', source: 'pre-reform values from memory', fileRule: 'tick.other_bands', text: 'The other bands (for example 0.05 for 50-100, 0.2 for 200-500) are pre-reform values from memory; the 50-100 band may have changed. The second phase being live is not verified. An ETP table is not in the file: the equity table is used for 2800.' },
  { id: 'hk.nolimit', area: 'Price limits', status: 'Verified', source: 'HKEX trading mechanism (S1)', fileRule: 'daily_price_limit, price_limit.*', text: 'No daily price limit. An order price may not be 5 times or more away from the nominal price; the first order of the day (pre-opening) must be within the lower of 24 spreads or 5% (3.5% for ETPs) of the previous close.' },
  { id: 'hk.vcm', area: 'Price limits', status: 'Verified', source: 'HKEX trading mechanism (S1)', fileRule: 'vcm', text: 'Volatility control mechanism exists. Not modelled.' },
  { id: 'hk.resale', area: 'Settlement', status: 'Verified', source: 'Investor Education Centre (S18)', fileRule: 'HK-MAIN same_day_resale, settlement.cycle', text: 'Same-day resale is allowed. Securities and cash settle on T+2. A move to T+1 is only proposed.' },
  { id: 'hk.cal', area: 'Calendar', status: 'Conflict', source: 'HKEX circular CT/077/26 (S29)', fileRule: 'calendar.2027.securities_holidays', text: 'Hong Kong\'s 2027 closure list could not be read and two summaries disagree: 2027 is refused. 25 Dec 2026 is closed. Half days on the eves of Christmas and New Year have no afternoon session. Trading continues under a Typhoon 8 signal or Black Rainstorm.' },
  { id: 'hk.fee.stamp', area: 'Costs', status: 'Verified', source: 'HKEX fees (S5)', fileRule: 'fee.stamp_duty', text: 'Stamp duty 0.1% of the value on the buyer and on the seller, each rounded up to the next HKD 1; ETFs exempt (S17).' },
  { id: 'hk.fee.levies', area: 'Costs', status: 'Verified', source: 'HKEX fees (S5)', fileRule: 'fee.sfc_levy, fee.afrc_levy, fee.exchange_trading_fee', text: 'SFC transaction levy 0.0027%, AFRC levy 0.00015% and exchange trading fee 0.00565%, each side, each rounded to the nearest cent. The investor compensation levy is suspended.' },
  { id: 'hk.fee.rmb', area: 'Costs', status: 'Verified', source: 'HKEX dual counter (S14)', fileRule: 'HK-DUAL stamp_duty.rmb_payment', text: 'For an RMB-counter trade, stamp duty and trading fees are payable in RMB. The rounding of RMB stamp duty (to the next whole yuan) is QED\'s assumption (NOT VERIFIED).' },
  { id: 'hk.dual', area: 'Identity', status: 'Verified', source: 'HKEX dual counter (S16)', fileRule: 'HK-DUAL', text: 'A dual-counter share has an HKD counter (16) and an RMB counter (80016); shares are interchangeable between them. Orders, prices and fees are per counter. The RMB counter is in CNH, which is not an ISO 4217 code.' },
  { id: 'all.access', area: 'Access', status: 'Verified', source: 'Owner directive, 28 Nov 2026', fileRule: 'currency.balance.confers.access', text: 'A balance in any currency gives no market access. A route does, for a listing it is eligible for.' },
]

/** What the desk does not model. Each is refused (or not charged) with the words "not modelled". */
export const NOT_MODELLED: readonly string[] = [
  'Mainland domestic access: modelled as a route and refused for every household',
  'Dividends, dividend withholding tax and capital-gains tax (the file marks them Hypothesis; no income is paid on paper holdings)',
  'Corporate actions: splits, bonus issues, rights issues, suspensions and delistings',
  'Mainland after-hours fixed-price session',
  'Hong Kong closing auction session and its eligibility; the volatility control mechanism',
  'Hong Kong odd-lot trading (the separate odd-lot operation)',
  'Enhanced limit, special limit and All-or-Nothing orders; market orders on Northbound',
  'Northbound on a Hong Kong half-day (24 and 31 Dec 2026): the Northbound hours on those days are not in the file',
  'Dates in 2027 (Northbound and Hong Kong calendars are not published or not readable) and Hong Kong closures in 2026 other than 25 Dec',
  'Settlement banks\' calendar; the HKSCC money-settlement fee of HKD 0.5 per item',
  'ChiNext price bands; the STAR first-days limit exemption; IPO days; delisting-period trading',
  'The call auctions\' uncrossing: orders in an auction are held and are matched at the best price on offer once continuous trading begins',
  'Hong Kong CCASS and brokerage minimums beyond the paper desk\'s own commission',
]

export const ruleRows = (area?: string): RuleRow[] => (area ? RULES.filter((r) => r.area === area) : [...RULES])
/** The rules that are not Verified: shown on screen as NOT VERIFIED. */
export const notVerified = (): RuleRow[] => RULES.filter((r) => r.status !== 'Verified')
export const statusWords = (s: RuleStatus): string => (s === 'Verified' ? 'Verified' : `NOT VERIFIED (${s})`)
