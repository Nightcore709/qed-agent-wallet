/**
 * G-WALK W-21: the tax statement's file is named for the day it was made (the statement's own `generatedAt`, on the
 * household's calendar), not for the day the rule set was dated.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { statementFileName } from './Tax.tsx'

describe('the tax statement\'s file name', () => {
  it('carries the day the statement was made', () => {
    const made = Date.parse('2026-12-14T09:30:00+05:30')
    expect(statementFileName({ generatedAt: made }, 'csv')).toBe('qed-tax-statement-2026-12-14.csv')
    expect(statementFileName({ generatedAt: made }, 'json')).toBe('qed-tax-statement-2026-12-14.json')
  })
  it('both downloads use it, and neither names the rule set\'s date', () => {
    const page = readFileSync(new URL('./Tax.tsx', import.meta.url), 'utf8')
    expect(page).not.toMatch(/qed-tax-statement-\$\{s\.ruleSet\.asOf\}/)
    expect(page.match(/save\(statementFileName\(s, '(csv|json)'\)/g)).toEqual(["save(statementFileName(s, 'csv')", "save(statementFileName(s, 'json')"])
  })
})
