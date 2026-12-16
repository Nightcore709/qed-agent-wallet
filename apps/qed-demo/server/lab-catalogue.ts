/**
 * The Portfolio lab's strategy catalogue (R15, mandate section 13): for every strategy the lab shows or leaves out, its technical name,
 * one sentence a first-time investor reads in ten seconds, what it optimises, its important risks, its costs, and why it is shown or
 * left out. Plain words only; no result is typed here (the rough cost comparisons are read from the studies' turnover tables): results come from the walk-forward on recorded prices (server/lab.ts) or the
 * recorded studies (server/lab-research.json). Nothing here ranks a strategy as best: the evidence is that none was detectably better
 * than equal shares after costs (R11, R13), and QED does not forecast returns (docs/research/qed-quant-finance/20261129-forecasting-go-no-go.md).
 */

import type { StrategyAbout } from '../shared/labTypes.ts'
export type { StrategyAbout }

/** The sentence a person reads where they might expect a forecast (the forecasting decision record, 29 Nov 2026). */
export const NO_FORECAST = 'This is how it did in the past, after costs; QED does not forecast returns, because no forecast we tested was reliably better than the past average.'

const turnLow = 'Little trading: it buys back to its shares once a month, so most months cost only the stamp duty on what it buys.'

/** The recorded-price view: the household's own kind of funds (rupees, published NAVs this app recorded). */
export const RECORDED: Record<string, StrategyAbout> = {
  EW: { id: 'EW', technical: 'Equal weight (1/N)', plain: 'The same amount in each fund.', optimises: 'Nothing: no estimate of risk or return is used, so there is nothing to get wrong.', risks: 'Holds as much of the riskiest fund as of the calmest, so its falls follow the riskiest funds.', costs: turnLow, why: 'Shown as the benchmark: in both 54-year studies nothing beat it detectably after costs.' },
  NIFTY: { id: 'NIFTY', technical: 'Market index, held (Nifty 50 index fund)', plain: 'Everything in one fund that follows India\'s fifty largest companies.', optimises: 'Nothing: it is the market itself, the simplest choice there is.', risks: 'One market and one asset class: when Indian shares fall, all of it falls.', costs: 'Almost none here: no trading after the first purchase (the fund\'s own fee is inside its NAV).', why: 'Shown as the simplest choice a person can make, so every other strategy can be judged against it.' },
  B6040: { id: 'B6040', technical: '60/40 index and liquid fund', plain: '60% in the Nifty 50 index fund and 40% in a liquid fund, kept at that split.', optimises: 'Nothing: a fixed split chosen for lower swings than shares alone.', risks: 'Grows more slowly than shares in good years; the liquid part loses to inflation in some years.', costs: turnLow, why: 'Shown as the classic cautious mix.' },
  INV_VOL: { id: 'INV_VOL', technical: 'Inverse volatility', plain: 'More money in the funds that have moved less, less in the ones that have moved more.', optimises: 'Each fund\'s share is proportional to one over its past volatility (the last year of recorded values); how funds move together is ignored.', risks: 'Calm funds can turn volatile; it ignores that two funds may fall together.', costs: 'A little more trading than equal shares, as the volatilities change.', why: 'Shown: the simplest risk-based mix, and in the 54-year study it did as well as risk parity with less to estimate.' },
  RP: { id: 'RP', technical: 'Risk parity (equal risk contribution)', plain: 'Shares chosen so that each fund adds the same amount of risk to the whole.', optimises: 'Equal risk contributions, from the shrunk covariance of the last year of recorded values (Ledoit and Wolf 2004); the solve is checked.', risks: 'Rests on last year\'s risk: if the calm funds become volatile, the mix is wrong until it is recalculated.', costs: 'A little more trading than equal shares.', why: 'Shown, and one of the two methods an instruction can follow.' },
  MINV: { id: 'MINV', technical: 'Minimum variance (long only)', plain: 'The mix that swung the least over the last year.', optimises: 'The lowest variance of the whole, from the shrunk covariance of the last year of recorded values; the solve is checked.', risks: 'Piles into whatever was calmest, often one or two funds: concentrated, and it can miss rises.', costs: 'More trading than equal shares when the calm funds change.', why: 'Shown, and one of the two methods an instruction can follow.' },
}

