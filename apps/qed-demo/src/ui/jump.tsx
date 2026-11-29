/**
 * Shortcuts to the parts of one long page (R15: Save's Overview, Goals, Currencies and what-if; Spend's Pay, Bills,
 * Subscriptions, Abroad and Let QED shop for you). Every part stays on the page and in the reading order; a shortcut only
 * takes the eyes and the keyboard focus to a part's heading. It adds no history entry (the Back button leaves the page, not
 * the last shortcut), drops nothing the person has typed, and moves focus to the part so that the next Tab is inside it
 * and a screen reader announces where it is. It is a link, so it also works with scripts off and when opened in a new tab.
 */
import { useEffect, useState } from 'react'

export interface JumpItem { id: string; label: string }

export function JumpNav({ label, items, className }: { label: string; items: JumpItem[]; className?: string }) {
  const [here, setHere] = useState<string | null>(null)
  // which part is at the top of the window: it is marked as the current one (aria-current), not by colour alone
  useEffect(() => {
    const els = items.map((i) => document.getElementById(i.id)).filter((e): e is HTMLElement => !!e)
    if (!els.length || typeof IntersectionObserver === 'undefined') return
    const seen = new Map<string, number>()
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) seen.set(e.target.id, e.isIntersecting ? e.boundingClientRect.top : Infinity)
      const live = [...seen.entries()].filter(([, t]) => t !== Infinity).sort((a, b) => a[1] - b[1])
      setHere(live[0]?.[0] ?? null)
    }, { rootMargin: '-96px 0px -55% 0px' })
    els.forEach((e) => io.observe(e))
    return () => io.disconnect()
  }, [items])
  const go = (e: React.MouseEvent<HTMLAnchorElement>, id: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
    const el = document.getElementById(id)
    if (!el) return
    e.preventDefault()
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' })
    const target = el.querySelector<HTMLElement>('h2, h3') ?? el
    if (!target.hasAttribute('tabindex')) target.tabIndex = -1
    target.focus({ preventScroll: true })
    setHere(id)
  }
  return (
    <nav className={`jump ${className ?? ''}`} aria-label={label}>
      <ul>{items.map((i) => <li key={i.id}><a href={`#${i.id}`} aria-current={here === i.id ? 'location' : undefined} onClick={(e) => go(e, i.id)}>{i.label}</a></li>)}</ul>
    </nav>
  )
}
