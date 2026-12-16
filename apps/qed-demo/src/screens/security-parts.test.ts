/** The five parts' state lines over the combinations an account can really be in (R15 round 3). */
import { describe, expect, it } from 'vitest'
import { type PartsInput, securityParts } from './security-parts.ts'

const NOW = 1_000_000
const base: PartsInput = { now: NOW, password: false, google: 0, passkeys: [], sessions: [{ method: 'passkey' }], recoveryCodesLeft: 0, codesMade: false, contacts: [], emailUsable: false }
const pk = (x: Partial<PartsInput['passkeys'][number]> = {}) => ({ removedAt: null, suspendedAt: null, authority: 'full' as const, ...x })
const of = (x: Partial<PartsInput>) => { const p = securityParts({ ...base, ...x }); return { sign: p[0]!, dev: p[1]!, rec: p[2]!, ses: p[3]! } }

describe('how you sign in and your devices never contradict each other', () => {
  const cases: [string, Partial<PartsInput>, string, RegExp, string, RegExp][] = [
    ['password only', { password: true, sessions: [{ method: 'password' }] }, 'Password only', /approves money needs a passkey|Approving money needs a passkey/, 'None can approve', /without a passkey/],
    ['passkey only', { passkeys: [pk()] }, 'Passkey only', /signs you in and approves/, '1 passkey can approve', /second device/],
    ['both', { password: true, passkeys: [pk(), pk()] }, 'Passkeys and password', /approves nothing; your passkey approves/, '2 passkeys can approve', /good/],
    ['password and Google, no passkey', { password: true, google: 1 }, 'Password and Google', /Approving money needs a passkey/, 'None can approve', /without a passkey/],
    ['a passkey in its cool-off only', { passkeys: [pk({ coolOffUntil: NOW + 5 })] }, 'Passkey only', /Approving money needs a passkey/, 'None can approve', /limited for its first 24 hours/],
    ['a passkey whose cool-off is over', { passkeys: [pk({ coolOffUntil: NOW - 5 })] }, 'Passkey only', /signs you in and approves/, '1 passkey can approve', /second device/],
    ['a suspended passkey and a password', { password: true, passkeys: [pk({ suspendedAt: 1 })] }, 'Password only', /Approving money needs a passkey/, 'None can approve', /1 passkey suspended/],
    ['a sign-in-only passkey from a recovery', { passkeys: [pk({ authority: 'signin' })] }, 'Passkey only', /Approving money needs a passkey/, 'None can approve', /sign-in only until restored/],
    ['one approving and one suspended', { passkeys: [pk(), pk({ suspendedAt: 1 })] }, 'Passkey only', /signs you in and approves/, '1 passkey can approve', /1 passkey suspended/],
    ['a removed passkey does not count', { password: true, passkeys: [pk({ removedAt: 1 })] }, 'Password only', /Approving money needs a passkey/, 'None can approve', /without a passkey/],
  ]
  for (const [name, input, signV, signS, devV, devS] of cases) {
    it(name, () => {
      const r = of(input)
      expect(r.sign.v).toBe(signV); expect(r.sign.s).toMatch(signS)
      expect(r.dev.v).toBe(devV); expect(r.dev.s).toMatch(devS)
      // never "passkey" as a way to sign in while no usable passkey exists, and never "can approve" for none
      if (!input.passkeys?.some((p) => !p.removedAt && !p.suspendedAt)) expect(r.sign.v).not.toMatch(/[Pp]asskey/)
    })
  }
})

describe('getting back in: saved codes and contacts', () => {
  const rec = (x: Partial<PartsInput>) => of({ passkeys: [pk()], ...x }).rec
  it('no codes made, none named', () => { const r = rec({}); expect(r.v).toBe('Not ready yet'); expect(r.s).toMatch(/No saved codes yet; no contact named/) })
  it('some unused codes with a password standing in', () => { const r = rec({ password: true, codesMade: true, recoveryCodesLeft: 4 }); expect(r.v).toBe('You can get back in'); expect(r.s).toMatch(/4 unused saved codes/) })
  it('one unused code is singular', () => expect(rec({ password: true, codesMade: true, recoveryCodesLeft: 1 }).s).toMatch(/1 unused saved code;/))
  it('all codes used', () => { const r = rec({ codesMade: true, recoveryCodesLeft: 0, emailUsable: true }); expect(r.s).toMatch(/All saved codes used/); expect(r.v).toBe('Not ready yet') })
  it('a contact named but not accepted', () => expect(rec({ codesMade: true, recoveryCodesLeft: 3, contacts: [{ handle: 'ria', acceptedAt: null, active: false }] }).s).toMatch(/named and has not accepted/))
  it('a contact accepted but not in force', () => expect(rec({ codesMade: true, recoveryCodesLeft: 3, contacts: [{ handle: 'ria', acceptedAt: 5, active: false }] }).s).toMatch(/accepted and is not in force yet/))
  it('a contact in force with a passkey helps and makes it ready', () => { const r = rec({ codesMade: true, recoveryCodesLeft: 3, contacts: [{ handle: 'ria', acceptedAt: 5, active: true, hasPasskey: true }] }); expect(r.v).toBe('You can get back in'); expect(r.s).toMatch(/@ria can help/) })
  it('a contact in force with no passkey is said not to help yet', () => expect(rec({ codesMade: true, recoveryCodesLeft: 3, contacts: [{ handle: 'ria', acceptedAt: 5, active: true }] }).s).toMatch(/no passkey yet/))
})

describe('where you are signed in', () => {
  it('several sessions, some by password', () => { const r = of({ sessions: [{ method: 'passkey' }, { method: 'password' }, { method: 'password' }] }).ses; expect(r.v).toBe('3 sessions'); expect(r.s).toMatch(/2 opened with a password/); expect(r.tone).toBe('wait') })
  it('one session by password is not a warning', () => { const r = of({ password: true, sessions: [{ method: 'password' }] }).ses; expect(r.s).toBe('Opened with your password'); expect(r.tone).toBe('ok') })
  it('all by passkey', () => expect(of({ passkeys: [pk()], sessions: [{ method: 'passkey' }, { method: 'passkey' }] }).ses.s).toMatch(/passkey or Google/))
})
