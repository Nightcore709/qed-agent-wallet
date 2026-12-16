/**
 * "Where you came from" for a flow that leaves a screen and must come back to it (R15: Save, write a saving instruction,
 * sign it in Protect, back to Save). The screen that starts the flow names itself in `?from=/save`; every step carries it
 * on, and the last step offers the way back. It is only ever an in-app path: anything else is ignored, so a link cannot
 * send a person to another site (an open redirect) through this parameter.
 */
const NAMES: [RegExp, string][] = [[/^\/save(?:[?#]|$)/, 'Save'], [/^\/pay(?:[?#]|$)/, 'Spend'], [/^\/(?:[?#]|$)/, 'Home'], [/^\/holdings(?:[?#]|$)/, 'Grow'], [/^\/protect(?:[?#]|$)/, 'Protect']]

/** The in-app path in `from`, or null when it is missing or is not one of this app's own screens. */
export function safeFrom(q: URLSearchParams): { to: string; name: string } | null {
  const raw = q.get('from')
  if (!raw || raw.length > 200 || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || /[\u0000-\u001f]/.test(raw)) return null
  const hit = NAMES.find(([re]) => re.test(raw))
  return hit ? { to: raw, name: hit[1] } : null
}

/** `?from=/save` or `&from=/save` for a link that carries the way back; empty when there is none. */
export const carry = (from: { to: string } | null, first = true): string => (from ? `${first ? '?' : '&'}from=${encodeURIComponent(from.to)}` : '')

// A draft in the middle of being written, kept for this tab only (sessionStorage), so that going Back to the form, or a
// reload, brings it back word for word. Nothing here is sent anywhere, and it is dropped once the instruction is signed,
// saved, discarded or the form cancelled. It holds what the person typed, never a credential.
const PREFIX = 'qed.compose.'
export interface StoredDraft { params: Record<string, unknown>; auth: Record<string, unknown>; accepted: string[]; savedId: string | null }
export function readDraft(key: string): StoredDraft | null {
  try { const s = sessionStorage.getItem(PREFIX + key); if (!s) return null; const d = JSON.parse(s) as StoredDraft; return d && typeof d === 'object' && d.params && typeof d.params === 'object' ? { params: d.params, auth: d.auth ?? {}, accepted: Array.isArray(d.accepted) ? d.accepted : [], savedId: typeof d.savedId === 'string' ? d.savedId : null } : null } catch { return null }
}
export function writeDraft(key: string, d: StoredDraft): void { try { sessionStorage.setItem(PREFIX + key, JSON.stringify(d)) } catch { /* private mode or full: the draft simply is not kept */ } }
export function dropDraft(key: string): void { try { sessionStorage.removeItem(PREFIX + key) } catch { /* nothing kept */ } }

const OWNER = 'qed.compose-owner'
/**
 * A kept draft belongs to one person acting in one workspace. Called each time the session is read, before any screen is
 * drawn from it: when the person or the workspace is not the one the kept drafts were written under (signed out, another
 * person signed in in this tab, another workspace chosen), every kept draft is dropped, so a form never restores what
 * someone else typed. `owner` is null when nobody is signed in. (Lead, 28 Nov 2026: the first version kept a draft under
 * the form's name alone, so the next person to sign in in the same tab was shown it.)
 */
export function keepDraftsFor(owner: string | null): void {
  try {
    if (sessionStorage.getItem(OWNER) === owner) return
    for (let i = sessionStorage.length - 1; i >= 0; i--) { const k = sessionStorage.key(i); if (k !== null && k.startsWith(PREFIX)) sessionStorage.removeItem(k) }
    if (owner === null) sessionStorage.removeItem(OWNER)
    else sessionStorage.setItem(OWNER, owner)
  } catch { /* private mode: nothing is kept, so nothing to drop */ }
}
