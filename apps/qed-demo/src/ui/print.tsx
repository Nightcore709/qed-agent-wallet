/**
 * R17 round J, J-FEAT: a statement or a receipt a person can print, or keep as a PDF with the browser's own "Save as PDF"
 * (one of the print dialog's printers). Nothing leaves the browser and nothing in QED changes.
 *
 * Paper is light. While a page that carries a print note prints (its button, or the browser's own Print), it is drawn in the
 * day theme whatever the screen's, so its ink is dark on white, and the theme the person chose (or the system's, when they
 * chose none) comes back when the dialog closes. The printed page opens, above its own heading, with the kind of money in the
 * server's words (useMoneyWords: "Paper money", "Test money", nothing in live) and when it was printed, because the top bar
 * that says the kind of money on screen is not printed. What is for the screen only (bars, menus, the period chooser,
 * buttons) is left out by the print stylesheet (styles/shell.css and styles/screens/print.css).
 */
import { Printer } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { fmt } from '../lib/core.ts'
import { Btn } from './kit.tsx'
import { useMoneyWords } from './money-mode.tsx'

/** The page's root as printing reads it: its theme attribute (data-theme), absent when the system's theme is followed, and
 *  the mark that it is printing (data-printing). */
export interface ThemeRoot { dataset: { theme?: string; printing?: string } }

/**
 * Before printing: the day theme, and the mark that the page is printing, under which nothing transitions or animates
 * (styles/screens/print.css). R17 J-FIX-D: under reduced motion every change is a .01 ms transition (styles/base.css), and the
 * browser draws the paper at once after beforeprint, so without the mark the night theme's light ink was still drawn on paper.
 * Returns what puts back the theme that was there, or none (the system's again), and clears the mark.
 */
export function enterPrint(root: ThemeRoot): () => void {
  const had = root.dataset.theme
  root.dataset.printing = ''
  root.dataset.theme = 'light'
  return () => { if (had === undefined) delete root.dataset.theme; else root.dataset.theme = had; delete root.dataset.printing }
}

/** The line a printed page opens with, above its heading: the kind of money where the server names one, and when it was printed. */
export function printNoteWords(money: string | null, printedAt: string): string {
  return [money, `Printed from QED on ${printedAt}`].filter(Boolean).join(' · ')
}

/** One restore at a time, whichever print note took it (a page has one; a second would find the day theme already set). */
let restoreTheme: (() => void) | null = null

/** The printed page's first line, not drawn on screen; while it is on the page, printing draws the day theme. */
export function PrintNote(): ReactNode {
  const money = useMoneyWords()
  const [at, setAt] = useState(() => Date.now())
  useEffect(() => {
    const before = (): void => {
      if (!restoreTheme) restoreTheme = enterPrint(document.documentElement)
      flushSync(() => setAt(Date.now())) // the time on the paper is the time it was printed
    }
    const after = (): void => { restoreTheme?.(); restoreTheme = null }
    window.addEventListener('beforeprint', before)
    window.addEventListener('afterprint', after)
    return () => { window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after); after() }
  }, [])
  return <p className="print-note">{printNoteWords(money, fmt.full(at))}</p>
}

/** The button's words, which a page that prints only part of itself on the browser's own Print names. */
export const PRINT_WORDS = 'Print or save as PDF'

/**
 * Opens the browser's print dialog, where "Save as PDF" is one of the printers. A page that must read more before it prints
 * (the bank statement reads every line of its period first) passes `onPrint`, which opens the dialog once the page is ready,
 * and `busy` while it reads.
 */
export function PrintButton({ small, disabled, busy, onPrint }: { small?: boolean; disabled?: boolean; busy?: boolean; onPrint?: () => void }): ReactNode {
  return <Btn small={small} disabled={disabled} busy={busy} onClick={onPrint ?? (() => window.print())}><Printer aria-hidden="true" />{PRINT_WORDS}</Btn>
}
