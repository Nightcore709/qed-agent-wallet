/**
 * R17 G-FORMS (rounds-14dec-o): what every form that asks a person for their own figure shares.
 *
 * - Suggest: a figure QED suggests is shown beside its field with a button to use it. It is never filled in.
 * - SubmitRefusal: a submit that cannot go ahead says why by its button (a void note, role="alert"), as well as beside each field.
 * - useRefusalFocus: when a submit is refused, focus moves to the first field that needs attention (WCAG 2.2 3.3.1, 3.3.3,
 *   2.4.3), so on a long form something visibly happens where the person is.
 *
 * A submit button is never disabled only because a field is empty: pressing it says what is missing, where, and moves there.
 */
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { Btn, Note } from './kit.tsx'

/**
 * "QED suggests ₹5,90,000. [Use it]" beside a field. Its name keeps the words seen ("Use it") and says what it uses ("Use it: QED's
 * figure for one run"), without repeating the field's label, so a label finds its field alone. Using it fills the field and puts
 * focus on it, so focus is never lost with the button that goes away.
 */
export function Suggest({ children, what, onUse }: { children: ReactNode; what: string; onUse: () => void }) {
  const ref = useRef<HTMLSpanElement>(null)
  const use = (): void => { const field = ref.current?.parentElement?.querySelector<HTMLElement>('input, select'); onUse(); field?.focus() }
  return <span ref={ref} className="hint suggest" data-testid="suggest">{children} <Btn small tone="quiet" aria-label={`Use it: ${what}`} onClick={use}>Use it</Btn></span>
}

/** The reason a submit was refused, said by its button, in the design system's refusal note (as Problem says a server's). */
export function SubmitRefusal({ children }: { children: ReactNode }) {
  return children ? <div className="submit-refusal" data-testid="submit-refusal"><Note tone="void">{children}</Note></div> : null
}

/** The first field inside `root` that needs attention: one marked invalid, or the first control of a group marked as needing an answer. */
export function firstNeed(root: ParentNode | null | undefined): HTMLElement | null {
  return root?.querySelector<HTMLElement>('[aria-invalid="true"], [data-need="true"] input:not([disabled]), [data-need="true"] select:not([disabled]), [data-need="true"] [tabindex="-1"]') ?? null
}

/**
 * Returns a ref for the form and `refuse()`: call it when a submit cannot go ahead, after setting the errors to show. Once those
 * errors are on screen, focus moves to the first field that needs attention.
 */
export function useRefusalFocus<T extends HTMLElement>(): [RefObject<T | null>, () => void] {
  const ref = useRef<T | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!attempt) return
    const el = firstNeed(ref.current)
    if (el) { el.focus(); el.scrollIntoView?.({ block: 'center' }) }
  }, [attempt])
  return [ref, useCallback(() => setAttempt((n) => n + 1), [])]
}

/** A list of what is missing, in a sentence: "Fill in the fund, how much each time and when it runs." */
export function missingSentence(words: string[]): string {
  if (!words.length) return ''
  const list = words.length === 1 ? words[0]! : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
  return `Nothing was sent. Fill in ${list}: ${words.length === 1 ? 'it is' : 'each is'} marked above.`
}
