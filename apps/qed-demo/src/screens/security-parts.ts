/**
 * The five parts at the top of Security, each with its state in one line (R15, UX-B). Every line is computed from the
 * account's real state and never assumes a passkey: an account may sign in with a password only, a passkey only, both,
 * or Google; a passkey may be in its cool-off, suspended, removed, or sign-in-only (added by a recovery); saved codes may
 * be none made, some left or all used; a contact may be named, accepted or in force. Nothing here changes what any of
 * them may do (SECURITY.md section 8); it only says it.
 */
export interface PartsInput {
  now: number
  password: boolean
  google: number
  passkeys: { removedAt: number | null; suspendedAt: number | null; authority: 'full' | 'signin'; coolOffUntil?: number | null }[]
  sessions: { method: string }[]
  recoveryCodesLeft: number
  codesMade: boolean
  contacts: { handle: string; acceptedAt: number | null; active: boolean; hasPasskey?: boolean }[]
  emailUsable: boolean
}
export interface Part { id: 'sign-in' | 'devices' | 'recovery' | 'sessions' | 'wallet'; to: string; k: string; v: string; s: string; act: string; tone: 'ok' | 'wait' | 'void' }

const n = (c: number, one: string, many = `${one}s`): string => `${c} ${c === 1 ? one : many}`

export function securityParts(i: PartsInput): Part[] {
  const live = i.passkeys.filter((p) => !p.removedAt)
  const usable = live.filter((p) => !p.suspendedAt)
  const coolOff = usable.filter((p) => p.authority === 'full' && !!p.coolOffUntil && p.coolOffUntil > i.now)
  const signinOnly = usable.filter((p) => p.authority === 'signin')
  const approving = usable.filter((p) => p.authority === 'full' && !(p.coolOffUntil && p.coolOffUntil > i.now))
  const suspended = live.filter((p) => !!p.suspendedAt)

  // 1. how you sign in: the ways that exist now
  const ways = [usable.length ? (usable.length > 1 ? 'passkeys' : 'passkey') : null, i.password ? 'password' : null, i.google ? 'Google' : null].filter(Boolean) as string[]
  const cap = (w: string): string => w.charAt(0).toUpperCase() + w.slice(1)
  const signV = ways.length === 0 ? 'No way to sign in' : ways.length === 1 ? `${cap(ways[0]!)} only` : ways.length === 2 ? `${cap(ways[0]!)} and ${ways[1]}` : `${cap(ways[0]!)}, ${ways[1]} and ${ways[2]}`
  const signS = approving.length === 0
    ? (ways.length ? 'Signing in lets you look and prepare. Approving money needs a passkey that can approve, and you have none yet' : 'Add a way to sign in')
    : i.password || i.google ? 'Signing in by password or Google approves nothing; your passkey approves' : 'Your device signs you in and approves'

  // 2. devices
  let devV: string, devS: string, devTone: Part['tone']
  if (approving.length) {
    devV = `${n(approving.length, 'passkey')} can approve`
    const more = [coolOff.length ? `${n(coolOff.length, 'passkey')} limited for its first 24 hours` : '', signinOnly.length ? `${n(signinOnly.length, 'passkey')} sign-in only until restored` : '', suspended.length ? `${n(suspended.length, 'passkey')} suspended` : ''].filter(Boolean)
    devS = more.length ? more.join('; ') : approving.length === 1 ? 'Add a second device so losing this one does not lock you out' : 'More than one device: good'
    devTone = approving.length === 1 || more.length ? 'wait' : 'ok'
  } else {
    devV = 'None can approve'
    const why = [coolOff.length ? `${n(coolOff.length, 'passkey')} limited for its first 24 hours` : '', signinOnly.length ? `${n(signinOnly.length, 'passkey')} sign-in only until restored` : '', suspended.length ? `${n(suspended.length, 'passkey')} suspended` : ''].filter(Boolean)
    devS = why.length ? `${why.join('; ')}. Nothing can be approved until one can` : i.password || i.google ? 'You sign in without a passkey. Add one: nothing can be approved until you do' : 'Add a passkey: nothing can be approved until you do'
    devTone = 'void'
  }

  // 3. getting back in
  const issuer = i.contacts.find((c) => c.active && c.hasPasskey)
  const contactWords = issuer ? `@${issuer.handle} can help` : i.contacts.find((c) => c.active) ? `@${i.contacts.find((c) => c.active)!.handle} is in force, with no passkey yet` : i.contacts.find((c) => c.acceptedAt) ? 'a contact accepted and is not in force yet' : i.contacts.length ? 'a contact is named and has not accepted' : ''
  const codesWords = !i.codesMade ? 'No saved codes yet' : i.recoveryCodesLeft === 0 ? 'All saved codes used' : n(i.recoveryCodesLeft, 'unused saved code')
  const second = !!issuer || i.password
  const ready = (i.emailUsable && (i.recoveryCodesLeft > 0 || second)) || (second && i.recoveryCodesLeft > 0)
  const recS = [codesWords, contactWords || (i.emailUsable ? 'your email can start it' : 'no contact named')].join('; ')

  // 4. sessions
  const byPw = i.sessions.filter((x) => x.method === 'password').length
  const sesS = i.sessions.length === 0 ? 'None' : byPw === 0 ? 'Every one opened with a passkey or Google' : byPw === i.sessions.length ? (i.sessions.length === 1 ? 'Opened with your password' : `All ${i.sessions.length} opened with a password; end any you do not know`) : `${byPw} opened with a password; end any you do not know`

  return [
    { id: 'sign-in', to: '#sign-in', k: 'How you sign in', v: signV, s: signS, act: 'Change how you sign in', tone: ways.length ? 'ok' : 'void' },
    { id: 'devices', to: '#passkeys', k: 'Your devices', v: devV, s: devS, act: approving.length > 1 ? 'Manage devices' : 'Add a device', tone: devTone },
    { id: 'recovery', to: '#recovery', k: 'If you lose a device', v: ready ? 'You can get back in' : 'Not ready yet', s: ready ? recS : `${recS}. Save recovery codes or name a contact`, act: ready ? 'Review getting back in' : 'Set up getting back in', tone: ready ? 'ok' : 'wait' },
    { id: 'sessions', to: '#sessions', k: 'Where you are signed in', v: n(i.sessions.length, 'session'), s: sesS, act: 'See and end sessions', tone: byPw && i.sessions.length > 1 ? 'wait' : 'ok' },
    { id: 'wallet', to: '#wallet-signers', k: 'Blockchain wallet signers', v: 'Optional', s: 'Who can sign for your blockchain wallet, and its recovery key', act: 'Open the signers', tone: 'ok' },
  ]
}
