/**
 * Fair practice in copy and design (R17 RISK lane, RR-7.17): the rule, and a check that enforces it. UDAAP (12 U.S.C. 5531 and 5536) reaches the bank and its service
 * providers, and state attorneys general also enforce (research row US-021, NOT VERIFIED; compliance lane, 10 Dec 2026); India's dark-pattern guidance is NOT
 * VERIFIED (IN-084). NEEDS LEGAL REVIEW (LQ-26, W13). This is QED's own rule, in plain words, enforced where a machine can:
 *
 *   1. A fee is shown BEFORE the action it belongs to: where a payment, an exchange or an order is prepared, the sheet states the fee in its terms.   (not checked here: see NOT VERIFIED)
 *   2. No box that agrees to something is ticked for the person (no `defaultChecked`, no `checked={true}` on a checkbox).
 *   3. No hidden way out: a held or waiting thing says how to cancel it.                                                                              (checked in assess.test.ts)
 *   4. No countdown or hurry except a real expiry: no "hurry", "last chance", "act now", "only N left", "don't miss out", "limited time" in anything a person reads.
 *   5. No guilt in a refusal: no "are you sure you want to miss", "no thanks, I don't want", "I don't care about".
 *
 * `fairPracticeFindings` is a pure function over files so the test can prove it catches each pattern in a sample and finds none in the real interface.
 */
export interface Finding { file: string; line: number; rule: string; text: string }

const HURRY = /\b(hurry|last chance|act now|act fast|only \d+ (?:left|remaining)|don'?t miss out|limited[- ]time offer|offer ends (?:soon|today)|selling fast)\b/i
const SHAME = /\b(no thanks,? i (?:don'?t|do not) (?:want|care)|are you sure you want to miss|i (?:don'?t|do not) (?:want to )?(?:save|protect))\b/i
const PRETICKED = /<input[^>]*type=["']checkbox["'][^>]*(?:defaultChecked(?!=\{false\})|checked=\{true\})|<input[^>]*(?:defaultChecked(?!=\{false\})|checked=\{true\})[^>]*type=["']checkbox["']/
const PRETICKED_STATE = /(?:consent|agree|accept|optIn|marketing)[A-Za-z]*\s*,\s*set[A-Za-z]*\]\s*=\s*useState\(\s*true\s*\)/i

export function fairPracticeFindings(files: Record<string, string>): Finding[] {
  const out: Finding[] = []
  for (const [file, text] of Object.entries(files)) {
    text.split('\n').forEach((line, i) => {
      // a comment is for the next engineer, not for the person: it is not copy
      if (/^(\/\/|\*|\/\*|\{\/\*)/.test(line.trim())) return
      const push = (rule: string): void => { out.push({ file, line: i + 1, rule, text: line.trim().slice(0, 160) }) }
      if (HURRY.test(line)) push('no hurry or countdown except a real expiry')
      if (SHAME.test(line)) push('no guilt in a refusal')
      if (PRETICKED.test(line)) push('no box ticked for the person')
      if (PRETICKED_STATE.test(line)) push('no agreement defaulted on')
    })
  }
  return out
}
