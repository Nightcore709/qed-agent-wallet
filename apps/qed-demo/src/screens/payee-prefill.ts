/**
 * R17 round J, J-FEAT: a search on Spend that finds no payee leads to adding one. "Add “Ravi Kumar” as a payee" opens the
 * form with what was typed already in it: as the payment address when it is one (one word with an @ inside it), otherwise as
 * the name. Nothing is saved until the person completes the form and its checks (the paper bank's name check and the
 * look-alike check, src/screens/Pay.tsx AddPayee): this only saves typing the same words twice.
 */

/** What the form for adding a payee starts with. */
export interface PayeePrefill { name: string; handle: string }

/** The form's start from a search that found no payee, each part within its field's length; null for a search of spaces. */
export function prefillFromSearch(typed: string): PayeePrefill | null {
  const t = typed.trim().replace(/\s+/g, ' ')
  if (!t) return null
  return /^[^\s@]+@[^\s@]+$/.test(t) ? { name: '', handle: t.slice(0, 80) } : { name: t.slice(0, 60), handle: '' }
}
