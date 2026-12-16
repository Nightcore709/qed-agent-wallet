/**
 * R17 ACCESS round 2, M5 and the dispatcher's order: the money mode (server/mode.ts, server/door.ts) answers the gate from OUTSIDE the
 * table, always, for any mode that is not paper; the table's own sandbox and live columns can only CLOSE; nothing can open what the table
 * closes. And a refusal comes before anything is read or written: the no-part refusal and the mode's door sit after the role check and
 * before the body is read and before the access log is written.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { authenticatorFor, signUp } from '../scripts/lib/passkey-client.ts'
import { type Currency } from '../shared/currency.ts'
import { startApi } from './api.ts'
import { loadConfig, openDb } from './core.ts'
import { modeOutside } from './parts-effect.ts'
import { gate, type ModeColumn, type Outside, partById, PARTS } from './parts-table.ts'
import { freePort } from './r15-review-ports.ts'
import { bindStoreMode, storeMode } from './mode.ts'
import { makeKit } from './testkit.ts'

const who = (home: Currency = 'INR', country = 'IN') => ({ home: () => home, country: () => country })
const OPEN: Outside = () => ({ open: true })
const CLOSED: Outside = () => ({ open: false, status: 409, code: 'no_partner_backing', message: 'The mode says no.' })
/** A column the table does not fill today, filled for the length of `fn`. */
function withColumn<T>(id: string, mode: 'sandbox' | 'live', column: ModeColumn, fn: () => T): T {
  const p = partById(id)! as unknown as { modes: Record<string, ModeColumn | undefined> }
  const was = p.modes
  p.modes = { ...was, [mode]: column }
  try { return fn() } finally { p.modes = was }
}

describe('M5: for any mode that is not paper the gate ALWAYS asks the money mode', () => {
  it('whether the table\'s column for the mode is empty or filled, the mode is asked, and its refusal stands', () => {
    for (const mode of ['sandbox', 'live'] as const) {
      const asked = vi.fn(OPEN)
      expect(gate('home', true, who(), mode, asked)).toBeNull()
      expect(asked).toHaveBeenCalledTimes(1)
      withColumn('home', mode, { countries: 'all' }, () => {
        const again = vi.fn(CLOSED)
        expect(gate('home', true, who(), mode, again)).toEqual({ status: 409, code: 'no_partner_backing', message: 'The mode says no.' })
        expect(again).toHaveBeenCalledTimes(1)
        expect(gate('home', false, who(), mode, again)).toMatchObject({ code: 'no_partner_backing' }) // with no session too
      })
      // nothing outside to ask: a fault, never an opening
      expect(() => gate('home', true, who(), mode)).toThrow(/says nothing of "home"|nothing outside/)
      withColumn('home', mode, { countries: 'all' }, () => expect(() => gate('home', true, who(), mode)).toThrow(/nothing outside/))
    }
  })
  it('paper is the table\'s own: nothing outside is asked', () => {
    const never = vi.fn(CLOSED)
    for (const p of PARTS.filter((x) => x.by === 'gate' && !x.noRoute)) gate(p.id, true, who(), 'paper', never)
    expect(never).not.toHaveBeenCalled()
  })
})

describe('M5: the table\'s own sandbox and live columns can only close, never open', () => {
  it('a column that names fewer countries closes the part to the others, in that mode only', () => {
    withColumn('home', 'sandbox', { countries: ['IN'] }, () => {
      expect(gate('home', true, who('INR', 'IN'), 'sandbox', OPEN)).toBeNull()
      expect(gate('home', true, who('INR', 'US'), 'sandbox', OPEN)).toMatchObject({ status: 403, code: 'not_offered_here' })
      expect(gate('home', true, who('INR', 'US'), 'paper', OPEN)).toBeNull()
      expect(gate('home', true, who('INR', 'US'), 'live', OPEN)).toBeNull() // live's own column is empty: the mode alone speaks
    })
  })
  it('a column that names more countries than paper does opens nothing: the country must be in both', () => {
    expect(partById('fx.exchange')!.modes.paper.countries).toEqual(['IN'])
    withColumn('fx.exchange', 'sandbox', { countries: 'all' }, () => expect(gate('fx.exchange', true, who('INR', 'US'), 'sandbox', OPEN)).toMatchObject({ code: 'not_offered_here' }))
    withColumn('fx.exchange', 'live', { countries: ['IN', 'US'] }, () => expect(gate('fx.exchange', true, who('INR', 'US'), 'live', OPEN)).toMatchObject({ code: 'not_offered_here' }))
  })
  it('nothing the mode says opens what the table closes: the home currency and the country are asked whatever the mode answers', () => {
    for (const mode of ['paper', 'sandbox', 'live'] as const) {
      expect(gate('abroad.pay', true, who('USD'), mode, OPEN)).toMatchObject({ status: 409, code: 'rupees_only' })
      expect(gate('abroad.pay', true, who('INR', 'UK'), mode, OPEN)).toMatchObject({ code: 'not_offered_here' })
      expect(gate(null, true, who(), mode, OPEN)).toMatchObject({ code: 'no_part' })
      expect(gate('money.change', true, who(), mode, OPEN)).toMatchObject({ code: 'no_part' })
    }
  })
  it('the mode\'s own refusal is one more closing: a household the table opens is refused in a mode that says no', () => {
    expect(gate('fx.exchange', true, who(), 'sandbox', CLOSED)).toMatchObject({ code: 'no_partner_backing' })
  })
})

