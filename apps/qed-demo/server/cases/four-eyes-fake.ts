/**
 * A fake operator console for tests (R17 RISK lane, review minor): not a verifier that says yes, but two real assertions. An operator "signs" the hash of one action with `sign`; the installed
 * verifier says yes only if BOTH operators of the proof signed THAT hash for THAT operation. A proof one of them did not sign, or signed for another action, is refused.
 */
import { type FourEyesOp, type FourEyesProof, setFourEyesVerifier } from './four-eyes.ts'

export interface FakeConsole { sign(operator: string, proofHash: string): void; remove(): void }
export function installFakeConsole(): FakeConsole {
  const signed = new Set<string>()
  setFourEyesVerifier((proof: FourEyesProof, _op: FourEyesOp, _id: string) => signed.has(`${proof.proposer}|${proof.actionHash}`) && signed.has(`${proof.approver}|${proof.actionHash}`))
  return { sign: (operator, h) => { signed.add(`${operator}|${h}`) }, remove: () => setFourEyesVerifier(null) }
}
