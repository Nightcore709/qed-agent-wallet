/**
 * Test support (R17 OPS), imported by tests only: operators' roles given the only way the console gives them, by two admins' passkey
 * signatures over a four-eyes proposal (a role row written by hand gives nothing: server/ops/roles.ts).
 */
import { expectedRelyingParty } from '../approval-proof.ts'
import type { Db } from '../core.ts'
import type { SoftAuthenticator } from '../softauthn.ts'
import { standing } from './access.ts'
import { approveProposal, assertionFrom, draftProposal, opsChallenge, proposalRow, submitProposal } from './four-eyes.ts'
import type { KindDeps } from './kinds.ts'
import type { GrantableRole } from './roles.ts'
import { opsSettings } from './roles.ts'
import { recordOperatorCheck } from './identity.ts'
import type { OperatorDirectory } from './access.ts'
import { testPasskey } from '../test-passkey.ts'
import type { Kit } from '../testkit.ts'

/** The assertion a person's software passkey makes over a challenge, for this database's relying party. */
export function signAs(db: Db, key: SoftAuthenticator, challenge: Uint8Array): ReturnType<typeof assertionFrom> {
  const rp = expectedRelyingParty(db)
  return assertionFrom(key.get({ challenge: Buffer.from(challenge).toString('base64url'), rpId: rp.id }, { origin: rp.origins[0]! }))
}

/** A role given as the console gives one: proposed by one admin and approved by another. Returns the proposal's id. */
export function grantRole(db: Db, deps: KindDeps, keys: Record<string, SoftAuthenticator>, admins: readonly [string, string], person: string, role: GrantableRole, now: number, extra: Record<string, unknown> = {}): string {
  const [a, b] = admins
  const opA = standing(db, deps.dir, deps.settings, a).operator, opB = standing(db, deps.dir, deps.settings, b).operator
  if (!opA || !opB) throw new Error('grantRole needs two standing admins')
  const d = draftProposal(db, deps, opA, { kind: 'grant-role', target: `operator:${person}`, params: { role, ...extra }, why: `Test grant of the ${role} role` }, now)
  submitProposal(db, deps, opA, d, signAs(db, keys[a]!, d.challenge), now)
  const out = approveProposal(db, deps, opB, d.id, signAs(db, keys[b]!, opsChallenge('approve', d.id, proposalRow(db, d.id)!.doc_hash)), now)
  if (out.state !== 'applied') throw new Error(`the grant was refused: ${out.outcome}`)
  return d.id
}

// ------------------------------------------------------------------------------------------------ a small world of operators

/**
 * Two admins and any number of operators with real passkeys, an identity check each (a different name and birth date makes a different
 * person), and roles given by four eyes. `propose` and `approve` are the console's two signatures, made with the operator's own passkey.
 */
export function opsWorld(k: Kit, adminIds: readonly [string, string] = ['usr_a1', 'usr_a2']) {
  const keys: Record<string, SoftAuthenticator> = {}, enrolled: Record<string, string> = {}
  const dir: OperatorDirectory = { listed: (p) => p in enrolled, enrolment: (_db: Db, p: string) => (enrolled[p] ? { credentialId: enrolled[p]!, enrolledAt: 0 } : null) }
  const deps: KindDeps = { dir, settings: opsSettings({ QED_OPS_ADMINS: adminIds.join(',') }) }
  const T = Date.parse('2026-11-18T05:00:00Z')
  const person = (id: string, name: string, born: string): void => {
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, id.replace('usr_', ''), name, 'x', T)
    keys[id] = testPasskey(k.db, id, T); enrolled[id] = keys[id]!.id
    recordOperatorCheck(k.db, id, { provider: 'simulator', checkRef: `chk_${id}`, state: 'verified', tier: 'document-and-liveness', attributes: [{ name: 'legal-name', value: name, verifiedAt: T }, { name: 'date-of-birth', value: born, verifiedAt: T }], decidedAt: T }, T)
  }
  person(adminIds[0], 'Avi Admin', '1970-01-01'); person(adminIds[1], 'Bea Admin', '1971-01-01')
  const operator = (id: string, role: GrantableRole, name: string, born: string): void => { person(id, name, born); grantRole(k.db, deps, keys, adminIds, id, role, T) }
  const op = (id: string) => standing(k.db, dir, deps.settings, id).operator!
  const propose = (by: string, kind: string, target: string, params: Record<string, unknown>, now: number, why = 'Proposed in a test, with a reason of some length') => {
    const d = draftProposal(k.db, deps, op(by), { kind, target, params, why }, now)
    return submitProposal(k.db, deps, op(by), d, signAs(k.db, keys[by]!, d.challenge), now)
  }
  const approve = (by: string, id: string, now: number) => approveProposal(k.db, deps, op(by), id, signAs(k.db, keys[by]!, opsChallenge('approve', id, proposalRow(k.db, id)!.doc_hash)), now)
  return { keys, enrolled, dir, deps, person, operator, op, propose, approve }
}
