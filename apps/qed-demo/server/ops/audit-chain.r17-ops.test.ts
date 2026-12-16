/**
 * R17 OPS: the operators' audit log is append-only, hash-chained and verified (docs/handoff/r17/ops-console.md, "The audit log"). Each test
 * that tampers first removes the trigger that would stop it, to show the CHAIN catches what a writer who can bypass the triggers does.
 */
import { describe, expect, it } from 'vitest'
import type { Db } from '../core.ts'
import { accessLog, exportPerson } from '../records.ts'
import { makeKit, T0 } from '../testkit.ts'
import { appendOps, CHECKPOINT_EVERY, opsAuditPage, opsAuditRows, opsRowHash, OPS_ACTOR, sealOpsAudit, TAIL_MAX, verifyOpsAudit } from './audit-chain.ts'
import { dropTrigger } from '../pg-sql.fixtures.ts'

const entry = (n: number) => ({ who: 'usr_op_a', role: 'support', action: 'household.view', subject: `household:usr_h${n}`, why: `Customer call number ${n} about a payment`, data: { n } })

describe('the operators\' audit log', () => {
  it('appends rows to the existing audit table with actor ops and no household id, numbered and chained; the chain verifies', () => {
    const k = makeKit()
    for (let i = 1; i <= 5; i++) appendOps(k.db, entry(i), T0 + i, '127.0.0.1')
    const rows = k.db.all<{ actor: string; user_id: string | null; action: string; subject: string }>('SELECT actor, user_id, action, subject FROM audit WHERE actor = ?', OPS_ACTOR)
    expect(rows).toHaveLength(5)
    expect(rows.every((r) => r.user_id === null && r.action === 'ops.household.view')).toBe(true)
    const v = verifyOpsAudit(k.db)
    expect(v).toMatchObject({ ok: true, rows: 5, problems: [] })
    expect(v.head.seq).toBe(5)
    expect(opsAuditRows(k.db).map((r) => r.seq)).toEqual([1, 2, 3, 4, 5])
    expect(opsAuditRows(k.db).every((r, i, all) => i === 0 || r.prev === all[i - 1]!.hash)).toBe(true)
  })

  it('an empty log verifies, and its head is the genesis', () => {
    const v = verifyOpsAudit(makeKit().db)
    expect(v).toMatchObject({ ok: true, rows: 0, head: { seq: 0 } })
  })

  it('no operator can delete or rewrite a row: the audit table\'s own triggers refuse both', () => {
    const k = makeKit()
    appendOps(k.db, entry(1), T0, null)
    expect(() => k.db.run(`UPDATE audit SET subject = 'household:other' WHERE actor = ?`, OPS_ACTOR)).toThrow(/append-only/)
    expect(() => k.db.run('DELETE FROM audit WHERE actor = ?', OPS_ACTOR)).toThrow(/append-only/)
    expect(verifyOpsAudit(k.db).ok).toBe(true)
  })

  it('catches an edit made by a writer who removed the trigger: a row whose content no longer matches its hash', () => {
    const k = makeKit()
    for (let i = 1; i <= 3; i++) appendOps(k.db, entry(i), T0 + i, null)
    dropTrigger(k.db, 'audit_no_update')
    k.db.run(`UPDATE audit SET subject = 'household:someone-else' WHERE actor = ? AND subject = 'household:usr_h2'`, OPS_ACTOR)
    const v = verifyOpsAudit(k.db)
    expect(v.ok).toBe(false)
    expect(v.problems.join(' ')).toMatch(/altered/)
  })

  it('catches a gap: a row removed by a writer who dropped the trigger', () => {
    const k = makeKit()
    for (let i = 1; i <= 4; i++) appendOps(k.db, entry(i), T0 + i, null)
    dropTrigger(k.db, 'audit_no_delete')
    k.db.run(`DELETE FROM audit WHERE actor = ? AND subject = 'household:usr_h2'`, OPS_ACTOR)
    const v = verifyOpsAudit(k.db)
    expect(v.ok).toBe(false)
    expect(v.problems.join(' ')).toMatch(/number 3 where 2 was due|does not follow/)
  })

  it('catches the last row removed (the head no longer matches the last row)', () => {
    const k = makeKit()
    for (let i = 1; i <= 3; i++) appendOps(k.db, entry(i), T0 + i, null)
    dropTrigger(k.db, 'audit_no_delete')
    k.db.run(`DELETE FROM audit WHERE actor = ? AND subject = 'household:usr_h3'`, OPS_ACTOR)
    const v = verifyOpsAudit(k.db)
    expect(v.ok).toBe(false)
    expect(v.problems.join(' ')).toMatch(/head/)
  })

  it('catches a row written by hand, outside the chain: it neither follows the last row nor moves the head', () => {
    const k = makeKit()
    for (let i = 1; i <= 2; i++) appendOps(k.db, entry(i), T0 + i, null)
    k.db.run(`INSERT INTO audit (ts, user_id, actor, action, subject, detail_json, ip) VALUES (?, NULL, 'ops', 'ops.household.view', 'household:x', ?, NULL)`, T0 + 9, JSON.stringify({ v: 1, seq: 3, prev: 'f'.repeat(64), hash: 'e'.repeat(64), who: 'usr_x', role: 'support', why: 'written by hand', data: {} }))
    const v = verifyOpsAudit(k.db)
    expect(v.ok).toBe(false)
    expect(v.problems.join(' ')).toMatch(/does not follow|altered|head/)
  })

  it('catches a fork: a second row on the same head, even with a correct hash of its own', () => {
    const k = makeKit()
    appendOps(k.db, entry(1), T0 + 1, null)
    const [first] = opsAuditRows(k.db)
    // a writer that read the same head as the first and wrote its own row after it, without moving the head
    const forged = { v: 1, seq: 1, prev: '0'.repeat(64), who: 'usr_op_b', role: 'finance', why: 'a second writer on the same head', data: {} }
    k.db.run(`INSERT INTO audit (ts, user_id, actor, action, subject, detail_json, ip) VALUES (?, NULL, 'ops', 'ops.household.view', 'household:y', ?, NULL)`, T0 + 1, JSON.stringify({ ...forged, hash: first!.hash }))
    const v = verifyOpsAudit(k.db)
    expect(v.ok).toBe(false)
    expect(v.problems.join(' ')).toMatch(/number 1 where 2 was due/)
  })

  it('two writers cannot both extend one head: a writer whose head moved meanwhile is refused and writes nothing (compare-and-swap)', () => {
    const k = makeKit()
    appendOps(k.db, entry(1), T0 + 1, null)
    const stale = k.db.get<{ value: string }>(`SELECT value FROM meta WHERE key = 'ops.audit.head'`)!.value
    appendOps(k.db, entry(2), T0 + 2, null)
    // the second writer read the head before the row above was written: every read of the head answers the stale value
    const raced = new Proxy(k.db, { get(t, p) { const v = Reflect.get(t, p, t); if (p !== 'get') return typeof v === 'function' ? v.bind(t) : v; return (sql: string, ...a: unknown[]) => (sql.includes('ops.audit.head') || (a[0] === 'ops.audit.head') ? { value: stale } : (t.get as (s: string, ...x: unknown[]) => unknown)(sql, ...a)) } }) as Db
    expect(() => appendOps(raced, entry(3), T0 + 3, null)).toThrow(/at the same moment/)
    expect(opsAuditRows(k.db)).toHaveLength(2)
    expect(verifyOpsAudit(k.db).ok).toBe(true)
  })

  it('no tipping off: a household\'s export and access log hold no row of the operators\' log, even one about that household', () => {
    const k = makeKit()
    appendOps(k.db, { who: 'usr_op_c', role: 'compliance', action: 'case.view', subject: `household:${k.userId}`, why: 'Reviewing a case about this household', data: { case: 'case_1' } }, T0, null)
    const out = JSON.stringify(exportPerson(k.db, k.userId, T0 + 1))
    expect(out).not.toContain('case.view')
    expect(out).not.toContain('Reviewing a case')
    expect(JSON.stringify(accessLog(k.db, k.userId, T0 + 1))).not.toContain('case')
  })

  it('a reason is required and kept short; the who and the role are required', () => {
    const k = makeKit()
    expect(() => appendOps(k.db, { ...entry(1), why: '   ' }, T0, null)).toThrow(/reason/)
    expect(() => appendOps(k.db, { ...entry(1), who: '' }, T0, null)).toThrow(/who/)
    appendOps(k.db, { ...entry(1), why: 'x'.repeat(900) }, T0, null)
    expect(opsAuditRows(k.db)[0]!.why.length).toBe(300)
  })

  // ---------------------------------------------------------------------------------------------- long logs and checkpoints (round 2)

  /** n rows written straight into the table, each correctly chained (what appendOps would have made), and the head moved to match. */
  const bulk = (db: Db, n: number, from = { seq: 0, hash: '0'.repeat(64) }): { seq: number; hash: string } => {
    let { seq, hash } = from
    const rows: [number, string][] = []
    for (let i = 0; i < n; i++) {
      const prev = hash, next = seq + 1, ts = T0 + next
      const e = { who: 'usr_op_a', role: 'support', why: 'A routine look at a list', data: {} }
      hash = opsRowHash({ seq: next, prev, ts, action: 'ops.claims.list', subject: null, ...e })
      rows.push([ts, JSON.stringify({ v: 1, seq: next, prev, hash, ...e })])
      seq = next
    }
    // 500 rows a statement, in the same order: a statement a row (100,050) ran past PostgreSQL's 10-second transaction limit (R17 PG5)
    db.tx(() => {
      for (let i = 0; i < rows.length; i += 500) {
        const part = rows.slice(i, i + 500)
        db.run(`INSERT INTO audit (ts, user_id, actor, action, subject, detail_json, ip) VALUES ${part.map(() => "(?, NULL, 'ops', 'ops.claims.list', NULL, ?, NULL)").join(', ')}`, ...part.flat())
      }
      db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'ops.audit.head', JSON.stringify({ seq, hash }))
    })
    return { seq, hash }
  }
  /** The rows a verification reads from the operators' log (counted at the database's `all`). */
  const countingReads = (db: Db): { db: Db; rows: () => number } => {
    let n = 0
    const proxy = new Proxy(db, { get(t, p) { const v = Reflect.get(t, p, t); if (p !== 'all') return typeof v === 'function' ? v.bind(t) : v; return (sql: string, ...a: never[]) => { const out = (v as Db['all']).call(t, sql, ...a); if (sql.includes('FROM audit')) n += (out as unknown[]).length; return out } } })
    return { db: proxy, rows: () => n }
  }

  it('verifies a log of more than 100,000 rows, in batches (it used to read the first 100,000 and then call the head a mismatch)', () => {
    const k = makeKit()
    bulk(k.db, 100_050)
    const v = verifyOpsAudit(k.db, { full: true })
    expect(v).toMatchObject({ ok: true, rows: 100_050, problems: [], checkedFrom: 0 })
    expect(v.head.seq).toBe(100_050)
  }, 120_000)

  it('a signed checkpoint is made at every 1,000th row, once the rows before it verify; a view then reads only the rows after it', () => {
    const k = makeKit()
    const head = bulk(k.db, CHECKPOINT_EVERY - 1)
    expect(k.db.get('SELECT 1 FROM meta WHERE key = ?', 'ops.audit.checkpoint')).toBeUndefined()
    appendOps(k.db, entry(1), T0 + 5_000, null)
    expect(head.seq).toBe(CHECKPOINT_EVERY - 1)
    const stored = JSON.parse(k.db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'ops.audit.checkpoint')!.value)
    expect(stored).toMatchObject({ seq: CHECKPOINT_EVERY, sig: expect.stringMatching(/^[0-9a-f]{64}$/) })
    for (let i = 0; i < 30; i++) appendOps(k.db, entry(i), T0 + 6_000 + i, null)
    const spy = countingReads(k.db)
    const v = verifyOpsAudit(spy.db)
    expect(v).toMatchObject({ ok: true, rows: CHECKPOINT_EVERY + 30, checkedFrom: CHECKPOINT_EVERY, checkpoint: CHECKPOINT_EVERY })
    expect(spy.rows()).toBeLessThanOrEqual(32) // the 30 rows after the checkpoint, and the checkpoint's own row
  })

  it('a checkpoint is not made over rows that do not verify: the last good one stays, and the view says how far behind it is', () => {
    const k = makeKit()
    bulk(k.db, CHECKPOINT_EVERY - 1)
    dropTrigger(k.db, 'audit_no_update')
    k.db.run(`UPDATE audit SET subject = 'household:x' WHERE actor = 'ops' AND id = (SELECT MIN(id) FROM audit WHERE actor = 'ops')`)
    appendOps(k.db, entry(1), T0 + 5_000, null)
    expect(k.db.get('SELECT 1 FROM meta WHERE key = ?', 'ops.audit.checkpoint')).toBeUndefined()
    expect(verifyOpsAudit(k.db, { full: true }).problems.join(' ')).toMatch(/altered/)
  })

  it('a checkpoint written or edited by hand does not count: it is reported and the walk starts from the first row', () => {
    const k = makeKit()
    for (let i = 1; i <= 5; i++) appendOps(k.db, entry(i), T0 + i, null)
    const last = opsAuditRows(k.db).at(-1)!
    // forged: never signed by this installation
    k.db.run('INSERT INTO meta (key, value) VALUES (?, ?)', 'ops.audit.checkpoint', JSON.stringify({ id: last.id, seq: last.seq, hash: last.hash, sig: 'a'.repeat(64) }))
    let v = verifyOpsAudit(k.db)
    expect(v.ok).toBe(false)
    expect(v.problems.join(' ')).toMatch(/signed checkpoint does not carry/)
    expect(v.checkedFrom).toBe(0)
    // sealed for real, then edited
    expect(sealOpsAudit(k.db)).toMatchObject({ ok: true })
    expect(verifyOpsAudit(k.db)).toMatchObject({ ok: true, checkedFrom: 5, checkpoint: 5 })
    const c = JSON.parse(k.db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'ops.audit.checkpoint')!.value)
    k.db.run('UPDATE meta SET value = ? WHERE key = ?', JSON.stringify({ ...c, seq: 3 }), 'ops.audit.checkpoint')
    v = verifyOpsAudit(k.db)
    expect(v.ok).toBe(false)
    expect(v.problems.join(' ')).toMatch(/signed checkpoint does not carry/)
  })

  it('a checkpoint whose row was changed is reported', () => {
    const k = makeKit()
    for (let i = 1; i <= 4; i++) appendOps(k.db, entry(i), T0 + i, null)
    sealOpsAudit(k.db)
    dropTrigger(k.db, 'audit_no_update')
    k.db.run(`UPDATE audit SET detail_json = REPLACE(detail_json, '"seq":4', '"seq":9') WHERE actor = 'ops' AND id = (SELECT MAX(id) FROM audit WHERE actor = 'ops')`)
    const v = verifyOpsAudit(k.db)
    expect(v.ok).toBe(false)
    expect(v.problems.join(' ')).toMatch(/names is missing or changed/)
  })

  it('more rows than a view checks after the last checkpoint is itself a finding: a full check is asked for, never a silent pass', () => {
    const k = makeKit()
    bulk(k.db, TAIL_MAX + 10)
    const v = verifyOpsAudit(k.db)
    expect(v.ok).toBe(false)
    expect(v.problems.join(' ')).toMatch(/a full check is needed/)
    expect(sealOpsAudit(k.db)).toMatchObject({ ok: true, rows: TAIL_MAX + 10 })
    expect(verifyOpsAudit(k.db)).toMatchObject({ ok: true, checkedFrom: TAIL_MAX + 10 })
  })

  it('the log is paged newest first, from a cursor, and the last page has none', () => {
    const k = makeKit()
    for (let i = 1; i <= 7; i++) appendOps(k.db, entry(i), T0 + i, null)
    const a = opsAuditPage(k.db, { limit: 3 })
    expect(a.rows.map((r) => r.seq)).toEqual([7, 6, 5])
    const b = opsAuditPage(k.db, { limit: 3, before: a.next! })
    expect(b.rows.map((r) => r.seq)).toEqual([4, 3, 2])
    const c = opsAuditPage(k.db, { limit: 3, before: b.next! })
    expect(c).toMatchObject({ rows: [{ seq: 1 }], next: null })
  })
})
