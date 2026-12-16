/**
 * M2: the debit hold stops EVERY outward debit to someone else. A scan fails if a new path that posts money out of the bank skips it. Own-account movements are listed with why they are not outward.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEBIT_HOLD_WORDS, placeDebitHold } from './debit-hold.ts'
import { makeKit, T0 } from '../testkit.ts'
import { payAbroad } from '../abroad.ts'

const SERVER = join(import.meta.dirname, '..')
const OUT = /account: ['`]bank[^}]*amount: -/
/** Every non-test server file that posts a negative line to the bank, and what keeps the hold in force there. */
const KNOWN: Record<string, string> = {
  'execute.ts': 'hooked: a payment is decided by policy.ts, which asks server/risk/assess.ts riskChecks (the debit hold is one of its checks)',
  'abroad.ts': 'hooked: payAbroad asks refusesDebit',
  'netting.ts': 'hooked: settling a cycle asks refusesDebit for each payer',
  'bank.ts': 'own accounts: cards and loans of the household itself, no third party receives',
  'fx.ts': 'own accounts: a conversion between the household\'s own currencies',
  'exchange.ts': 'own accounts: a conversion between the household\'s own currencies (the exchange for every home; the same reason as fx.ts)',
  'recon.ts': 'a typed compensation by the system, not a payment',
  'backup-fixture.ts': 'a test fixture', 'tax-fixture.ts': 'a test fixture', 'spending-fixture.ts': 'a test fixture',
  // R17 K-EXAMPLE
  'example-months.ts': 'the example household\'s months before today, written as it opens (paper money, each record dated in its past): nothing is sent to anyone, and no debit hold can exist on an account before it is opened; every payment it makes from then on goes through execute.ts, hooked',
}
describe('every outward posting path asks the debit hold', () => {
  const files = readdirSync(SERVER).filter((f) => f.endsWith('.ts') && !/\.test\./.test(f) && /\bpost\(/.test(readFileSync(join(SERVER, f), 'utf8')) && OUT.test(readFileSync(join(SERVER, f), 'utf8')))
  it('no file outside the known list posts out of the bank (a new one must be named here, with its reason, or hooked)', () => { expect(files.sort()).toEqual(Object.keys(KNOWN).sort()) })
  it('each hooked file asks the hold', () => {
    for (const f of ['abroad.ts', 'netting.ts']) expect(readFileSync(join(SERVER, f), 'utf8'), f).toMatch(/refusesDebit\(/)
    expect(readFileSync(join(SERVER, 'risk', 'assess.ts'), 'utf8')).toMatch(/refusesDebit\(/)
  })
  // R17 RISK round 3 (item 1): the sandbox and live movements go through the outbox, whose accounts are not the paper bank's, so the scan above cannot see them by account name
  it('every file that writes a movement to the outbox is named, and the outbox asks the hold when it writes and when the worker re-proves', () => {
    const writers = readdirSync(SERVER, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !/\.test\.|fixtures?\.ts$/.test(f) && /\bwriteMovement\(/.test(readFileSync(join(SERVER, f), 'utf8'))).map((f) => f.replaceAll('\\', '/')).sort()
    expect(writers).toEqual(['outbox.ts'])
    const src = readFileSync(join(SERVER, 'outbox.ts'), 'utf8')
    expect(src).toMatch(/export function writeMovement[^\n]*\n\s*if \(heldOutward\(/)
    expect(src).toMatch(/if \(port\.moving\?\.includes\(row\.operation\)\) \{\s*\n\s*if \(heldOutward\(/)
  })
  it('a payment abroad is refused under a hold, with the one sentence, before anything is posted', () => {
    const k = makeKit()
    placeDebitHold(k.db, { userId: k.userId, source: 'partner', by: 'partner', reasonCode: 'x1', now: T0 })
    const before = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM entries')!.n
    expect(() => payAbroad(k.ctx, k.userId, 'no-such-approval')).toThrowError(DEBIT_HOLD_WORDS)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM entries')!.n).toBe(before)
  })
})