/** Strategies the recorded view leaves out, and why. */
export const RECORDED_LEFT_OUT: StrategyAbout[] = [
  { id: 'MV', technical: 'Mean-variance (Markowitz)', plain: 'Picks shares from forecasts of each fund\'s return and risk.', optimises: 'Expected return for its risk, from estimated returns.', risks: 'Small errors in the return estimates produce large, unstable bets.', costs: 'High trading: about four times equal weight\'s in the study.', why: 'Left out: it needs return forecasts, and no forecast QED tested was reliably better than the past average; in the study it did worse than equal weight.' },
  { id: 'HRP', technical: 'Hierarchical risk parity', plain: 'Groups funds that move together, then splits money between the groups.', optimises: 'Risk spread across clusters of similar funds.', risks: 'The clusters change with the period chosen.', costs: 'About twice equal weight\'s trading in the study.', why: 'Left out here: with five funds there are too few to cluster, so it adds little to inverse volatility. It is in the 54-year study.' },
  { id: 'TREND', technical: 'Trend following and momentum', plain: 'Buys what has been rising and sells what has been falling.', optimises: 'Riding recent trends.', risks: 'Sharp reversals; long periods of following the wrong trend.', costs: 'Very high: a third of the portfolio traded each month in the study, and every sale within a year is short-term gain for tax.', why: 'Left out here: its trading and short-term tax would fall on the household; it was not detectably better in the study. It is in the 54-year study.' },
  { id: 'CVAR', technical: 'Mean-CVaR, robust and limited-holdings optimisers', plain: 'Optimisers that aim to limit the worst months.', optimises: 'Return against the average of the worst months, from estimated returns.', risks: 'Estimated from few bad months; needs return forecasts.', costs: 'High trading in the study.', why: 'Left out here: like mean-variance they need return forecasts, and none beat equal weight in the study. They are in the 54-year study.' },
  { id: 'VOLTGT', technical: 'Volatility targeting', plain: 'Holds less in shares when markets have been jumpy, more when calm.', optimises: 'A steady level of risk.', risks: 'Sells after falls and buys back late.', costs: 'Moderate trading.', why: 'Left out: in the 54-year study it did detectably worse than equal weight, the one detectable result among the strategies tried.' },
]

/** The long historical study's strategies (dollars; ten US industry portfolios and a 10-year Treasury; R11 and R13). */
export const STUDY: Record<string, Omit<StrategyAbout, 'id' | 'why'> & { why?: string }> = {
  EW: { technical: 'Equal weight (1/N)', plain: 'The same amount in each of the eleven assets.', optimises: 'Nothing.', risks: 'Follows the riskiest assets as much as the calmest.', costs: 'Low: monthly rebalancing only.', why: 'The benchmark every other strategy is tested against.' },
  VW_MKT: { technical: 'US market, held', plain: 'The whole US stock market, never traded.', optimises: 'Nothing.', risks: 'All in shares: the deepest falls.', costs: 'None.' },
  B6040: { technical: '60/40 market and 10-year Treasury', plain: 'Sixty in US shares, forty in Treasuries.', optimises: 'Nothing: a fixed split.', risks: 'Bonds and shares can fall together when inflation rises.', costs: 'Low.' },
  MINV_LW: { technical: 'Minimum variance (shrunk covariance)', plain: 'The mix that swung least over the last ten years.', optimises: 'Lowest variance.', risks: 'Concentrated in the calmest assets.', costs: 'Low to moderate.' },
  RP_LW: { technical: 'Risk parity (equal risk contribution)', plain: 'Each asset adds the same risk.', optimises: 'Equal risk contributions.', risks: 'Rests on past risk.', costs: 'Low.' },
  INV_VOL: { technical: 'Inverse volatility', plain: 'More in what moved less.', optimises: 'Shares proportional to one over volatility.', risks: 'Ignores how assets move together.', costs: 'Low.' },
  HRP: { technical: 'Hierarchical risk parity', plain: 'Groups similar assets, then splits money between groups.', optimises: 'Risk spread across clusters.', risks: 'Clusters change with the period.', costs: 'Moderate.' },
  MV_BS: { technical: 'Mean-variance, Bayes-Stein means', plain: 'Bets on forecast returns, shrunk towards the average.', optimises: 'Expected return for risk.', risks: 'Unstable bets from noisy forecasts.', costs: 'High.' },
  MV_BS_TC: { technical: 'Mean-variance with trading costs', plain: 'The same, penalised for trading.', optimises: 'Expected return for risk, less costs.', risks: 'Noisy forecasts.', costs: 'Low: the penalty keeps it from trading much.' },
  RMV_ELL: { technical: 'Robust mean-variance', plain: 'Mean-variance that allows for forecast error.', optimises: 'The worst case over a range of forecasts.', risks: 'Still rests on forecasts.', costs: 'Moderate.' },
  MCVAR: { technical: 'Mean-CVaR', plain: 'Aims to limit the average of the worst months.', optimises: 'Return against the worst months.', risks: 'Few bad months to estimate from.', costs: 'High.' },
  DRO_MCVAR: { technical: 'Wasserstein DRO mean-CVaR', plain: 'The same, robust to a range of histories.', optimises: 'The worst case over nearby histories.', risks: 'Its robustness is only as wide as its setting.', costs: 'High.' },
  MCVAR_K4: { technical: 'Mean-CVaR, at most 4 assets', plain: 'The same, holding at most four assets.', optimises: 'Return against the worst months, few holdings.', risks: 'Concentrated.', costs: 'High.' },
  REGIME_MV: { technical: 'Regime-switching mean-variance', plain: 'Changes its bets when markets seem to change mood.', optimises: 'Expected return for risk, by regime.', risks: 'Regimes are seen late.', costs: 'High.' },
  TREND_EW: { technical: '10-month trend', plain: 'Holds an asset only while it is above its 10-month average.', optimises: 'Avoiding long falls.', risks: 'Whipsaws in choppy markets.', costs: 'Very high trading.' },
  MOM_TOP4: { technical: '12-1 momentum, top four', plain: 'Holds the four assets that rose most over the past year.', optimises: 'Riding winners.', risks: 'Sharp reversals; concentrated.', costs: 'Very high trading.' },
  VOLTGT_EW: { technical: 'Volatility target on equal weight', plain: 'Equal weight, scaled down when markets are jumpy.', optimises: 'Steady risk.', risks: 'Sells after falls.', costs: 'Moderate.' },
}
