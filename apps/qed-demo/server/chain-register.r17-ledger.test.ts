/**
 * R17 LEDGER lane, ADR-2 amendment A2: chain movements in the register. The job's row is opened when the job is proposed (keyed
 * by the owner's approval, as server/rail.ts railExecute writes it) and filled with the wallet service's job id; it is booked
 * when the household's books learn of the job's first log, and the job's logs join its group. Each booked log is a movement of
 * its own, on the household's own wallet. A reorganisation is compensated by each household's books, by a typed row linked to
 * the log it undoes. Run against the fake wallet service and chain the chain-books tests use (server/rail-fake.ts).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { syncChainBooks } from './chain-books.ts'
import { type Db } from './core.ts'
import { projectHouseBooks, verifyHouseBooks } from './house-books.ts'
import { CHAIN_JOB_SPEC, currentState, movementByKey, openMovement, stepByKey, verifyRegister } from './movements.ts'
import { registerAgreement } from './register-agreement.ts'
import { saveVault } from './rail.ts'
import { FakeChain, FakeRail } from './rail-fake.ts'
import { makeKit, type Kit } from './testkit.ts'
import { testKeys } from './key-fixture.ts'

const fake = new FakeRail()
const CFG = { dbPath: '/nowhere/qed.db' }
const folders: string[] = []
const folder = (prefix: string): string => { const d = mkdtempSync(join(tmpdir(), prefix)); folders.push(d); return d }
const keys = testKeys(folder('qed-chainregister-keys-'))
const keyDirBefore = process.env.QED_KEY_DIR
beforeAll(async () => { process.env.QED_KEY_DIR = keys.dir; await fake.start() })
afterAll(async () => { await fake.stop(); if (keyDirBefore === undefined) delete process.env.QED_KEY_DIR; else process.env.QED_KEY_DIR = keyDirBefore; for (const d of folders) rmSync(d, { recursive: true, force: true }) })
beforeEach(() => fake.reset())
function vaultFor(db: Db, userId: string, now: number, railId = 'qed-books-000001'): FakeChain {
  saveVault(db, userId, { railId, request: { workspaceId: railId, owner: { signers: [], threshold: 1 }, rpIdHash: `0x${'00'.repeat(32)}`, origin: 'http://localhost:5175' }, credentialIds: [], createdAt: now, createdBy: userId })
  return fake.addChain(railId, Math.floor(now / 1000) - 3600)
}
const sync = (k: Kit) => syncChainBooks(CFG, k.db, k.userId, k.clock.now())
const groupMembers = (db: Db, g: string): string[] => db.all<{ movement_id: string }>('SELECT movement_id FROM movement_groups WHERE group_id = ? ORDER BY movement_id', g).map((r) => r.movement_id)
const logRow = (db: Db, userId: string, tx: string) => db.all<{ id: string; key: string; legs_json: string }>(`SELECT m.id, m.source_key key, e.legs_json FROM movements m JOIN movement_events e ON e.movement_id = m.id WHERE m.user_id = ? AND m.source = 'chain' ORDER BY e.ord`, userId).find((r) => r.key.includes(tx))

describe('chain movements in the register (A2)', () => {
  it('the job\'s row: opened at the proposal, filled with the job, booked by its first log; its logs join its group; the house books agree', async () => {
    const k = makeKit()
    const c = vaultFor(k.db, k.userId, k.clock.now())
    // as railExecute writes them: the job's row keyed by the approval, then the wallet service's job id
    openMovement(k.db, k.userId, CHAIN_JOB_SPEC('apv_job1'), { state: 'opened', at: k.clock.now(), detail: { proposalId: 'prp_1' } })
    stepByKey(k.db, k.userId, 'chain', 'apv_job1', { state: 'filled', at: k.clock.now(), outsideRef: 'job-pay' })
    c.tx([c.grant('treasury', 100_000n)])
    const pay = c.tx([c.pay(350n)], { jobId: 'job-pay' })
    c.mine(2)
    await sync(k)
    const job = movementByKey(k.db, k.userId, 'chain', 'apv_job1')!
    expect(currentState(k.db, job.id)).toBe('booked')
    const log = logRow(k.db, k.userId, pay)!
    expect(groupMembers(k.db, 'job:job-pay').sort()).toEqual([job.id, log.id].sort())
    expect(JSON.parse(log.legs_json)).toEqual([expect.objectContaining({ holder: 'chain:eip155:31337', amount: '-350' })])
    expect(verifyRegister(k.db)).toEqual([])
    expect(registerAgreement(k.db)).toEqual([])
    projectHouseBooks(k.db, k.clock.now())
    expect(verifyHouseBooks(k.db, k.clock.now())).toEqual([])
  })
  it('a reorganisation: the household compensates its own booking, typed chain-reorg, linked to the log it undoes', async () => {
    const k = makeKit()
    const c = vaultFor(k.db, k.userId, k.clock.now())
    c.tx([c.grant('treasury', 100_000n)])
    const pay = c.tx([c.pay(350n)], { jobId: 'job-pay' })
    c.mine(2)
    await sync(k)
    const first = logRow(k.db, k.userId, pay)!
    const block = Number(k.db.get<{ b: number }>('SELECT block_number b FROM chain_movements WHERE tx_hash = ?', pay.toLowerCase())!.b)
    c.reorg(block)
    c.mine(3)
    k.clock.advance(10_000)
    await sync(k)
    const comp = k.db.get<{ compensates: string; comp_type: string; source: string }>(`SELECT compensates, comp_type, source FROM movements WHERE comp_type = 'chain-reorg'`)!
    expect(comp).toEqual({ compensates: first.id, comp_type: 'chain-reorg', source: 'chain' })
    expect(currentState(k.db, first.id)).toBe('compensated')
    expect(verifyRegister(k.db)).toEqual([])
    expect(registerAgreement(k.db)).toEqual([]) // the chain books say reversed; the register says compensated
    projectHouseBooks(k.db, k.clock.now())
    expect(verifyHouseBooks(k.db, k.clock.now())).toEqual([])
  })
  it('the two places that write the job\'s steps: the owner-signed execute (rail.ts) and the chain books\' booking (chain-books.ts)', () => {
    const rail = readFileSync(join(import.meta.dirname, 'rail.ts'), 'utf8'), books = readFileSync(join(import.meta.dirname, 'chain-books.ts'), 'utf8')
    expect(rail).toMatch(/openMovement\(db, who\.workspaceId, CHAIN_JOB_SPEC\(a\.id\)[^\n]*\n\s*const accepted = await must\(cfg, 'POST', at\(v, `\/proposals\/\$\{proposalId\}\/execute`\)/)
    expect(rail).toContain("stepByKey(db, who.workspaceId, 'chain', a.id, { state: 'filled', at: now, outsideRef: String(accepted.jobId)")
    expect(books).toContain('if (m.jobId) closeChainJob(db, userId, m.jobId')
  })
})
