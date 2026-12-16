/** Fixtures for the household stress tests: SYNTHETIC prices that exercise the arithmetic; none is market data. */
import { approveWithPasskey } from './test-passkey.ts'
import { ist } from './core.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { ensureAccount, post } from './ledger.ts'
import { type Kit, makeKit } from './testkit.ts'

export const T1 = Date.parse('2026-11-25T05:00:00Z')
/** Hold `units` base atoms of an instrument at `price` (a NAV for a fund, a bid for anything else). */
export function hold(k: Kit, id: string, units: bigint, price: string | null): void {
  const inst = k.inst(id)
  ensureAccount(k.db, k.userId, `pos:${id}`, 'asset', inst.base_asset, `Units of ${id}`, true)
  ensureAccount(k.db, k.userId, `trade:${inst.base_asset}`, 'trading', inst.base_asset, `${inst.base_asset} exchanged`, false)
  post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'buy', ref: `seed:${id}`, memo: 'seed', lines: [{ account: `pos:${id}`, amount: units }, { account: `trade:${inst.base_asset}`, amount: -units }] })
  if (price === null) return
  if (inst.kind === 'mutual_fund') k.nav(id, ist(k.clock.now()).date, price)
  else k.quote(id, 'bid', price)
}
export const buyForeign = (k: Kit, c: string, amount: string): void => {
  const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: c, amount, fixed: 'buy' })
  approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
  convertApproved(k.ctx, k.userId, q.approvalId)
}
export function mixed(): Kit {
  const k = makeKit({ start: T1 })
  hold(k, 'amfi:120716', 400_000n, '250.0000')      // 400 units of a Nifty 50 index fund
  hold(k, 'amfi:119788', 1_000_000n, '30.0000')     // gold fund
  hold(k, 'amfi:118701', 10_000n, '6000.0000')      // liquid fund
  hold(k, 'amfi:148381', 2_000_000n, '20.0000')     // S&P 500 fund in rupees
  hold(k, 'xchg:RELIANCE', 20n, '1000.00')
  hold(k, 'gsec:GS2036', 500n, '98.50')
  hold(k, 'xus:SPY', 3n, '500.00')
  hold(k, 'coindcx:BTCINR', 5_000_000n, '6000000')
  buyForeign(k, 'USD', '1000.00')
  return k
}
