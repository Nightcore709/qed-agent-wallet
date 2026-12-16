/**
 * R17 LEDGER lane, round 2 of the stage 1 review (item 4): the house books are compared with the households' own books per
 * household and per holder, not in totals per asset, so a leg booked at the wrong holder is caught; and the register's and the
 * house books' checks run in `main.ts verify` and on the engine's own periodic checks, which open an incident.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { projectHouseBooks, verifyHouseBooks } from './house-books.ts'
import { incidentOpen } from './incidents.ts'
import { post } from './ledger.ts'
import { REGISTER_INCIDENT, registerChecks, registerTick } from './register-tick.ts'
import { makeKit } from './testkit.ts'

const read = (f: string): string => readFileSync(join(import.meta.dirname, f), 'utf8')
/** Money in by hand, as server/owner.ts books it, its bank leg at the holder given. */
const moneyIn = (k: ReturnType<typeof makeKit>, ref: string, holder: string) => post(k.db, {
  userId: k.userId, ts: k.clock.now(), kind: 'paper-topup', ref, memo: 'Money in', lines: [{ account: 'bank', amount: 25_000n }, { account: 'inc:other', amount: -25_000n }],
  movement: { at: 'booked', source: 'route:money-in', kind: 'money-in', counterparty: 'paper-bank', rail: 'paper-bank', legs: { bank: holder } },
})

describe('per household and per holder (review item 4)', () => {
  it('a leg booked at the wrong holder is caught, though every total per asset agrees', () => {
    const k = makeKit()
    moneyIn(k, 'in:right', 'paper-bank')
    projectHouseBooks(k.db, k.clock.now())
    expect(verifyHouseBooks(k.db, k.clock.now())).toEqual([])
    moneyIn(k, 'in:wrong', 'paper-crypto') // the bank account is at the paper bank, not the crypto desk
    projectHouseBooks(k.db, k.clock.now())
    const b = verifyHouseBooks(k.db, k.clock.now())
    expect(b.map((x) => x.check)).toEqual(['agrees-with-household', 'agrees-with-household'])
    expect(b.map((x) => x.detail).join(' | ')).toMatch(/paper-bank.*INR/)
    expect(b.map((x) => x.detail).join(' | ')).toMatch(/paper-crypto.*INR/)
  })
})

describe('where the checks run (review item 4)', () => {
  it('registerChecks gives the register\'s, the house books\' and their verdict; main.ts verify prints them and fails on them', () => {
    const k = makeKit()
    moneyIn(k, 'in:wrong', 'paper-crypto')
    projectHouseBooks(k.db, k.clock.now())
    const r = registerChecks(k.db, k.clock.now())
    expect(r.ok).toBe(false)
    expect(r.lines.join('\n')).toMatch(/house books: 2 break/)
    const main = read('main.ts')
    expect(main).toMatch(/const reg = registerChecks\(db, Date\.now\(\)\)/)
    expect(main).toMatch(/if \(!reg\.ok\) bad\+\+/)
  })
  it('house books behind the register: the per-household comparison is skipped, and verify says so (review minor)', () => {
    const k = makeKit()
    moneyIn(k, 'in:behind', 'paper-bank') // not projected yet
    const r = registerChecks(k.db, k.clock.now())
    expect(r.behind).toBeGreaterThan(0)
    expect(r.lines.join('\n')).toMatch(/NOT COMPARED/) // said, not passed in silence; a restored copy no engine has run on is not a failure
    projectHouseBooks(k.db, k.clock.now())
    const after = registerChecks(k.db, k.clock.now())
    expect(after.ok).toBe(true)
    expect(after.lines.join('\n')).not.toMatch(/NOT COMPARED/)
  })
  it('the engine\'s pass runs them hourly and opens an incident; it closes when they pass again (here, never: the register is append-only)', () => {
    const k = makeKit()
    registerTick(k.db, k.clock.now())
    expect(incidentOpen(k.db, REGISTER_INCIDENT)).toBe(false)
    moneyIn(k, 'in:wrong', 'paper-crypto')
    registerTick(k.db, k.clock.now() + 60_000) // within the hour: not checked again
    expect(incidentOpen(k.db, REGISTER_INCIDENT)).toBe(false)
    registerTick(k.db, k.clock.now() + 3_600_000)
    expect(incidentOpen(k.db, REGISTER_INCIDENT)).toBe(true)
    expect(read('engine.ts')).toContain('registerTick(this.db, now)')
  })
})
