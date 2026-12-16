/**
 * Help topics (R17 DRAFTS, RR-8.9): short answers where people get stuck, each with the screen that does the thing. Plain
 * words, English only. Nothing here claims a licence, an insurer or an approval QED does not have; the money mode is named
 * as such, and real money is said as the route it opens by (R17 H-CLEAR: what QED does, never what is missing). Other
 * screens link to a topic with helpPath('passkey').
 */
export interface Topic { id: string; group: string; q: string; a: string[]; links?: { to: string; label: string }[] }
export const GROUPS = [
  { id: 'start', title: 'Getting started' },
  { id: 'signing', title: 'Signing in and signing' },
  { id: 'limits', title: 'Your limits and protections' },
  { id: 'data', title: 'Your data and your say' },
] as const

export const TOPICS: Topic[] = [
  { id: 'real-money', group: 'start', q: 'Is this real money?',
    a: ['No. QED here runs on paper money, and the wallet holds test tokens of no value. Nothing you do moves real money.',
      'Real money opens one country and one route at a time, each with a licensed partner.'],
    links: [{ to: '/about', label: 'About this version' }, { to: '/readiness', label: 'The path to real money' }] },
  { id: 'who-holds', group: 'start', q: 'Who would hold my money?',
    a: ['A licensed partner in your country: it holds the money and runs the regulated steps, and QED is the app in front. By design, QED never holds your money.',
      'When real money opens, this screen names that partner.'] },
  { id: 'ask', group: 'start', q: 'What is Ask?',
    a: ['Ask is software, not a person. It can suggest and draft. It cannot move money by itself.',
      'Nothing happens until you read what it drafted and sign it with your passkey.'],
    links: [{ to: '/ask', label: 'Open Ask' }] },
  { id: 'passkey', group: 'signing', q: 'What is signing with a passkey?',
    a: ['A passkey is a key kept on your device and opened with your fingerprint, face or device code. QED never sees it.',
      'You sign with it to approve an action, so the action is yours and can be checked later.'],
    links: [{ to: '/security', label: 'Security and recovery' }] },
  { id: 'locked-out', group: 'signing', q: 'I lost my passkey or cannot sign in',
    a: ['Use one of your saved recovery codes. Where this installation can send messages, a recovery may also need a code from your recovery contact.',
      'A recovery can wait before it completes, so that someone who is not you can be stopped.'],
    links: [{ to: '/security', label: 'Security and recovery' }] },
  { id: 'no-messages', group: 'signing', q: 'Why did no email or text arrive?',
    a: ['On some installations QED sends no email or text message; each page says so where it matters, and your saved recovery codes always work.',
      'A message kept in a test outbox was not sent.'],
    links: [{ to: '/security', label: 'Security and recovery' }, { to: '/notifications', label: 'Notices' }] },
  { id: 'floor', group: 'limits', q: 'What is my floor?',
    a: ['The floor is the amount you want left in your accounts. QED refuses its own purchases and agent actions that would take you below it.',
      'Something you do yourself is warned about, not refused. Safeguards shows where you stand.'],
    links: [{ to: '/safeguards', label: 'Safeguards' }] },
  { id: 'due', group: 'limits', q: 'What does kept for what is due mean?',
    a: ['Money set aside for bills and instalments that are coming. QED never spends it on an instruction.'],
    links: [{ to: '/safeguards', label: 'Safeguards' }] },
  { id: 'held', group: 'limits', q: 'Why was something refused or held?',
    a: ['Each refusal or hold names its reason: a limit you signed, your floor, a new payee waiting, or a change that loosens a protection waiting out its delay.',
      'The Activity page keeps the record.'],
    links: [{ to: '/activity', label: 'Activity' }, { to: '/protect', label: 'Protect' }] },
  { id: 'my-data', group: 'data', q: 'How do I download or delete my data?',
    a: ['Your data page downloads it and shows who used your account. You can ask there to delete the account.',
      'Deleting asks for your passkey, then waits; you can cancel. It is refused while money is in flight. Financial records stay for years under a pseudonym.'],
    links: [{ to: '/your-data', label: 'Your data' }] },
  { id: 'complaint', group: 'data', q: 'How do I make a complaint?',
    a: ['QED’s complaints process opens with real money.',
      'It gives a ticket number at once, the time we have to answer, and the outside body you can go to next.'] },
  { id: 'extra-help', group: 'data', q: 'I need more time or another way to do this',
    a: ['Tell us what would help.'] },
]

export const helpPath = (id: string): string => {
  if (!TOPICS.some((t) => t.id === id)) throw new Error(`no help topic ${id}`)
  return `/help#${id}`
}

export type HashTarget = { kind: 'none' } | { kind: 'topic' | 'group' | 'unknown'; id: string }
/** Reads a location hash safely (a bad escape such as "%" must not throw during render): a topic opens, a group only scrolls. */
export function resolveHash(hash: string): HashTarget {
  let h = hash.startsWith('#') ? hash.slice(1) : hash
  try { h = decodeURIComponent(h) } catch { /* keep the raw text: it is reported as unknown */ }
  if (!h) return { kind: 'none' }
  if (TOPICS.some((t) => t.id === h)) return { kind: 'topic', id: h }
  const g = GROUPS.find((x) => `group-${x.id}` === h)
  if (g) return { kind: 'group', id: g.id }
  return { kind: 'unknown', id: h }
}
