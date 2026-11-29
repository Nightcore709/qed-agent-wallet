import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dropDraft, keepDraftsFor, readDraft, writeDraft } from './return-to.ts'

// a tab's sessionStorage, as far as these functions use it
function fakeStorage(): Storage {
  const m = new Map<string, string>()
  return { get length() { return m.size }, key: (i: number) => [...m.keys()][i] ?? null, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) }, clear: () => m.clear() } as Storage
}
const draft = { params: { amount: '50000', payee: 'Meera Nair' }, auth: { monthly: '10000' }, accepted: ['floor'], savedId: 'prg_1' }

describe('a kept form draft belongs to one person in one workspace', () => {
  beforeEach(() => { (globalThis as { sessionStorage?: Storage }).sessionStorage = fakeStorage() })
  afterEach(() => { delete (globalThis as { sessionStorage?: Storage }).sessionStorage })

  it('comes back word for word for the same person in the same workspace, across reloads of the session', () => {
    keepDraftsFor('usr_a:ws_a')
    writeDraft('new:sweep', draft)
    keepDraftsFor('usr_a:ws_a')
    expect(readDraft('new:sweep')).toEqual(draft)
  })

  it('is dropped when the person signs out, so the next person in this tab is never shown it', () => {
    keepDraftsFor('usr_a:ws_a')
    writeDraft('new:sweep', draft)
    writeDraft('prg_9', draft)
    keepDraftsFor(null)
    expect(readDraft('new:sweep')).toBeNull()
    expect(readDraft('prg_9')).toBeNull()
    keepDraftsFor('usr_b:ws_b')
    expect(readDraft('new:sweep')).toBeNull()
  })

  it('is dropped when another person signs in without a sign-out between (an expired session), and when the workspace changes', () => {
    keepDraftsFor('usr_a:ws_a')
    writeDraft('new:sweep', draft)
    keepDraftsFor('usr_b:ws_b')
    expect(readDraft('new:sweep')).toBeNull()
    writeDraft('new:sweep', draft)
    keepDraftsFor('usr_b:ws_shared')
    expect(readDraft('new:sweep')).toBeNull()
  })

  it('drops only its own keys and still drops one draft by name', () => {
    keepDraftsFor('usr_a:ws_a')
    sessionStorage.setItem('qed.enrolled', '1')
    writeDraft('new:sweep', draft)
    writeDraft('new:goal', draft)
    dropDraft('new:goal')
    expect(readDraft('new:goal')).toBeNull()
    expect(readDraft('new:sweep')).toEqual(draft)
    keepDraftsFor(null)
    expect(sessionStorage.getItem('qed.enrolled')).toBe('1')
  })

  it('does nothing, and throws nothing, where the browser gives no storage', () => {
    delete (globalThis as { sessionStorage?: Storage }).sessionStorage
    expect(() => keepDraftsFor('usr_a:ws_a')).not.toThrow()
    expect(readDraft('new:sweep')).toBeNull()
  })
})
