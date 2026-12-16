/**
 * A new version of QED is ready (R17). The platform lane's service worker (public/sw.js, registered at the end of src/main.tsx)
 * raises the window event `qed:update-ready` when a new version is waiting; its `detail.apply()` lets the waiting worker take
 * over and reloads the page. This file keeps that offer and says when it may be shown: never while a passkey ceremony runs, a
 * sheet is open, or a field holds input a person typed that has not been sent, so a reload never cuts one short. It listens from
 * the moment the interface's code is read (App.tsx imports it before the page is drawn), so an event raised early is not lost.
 *
 * UX only: reloading loads the new interface; it changes nothing on the server and signs nothing.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'

type Apply = () => void
let pending: Apply | null = null
const said = new Set<() => void>()
const tell = (): void => { for (const f of said) f() }
const subscribe = (f: () => void): (() => void) => { said.add(f); return () => { said.delete(f) } }

/** "Not now": the offer is not made again in this tab (a version is offered once; a reload of the tab ends the choice). */
const LATER = 'qed-update-later'
const laterChosen = (): boolean => { try { return sessionStorage.getItem(LATER) === '1' } catch { return false } }

if (typeof window !== 'undefined') {
  window.addEventListener('qed:update-ready', (e) => {
    const apply = (e as CustomEvent<{ apply?: unknown } | null>).detail?.apply
    // the same waiting version may be told more than once (at registration, and as it installs): one offer is kept
    if (typeof apply === 'function') { pending = apply as Apply; tell() }
  })
}

/** Passkey ceremonies in progress (lib/passkey.ts marks each one it starts, and its end). */
let ceremonies = 0
export async function duringCeremony<T>(run: () => Promise<T>): Promise<T> {
  ceremonies++; tell()
  try { return await run() } finally { ceremonies--; tell() }
}

/** Fields a person has typed into or changed on this page, until the page leaves them or a form that holds them is sent. */
const edited = new Set<Element>()
const FIELD = 'input:not([type="hidden"]), textarea, select, [contenteditable="true"]'
if (typeof document !== 'undefined') {
  const note = (e: Event): void => { if (e.isTrusted && e.target instanceof Element && e.target.matches(FIELD)) { edited.add(e.target); tell() } }
  document.addEventListener('input', note, true)
  document.addEventListener('change', note, true)
  document.addEventListener('submit', (e) => { if (e.target instanceof Element) for (const el of [...edited]) if (e.target.contains(el)) edited.delete(el); tell() }, true)
}
function unsaved(): boolean {
  for (const el of [...edited]) {
    const left = !el.isConnected
    // a text field emptied again holds nothing to lose; a choice made in a list or a box counts until the page leaves it
    const empty = (el instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'color'].includes(el.type) || el instanceof HTMLTextAreaElement) && (el as HTMLInputElement).value.trim() === ''
    if (left || empty) edited.delete(el)
  }
  return edited.size > 0
}
/** Something a reload would cut short: a passkey ceremony, an open sheet (a signing step may be under way), unsent input. */
export function busyNow(): boolean {
  if (ceremonies > 0) return true
  if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) return true
  return unsaved()
}

/** The offer, for the one line that makes it: shown when a version waits, the person has not said "Not now", and nothing is cut short. */
export function useUpdateOffer(): { show: boolean; apply: () => void; later: () => void } {
  const ready = useSyncExternalStore(subscribe, () => pending, () => null)
  const [later, setLater] = useState(laterChosen)
  const [busy, setBusy] = useState(busyNow)
  // while a version waits, look again now and then: a field leaves the page, or a sheet closes, without any event this file hears
  useEffect(() => {
    if (!ready || later) return undefined
    const look = (): void => setBusy(busyNow())
    look()
    const off = subscribe(look)
    const t = setInterval(look, 1500)
    return () => { off(); clearInterval(t) }
  }, [ready, later])
  return {
    show: !!ready && !later && !busy,
    apply: () => { if (!busyNow()) pending?.() },
    later: () => { try { sessionStorage.setItem(LATER, '1') } catch { /* private window: this page only */ } setLater(true) },
  }
}
