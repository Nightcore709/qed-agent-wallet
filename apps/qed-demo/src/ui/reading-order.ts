/**
 * Where two blocks swap places between one column and two, their order in the document follows the layout (WCAG 2.4.3 Focus
 * Order): Tab goes where a sighted person reads, with no tabindex. Used by Save's first row: on one column the figure, what
 * it pays for, then what it allows for; on two columns the figure and what it allows for (left), then what it pays for (right).
 * Each child names itself with data-ro; the hook moves only children that are out of place, and never one that holds the
 * keyboard's focus (it is moved on a later pass).
 */
import { useLayoutEffect, useRef } from 'react'

export function useReadingOrder<T extends HTMLElement>(wideQuery: string, wide: string[], narrow: string[]) {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const mq = window.matchMedia(wideQuery)
    const apply = () => {
      const want = (mq.matches ? wide : narrow).map((k) => el.querySelector<HTMLElement>(`:scope > [data-ro="${k}"]`)).filter((c): c is HTMLElement => !!c)
      want.forEach((c, i) => {
        const at = el.children[i]
        if (at === c || c.contains(document.activeElement)) return
        el.insertBefore(c, at ?? null)
      })
    }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  })
  return ref
}
