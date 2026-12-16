/**
 * Who enforces a rule, said beside it (DESIGN.md "Meridian"; the owner's R11 criterion for the wallet: what the contract
 * itself refuses must be told apart from what QED's server checks and from what is only observed). Three marks, each a
 * word and an icon, never a colour alone:
 *
 *  - contract: the wallet's contract on the chain refuses anything outside the rule, whatever QED does;
 *  - qed:      QED's co-signer or vault service refuses to sign or to send; the chain itself does not know the rule;
 *  - seen:     a reading, from the chain or from the records; it stops nothing.
 *
 * A mark is a label. It is not a control and it authorises nothing: what enforces is the contract, or QED's service.
 * Styles: src/styles/screens/vault.css (`vt-by`, `vt-key`).
 */
import { Blocks, Eye } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { Seal } from './kit.tsx'

export type Enforcer = 'contract' | 'qed' | 'seen'

export const ENFORCER: Record<Enforcer, { short: string; long: string }> = {
  contract: { short: 'Contract enforces', long: 'The wallet\'s contract on the chain refuses anything outside it, whatever QED does.' },
  qed: { short: 'QED checks', long: 'QED\'s co-signer or vault service refuses to sign or send. The chain itself does not know this rule.' },
  seen: { short: 'Observed only', long: 'A reading, from the chain or the records. It stops nothing.' },
}

/** The mark: who enforces the rule it stands beside. */
export function EnforcedBy({ by, label }: { by: Enforcer; label?: string }) {
  return (
    <span className={`vt-by ${by}`}>
      {by === 'contract' ? <Blocks aria-hidden="true" /> : by === 'qed' ? <Seal /> : <Eye aria-hidden="true" />}
      {label ?? ENFORCER[by].short}
    </span>
  )
}

/** The three marks with what each means, said once where the marks are first used. */
export function EnforcementKey({ only }: { only?: Enforcer[] }) {
  const kinds: Enforcer[] = only ?? ['contract', 'qed', 'seen']
  return (
    <dl className="vt-key">
      {kinds.map((k) => <div key={k}><dt><EnforcedBy by={k} /></dt><dd>{ENFORCER[k].long}</dd></div>)}
    </dl>
  )
}

/**
 * A folded part of a page, drawn once it is opened: a native disclosure (keyboard and tap), so a long list or an
 * explanation does not lengthen the page for someone who has not asked for it. It is not a control, and it never holds a
 * warning that bears on the step beside it (that stays in the open, by the step).
 */
export function Fold({ summary, className, children, open: held, onOpen }: { summary: ReactNode; className?: string; children: ReactNode; /** Held by the page, when something else on it can open the fold. */ open?: boolean; onOpen?: (open: boolean) => void }) {
  const [own, setOwn] = useState(false)
  const open = held ?? own
  return (
    <details className={className} open={open} onToggle={(e) => { const o = e.currentTarget.open; if (o !== open) { setOwn(o); onOpen?.(o) } }}>
      <summary>{summary}</summary>
      {open ? children : null}
    </details>
  )
}

/** An explanation behind its own line: "How this works". */
export function How({ title = 'How this works', className, children }: { title?: string; className?: string; children: ReactNode }) {
  return <Fold className={`how${className ? ` ${className}` : ''}`} summary={title}><div className="how-b">{children}</div></Fold>
}
