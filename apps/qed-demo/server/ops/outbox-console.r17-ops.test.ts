/**
 * R17 OPS, item 9: the console's side of resolving an operator outbox row. Enrolment writes exactly what server/outbox-resolution.ts verifies
 * against (operator_credentials: the person, the credential, the COSE key of their own passkey); the four eyes and the check of both
 * assertions stay in that module.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import type { Session } from '../auth.ts'
import { type Config, loadConfig } from '../core.ts'
import { makeKit, T0, type Kit } from '../testkit.ts'
import { opsAuditRows, verifyOpsAudit } from './audit-chain.ts'
import { type OpsReq, opsHandlers } from './http.ts'
import { opsWorld } from './ops.fixtures.ts'
import { syncOperatorCredential } from './outbox-console.ts'

const RP = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] }
const EV = { statementRef: 'stmt-2026-11-19-17' }

describe('resolving operator outbox rows from the console', () => {
  let k: Kit, w: ReturnType<typeof opsWorld>, now: number
  const cfg: Config = loadConfig({ QED_DB: ':memory:' })
  const h = () => opsHandlers({ directory: () => w.dir, settings: () => w.deps.settings })
  const session = (id: string): Session => ({ userId: id, csrf: 'c', sessionHash: 's', stepUpFresh: false, passwordStepUpFresh: false, expiresAt: T0 + 1e9, authMethod: 'passkey', credentialId: w.keys[id]?.id ?? null, workspaceId: id })
  const req = (id: string, extra: Partial<OpsReq> = {}): OpsReq => ({ ctx: k.ctx, cfg, db: k.db, now, personId: id, session: session(id), body: {}, query: new URLSearchParams(), params: [], ip: '127.0.0.1', rp: RP, ...extra })
  const row = (id: string, user: string): void => {
    k.db.run(`INSERT INTO outbox (id, user_id, port, provider, operation, idempotency_key, request_json, request_hash, authority, direction, lane, written_mode, state, next_attempt_at, created_at, updated_at) VALUES (?, ?, 'payments', 'testpay', 'pay', ?, '{}', ?, 'approval', 'raising', 'normal', 'paper', 'operator', 0, ?, ?)`, id, user, `key_${id}`, `hash_${id}`, T0, T0)
  }
  const cred = (p: string) => k.db.get<{ credential_id: string; person_id: string; public_key: Uint8Array; revoked_at: number }>('SELECT credential_id, person_id, public_key, revoked_at FROM operator_credentials WHERE person_id = ?', p)
  const propose = async (by: string, id: string, body: Record<string, unknown> = { to: 'settled', reason: 'statement-shows-it', evidence: EV }) => {
    const b = await h().outboxProposeBegin(req(by, { params: [id], body })) as { challengeId: string; options: never }
    return h().outboxPropose(req(by, { params: [id], body: { challengeId: b.challengeId, response: w.keys[by]!.get(b.options) } })) as Promise<{ id: string }>
  }
  const approve = async (by: string, rid: string) => {
    const b = await h().outboxApproveBegin(req(by, { params: [rid] })) as { challengeId: string; options: never }
    return h().outboxApprove(req(by, { params: [rid], body: { challengeId: b.challengeId, response: w.keys[by]!.get(b.options) } }))
  }

  beforeEach(() => {
    k = makeKit(); now = T0 + 60_000; w = opsWorld(k)
    w.operator('usr_f1', 'finance', 'Fay Finance', '1983-03-03'); w.operator('usr_f2', 'finance', 'Finn Finance', '1985-05-05'); w.operator('usr_sup', 'support', 'Sam Support', '1984-01-01')
  })

  it('enrolment writes what the resolution module verifies: the person, the credential and the key of their own passkey; only for the finance role', () => {
    const c = cred('usr_f1')!
    const key = k.db.get<{ public_key: Uint8Array }>('SELECT public_key FROM webauthn_credentials WHERE id = ?', w.keys.usr_f1!.id)!.public_key
    expect(c).toMatchObject({ credential_id: w.keys.usr_f1!.id, person_id: 'usr_f1', revoked_at: 0 })
    expect(Buffer.from(c.public_key).equals(Buffer.from(key))).toBe(true)
    expect(cred('usr_sup')).toBeUndefined()
    expect(cred('usr_a1')).toBeUndefined()
  })

  it('removing the finance role revokes the credential, and a revoked credential resolves nothing', async () => {
    row('out_1', k.userId)
    const rm = w.propose('usr_a1', 'remove-operator', 'operator:usr_f1', { role: 'finance' }, now)
    expect(w.approve('usr_a2', rm.id, now + 1).state).toBe('applied')
    expect(cred('usr_f1')!.revoked_at).toBeGreaterThan(0)
    await expect(propose('usr_f1', 'out_1')).rejects.toThrow()
    expect(syncOperatorCredential(k.db, w.deps, 'usr_f1', now + 5)).toBe(false)
  })

  it('one finance operator proposes, a different one approves, each by their own passkey: the row is settled and both steps are in the chain', async () => {
    row('out_2', k.userId)
    const list = h().outbox(req('usr_f2')) as { rows: { id: string; resolution: unknown }[] }
    expect(list.rows).toMatchObject([{ id: 'out_2', resolution: null }])
    expect(JSON.stringify(list)).not.toMatch(/request|key_out_2/)
    const p = await propose('usr_f1', 'out_2')
    expect((h().outbox(req('usr_f2')) as { rows: { resolution: { id: string; mine: boolean } }[] }).rows[0]!.resolution).toMatchObject({ id: p.id, mine: false })
    await expect(approve('usr_f1', p.id)).rejects.toThrow(/different operator/)
    expect(await approve('usr_f2', p.id)).toMatchObject({ state: 'applied', approvedBy: 'usr_f2' })
    expect(k.db.get<{ state: string; settled_by: string }>('SELECT state, settled_by FROM outbox WHERE id = ?', 'out_2')).toMatchObject({ state: 'settled', settled_by: 'operator' })
    expect(opsAuditRows(k.db).map((r) => r.action).filter((a) => a.startsWith('ops.outbox'))).toEqual(['ops.outbox.list', 'ops.outbox.propose', 'ops.outbox.list', 'ops.outbox.approve'])
    expect(verifyOpsAudit(k.db).ok).toBe(true)
  })

  it('evidence is references only, a household member is refused, and support, who is not enrolled, is refused', async () => {
    row('out_3', k.userId)
    await expect(propose('usr_f1', 'out_3', { to: 'settled', reason: 'statement-shows-it', evidence: { ticket: 'Call Mrs Rao on 98765 43210' } })).rejects.toThrow(/references only/)
    await expect(propose('usr_f1', 'out_3', { to: 'settled', reason: 'statement-shows-it', evidence: {} })).rejects.toThrow(/evidence/)
    await expect(propose('usr_sup', 'out_3')).rejects.toThrow(/may not propose/)
    expect(() => h().outbox(req('usr_sup'))).toThrow(/do not include this view/)
    row('out_4', 'usr_f1') // the household of the operator themselves
    await expect(propose('usr_f1', 'out_4')).rejects.toThrow(/belongs to this household/)
  })
})
