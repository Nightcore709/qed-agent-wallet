/**
 * R15 lane UX-B: an isolated stack with one first-time household (a paper bank balance and nothing else: no instruction, no
 * payee, no job), so the empty states of Earn, Protect and Activity can be read. With "business" the household then opens a
 * business workspace (confirmed with the software passkey) and works in it, so the workspace's own wording can be read.
 *
 *   node scripts/r15-ux-b-fresh.ts [port] [business]   default 6690; writes data/design-fresh.json (or design-business.json)
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startExtraStack } from '../browser/support/stack.ts'
import { authenticatorFor, signUp, stepUp } from './lib/passkey-client.ts'
import { exampleHousehold } from './lib/example-household.ts' // R17 G-SETUP: set-up takes every field

const port = Number(process.argv[2] ?? 6690)
const business = process.argv[3] === 'business'
const app = join(import.meta.dirname, '..')
const s = await startExtraStack(port, { QED_SESSION_IDLE_MINUTES: '720', QED_SESSION_MAX_MINUTES: '10080' }, { rail: false })
let cookie = '', csrf = ''
async function ok(method: string, path: string, body?: unknown): Promise<Record<string, any>> {
  const res = await fetch(s.base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
  const json = (await res.json().catch(() => ({}))) as Record<string, any>
  if (typeof json.csrf === 'string') csrf = json.csrf
  if (res.status < 200 || res.status > 299) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json).slice(0, 200)}`)
  return json
}
const auth = authenticatorFor(port)
await signUp(ok, auth, 'lakshya.new', 'Lakshya Sharma')
await ok('POST', '/api/household', await exampleHousehold((p) => ok('GET', p), 'INR', { opening: { bank: 64_945_139 }, profile: { income: 12_000_000 } }))
if (business) {
  await stepUp(ok, auth)
  const w = await ok('POST', '/api/workspaces', { name: 'Meridian Traders' })
  if (w.id) await ok('POST', `/api/workspaces/${String(w.id)}/switch`)
}
writeFileSync(join(app, 'data', business ? 'design-business.json' : 'design-fresh.json'), JSON.stringify({ base: s.base, cookie }), { mode: 0o600 })
console.log(`[fresh] first-time household ready on ${s.base}`)
setInterval(() => {}, 1 << 30)
