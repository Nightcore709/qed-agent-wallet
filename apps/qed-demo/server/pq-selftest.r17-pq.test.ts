/**
 * ADR-6 decision 13 (amendment A8): the self-test passes on this runtime, and with each of its ten primitives made unknown
 * in turn it fails and names exactly that primitive, so a start can refuse with the name (no fallback).
 */
import { describe, expect, it } from 'vitest'
import { PRIMITIVES, pqSelfTest, selfTestRefusal } from './pq-selftest.ts'

describe('the post-quantum self-test', () => {
  it('passes its eleven checks on this runtime, quickly', () => {
    const r = pqSelfTest()
    expect(r.checks).toHaveLength(11)
    expect(r.checks.filter((c) => !c.ok)).toEqual([])
    expect(r.ok).toBe(true)
    expect(selfTestRefusal(r, 'the API')).toBeNull()
    expect(r.totalMs).toBeLessThan(1000)
  })
  for (const p of PRIMITIVES) {
    it(`with ${p} unknown to the runtime it fails and names ${p} alone`, () => {
      const r = pqSelfTest({ unknown: p })
      expect(r.ok).toBe(false)
      expect(r.missing).toEqual([p])
      expect(selfTestRefusal(r, 'the API')).toMatch(new RegExp(`^the API stops: the post-quantum self-test failed for ${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(ADR-6, decision 13\\)`))
    })
  }
})
