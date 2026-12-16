/**
 * The four-eyes proof the OPS lane's console gives this lane (R17 RISK lane; agreed through the reports of the two lanes, not by editing each other's files).
 *
 * The OPS console makes the proof: one enrolled operator proposes an action, a DIFFERENT enrolled operator approves it with a fresh passkey assertion over the
 * action's hash, and neither is the household concerned. This lane never sees a passkey. It asks three things of what it is given, and one thing of OPS:
 *   1. the hash is the one THIS lane makes for the action (`actionHash`), so an approval of one action can never release another;
 *   2. the two operators are different, and neither is the household's own person;
 *   3. OPS's verifier, installed once with `setFourEyesVerifier`, says the passkey assertion over that hash really was made by both operators.
 * With no verifier installed, every proof is refused: the release of a hold, the closing of a case and the release of a payment waiting for an operator cannot
 * happen until the console is there, and each of them fails closed.
 */
import { createHash } from 'node:crypto'
import { AppError, type Db } from '../core.ts'
import { canonical } from '../../shared/sha256.ts'

export type FourEyesOp = 'debit-hold.release' | 'case.close' | 'payment.release'
export interface FourEyesProof { actionHash: string; proposer: string; approver: string }

/** The hash both operators sign: the operation, the one thing it acts on, and the household. Version-tagged. */
export const actionHash = (op: FourEyesOp, id: string, userId: string): string => createHash('sha256').update(canonical({ v: 1, op, id, userId })).digest('hex')

type Verifier = (proof: FourEyesProof, op: FourEyesOp, id: string) => boolean
let verifier: Verifier | null = null
/** The OPS lane installs this once (its passkey check). Passing null removes it (a test). */
export function setFourEyesVerifier(v: Verifier | null): void { verifier = v }
/** Whether an operator console is connected: with none, nothing that needs two operators can happen, so QED does not hold a payment for one (assess.ts). */
export const fourEyesAvailable = (): boolean => verifier !== null

/** Throws unless the proof is a valid four-eyes approval of exactly this operation on exactly this thing. */
export function requireFourEyes(proof: FourEyesProof | null | undefined, op: FourEyesOp, id: string, userId: string, db?: Pick<Db, 'get'>): { proposer: string; approver: string } {
  if (!proof || typeof proof.proposer !== 'string' || typeof proof.approver !== 'string' || !proof.proposer || !proof.approver) throw new AppError(403, 'four_eyes_required', 'This needs two different operators.')
  if (proof.proposer === proof.approver) throw new AppError(403, 'four_eyes_required', 'This needs two different operators.')
  // an operator is not one of the household's own people either (round 3): compared with the workspace's MEMBERS, not only its id
  const own = db ? !!db.get('SELECT 1 FROM memberships WHERE workspace_id = ? AND person_id IN (?, ?)', userId, proof.proposer, proof.approver) : false
  if (proof.proposer === userId || proof.approver === userId || own) throw new AppError(403, 'four_eyes_required', 'An operator cannot act on their own household.')
  if (proof.actionHash !== actionHash(op, id, userId)) throw new AppError(403, 'four_eyes_wrong_action', 'The approval was given for a different action.')
  if (!verifier) throw new AppError(403, 'four_eyes_unavailable', 'No operator console is connected, so nothing that needs two operators can be done.')
  if (!verifier(proof, op, id)) throw new AppError(403, 'four_eyes_unproven', 'The approval was not proven.')
  return { proposer: proof.proposer, approver: proof.approver }
}
