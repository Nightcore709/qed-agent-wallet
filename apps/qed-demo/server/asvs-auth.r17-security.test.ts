/**
 * R17 security lane: ASVS 5.0 Level 1 and 2 rows on passwords and session tokens that the R13 pass read and did not run.
 *
 *   V6.2.1            at least 8 characters (the policy asks 10)
 *   V6.2.5, V6.2.9    any composition; 64 characters and up to 200 are accepted
 *   V6.2.8            the password is checked exactly as typed: no truncation, no case folding
 *   V7.2.2, V7.2.3    a session token is a fresh random value of 256 bits, unique, stored only as its SHA-256
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { COMMON_LIST, login, passwordProblem, register, sessionFor } from './auth.ts'
import { openDb } from './core.ts'

const T0 = Date.UTC(2026, 11, 10, 3, 0)
const META = { ip: '127.0.0.1', ua: 'test' }

describe('V6.2: password rules', () => {
  it('asks for at least 10 characters (ASVS needs 8) and refuses fewer', () => {
    expect(passwordProblem('nine char', [], [])).toMatch(/at least 10/)
    expect(passwordProblem('ten chars!!', [], [])).toBeNull()
  })
  it('puts no rule on the kind of character: all lower case, all digits with spaces, emoji and any script are accepted', () => {
    for (const pw of ['correct horse battery staple', 'the quick brown fox jumps over a lazy dog', '日本語のパスワードは長くてもいいです', 'ünïcödé pass phrase with accents', '🔐🔑🔐🔑 a phrase 🔐🔑🔐🔑']) expect(passwordProblem(pw, [], []), pw).toBeNull()
  })
  it('accepts 64 characters and up to 200, and refuses more than 200', () => {
    const phrase = (n: number): string => 'a correct horse battery staple, '.repeat(10).slice(0, n)
    expect(passwordProblem(phrase(64), [], [])).toBeNull()
    expect(passwordProblem(phrase(128), [], [])).toBeNull()
    expect(passwordProblem(phrase(200), [], [])).toBeNull()
    expect(passwordProblem(phrase(201), [], [])).toMatch(/at most 200/)
  })
})

describe('V6.2.8: the password is checked exactly as received', () => {
  it('a password that differs in case, or only after its 100th character, does not sign in; the right one does', async () => {
    const db = openDb(':memory:')
    const pw = `${'long phrase of words '.repeat(5)}the end of it`
    await register(db, { handle: 'exact', password: pw }, META.ip, T0)
    const wrongs = [pw.toUpperCase(), pw.slice(0, 100), `${pw}!`, pw.slice(0, -1) + 'x'] // four: the fifth wrong one would lock the account (V6.3.1)
    for (const w of wrongs) await expect(login(db, { handle: 'exact', password: w }, META, T0 + 1000), w.slice(-12)).rejects.toBeDefined()
    expect((await login(db, { handle: 'exact', password: pw }, META, T0 + 2000)).token).toBeTruthy()
  })
})

describe('V7.2.2, V7.2.3: session tokens', () => {
  it('each sign-in makes a new 256-bit random token; the database holds only its SHA-256; a token not issued opens nothing', async () => {
    const db = openDb(':memory:')
    await register(db, { handle: 'tokens', password: 'a long enough pass phrase' }, META.ip, T0)
    const seen = new Set<string>()
    for (let i = 0; i < 12; i++) {
      const s = await login(db, { handle: 'tokens', password: 'a long enough pass phrase' }, META, T0 + i * 1000)
      expect(s.token).toMatch(/^[A-Za-z0-9_-]{43}$/) // 32 bytes in base64url
      expect(Buffer.from(s.token, 'base64url')).toHaveLength(32)
      expect(s.csrf).toMatch(/^[A-Za-z0-9_-]{32}$/)
      expect(seen.has(s.token)).toBe(false); seen.add(s.token)
      const stored = db.all<{ id_hash: string }>('SELECT id_hash FROM sessions').map((r) => r.id_hash)
      expect(stored).toContain(createHash('sha256').update(s.token).digest('hex'))
      expect(stored).not.toContain(s.token)
      expect(sessionFor(db, s.token, T0 + i * 1000 + 1)).not.toBeNull()
    }
    expect(sessionFor(db, 'A'.repeat(43), T0 + 20_000)).toBeNull()
    expect(sessionFor(db, '', T0 + 20_000)).toBeNull()
  })
})

describe('V6.2.4: the most common passwords are refused when a password is set, and only then', () => {
  it('the local list holds at least 3,000 passwords that meet the length rule, and each is refused in any case', () => {
    expect(COMMON_LIST.size).toBeGreaterThanOrEqual(3000)
    const sample = [...COMMON_LIST].filter((_, i) => i % 40 === 0)
    expect(sample.length).toBeGreaterThan(200)
    for (const w of sample) { expect(passwordProblem(w, [], []), w.length + ' chars').not.toBeNull(); expect(passwordProblem(w.toUpperCase(), [], []), 'upper ' + w.length).not.toBeNull() }
  })
  it('a password off the list is accepted, so the list is not a blanket refusal', () => {
    expect(passwordProblem('tangerine-ladder-paperclip-9', [], [])).toBeNull()
  })
  it('an account whose password is on the list can still sign in: only setting one is checked', async () => {
    const db = openDb(':memory:')
    const old = [...COMMON_LIST][0]!
    // an existing password is stored by the same hash as ever; sign-in does not read the list
    const { hashPassword } = await import('./auth.ts')
    const id = await register(db, { handle: 'oldpw', password: 'a long enough pass phrase' }, META.ip, T0)
    db.run('UPDATE users SET pw_hash = ? WHERE id = ?', await hashPassword(old), id)
    expect((await login(db, { handle: 'oldpw', password: old }, META, T0 + 1000).catch(() => null))).not.toBeNull()
  })
})

describe('V6.2.4 round 3: the rules run on the form that is stored (NFKC), so full-width text does not get round them', () => {
  it('full-width digits, letters and a compatibility ligature are refused exactly as their plain forms are', () => {
    const fw = (s: string): string => [...s].map((c) => (c >= '!' && c <= '~' ? String.fromCharCode(c.charCodeAt(0) + 0xfee0) : c)).join('')
    const common = [...COMMON_LIST].find((w) => /^[a-z]{10,12}$/.test(w))!
    for (const p of ['1234567890', '0123456789', 'qwertyuiop', 'passwordpassword', common, 'aaaaaaaaaaaa', 'abcdefghijkl']) {
      expect(passwordProblem(p, [], []), p).not.toBeNull()
      expect(passwordProblem(fw(p), [], []), `full-width ${p}`).not.toBeNull()
      expect(passwordProblem(fw(p).toUpperCase(), [], []), `full-width upper ${p}`).not.toBeNull()
    }
    expect(passwordProblem(fw('QedWallet2026!'), [], [])).not.toBeNull() // a context word in full-width
    expect(passwordProblem(fw('tangerine-ladder'), ['TANGERINE'], [])).not.toBeNull() // the person's own handle in full-width
  })
  it('the length is the length of the stored form: ten full-width characters that fold to fewer are not ten', () => {
    expect(passwordProblem('ﬁ'.repeat(3), [], [])).toMatch(/at least 10/) // 3 ligatures stored as 6 letters
    expect(passwordProblem('ｘ'.repeat(201), [], [])).toMatch(/at most 200/)
  })
})
