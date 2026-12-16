/**
 * Money in an order's own currency (R14). A US order is stated in US dollars (`params.currency`), not in the household's home
 * currency, so the screens that write its amounts must not write them as rupees. India's orders carry no currency and keep
 * the home currency's format.
 */
import { money, moneyText } from '../../shared/currency.ts'
import { fmt } from './core.ts'

/** The foreign currency an order is stated in, or null when it is in the home currency. */
export const orderCurrency = (a: { params: Record<string, unknown> }): 'USD' | null => (a.params.currency === 'USD' ? 'USD' : null)
/** An amount in the order's currency, in minor units ("USD 1,200.00"); the home currency's format when it has none. */
export const orderMoney = (cur: 'USD' | null, minor: number): string => (cur ? moneyText(money(cur, BigInt(Math.round(minor)))) : fmt.money(minor, true))
/** A price in the order's currency ("$500.05"), at the places given. */
export const orderPrice = (cur: 'USD' | null, price: string, dp = 2): string => (cur ? `$${fmt.price(price, dp)}` : `₹${fmt.price(price, dp)}`)
