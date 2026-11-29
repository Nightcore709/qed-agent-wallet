/**
 * A US sale is filled by the desk at once, but its dollars are due on the next US business day (T+1) at 10:00 New York time, so its
 * action stays "working" until then, like the Indian desks'. This says so on the record instead of "Asked for; not settled yet".
 */
export function usSaleWait(a: { params: { side?: string }; result: Record<string, unknown> }): string | null {
  const r = a.result
  if (a.params.side !== 'sell' || Number(r.fills ?? 0) < 1 || typeof r.payoutAt !== 'number') return null
  const us = r.currency === 'USD'
  // an Indian share, ETF or bill is paid on the next business day too (not a fund: its record has the registrar's own stages)
  if (!us && (typeof r.registrarAt === 'number' || r.currency !== undefined)) return null
  const zone = us ? 'America/New_York' : 'Asia/Kolkata'
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(r.payoutAt))
  const hm = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(r.payoutAt))
  return `Sold; the money arrives on ${day} at ${hm} ${us ? 'New York' : 'India'} time${us ? '' : `. ${typeof r.payoutBasis === 'string' ? r.payoutBasis : 'This day counts weekdays only; holidays are not counted, so on a holiday the money arrives the working day after.'}`}`
}
