/**
 * R17 LEDGER lane, round 2 of the stage 1 review (item 3): the purge of an erased household after its retention period does
 * not delete its rows of the movement register. Deleting them left gaps in the installation-wide ordering numbers, so the
 * register no longer verified and the house books no longer rebuilt, and a reconciliation match pointing at one of them
 * blocked the purge on its foreign key. The rows stay, pseudonymised: the household's id becomes a pseudonym named only in the
 * purge's own record, and the keys, references and entry ids that could name it are cleared. The amounts, holders and steps
 * stay, so the register verifies and the house books rebuild to the byte.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { houseBooksImage, projectHouseBooks, rebuildHouseBooks, verifyHouseBooks } from './house-books.ts'
import { verifyLedger } from './ledger.ts'
import { verifyRegister } from './movements.ts'
import { applyDueDeletions, DELETION_DELAY_MS, purgeCandidates, requestDeletion, runPurge } from './records.ts'
import { paperRailStatement, reconcileStatement } from './statement-recon.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { PaymentParams } from './types.ts'

const SAVED = process.env.QED_PURGE_APPROVERS
afterEach(() => { if (SAVED === undefined) delete process.env.QED_PURGE_APPROVERS; else process.env.QED_PURGE_APPROVERS = SAVED })
const pay = (k: Kit, userId: string, eid: string) => k.ownerAction({ userId, origin: 'owner', kind: 'payment', venue: 'paper-rail', economicId: eid, params: { payeeHandle: 'citypower@upi', payeeName: 'City Power', amount: '120000', purpose: 'spend' } as PaymentParams })
const istDay = (ms: number): string => new Date(ms + 19_800_000).toISOString().slice(0, 10)

describe('the purge keeps the register whole (review item 3)', () => {
  it('an erased household\'s register rows are pseudonymised, not deleted: the register verifies, the house books rebuild to the byte, and a reconciliation match does not block it', async () => {
    const k = makeKit() // the household to be erased: its opening and a payment are registered
    pay(k, k.userId, 'pg-1')
    await settle(k)
    k.db.tx(() => k.db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_op', 'operator', 'Operator', 'x', ?)`, k.clock.now()))
    k.db.tx(() => k.db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_stays', 'stays', 'Stays', 'x', ?)`, k.clock.now()))
    openHousehold(k.db, 'usr_stays', DEFAULT_OPENING, {}, k.clock.now()) // registered after the erased household's rows
    // the rail's statement of the erased household's day, matched: recon_matches points at its movement
    const d = istDay(k.clock.now())
    expect(reconcileStatement(k.db, 'paper-rail', paperRailStatement(k.db, 'INR', d, d, k.userId), { now: k.clock.now(), source: 'paper-desk', household: k.userId }).matched).toBe(1)
    projectHouseBooks(k.db, k.clock.now())
    const image = houseBooksImage(k.db)
    const before = { movements: k.db.get<{ n: number }>('SELECT COUNT(*) n FROM movements')!.n, events: k.db.get<{ n: number }>('SELECT COUNT(*) n FROM movement_events')!.n }
    const mine = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM movements WHERE user_id = ?', k.userId)!.n
    expect(mine).toBeGreaterThanOrEqual(2)

    requestDeletion(k.db, k.userId, 'delete my account', k.clock.now())
    applyDueDeletions(k.db, k.clock.now() + DELETION_DELAY_MS)
    const after = k.db.get<{ retain_until: number }>('SELECT retain_until FROM erasures WHERE person_id = ?', k.userId)!.retain_until + 1
    process.env.QED_PURGE_APPROVERS = 'operator'
    const c = purgeCandidates(k.db, after).find((x) => x.personId === k.userId)!
    expect(c.tables.map((t) => t.table)).not.toContain('movements')
    expect(c.left.map((l) => l.table)).toEqual(expect.arrayContaining(['movements', 'movement_events', 'movement_groups']))
    const r = runPurge(k.db, 'usr_op', k.userId, c.previewDigest, after)

    // nothing of the register was removed; the household is no longer named in it
    expect({ movements: k.db.get<{ n: number }>('SELECT COUNT(*) n FROM movements')!.n, events: k.db.get<{ n: number }>('SELECT COUNT(*) n FROM movement_events')!.n }).toEqual(before)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM movements WHERE user_id = ?', k.userId)!.n).toBe(0)
    const pseudonym = `purged:${r.runId}`
    const rows = k.db.all<{ source_key: string; id: string; approval_id: string | null; economic_id: string | null }>('SELECT id, source_key, approval_id, economic_id FROM movements WHERE user_id = ?', pseudonym)
    expect(rows).toHaveLength(mine)
    expect(rows.every((m) => m.source_key === m.id && m.approval_id === null && m.economic_id === null)).toBe(true)
    const steps = k.db.all<{ entry_id: string | null; outside_ref: string | null; detail_json: string }>('SELECT e.entry_id, e.outside_ref, e.detail_json FROM movement_events e JOIN movements m ON m.id = e.movement_id WHERE m.user_id = ?', pseudonym)
    expect(steps.length).toBeGreaterThanOrEqual(mine)
    expect(steps.every((e) => e.entry_id === null && e.outside_ref === null && e.detail_json === '{}')).toBe(true)
    expect(JSON.parse(k.db.get<{ s: string }>('SELECT summary_json s FROM purge_runs WHERE id = ?', r.runId)!.s).register).toEqual({ pseudonym, movements: mine, events: expect.any(Number) })

    // the register verifies; the house books are what a rebuild from the register makes, and verify
    expect(verifyRegister(k.db)).toEqual([])
    projectHouseBooks(k.db, k.clock.now())
    expect(houseBooksImage(k.db)).toBe(image)
    const rebuilt = rebuildHouseBooks(k.db)
    try { expect(houseBooksImage(rebuilt)).toBe(image) } finally { rebuilt.close() }
    expect(verifyHouseBooks(k.db, k.clock.now())).toEqual([])
    expect(verifyLedger(k.db, 'usr_stays')).toEqual([])
    // the append-only triggers are back on the register
    expect(() => k.db.run(`UPDATE movements SET user_id = 'x' WHERE user_id = ?`, pseudonym)).toThrow(/append-only/)
    expect(() => k.db.run('DELETE FROM movement_events WHERE ord = 1')).toThrow(/append-only/)
  })
})
