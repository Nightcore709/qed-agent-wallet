/** R17 sweep: the route inventory. Static seeds from src/app/App.tsx's router, then a link crawl of a signed-in household. */
export const SEEDS: [string, string][] = [
  ['/', 'router: Home'], ['/accounts', 'router: My accounts'], ['/pay', 'router: Spend'], ['/pay/repeat/new', 'router: Spend, repeat a payment (composer)'],
  ['/save', 'router: Save'], ['/save/auto/new?kind=sweep', 'router: Save, automatic saving (composer)'],
  ['/holdings?tab=portfolio', 'router: Grow, Portfolio tab'], ['/holdings?tab=trade', 'router: Grow, Trade tab'], ['/holdings?tab=research', 'router: Grow, Research tab'], ['/holdings?tab=automate', 'router: Grow, Invest regularly tab'],
  ['/holdings/regular/new', 'router: Grow, invest regularly (composer)'], ['/holdings/lab', 'router: Portfolio lab'], ['/holdings/lab/stress', 'router: Portfolio lab, stress'], ['/holdings/idea', 'router: Test an idea'],
  ['/earn', 'router: Earn'], ['/earn/bounties', 'router: Refutation bounties'],
  ['/protect', 'router: Protect'], ['/instructions', 'router: Your rules'], ['/instructions/new', 'router: Write a new instruction (composer chooser)'], ['/safeguards', 'router: Safeguards'], ['/security', 'router: Security and recovery'],
  ['/your-data', 'router: Your data'], ['/vault', 'router: On-chain wallet'], ['/notifications', 'router: Notifications'],
  ['/activity', 'router: Activity'], ['/passbook', 'router: Statement (passbook)'], ['/tax', 'router: Tax'], ['/evidence', 'router: Evidence'], ['/judge', 'router: Judge'],
  ['/ask', 'router: Ask'], ['/business', 'router: Business and advanced'], ['/business/services', 'router: Business services (commerce)'], ['/workspace', 'router: Workspace'], ['/workspace/desk', 'router: Desk'], ['/settle', 'router: Settle up'],
  ['/more', 'router: More'], ['/about', 'router: About'], ['/readiness', 'router: Readiness'],
]
export const SIGNED_OUT: [string, string][] = [['/', 'signed out: sign-in and sign-up'], ['/reset-password', 'access page'], ['/recover', 'access page'], ['/verify-email', 'access page'], ['/about', 'about, signed out'], ['/nothing-here', 'unknown address']]

/** One route in a form the sweep can compare: no hash, only the params that change the page. */
export function normRoute(href: string): string | null {
  let u: URL
  try { u = new URL(href, 'http://x') } catch { return null }
  if (u.origin !== 'http://x') return null
  let p = u.pathname.replace(/\/$/, '') || '/'
  if (/\.[a-z0-9]{2,5}$/i.test(p) || p.startsWith('/api') || p.startsWith('/dev/') || p.startsWith('/auth/')) return null
  const keep = ['tab', 'kind'].filter((k) => u.searchParams.has(k)).map((k) => `${k}=${u.searchParams.get(k)}`)
  p += keep.length ? `?${keep.join('&')}` : ''
  return p
}
/** A page with an id in its address stands for its pattern: /record/abc123 is /record/:id. */
export const patternOf = (r: string): string => r.replace(/^(\/(?:record|receipts|evidence|instructions|holdings\/idea|vault\/job|holdings\/regular|pay\/repeat|save\/auto))\/([^/?]+)(.*)$/, (m, a: string, id: string, rest: string) => (id === 'new' ? m : `${a}/:id${rest}`))
