/**
 * R17 H-DEMO5 (DELTA-H2 N-01): inside the example household no screen says a passkey is needed or missing. The example approves
 * its payments, orders and rules with one tap (src/ui/instrument.tsx, "or, in one step, … in the example"), recorded on the
 * receipt as the example's (server/approval-proof.ts). Each screen says so in one short plain line inside the example; an own
 * account's words are unchanged.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EXAMPLE_APPROVES } from '../ui/example-exit.tsx'

const read = (f: string): string => readFileSync(join(import.meta.dirname, f), 'utf8')

describe('N-01: the example never says a passkey is needed or missing', () => {
  it('the one line every screen uses says how the example approves, short and plain', () => {
    expect(EXAMPLE_APPROVES).toBe("The example approves with one tap, recorded as the example's.")
  })
  it("Home: the protection list names the example's approval, never 'Nothing can be approved without it'", () => {
    const s = read('Home.tsx')
    expect(s).toContain("<SheetRow name={example ? 'Approval' : 'Passkey'} what={example ? EXAMPLE_APPROVES : session.hasPasskey ?")
    expect(s).toContain("value={example ? 'One tap' : session.hasPasskey ? 'On' : 'Not added'} quiet={!example && !session.hasPasskey} />")
    expect(s).toContain("'Nothing can be approved without it'") // an own account without a passkey: unchanged
  })
  it("Spend: the heading line and the line beside the button say the example's approval inside an example", () => {
    const s = read('Pay.tsx')
    expect(s).toContain("{example ? `Pay in five steps. ${EXAMPLE_APPROVES}` : 'Pay in five steps. Your passkey signs exactly the figures you settle.'}")
    expect(s).toContain("<p className=\"pay-quiet\">{inExample(session) ? EXAMPLE_APPROVES : 'Your passkey signs exactly these figures.'}</p>")
  })
  it("Save's composer: nothing acts until it is signed; inside an example, with one tap", () => {
    const s = read('Compose.tsx')
    expect(s).toContain(": example ? `Nothing can act until you sign it. ${EXAMPLE_APPROVES}` : 'Nothing can act until you sign it with your passkey.'}")
  })
  it("Grow's ticket: nothing is sent until the estimate is approved; inside an example, with one tap", () => {
    const s = read('Holdings.tsx')
    expect(s).toContain("{example ? `Nothing is sent until you approve the estimate. ${EXAMPLE_APPROVES}` : 'Nothing is sent until you approve the estimate with your passkey.'}")
  })
  it("Protect: 'You approve' says the example's approval inside an example", () => {
    const s = read('Protect.tsx')
    expect(s).toContain("does: example ? `${EXAMPLE_APPROVES} Ask only suggests.` : 'Your passkey signs the exact terms shown. Ask only suggests.'")
  })
})

describe("H-13b, H-14: the top bar's label and the account menu", () => {
  const app = readFileSync(join(import.meta.dirname, '..', 'app', 'App.tsx'), 'utf8')
  const css = readFileSync(join(import.meta.dirname, '..', 'styles', 'components.css'), 'utf8')
  it("inside the example the top bar shows a clean, whole label, never the example's generated handle", () => {
    expect(app).toContain("const example = inExample(session) // R17 H-DEMO5 (H-13b)")
    expect(app).toContain("const where = example ? 'On paper money' : session.workspace?.kind === 'business'")
    expect(app).toContain("<span className=\"account-who\"><b>{example ? 'Example' : name}</b> <small>{example ? 'household' : where}</small></span>")
  })
  it('the account menu is opaque in both themes: an opaque surface under its gloss, as a sheet is', () => {
    const rule = /\.menu-pop \{[^}]*\}/.exec(css)?.[0] ?? ''
    expect(rule).toContain('background: linear-gradient(160deg, var(--gloss), transparent 30%), linear-gradient(var(--pane-3), var(--pane-3)), var(--sheet);')
  })
})

describe('H-07: Security inside the example shows only what applies to the example', () => {
  const s = read('Security.tsx')
  it('no recovery codes, recovery contact, wallet signers or Google sign-in are offered to an example', () => {
    expect(s).toContain('{example ? null : <section data-col="2" className="pg-sec" id="recovery-and-signers" aria-labelledby="rs-h">')
    expect(s).toContain('{!example && (s.email.address || s.google.enabled) ? (')
  })
  it("'If something is wrong' offers an example only what it can do: end every session", () => {
    expect(s).toContain('{example ? null : <li><a className="btn sm" href="#passkeys">Suspend a passkey</a>')
    expect(s).toContain('{example ? null : <li><a className="btn sm" href="#sign-in">Change your password</a>')
    expect(s).toContain('{example ? null : <How title="What to do, case by case">')
  })
  it("'Approving payments' says how the example approves, never 'One of your passkeys approves' to an example", () => {
    expect(s).toContain("lead={example ? `${EXAMPLE_APPROVES} Your own account approves with its passkey.` : 'One of your passkeys approves, signing the exact terms you are shown. Signing in alone approves nothing.'}")
    expect(s).toContain("<dt>What approves</dt><dd>{example ? \"In the example, one tap on the exact terms you are shown, recorded on the receipt as the example's. On your own account, one of your passkeys.\" : ")
    expect(s).toContain('{example ? null : <div><dt>What a password can do</dt>') // "so only a passkey signs in" is not true of an example
  })
})

describe('H-09, N-04: ending the example asks once, says what happens, and the first screen after says it has ended', () => {
  const ex = readFileSync(join(import.meta.dirname, '..', 'ui', 'example.tsx'), 'utf8')
  const app = readFileSync(join(import.meta.dirname, '..', 'app', 'App.tsx'), 'utf8')
  it('says what happens, from server/example-account.ts: it closes for good; never "is removed"', () => {
    expect(ex).toContain('Nothing to type; it closes for good after two hours.')
    expect(ex).toContain('it changes nothing outside itself and closes for good {')
    expect(ex).not.toMatch(/is removed|it is removed/)
  })
  it('"End the example" asks once before ending; keeping it is one tap', () => {
    expect(ex).toContain("onClick={() => setAsking(true)}>End the example</button>")
    expect(ex).toContain('End the example now? It closes for good; nothing in it runs again.')
    expect(ex).toContain("onClick={() => void leave.run('/?ended=example')}>End it</button>")
    expect(ex).toContain('onClick={() => setAsking(false)}>Keep it</button>')
  })
  it('the first screen after says in one line that the example has ended', () => {
    expect(ex).toContain("query.get('ended') === 'example'")
    expect(ex).toContain('The example has ended. It closed for good; nothing in it runs again.')
    expect(app).toContain('<ExampleEnded />')
  })
})

describe('H-10: the path to real money and the judges\' page are one step from Home or More, in the example and out of it', () => {
  it('Home links to both from its protection panel', () => {
    const s = read('Home.tsx')
    expect(s).toContain('<p className="small hm-more-line"><Link to="/readiness">The path to real money</Link> · <Link to="/judge">How QED decides</Link></p>')
  })
  it('More lists both', () => {
    const app = readFileSync(join(import.meta.dirname, '..', 'app', 'App.tsx'), 'utf8')
    expect(app).toContain("['/readiness', 'The path to real money', 'What runs today, and the steps that open real money', ArrowUpRight],")
    expect(app).toContain("['/judge', 'How QED decides', 'One decision followed end to end, with its proof', ReceiptText],")
  })
})

describe("N-03: Home's money figure is never blank", () => {
  it('the Free to use figure is drawn at once, with no fade from nothing (base.css [data-resolve] starts at opacity 0 after a delay)', () => {
    const s = read('Home.tsx')
    expect(s).toContain('<p className={`hm-hero ${lq.short > 0 ? \'short\' : \'\'}`}><Rupees paise={lq.short > 0 ? lq.short : free} /></p>')
  })
})

describe('H-13e: setup says why "Use the example figures" waits', () => {
  it('until a currency is chosen, the line beside the button says to choose one first', () => {
    const app = readFileSync(join(import.meta.dirname, '..', 'app', 'App.tsx'), 'utf8')
    expect(app).toContain("Start from an example household's figures and change any of them.{example ? '' : ' Choose your currency first: the figures come in it.'}</p>")
  })
})

describe('Security in the example: "Signing in" says how the example signs in', () => {
  it('never "With nothing yet" for an example: it signs in with one tap', () => {
    expect(read('Security.tsx')).toContain("<PartHead id=\"sy-in-h\" title=\"Signing in\" aside={example ? 'With one tap, as the example' : `With ${")
  })
})
