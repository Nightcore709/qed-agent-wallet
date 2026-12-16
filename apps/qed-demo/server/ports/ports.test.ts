/**
 * The ports hold ADR-3's three rules by test: every port of the table exists; every method of every interface is declared a read or a
 * change; every change takes `Keyed<...>` (a required idempotency key); money is the exact `Amount`, never `number`; the state machines
 * have `in-doubt` and `unknown`, and an unknown provider state is never guessed.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { idempotencyKey, isIdempotencyKey } from './common.ts'
import { PORT_FILES, PORTS } from './index.ts'
import { MACHINES, mapProviderState, mayMove, type MachineKind } from './states.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADR = join(HERE, '..', '..', '..', '..', 'docs', 'handoff', 'r17', 'ADR-3-adapters.md')
const read = (f: string): string => readFileSync(join(HERE, f), 'utf8')

/** The members of the one `export interface <X>Port { ... }` of a port file: name and the text of its parameters. */
function members(src: string): { name: string; params: string; line: string }[] {
  const open = /export interface \w+Port \{\n([\s\S]*?)\n\}/.exec(src)
  if (!open) throw new Error('no Port interface')
  return open[1]!.split('\n').filter((l) => /^ {2}\w+\(/.test(l)).map((line) => {
    const m = /^ {2}(\w+)\((.*)\): Promise</.exec(line)
    if (!m) throw new Error(`a member must be one line of the form name(params): Promise<...>: ${line}`)
    return { name: m[1]!, params: m[2]!, line }
  })
}

// The workspace's own record is not in the published copy (tooling/scripts/release.sh publishes apps/qed-demo): this runs where it is.
describe.skipIf(!existsSync(ADR))('the ports (ADR-3 section 2)', () => {
  it('there is a port for every row of ADR-3 table, no more and no fewer', () => {
    const adr = readFileSync(ADR, 'utf8')
    const rows = [...adr.matchAll(/^\| ([A-Z][^|]+?) \| [^|]+ \| [^|]+ \|$/gm)].map((m) => m[1]!).filter((n) => n !== 'Port')
    expect(rows.length).toBe(17)
    expect(PORTS.length).toBe(17)
    expect(new Set(PORTS.map((p) => p.id)).size).toBe(17)
    expect(Object.keys(PORT_FILES).sort()).toEqual(PORTS.map((p) => p.id).sort())
    const files = readdirSync(HERE).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !['common.ts', 'states.ts', 'index.ts'].includes(f))
    expect(files.sort()).toEqual(Object.values(PORT_FILES).sort())
  })

  for (const p of PORTS) {
    describe(p.id, () => {
      const src = read(PORT_FILES[p.id]!)
      const ms = members(src)
      it('every interface method is declared a read or a change, and none twice', () => {
        const declared = [...p.reads, ...p.changes]
        expect(new Set(declared).size).toBe(declared.length)
        expect(ms.map((m) => m.name).sort()).toEqual([...declared].sort())
      })
      it('every change takes a Keyed request; no read does', () => {
        for (const m of ms) {
          const changes = p.changes.includes(m.name)
          expect(/\bKeyed</.test(m.params), `${p.id}.${m.name}`).toBe(changes)
        }
      })
      it('a method that opens a session is a change', () => { for (const o of p.opensSession ?? []) expect(p.changes).toContain(o) })
      it('money is the exact Amount: no bare number named for an amount, price, fee or balance', () => {
        for (const l of src.split('\n')) expect(/\b(amount|price|fee|balance|available|limit|costBasis|withheld)\??: number\b/i.test(l), l).toBe(false)
      })
    })
  }
})

describe('the idempotency key', () => {
  it('is made only by idempotencyKey(), and refuses short, long and odd text', () => {
    expect(isIdempotencyKey(idempotencyKey('pay:abc12345'))).toBe(true)
    for (const bad of ['', 'short', 'has space in it', 'x'.repeat(129), 'ünïcode-key-1', '-leading-dash-1']) expect(() => idempotencyKey(bad), bad).toThrow()
  })
})

describe('the state machines (ADR-3 section 5)', () => {
  const kinds = Object.keys(MACHINES) as MachineKind[]
  it('there is one per kind named by ADR-3, each with in-doubt and unknown', () => {
    expect(kinds.sort()).toEqual(['card-authorisation', 'debit-attempt', 'identity-check', 'mandate', 'order', 'payment', 'payout', 'refund'])
    for (const k of kinds) { expect(MACHINES[k].states).toContain('in-doubt'); expect(MACHINES[k].states).toContain('unknown') }
  })
  it('a payment settles, fails, returns or reverses after the call; a failed one never settles', () => {
    expect(mayMove('payment', 'created', 'submitted')).toBe(true)
    expect(mayMove('payment', 'submitted', 'settled')).toBe(true)
    expect(mayMove('payment', 'settled', 'returned')).toBe(true)
    expect(mayMove('payment', 'settled', 'reversed')).toBe(true)
    expect(mayMove('payment', 'failed', 'settled')).toBe(false)
    expect(mayMove('payment', 'returned', 'settled')).toBe(false)
    expect(mayMove('payment', 'created', 'nonsense')).toBe(false)
  })
  it('a mandate revocation ends at revoked or unknown and never returns to active, from any state (including in-doubt and unknown)', () => {
    expect(mayMove('mandate', 'active', 'revoking')).toBe(true)
    expect(mayMove('mandate', 'revoking', 'revoked')).toBe(true)
    expect(mayMove('mandate', 'revoking', 'unknown')).toBe(true)
    expect(mayMove('mandate', 'revoking', 'active')).toBe(false)
    expect(mayMove('mandate', 'revoking', 'paused')).toBe(false)
    expect(MACHINES.mandate.next.revoking).not.toContain('active')
    for (const via of ['in-doubt', 'unknown']) { expect(mayMove('mandate', via, 'active', 'revoking'), via).toBe(false); expect(mayMove('mandate', via, 'revoked', 'revoking'), via).toBe(true) }
  })
  it('an order fills partly and later', () => {
    expect(mayMove('order', 'accepted', 'partly-filled')).toBe(true)
    expect(mayMove('order', 'partly-filled', 'partly-filled')).toBe(true)
    expect(mayMove('order', 'filled', 'cancelled')).toBe(false)
  })
  it('a final state cannot become in-doubt', () => { expect(mayMove('payment', 'failed', 'in-doubt')).toBe(false); expect(mayMove('payment', 'submitted', 'in-doubt')).toBe(true) })
  it('an unknown provider state is `unknown` with an alert, never a guess', () => {
    const table = { PAID: 'settled', PENDING: 'submitted' }
    expect(mapProviderState('payment', table, 'PAID')).toEqual({ state: 'settled', alert: false })
    expect(mapProviderState('payment', table, 'SOMETHING_NEW')).toEqual({ state: 'unknown', alert: true })
    expect(mapProviderState('payment', table, 'constructor')).toEqual({ state: 'unknown', alert: true })
    expect(mapProviderState('payment', { X: 'not-a-state' }, 'X')).toEqual({ state: 'unknown', alert: true })
  })
})

describe('the mandate machine (BANKING review round 3)', () => {
  it('a revocation under way never undoes itself: revoking goes only to revoked', () => {
    expect(mayMove('mandate', 'revoking', 'revoked')).toBe(true)
    expect(mayMove('mandate', 'revoking', 'active')).toBe(false)
    expect(mayMove('mandate', 'active', 'revoking')).toBe(true)
    expect(MACHINES.mandate.states).toContain('revoking')
  })
})
