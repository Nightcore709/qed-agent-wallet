/**
 * R17 J-NAV: the browser's title names the page (WCAG 2.2 2.4.2, Page Titled). It was "QED" on every page, so a tab, the history
 * list and a screen reader's page announcement could not tell Spend from Security.
 *
 * A page a menu leads to is named as that menu names it (the dock, a section's tabs, the account menu, the More page), so the
 * title, the menu and the page agree. Any other page (an instruction, a step of set-up) is named by the first sentence of its
 * main heading, once the page has drawn it; until then the title is "QED".
 *
 * R17 J-FIX-A: a record, its dispute pack and a receipt are named without the payee or the amount their headings carry ("Paid
 * BESCOM Electricity ₹2,450.00"), because a tab, the history list and the file name of a page saved as a PDF are seen by others:
 * "Record", "Dispute pack", and a receipt by its number ("Receipt no. 12").
 */
import { useEffect } from 'react'

/** Signed out, during set-up (the address is "/", the step's heading names it), or in the household's shell. */
export type TitleState = 'out' | 'setup' | 'in'

const SUFFIX = ' – QED'
/** The name each menu gives a page, in the shell. */
const NAMED: Record<string, string> = {
  '/': 'Home', '/pay': 'Spend', '/save': 'Save', '/holdings': 'Grow', '/earn': 'Earn', '/protect': 'Protect', '/activity': 'Activity',
  '/ask': 'Ask QED', '/more': 'More',
  '/instructions': 'Your rules', '/security': 'Security and recovery', '/your-data': 'Your data', '/vault': 'Blockchain wallet',
  '/safeguards': 'Safeguards', '/notifications': 'Notifications',
  '/passbook': 'Statement', '/tax': 'Tax statement', '/evidence': 'Proof', '/judge': 'How QED decides',
  '/accounts': 'My accounts', '/accounts/cards': 'Cards',
  '/business': 'Business and advanced', '/workspace': 'Members and signing', '/workspace/desk': 'Institutional desk',
  '/business/services': 'Services QED can buy', '/settle': 'Settle up',
  '/help': 'Help', '/about': 'About this version', '/readiness': 'The path to real money',
}

/** The title fixed by the address alone, or null where the page's heading names it. */
function named(path: string, state: TitleState): string | null {
  const p = path.split(/[?#]/)[0] || '/'
  if (state === 'out') return p === '/' ? 'QED: money that moves only with proof' : p === '/judge' ? `How QED decides${SUFFIX}` : null
  if (state === 'setup') return null
  if (/^\/record\/[^/]+\/pack$/.test(p)) return `Dispute pack${SUFFIX}`
  if (p.startsWith('/record/')) return `Record${SUFFIX}`
  return NAMED[p] ? `${NAMED[p]}${SUFFIX}` : null
}

/** Words whose full stop ends no sentence ("Receipt no. 12", "Rs. 500", "e.g. a card's"), in small letters. */
const ABBREVIATIONS = new Set(['no', 'nos', 'rs', 'mr', 'mrs', 'ms', 'dr', 'st', 'vs', 'etc', 'e.g', 'i.e', 'approx', 'ref'])

/**
 * The first sentence of a heading, in one line, without its closing stop ("Grow. Your investments…" is "Grow"; the point in
 * "₹2,450.00" and an abbreviation's full stop, as in "Receipt no. 12", end nothing). No look-behind: this is in the first file
 * every browser loads, and Safari before 16.4 cannot read one.
 */
function firstSentence(heading: string | null | undefined): string {
  const line = (heading ?? '').replace(/\s+/g, ' ').trim()
  const stop = /[.?!]+(?= |$)/g
  let end = line.length
  for (let m = stop.exec(line); m; m = stop.exec(line)) {
    const word = (line.slice(0, m.index).match(/\S+$/)?.[0] ?? '').toLowerCase()
    if (m[0] === '.' && ABBREVIATIONS.has(word)) continue
    end = m.index
    break
  }
  return line.slice(0, end).replace(/[.?!]+$/, '').slice(0, 80).trim()
}

export function pageTitle(path: string, heading: string | null | undefined, state: TitleState): string {
  const fixed = named(path, state)
  if (fixed) return fixed
  const h = firstSentence(heading)
  // a receipt by its number only: its heading is "Receipt no. 12"; anything else there is never put in the title
  if (state === 'in' && (path.split(/[?#]/)[0] ?? '').startsWith('/receipts/')) return `${/^Receipt no\. \d+$/.test(h) ? h : 'Receipt'}${SUFFIX}`
  return h ? `${h}${SUFFIX}` : 'QED'
}

/**
 * Keeps document.title on the page shown. A page named by its address is titled at once; one named by its heading is titled when
 * the heading is drawn and again if it changes (a page draws its heading from its data), read once a frame at most.
 */
export function usePageTitle(path: string, state: TitleState): void {
  useEffect(() => {
    const read = (): string => pageTitle(path, (document.querySelector('main h1') ?? document.querySelector('h1'))?.textContent, state)
    const apply = (): void => { const next = read(); if (document.title !== next) document.title = next }
    apply()
    if (named(path, state)) return undefined
    let frame = 0
    const mo = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; apply() }) })
    mo.observe(document.body, { childList: true, subtree: true, characterData: true })
    return () => { mo.disconnect(); cancelAnimationFrame(frame) }
  }, [path, state])
}
