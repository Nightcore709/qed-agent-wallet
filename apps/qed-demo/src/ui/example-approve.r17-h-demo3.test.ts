/**
 * R17 H-DEMO3 (DELTA-H H-03): inside the example household a judge finishes a payment and a rule. The approve sheet approves with
 * the example's own approval (POST /api/approvals/:id/example, no passkey; the server refuses it for every other account kind),
 * says so in plain words, and keeps the passkey path, unchanged, for every real account. A vault's digests (a signer) are never
 * approved this way.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const sheet = readFileSync(join(import.meta.dirname, 'instrument.tsx'), 'utf8')

describe("the approve sheet in the example household", () => {
  it("approves through the example's own route, with the shown document's fingerprint, only when no vault signer is asked", () => {
    expect(sheet).toContain("api<{ complete: boolean; signed: number; required: number }>('POST', `/api/approvals/${a.approvalId}/example`, { docHash: a.docHash })")
    expect(sheet).toMatch(/const exampleSigns = example && !signer && EXAMPLE_APPROVES\.includes\(prepared\.purpose \?\? ''\)/)
    expect(sheet).toMatch(/const EXAMPLE_APPROVES: readonly string\[\] = \['action', 'program-version'\]/)
    expect(sheet).toMatch(/exampleSigns \? await approveInExample\(cur\) : signer \?/)
  })
  it('enables approving in an example without a passkey, and nowhere else', () => {
    expect(sheet).toMatch(/const cannotSign = \(noPasskey && !exampleSigns\) \|\| restricted/)
    expect(sheet).not.toMatch(/disabled=\{expired \|\| noPasskey \|\| restricted/)
  })
  it("says in plain words that the example approves on paper, without a passkey, and that the receipt says so", () => {
    expect(sheet).toContain('in the example')
    expect(sheet).toContain("title=\"The example's approval\"")
    expect(sheet).toMatch(/approves without a passkey, on paper money, and its receipt says so/)
    expect(sheet).not.toContain('approving takes your own account and its passkey')
  })
  it("the receipt and the signed rule say the example approved it, without a passkey, on paper money", () => {
    const record = readFileSync(join(import.meta.dirname, '..', 'screens', 'Record.tsx'), 'utf8')
    expect(record).toContain("example: 'in the example household, without a passkey: the example\\'s approval, on paper money'")
    expect(sheet).toMatch(/signature\.method === 'example' \? 'in the example, without a passkey'/)
  })
})