describe('M5: the gate is wired to the store\'s own mode (server/mode.ts storeMode, server/door.ts routeRefusal)', () => {
  it('the dispatcher passes the store\'s mode and the door\'s answer to the gate, and keeps no second door check after it', () => {
    const src = readFileSync(join(import.meta.dirname, 'api.ts'), 'utf8')
    expect(src.match(/gate\(rt\.part, session !== null, /g)).toHaveLength(1)
    expect(src).toMatch(/gate\(rt\.part, session !== null, [^\n]*storeMode\(db\)[^\n]*modeOutside\(/)
    expect(src.match(/routeRefusal\(/g) ?? []).toHaveLength(0) // asked through modeOutside, once, inside the gate
  })
  it('the order in the dispatcher: the role check, then the gate (the part and the mode\'s door), then the body is read, then the access log is written, then the handler', () => {
    const src = readFileSync(join(import.meta.dirname, 'api.ts'), 'utf8')
    const from = src.indexOf('const rt = routes.find(')
    const at = (needle: string): number => { const i = src.indexOf(needle, from); expect(i, needle).toBeGreaterThan(from); return i }
    const role = at("code: 'not_permitted'"), gateAt = at('gate(rt.part, session !== null'), body = at('await readBody(req') /* R17 lead, at merge: the security lane's 413 fix passes res: readBody(req, res) */, log = at('logMemberRead(db, workspaceId'), call = at('const call = (): unknown =>')
    expect([role < gateAt, gateAt < body, body < log, log < call]).toEqual([true, true, true, true])
    expect(src.slice(from, call).match(/readBody\(/g)).toHaveLength(1)
    expect(src.slice(from, call).match(/logMemberRead\(/g)).toHaveLength(1)
  })
  it('modeOutside answers by the door table: a door route is closed in a sandbox, an account route is not; in paper nothing is asked', () => {
    const db = openDb(':memory:')
    bindStoreMode(db, 'sandbox')
    expect(storeMode(db)).toBe('sandbox')
    expect(modeOutside(db, 'POST', '/api/fx/quote')(partById('fx.exchange')!, 'sandbox')).toMatchObject({ open: false, status: 409, code: 'no_partner_backing' })
    expect(modeOutside(db, 'POST', '/api/profile')(partById('profile')!, 'sandbox')).toEqual({ open: true }) // an account route
    expect(modeOutside(db, 'GET', '/api/fx/quote')(partById('fx.exchange')!, 'sandbox')).toEqual({ open: true }) // a read is behind no door
    expect(modeOutside(makeKit().db, 'POST', '/api/fx/quote')(partById('fx.exchange')!, 'paper')).toEqual({ open: true }) // paper: nothing is refused
  })
})

describe('over HTTP in a sandbox store: the gate asks the mode before the body is read and before the access log is written', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-parts-mode-'))
  let api: ReturnType<typeof startApi>
  let PORT = 0
  beforeAll(async () => { PORT = await freePort(); api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_AI_PROVIDER: 'none', QED_MONEY_MODE: 'sandbox' })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  function client() {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: string) => {
      const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', ...(csrf ? { 'x-qed-csrf': csrf } : {}) } : {}) }, ...(body === undefined ? {} : { body }) })
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const json = (await res.json().catch(() => ({}))) as Record<string, any>
      if (typeof json.csrf === 'string') csrf = json.csrf
      return { status: res.status, json }
    }
    const ok = async (m: string, p: string, b?: unknown): Promise<Record<string, any>> => { const r = await call(m, p, b === undefined ? undefined : JSON.stringify(b)); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json }
    return { call, ok }
  }
  it('a door route in a sandbox store is refused 409 before its (unreadable) body is read: the refusal does not wait for the JSON', async () => {
    const c = client()
    await signUp(c.ok, authenticatorFor(PORT), 'mode-first', 'Mode First')
    const refused = await c.call('POST', '/api/fx/quote', '{ this is not json')
    expect([refused.status, refused.json.error?.code]).toEqual([409, 'no_partner_backing'])
    expect((await c.call('GET', '/api/session')).status).toBe(200)
  })
})
