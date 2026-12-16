/**
 * R17 sweep: live-parity probes. A safe write is a draft or review step, never an approval: the server answers a closed area with
 * 409 rupees_only before it looks at the body, so a minimal body that is refused as invalid (400) shows the area's handler was
 * reached (open), and 409 shows the area is closed for this home currency.
 */
import type { Actor, J } from '../demo-kit.ts'
import type { ApiCall } from './visit.ts'

type Probe = { method: 'POST' | 'GET'; path: string; body: (inst: string) => J; area: string }
const ORDER: Probe = { method: 'POST', path: '/api/actions/preview', area: 'orders', body: (inst) => ({ kind: 'order', instrumentId: inst, side: 'buy', amount: 100_000 }) }
const PROG = (kind: string, area: string): Probe => ({ method: 'POST', path: '/api/programs/preview', area, body: (inst) => ({ kind, params: { instrumentId: inst, amount: 100_000, schedule: { type: 'daily', at: '10:30' } }, authority: { runMode: 'approve', maxPerRun: 100_000, maxPerMonth: 3_000_000 } }) })
const PROBES: [RegExp, Probe[]][] = [
  [/^\/holdings\?tab=(trade|portfolio)|^\/holdings$/, [ORDER]],
  [/^\/holdings\?tab=automate|^\/holdings\/regular/, [PROG('invest', 'invest regularly')]],
  [/^\/holdings\/lab/, [{ method: 'GET', path: '/api/lab/stress', area: 'lab (the stress read)', body: () => ({}) }]],
  [/^\/workspace\/desk/, [{ method: 'POST', path: '/api/desk/rfq', area: 'desk (a request for quote)', body: () => ({}) }, { method: 'GET', path: '/api/desk/report', area: 'desk (report)', body: () => ({}) }]],
  [/^\/protect|^\/safeguards/, [{ method: 'GET', path: '/api/revocations', area: 'revocations (the read)', body: () => ({}) }]],
  [/^\/earn$/, [{ method: 'POST', path: '/api/earn/terms/preview', area: 'earn', body: () => ({ title: 'x', client: 'y', milestones: [] }) }]],
  [/^\/save\/auto|^\/save$/, [PROG('sweep', 'automatic saving')]],
  [/^\/pay\/repeat|^\/pay$/, [PROG('bills', 'repeat a payment')]],
  [/^\/business\/services|^\/settle/, [{ method: 'POST', path: '/api/commerce/quotes', area: 'commerce', body: () => ({}) }]],
  [/^\/vault/, [{ method: 'POST', path: '/api/vault/proposals', area: 'vault', body: () => ({ kind: 'provision', params: {} }) }]],
  [/^\/business$|^\/pay\?.*abroad/, [{ method: 'POST', path: '/api/fx/quote', area: 'fx and abroad', body: () => ({}) }]],
]
export async function probesFor(a: Actor, route: string, inst: string): Promise<ApiCall[]> {
  const out: ApiCall[] = []
  for (const [re, ps] of PROBES) {
    if (!re.test(route)) continue
    for (const p of ps) {
      const r = await a.call(p.method, p.path, p.method === 'GET' ? undefined : p.body(inst))
      out.push({ method: `${p.method} (${p.method === 'GET' ? 'read' : 'safe write'}: ${p.area})`, path: p.path, status: r.status, message: `${r.json?.error?.code ?? 'ok'}: ${String(r.json?.error?.message ?? '').slice(0, 220)}` })
    }
  }
  return out
}

/** open, read-only or closed: closed when the page is the closed page or its main read is refused; read-only when the page opens but a write is refused for the currency. */
export function stateOf(cap: { notice: { closedPage: boolean; inline: string[] }; api: ApiCall[]; finalPath: string; route: string }, probes: ApiCall[]): 'open' | 'read-only' | 'closed' {
  const refusedWrite = probes.some((p) => p.status === 409 && /rupees_only|rupees only/.test(p.message))
  const refusedRead = cap.api.some((a) => a.method === 'GET' && a.status === 409 && /rupees_only|rupees only/.test(a.message))
  if (cap.notice.closedPage || refusedRead) return 'closed'
  if (refusedWrite || cap.notice.inline.length) return 'read-only'
  return 'open'
}
