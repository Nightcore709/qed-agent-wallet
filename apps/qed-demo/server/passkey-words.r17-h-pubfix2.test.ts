/**
 * R17 H-PUBFIX2 (CLAIMS-H2 M2): inside the labelled example household the approval is the example's own, on paper money,
 * for its payments, orders and rules only, and refused for every other account (server/approval-proof.ts
 * exampleApprovalProof). Every published sentence that says only a passkey approves says so of everything outside the
 * labelled example, and says what the example's approval is.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { personReadiness } from './readiness.ts'

const APP = join(import.meta.dirname, '..')

describe('who approves, said truly (R17 H-PUBFIX2, M2)', () => {
  it('the person\'s readiness names the labelled example\'s own approval beside the passkey', () => {
    const built = (personReadiness() as { built: { title: string; says: string }[] }).built
    const passkey = built.find((b) => b.title === 'You approve with your passkey')!
    expect(passkey.says).toMatch(/[Oo]utside the labelled example household/)
    expect(passkey.says).toMatch(/refused for every other account/)
  })
  it('every published sentence that says only a passkey approves names the labelled example', () => {
    for (const f of ['README.md', 'SECURITY.md']) {
      const lines = readFileSync(join(APP, f), 'utf8').split('\n')
      lines.forEach((line, i) => { if (/only (?:a|your) passkey approves|is a passkey signature over the exact terms|limits the owner approved with a passkey/i.test(line)) expect(`${lines[i - 1] ?? ''} ${line} ${lines[i + 1] ?? ''}`, `${f}:${i + 1}`).toMatch(/labelled example/) })
    }
  })
})
