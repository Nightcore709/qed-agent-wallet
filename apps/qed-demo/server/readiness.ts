/**
 * Readiness (R7-088, R7-098): what this build is, what it derives from, and why it is not ready for real money.
 *
 *   Build       the git revision the running code was started from, and whether its files differ from that revision.
 *   Release     the approved release this build's vault contracts and engines are copied from (chain/VENDORED.json).
 *   Blockers    every open risk of severity Critical or High in the risk register (docs/shared/RISK_REGISTER.md; the
 *               last row for an id is its standing, since the register is append-only), every evidence run on record
 *               with a failing step, every requirement of the register (register/r7.json) that is not met, and the
 *               standing facts that make it a test build. Medium and low risks are listed and do not block.
 *
 * The view never says "ready" while any blocker remains, and this build always has the standing ones: it runs on a
 * local test chain with valueless tokens and paper venues, and no one outside this work has reviewed it. The files are
 * read when asked, so the view follows the records as they change; a build without them says so.
 *
 * Since R17 H-CLEAR (the owner's final push, 14 Dec) this whole view is the operator's (GET /api/ops/readiness); a person
 * reads personReadiness() below: the path to real money, with no count and no blocker. The words below on plain words
 * still bind the operator's view.
 *
 * The page is read by the person using QED, while the registers are the team's working records, so the view never
 * passes on a register's own words (finish review, 23 Nov: the page printed a credential incident and the team's
 * deadlines). Each open risk is said in plain words written for it here (PLAIN), grouped by area, with its register id
 * one step down. An entry about the team's own operations (its accounts, credentials and keys, incidents, deployment,
 * billing, tools, documents and deadlines: OPERATIONS) is never shown, only counted, and so are the requirements of the
 * team's own working method. A risk with no plain words yet is counted, never quoted, and still blocks when it is
 * critical or high; a test fails until it is placed.
 */
import { deploymentSummary } from './deployment.ts'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homeContextFaults } from './home-currency.ts'
import { driftWords, PROTECTIVE_TABLE_VERSION, recordedDrift } from './protective-table.ts' // R17 EXCHANGE (decision 9)

const APP = join(import.meta.dirname, '..')
const ROOT = join(APP, '..', '..')

export type Severity = 'Critical' | 'High' | 'Medium' | 'Low' | 'Unknown'
export interface Risk { id: string; title: string; severity: Severity; severityText: string; status: string; open: boolean; updated: boolean }
export interface Blocker { kind: 'standing' | 'risk' | 'evidence' | 'requirement'; id: string; title: string; detail: string; severity: Severity; area?: string }
const ORDER: Severity[] = ['Critical', 'High', 'Medium', 'Low', 'Unknown']
const blocks = (s: Severity): boolean => s === 'Critical' || s === 'High'

/** "High (time-bound)", "High for any real-money path", "Med" and "High within the model" all have a severity first. */
export function severityOf(text: string): Severity {
  const t = text.trim().toLowerCase()
  if (t.startsWith('critical')) return 'Critical'
  if (t.startsWith('high')) return 'High'
  if (t.startsWith('med')) return 'Medium'
  if (t.startsWith('low')) return 'Low'
  return 'Unknown'
}
/** A risk stays open unless its standing starts with closed, fixed, retired, resolved, superseded, withdrawn or mitigated (not "partly"). */
export function isOpen(status: string): boolean {
  const s = status.trim().toLowerCase()
  if (/^(closed|fixed|retired|resolved|superseded|withdrawn|mitigated)\b/.test(s) && !/\bpartly\b|\bin part\b/.test(s)) return false
  return true
}

/** A cell an update leaves as it was: empty, a dash, or "n/a". */
const UNCHANGED = /^(|—|–|-|n\/a)$/i
/**
 * The risk register's rows, one per id, each at its latest standing. A later row for an id updates it, however it is
 * marked ("| RISK-034 (update, 20 Nov) | … |", or "| RISK-053 | (Update, 22 Nov) … |"): its severity and status replace
 * the earlier ones, and the title stays the original's. An update whose severity is a dash keeps the severity, and one
 * whose status is a dash or a note on wording ("Superseding note") keeps the standing.
 */
export function parseRisks(md: string): Risk[] {
  const byId = new Map<string, Risk>()
  for (const line of md.split('\n')) {
    const m = /^\|\s*(RISK-\d{3})(\s*\([^)]*\))?\s*\|([^|]*)\|([^|]*)\|([^|]*)\|/.exec(line)
    if (!m) continue
    const [, id, , title, sev, status] = m as unknown as [string, string, string | undefined, string, string, string]
    const was = byId.get(id)
    const severityText = was && UNCHANGED.test(sev.trim()) ? was.severityText : sev.trim()
    const standing = was && (UNCHANGED.test(status.trim()) || /^superseding note\b/i.test(status.trim())) ? was.status : status.trim()
    byId.set(id, { id, title: was ? was.title : title.trim(), severity: severityOf(severityText), severityText, status: standing, open: isOpen(standing), updated: !!was })
  }
  return [...byId.values()]
}

// ------------------------------------------------------------------------------------------------ risks, in plain words

type Area = 'signing' | 'protection' | 'running' | 'wallet' | 'checking' | 'law' | 'privacy' | 'records' | 'build'
/** The areas, in the order the page shows them. */
const AREAS: [Area, string][] = [
  ['signing', 'Signing and who can act'], ['protection', 'What the protections promise'], ['running', 'When QED cannot act'],
  ['wallet', 'The blockchain wallet\'s earned limits'], ['checking', 'How it was checked'], ['law', 'Payments, law and licences'],
  ['privacy', 'Privacy and Ask'], ['records', 'Records and statements'], ['build', 'What this build is'],
]
/**
 * Each open risk that bears on the product, said for the person using it: what can go wrong, without the register's
 * references (decisions, evidence ids, documents, experiments, commits). Written from the register's latest row for the
 * id; when a risk's standing changes, its sentence is checked against the new row.
 */
const PLAIN: Record<string, [Area, string]> = {
  'RISK-005': ['build', 'It runs on a local test chain, and the wallet service signs in software on one computer: no secure hardware protects it, and nothing has been audited.'],
  'RISK-006': ['protection', 'The best-price check covers only simple pools and the venues you name, and does not catch front-running smaller than 1%.'],
  'RISK-014': ['protection', 'A move QED shows as safe can still be wrong when its picture of an instrument or of the household\'s money is wrong.'],
  'RISK-015': ['protection', 'The floor can be broken by a price gap larger than the limits assume, by QED not running when it has to act, or by manipulated prices.'],
  'RISK-018': ['protection', 'Debits that others can take on their own, such as mandates and card captures, can take the account below the floor; QED cannot stop them.'],
  'RISK-019': ['running', 'If a broker login lapses or a broker is down, QED cannot sell to keep you above the floor.'],
  'RISK-020': ['law', 'Suggesting or automating investment moves may need registration as an adviser or an algorithm provider in India and the US; none is held.'],
  'RISK-021': ['checking', 'The evidence that the floor holds comes from models written alongside the code, so a mistake they share would not show.'],
  'RISK-022': ['checking', 'The checker that approves a plan shares its author, its figures and its test cases with the planner that makes it.'],
  'RISK-023': ['signing', 'A compromised device or page could show you one thing while your passkey signs another; nothing outside the page confirms what you sign.'],
  'RISK-024': ['running', 'An exchange that switched off the agent\'s trading would also stop QED\'s protective selling.'],
  'RISK-025': ['protection', 'The worst case leaves out the tax due on gains and on selling, so it overstates what a taxable owner would keep.'],
  'RISK-026': ['protection', 'Words such as "protection" and "certified" can be read as guarantees, and they are not.'],
  'RISK-029': ['law', 'In India no verified way lets QED pay a card, rent or your own account without your approval each time, apart from bills up to ₹5,000 through UPI Circle.'],
  'RISK-031': ['protection', 'For households with little cash, QED can rarely find a move it can show to be safe.'],
  'RISK-032': ['checking', 'Some readings of loans and deposits are shared by both independent checkers, so checking one against the other cannot catch them.'],
  'RISK-034': ['protection', 'In the research model behind the limits, an agent can still move value out without it counting against its limit, through debts it creates or trades with a pool that colludes.'],
  'RISK-036': ['protection', 'A safety certificate worked out for figures that differ from the household\'s real money is false for that household.'],
  'RISK-037': ['protection', 'Some limits behind the worst case, such as 25% for an index fund and 15% for gold, have no calibration behind them.'],
  'RISK-038': ['running', 'A lapsed broker login can hold up every instruction, bills included, not only those that use that broker.'],
  'RISK-041': ['signing', 'An account that signs in with a password alone has no second factor, and the password cannot be changed here.'],
  'RISK-042': ['protection', 'What must stay in the bank covers only payments on record, for today and the next 149 days; a payment that comes into view later can raise it, and a run can then be refused. The floor is a separate check: the worst case shown counts what is due in the next 30 days, and decisions also count what is on record after that, inside the same 150 days.'],
  'RISK-043': ['running', 'QED runs on this QED installation: while it sleeps nothing runs, and what fell due is recorded as missed, never done late.'],
  // how far attacks through Ask have been tried against a real model is said once, under RISK-099
  'RISK-044': ['privacy', 'When you use Ask, a model sees a summary of your position.'],
  'RISK-046': ['law', 'The market data here may be used for the owner\'s own review only; showing it publicly would need each provider\'s permission.'],
  'RISK-048': ['wallet', 'On the blockchain wallet, a payment after a conversion of more than 10 test rupees is refused by the allowance rule it inherits.'],
  'RISK-049': ['protection', 'Where households share one trading pool, money flowing through it can take one of them below its floor even within the limits assumed.'],
  'RISK-050': ['checking', 'Tests passed while five faults in authority and safety were present; a reviewer from outside would be expected to find more.'],
  'RISK-051': ['records', 'Money you record by hand is not recognised as salary, so a salary recorded that way still counts as outstanding.'],
  'RISK-052': ['checking', 'The figures on each screen are checked by reading them, not by a test of each figure, and wrong figures have got through before.'],
  'RISK-053': ['signing', 'A stolen passkey can sign for the blockchain wallet until its removal takes effect, and if every device is lost and the recovery code stolen, no one can stop a recovery.'],
  'RISK-054': ['signing', 'In a shared workspace the chain enforces only the number of signatures set when the wallet was set up; a higher number asked for large amounts is checked by QED alone.'],
  'RISK-056': ['wallet', 'Two people paying each other through the escrow could each raise the other\'s earned limit.'],
  'RISK-057': ['wallet', 'Earned limits assume QED knows every address of every member; money sent back from an address it does not know could count as earned.'],
  'RISK-058': ['wallet', 'On the shared test chain, one participant can move the test market\'s prices far enough to stop every workspace\'s conversions.'],
  'RISK-066': ['records', 'You cannot export a statement yet, and Activity shows at most 300 actions.'],
  'RISK-068': ['signing', 'For five minutes after a passkey sign-in, a new passkey can be added without asking again, so a script running in the page then could add its own.'],
  'RISK-070': ['privacy', 'In a shared workspace every member can read a signed document\'s terms, including the reasons a model gave when it proposed them.'],
  'RISK-071': ['privacy', 'Typing a handle can confirm that an account with a wallet exists, and adding a member shows their name without asking them.'],
  'RISK-075': ['signing', 'A program holding your session could confirm a look-alike payee without showing you the warning, and proposals waiting for an adviser are stuck if that setting is turned off.'],
  'RISK-076': ['signing', 'A password can be phished, and on an account with no passkey yet it is the only key: whoever holds it could add the first passkey. Work prepared in a password session now says so where your passkey signs.'],
  'RISK-079': ['law', 'A link to a real bank that worked by using your bank login would make everything done through it count as your own instruction, mistakes included, under the banks\' terms and the law. QED holds no bank login, and none is planned.'],
  'RISK-084': ['wallet', 'Money the blockchain wallet earns through its escrow stays in the wallet: it does not reach your bank account\'s records, the split instruction never acts on it, and Home\'s figures leave it out.'],
  'RISK-086': ['build', 'On a slow phone some screens show their figures a little after their heading: Spend, Save, Grow and Protect took up to three seconds in a lab test.'],
  'RISK-087': ['protection', 'Payments that can be taken back after they settle, such as card charges and some bank returns, are not modelled yet: a reversal could take money that a reserve or an earned limit counted on.'],
  'RISK-088': ['protection', 'How far a holding could fall is measured from past prices. Real losses have reached two to three times such figures, so they are not a worst case.'],
  'RISK-089': ['running', 'If two copies of QED\'s engine were started on the same records, both could act; and a wallet request that times out is shown as not running, which invites pressing again.'],
  'RISK-091': ['build', 'Another program or another user account on the computer that runs QED, or a browser started with its port block lifted, can still reach the local test chain without a credential. Web pages in Chrome cannot; other browsers were not tried.'],
  'RISK-092': ['protection', 'Whoever funds a bounty must trust the judge they name: the bounty board has no way to give funds back, so a dishonest or absent judge means the funds are lost. Here they are valueless test tokens.'],
  'RISK-093': ['law', 'The tax collected when money is sent abroad is worked out from QED\'s reading of the Income-tax Act 2025 as amended in 2026 (2% for education or medical costs, 20% otherwise, above ₹10 lakh, from 1 April 2026), and none is worked out before that date. A misreading or a later amendment would show the wrong tax; it is a model, not tax advice.'],
  'RISK-094': ['law', 'Some rules here are not verified, or are modelled, because their source could not be read or gives no figure: the income-tax department\'s pages, the stock exchange\'s own site, freelance platforms\' escrow rules, the government-securities desk\'s hours and spread, nine of ten countries\' bank-account formats, GST on the exchange charge and the market regulator\'s fee, some countries\' weekends, and the tax on interest and on a bill\'s discount, which is not worked out. Each says so on screen.'],
  'RISK-096': ['law', 'The hosted copy runs outside India. It can serve a demonstration, but Indian rules require payment data to be stored in India, so it could not hold real payments; some market-data sources may also refuse to serve it there.'],
  'RISK-097': ['build', 'The rates for the UAE dirham and the Singapore dollar, every cross rate, and the prices on the paper exchange and the government-securities desk are synthetic and labelled so; a missed label could make them look like market data. In the worst case a foreign balance counts at its reference rate less the allowance QED measured for its currency (12% to 25%), and those at synthetic rates count as nothing.'],
  'RISK-098': ['build', 'Money in other currencies is supported only in part: the blockchain wallet\'s limits are still counted in test rupees, a home currency other than the rupee is supported only in part, signed documents give exact amounts in any currency for instructions but not yet for payments, orders or limits, and the planners count days in Indian time.'],
  'RISK-099': ['privacy', 'Attacks through Ask have been tried against a real model only in part: the first 30 cases ran once and 23 of them again, and 31 newer cases have never run against one. In those runs QED accepted nothing it should have refused, but a model does not answer the same way twice.'],
  'RISK-100': ['checking', 'The released version was not checked in one uninterrupted run: the full browser suite last passed on a version that differs only in how new recovery codes are made and a warning on the Security screen, the journeys those touch passed again on the released version, and one check in Safari\'s engine fails.'],
  'RISK-101': ['checking', 'The newer contracts, the dispute escrow, the wallet\'s freeze and guardian changes and the bounty board, have had no independent audit: they rest on tests and reviews by agents of the same model family as their author.'],
  'RISK-102': ['wallet', 'The caps on the blockchain wallet\'s earned limits (1,000.00 test rupees in any 30 days, and 250.00 from any one payer) are set by whoever runs the service, not signed by you, so they could be raised without you; payments that can be reversed after they settle are not yet accounted for.'],
  'RISK-103': ['privacy', 'Erasing your data depends partly on whoever runs the service: sealed backup copies become unreadable within 132 days only if the expiry is run every day, which QED does not schedule; a purge needs an approver the operator names and has no screen; copies kept elsewhere are not reached; and nothing claims the data is physically erased.'],
  'RISK-104': ['protection', 'The paper escrow\'s time limits (seven days to review, three to respond, three for evidence, five to decide) and its even split when no one decides are choices made here, the mediator is simulated, and the platforms\' own escrow rules were not checked: a split is not a judgment of what is fair.'],
  'RISK-105': ['signing', 'In a business workspace, spending bands and each member\'s limit are checked by QED alone, not by the blockchain wallet: anyone who reaches the wallet service directly bypasses them, a request in test tokens has no rupee size for a limit to measure, and an approval prepared before a band changed is not checked again.'],
  'RISK-106': ['signing', 'On the blockchain wallet, withdrawing, setting money aside for a creditor, resuming after a pause and changing the guardian take effect as soon as enough passkeys sign, with no waiting time: where one passkey is enough, a stolen one can act until QED freezes it, and with exactly two passkeys a stolen one can cancel a recovery.'],
  'RISK-108': ['records', 'Some smaller faults are suspected but not shown to happen, and none is shown to move money: a computer clock set back could put a statement line in the wrong period; when a fund\'s payments could give more than one rate of return, two rates lying very close together can be missed; someone using your own address could use up its shared recovery allowance for an hour; while the engine is stopped, notices are shown but not escalated or summarised; and the calendar and the engine can count a future run a day apart.'],
  'RISK-109': ['checking', 'Comparisons with the earlier release were made by reading it, not by running it; and in a study set out in advance, none of eight strategies did better than an equal split after costs.'],
  'RISK-110': ['checking', 'Passkey journeys were tested only in Chrome-type browsers, with a simulated authenticator; Firefox and Safari\'s engine ran a smaller set without passkeys, and no real Safari, phone or screen reader was tried. On a 320-pixel screen with text at 200%, the price chart\'s break-even label runs past the edge.'],
  'RISK-111': ['build', 'Some services here are simulated and labelled so, and a reader who misses a label could take them for real: the shops an agent buys from, the two dealers in the work directory, the bank and the mediator, and messages, which this installation cannot send. The guard against a repeated purchase request counting twice has no test through the network.'],
  'RISK-112': ['signing', 'If every one of your passkeys is frozen, stopping a recovery your guardian co-signed depends on QED acting for you, and a server that had been taken over could ignore the request. The co-signer still checks every payment against your mandate on its own, and the guardian can withdraw the recovery.'],
  'RISK-113': ['build', 'If the wallet service were taken over, it could gain full control of its container until the next update, because it keeps the right to switch users; the other services, the co-signer among them, hold no such right.'],
  'RISK-114': ['build', 'Inside the service, the co-signer\'s account can reach the test chain, which asks for no credential, and the check that the services are kept apart takes one of its inputs from the wallet service it checks. The chain holds only valueless test tokens.'],
  'RISK-115': ['signing', 'Your saved recovery codes decide disputes between your passkeys: without one you cannot remove a stolen passkey, and one stolen passkey can remove your recovery contact, your password and an email address at once. The Security screen warns when two or fewer codes are left.'],
  'RISK-116': ['signing', 'Some screens can show an out-of-date time or an option that will be refused: after a recovery restarts, the wallet shows its earlier time until an attempt to finish it is refused; "Stop this recovery" is offered for recoveries your guardian did not co-sign, which the service refuses; and bounty boards and wallets set up under earlier versions keep their earlier code. The chain refuses a wrong action in each case.'],
  'RISK-123': ['signing', 'If email sending is switched on later, a password reset followed by a new device could let whoever first uses that device make the recovery codes. Email sending is off, so this cannot happen in this build.'],
  'RISK-124': ['signing', 'Without email recovery, an account that never saved its recovery codes, or one that signs in only with Google, cannot be recovered if its only device is lost.'],
  // R15 (28 Nov 2026): what the two independent reviews found, each being fixed by an author other than the reviewer
  'RISK-127': ['protection', 'A check of whether set-aside money covers a promise could wrongly say yes when it was asked about a longer period than the calendar it was given covers. No certificate kept by this build rests on it. It is being fixed.'],
  'RISK-128': ['protection', 'A daily or monthly limit you signed could be passed around midnight or at a month end, because an action was counted on the day it was asked for and not the day it was sent. It is being fixed.'],
  'RISK-129': ['signing', 'The engine that carries out paper payments trusts the record that says you approved, without checking your passkey signature again. Someone able to write to QED\'s own database could therefore make a paper payment. The blockchain wallet checks the signature itself. It is being fixed.'],
  'RISK-130': ['signing', 'In the hosted build, the program that serves these screens runs as the same system user as the blockchain wallet\'s service. If it were taken over it could read the keys the independent co-signer uses. Your passkey would still be needed for anything you must sign, and your signed limits still bound what could be lost. It is being changed.'],
  'RISK-131': ['signing', 'If someone else holds one of your passkeys and you have no unused saved code, you cannot put their passkey out: it can cancel its own removal, and it can cancel a recovery. An unused saved code suspends a passkey at once, so keep one. A way for a recovery contact to confirm a removal has been designed and reviewed, and is not built in this release.'],
  'RISK-132': ['records', 'Home\'s figure for what you have less what you owe leaves out money held in other currencies and tax collected at source, so it reads lower than it should after a conversion. It is being fixed.'],
  'RISK-135': ['records', 'The spending total counts only what was paid through QED and your paper bank\'s own entries. Card or cash spending outside QED is not in it, and the line under the total says what it counts and from when.'],
  'RISK-136': ['wallet', 'Settle up uses a clearing house of fixed size: at most 64 households can ever join it, with no way to give a place back, and it holds at most 128 open debts for everyone together. Enough households acting together could fill it. QED is adding a limit per household and a way for an installation to turn Settle up off.'],
  'RISK-137': ['wallet', 'Money a client paid you for work could come back to them through a Settle up debt while the authority that payment earned stays, and their next payment would earn again in full. It is being fixed so that money returned is set against what they pay next.'],
  'RISK-138': ['signing', 'A recovery contact can confirm the removal of one of your passkeys so that the passkey being removed cannot cancel it. What that cannot settle: if someone holding one of your passkeys also has a long-standing contact of their own, whoever asks first wins; a contact who is persuaded can confirm a removal you did not want; and until a removal takes effect the passkey still signs in and approves. A saved code suspends a passkey at once.'],
  'RISK-139': ['signing', 'QED is changing its engine to check your passkey signature on every approval itself. An approval signed at one web address is not accepted at another, so if this installation\'s address changes, your standing instructions stop at their next run until you approve them again.'],
  'RISK-140': ['checking', 'Two steps of the team\'s own scripted walk-through of the blockchain wallet do not match what the wallet now does: who refuses a payment beyond the authority the agent has earned, and how many payments fit under a daily limit. Whether the wallet changed or the script is out of date is being established.'],
  'RISK-141': ['checking', 'In this build, when you ask a question and then press the button to have QED draft what the model suggested, the model\'s own wording is recorded as if you had typed it. Nothing moves without your passkey and QED\'s checks, but terms could be shown that rest on words you never wrote. It is being fixed.'],
  'RISK-142': ['records', 'One small fault is open: a purchase with a missing payment record counts against every month\'s shopping budget, which can only refuse a purchase, never allow one. It is being fixed.'],
  'RISK-144': ['records', 'The paper currency desk could give a quote from a reference rate recorded later than the moment of the quote, or from one that has run out of date. The recorded rates here are in date until November 2027. It is being fixed so that the desk refuses instead.'],
  'RISK-145': ['law', 'A change that keeps market data off a public address unless its provider allows it has been built, and an independent review found it lets some of that data through. It is being fixed. It has not been released, and this local build is for the owner\'s own review.'],
  'RISK-146': ['signing', 'Every approval tested so far was signed by a software passkey. A fingerprint, face or security-key passkey on a real device has not yet been tried against this build.'],
  'RISK-147': ['signing', 'If you suspend or remove a passkey, the instructions it signed earlier keep running until QED\'s fix is in: a signature should count only while its passkey can still approve. It is being fixed, and you will be shown what rests on a passkey when you suspend or remove it.'],
  'RISK-148': ['checking', 'The check that compares a kept record with the chain could be skipped for a record that says its chain no longer exists, so a record altered and sealed again could pass. It is being fixed so that every transaction is looked up and a record is called verified on the chain only when all of them were found.'],
  'RISK-149': ['running', 'On a phone, part of the blockchain wallet\'s page, the business desk and Safeguards runs past the right edge of the screen and cannot be scrolled to, some buttons are smaller than they should be, and on Home the Tab key jumps back up the page. They are being fixed.'],
  'RISK-150': ['running', 'On the order ticket, after you change what you are buying, the line that says the most you can put in can for a moment still show the previous choice\'s figure; and in a short window the ticket\'s own button can sit out of reach. Both are being fixed. The estimate you see before approving always checks the order itself.'],
  'RISK-151': ['records', 'Two small faults are open: the day an Indian sale\'s money is said to arrive counts weekdays only and does not yet know holidays, and the returns shown after selling part of a holding can differ from the ledger by one paisa. Both are being fixed.'],
  'RISK-152': ['running', 'In Safari the pages log that a style was refused, and twice a part of a page failed to load. The cause is being located. Approving with a passkey has only been tested in Chrome.'],
  'RISK-154': ['wallet', 'On an installation that runs its own practice chain, a program that took over QED\'s web service could reach that chain directly and move the practice tokens on it without your passkey. The tokens have no value, and on a public chain this cannot be done. It is stated here because it is not closed.'],
  'RISK-155': ['protection', 'Three parts of the separation between QED\'s web service and its wallet service are not yet proved by a check: where the wallet service keeps its own files, four statements in the design, and the check that counts market data. They are being fixed and checked.'],
  'RISK-156': ['law', 'On a public address, Home could still work out a purchase story from a price that came from a provider whose data may not be shown there. It is being fixed so that such a price reads "not shown". It has not been released.'],
  'RISK-157': ['signing', 'In Ask, a suggestion you pick from QED\'s own question could be recorded as words you typed, so a payee could be added with an address QED suggested. It is being fixed: QED will take an address or an amount only from what you type or from your own records. Every draft still needs your passkey.'],
  'RISK-158': ['running', 'The cards on nine screens are now put in reading order for the Tab key. This has been checked in a browser on Home and Save only; the other screens are being checked.'],
  'RISK-159': ['protection', 'An order that waits for its price is not yet counted in your worst case, and the floor is not checked again when it fills. Several such orders, each within your floor on its own, can together take you below it without you being shown that. It is being fixed: a waiting order will count from the moment it waits, and every fill will be checked again.'],
  'RISK-160': ['records', 'Two faults in orders on the Indian paper desks are being fixed: an order filled in parts is charged brokerage and the depository charge on every part, where the terms say once an order; and the paper exchange fills orders on exchange holidays.'],
  'RISK-161': ['law', 'QED cannot yet be published safely over an existing set of households: where a price source may not be shown on a public address, the only price it could put under holdings bought at real prices is a made-up one. It will refuse to start that way. It has not been released, and this local build shows the real sources.'],
  'RISK-162': ['checking', 'The check that compares a kept record with the chain compares the figures of each event without their order, and does not insist that every event is there, so a record altered and sealed again could still be called verified against the chain. It is being fixed.'],
  'RISK-163': ['law', 'Each holding\'s limit was worked out from its own price history, which came from price providers. Whether their terms allow such worked-out figures to be shown on a public address has not been settled. This local build is for the owner\'s own review.'],
  'RISK-164': ['protection', 'Two more faults in how the floor is measured are being fixed: money on its way into a fund is counted as cash until the units arrive, and the charges and spread of a purchase are counted as if only part of them could be lost. Either can leave you slightly below your floor without being shown that.'],
  'RISK-165': ['protection', 'The check made again when an order fills has three gaps being fixed: an order can fill in the moment after you suspend the passkey that signed it; a crypto purchase at the largest amount offered can end slightly below your floor; and the largest order offered, if left to wait, is refused each time it could fill.'],
  'RISK-166': ['signing', 'After you suspend or remove a passkey, what it signed stops, as it should, but signing it again is not yet one step: the page still says "In force" and sends you through writing the instruction afresh. You are also shown what will stop only after you confirm. Both are being fixed.'],
  'RISK-167': ['checking', 'Ask can remove a true sentence from an answer when it uses the words on your screens, such as "free to use", because it accepts a figure only under the record\'s own name. It is being fixed. Ask has not yet been run with a real model on this build.'],
  'RISK-168': ['running', 'On a public address, QED would refuse to start again after someone made a practice trade at its own made-up prices. It is fixed. It did not affect this local build.'],
  'RISK-169': ['running', 'A household whose money is not in rupees is shown buttons for things that work in rupees only, and those pages then cannot load. It is being fixed so that such a household is offered only what it can use.'],
  'RISK-170': ['checking', 'Most steps you sign on the blockchain wallet can only be partly compared with the chain, because the wallet\'s own account events are not yet kept in the record; they are labelled "partly compared", never "verified". Keeping those events is being built.'],
  'RISK-171': ['running', 'When you opened a household, choosing a home currency other than the rupee and pressing "Open the household" in the same instant could open a rupee household, and the home currency cannot be changed afterwards. It is fixed: nothing opens until the figures for your choice are on the screen. A build made before 20:00 on 28 November still has the fault.'],
  'RISK-172': ['running', 'On a public address, QED refused to start again after a household that had once bought and sold at a real market price bought again at QED\'s own made-up price. It is fixed. It did not affect this local build.'],
  'RISK-173': ['checking', 'On a public address where a market\'s prices are made up by QED, some words still name the real market as if it were asked, and one sentence says prices are made up when none are. The figures themselves are labelled correctly. It is being fixed.'],
  'RISK-174': ['build', 'After going back to an earlier page with the keyboard, the page\'s heading could fail to take focus when its figures arrived late. The cause was found and fixed; its browser test has not yet run on the final build.'],
  'RISK-175': ['checking', 'A record of a step signed through your blockchain wallet could read "verified" even with the signatures removed from it. It now reads "who approved was not checked" and is never called verified. A recovery step, a dispute decision and a posted task are not yet shown verified in full.'],
  'RISK-176': ['signing', 'In a shared workspace, a member who was removed, or lowered to a role that cannot sign, and later given a signing role again regained what they had signed before. It is fixed: what they signed before the break stays stopped. Its independent review is pending.'],
  'RISK-177': ['build', 'The automatic walk of the practice households in three browsers was running where it could not work. It now runs as its own check; it has not yet run on the final build.'],
  'RISK-178': ['running', 'The Indian stock exchange had published no list of 2027 holidays on 28 November 2026. From 1 January 2027 the paper exchange treats every weekday as open, and says its list ends on 31 December 2026, until the new list is added.'],
  'RISK-179': ['build', 'Small faults on screens were found in pictures and tests: two links on the sign-in page overlapped by a pixel, a filled order named "an order book" that did not exist, and an ETF order said "shares". They are fixed; the sign-in test has not yet run on the final build.'],
  'RISK-180': ['signing', 'Signing an instruction again after its passkey was suspended has four faults found in review: one written with a contradiction you accepted cannot be signed again from its page; if you had drafted an amendment, "Sign it again" signs the amendment instead of the terms that were in force; and three things that stop are not listed before you confirm a suspension. They are being fixed.'],
  'RISK-181': ['checking', 'Ask can keep a false sentence when it uses a real figure from your records for the wrong thing, and can remove a true sentence written in ordinary words. A review measured 4 false sentences kept out of 12 and 4 true ones removed out of 15. It is being fixed. Ask has not yet been run with a real model on this build.'],
  'RISK-182': ['running', 'When a household whose money is in dollars opened the China and Hong Kong page, another household\'s waiting order could be given a message with its rupee figures called dollars. It is fixed: each household\'s orders are worked in its own currency. Its independent review is pending.'],
  'RISK-183': ['build', 'On 28 November a team command meant for a test copy was sent to this review build by mistake. Every one of its six requests was refused and nothing was created or changed; the tool can no longer be run without naming its target.'],
  'RISK-188': ['checking', 'Every review of QED so far was done by AI agents of the same model family as its authors. Nobody outside has audited it, and no hardware security key and no real model took part in the tests of the build shown at the competition final.'],
  'RISK-191': ['running', 'The public site was down from 30 November to 7 December 2026 because its disk filled with backups that nothing pruned. On 14 December old backups were moved off it and 3,016 MB became free, which lasts about 21 hours at the present rate. Pruning, a check of free space before each backup and smaller backups are built for the next version and are not yet on the public site.'],
  'RISK-193': ['records', 'The public site started from an empty database when it was last updated, at the end of November 2026. Accounts made on the earlier public version are kept, untouched, and cannot be seen or used on this one.'],
  'RISK-194': ['build', 'The full check of the Linux image of the build now on the public site ended with 8 failures in 333 checks on a busy computer. The cause was found in the check\'s own script, not in the build, and the script is fixed. On the final build the check has passed in full, both against the earlier release and against the build on the public site.'],
  // R17 (10 to 14 Dec 2026): risks of the production-readiness round, each as its register row stands
  'RISK-196': ['law', 'New exchange rates now come from the European Central Bank\'s published euro rates, and the earlier source\'s rates, whose terms need a paid licence, price nothing new. Whether the new source\'s terms allow pricing paper money from its rates has not yet been reviewed by a lawyer. Until it is, this build is for review, not for public use.'],
  'RISK-197': ['protection', 'Until 14 Dec 2026 QED kept one 10% allowance for the rupee value of foreign money you hold, which was too small for euros, pounds and yen. It now keeps the fall measured for each currency: 12% for US dollars, Hong Kong dollars and Bahraini dinars, 19% for pounds, 21% for euros and 25% for yen. The measure is of the years since 2009: a fall larger than those years saw would exceed it.'],
  'RISK-198': ['running', 'Faults in the public version are fixed in this build but not on the public site: a new passkey\'s limit not converted for homes that are not in rupees, rupee words shown to other households, and the step for adding money by hand. For that step, a guard against repeating it is built, but it still asks for no approval.'],
  'RISK-201': ['protection', 'A household whose home currency is not the rupee has less room to hold money in other currencies, because QED counts none of it toward the worst case. This is deliberately cautious.'],
  'RISK-203': ['checking', 'No bank, broker or card partner has been tried against its real test service, and Ask has not been run with a real model in this round, so what you see from them is simulated.'],
  'RISK-207': ['privacy', 'Ask is used unless you have withdrawn consent; no screen asks you first. Whether households in the EU must be asked first needs a lawyer\'s view.'],
  'RISK-208': ['build', 'Text-message notices are not built in this version.'],
  'RISK-209': ['signing', 'The staff console lists enrolled operators but stays closed until an operator\'s identity check is recorded, and its signing key sits in the same database it protects.'],
  'RISK-210': ['checking', 'Some partner checks have not been tried against real files or terms: the sanctions lists\' file layouts, one bank-link provider\'s terms, each partner\'s real test service, and statements older than 31 days.'],
  'RISK-212': ['protection', 'A China and Hong Kong order signed before the latest fix, and still waiting, keeps its old waiver of the floor checks until the end of its day.'],
  'RISK-214': ['records', 'The China and Hong Kong order sheet can show a larger "set aside for resting orders" figure than your resting orders need, because it also counts money held for other things. No money moves; the label is wrong.'],
  'RISK-216': ['running', 'The public site\'s disk was nearly full on 14 December (4,902 of 5,000 MB). Old backups were then moved off it and 3,016 MB became free, which lasts about 21 hours at the present rate. It went down for a week at the start of December when it filled. Pruning is built and is not on the public site until the next update.'],
  'RISK-218': ['build', 'At the narrowest screen width with text enlarged to 200%, three Hong Kong dollar amounts in the held list on the Save page reach about 3 pixels past their panel. Each stays whole and readable.'],
  'RISK-219': ['build', 'At the narrowest screen width with text enlarged to 200%, the route labels on Earn and the large figure on Protect still run a little past their boxes. The other overlaps found there on Home, Earn and the safeguards page are fixed.'],
  'RISK-220': ['build', 'At the narrowest screen width with text enlarged to 200%, the "Paper money" badge in the top bar may crowd the logo. It was seen and not measured.'],
  // R17, 14 Dec (revision G)
  'RISK-223': ['signing', 'When the public address changes to a new name, a sign-in with a passkey made at the old address will work, but a vault made at the old address stays tied to it and cannot sign at the new one. How many such vaults exist has not been counted. The address is not changed until that is handled.'],
  'RISK-224': ['protection', 'Singapore dollars and Chinese yuan, and Hong Kong dollars in some places, keep the earlier rule for how foreign money counts toward the worst case, where US dollars, Bahraini dinars, pounds, euros and yen have a measured allowance. Changing it needs the owner\'s approval.'],
  'RISK-226': ['protection', 'After you change your household\'s time zone, the instructions you signed still name the old zone while daily and monthly limits count days in the new one. The change says so when you make it.'],
  'RISK-227': ['running', 'A household whose money is not in rupees is never asked for its country when it is set up, so cards are never offered to it.'],
  'RISK-228': ['running', 'If the public site went back to its earlier version after this update, that version would refuse the documents signed under the newer protective table. This has not been tried.'],
  'RISK-229': ['records', 'Currency exchanges made before 14 December 2026 have no receipt in Activity or Records, and none will be added.'],
  'RISK-230': ['checking', 'A few checks of the new resume and sign-in screens were not repeated on the final build by their authors: one test that should fail without the fix was not shown to, five set-up tests needed a rerun, and the resume fault was not reproduced on fresh accounts. The final browser runs read them again.'],
  // R17 gate 3 (15 Dec): the final push's and round I's open risks, in plain words
  'RISK-231': ['signing', 'The labelled example household approves its own paper payments with one tap and no passkey; every real account is refused that approval, and anyone who could change the database could change which kind an account is.'],
  'RISK-232': ['records', 'Example households that have ended keep their rows until they are erased once nothing of theirs is in flight; no automatic purge runs.'],
  'RISK-233': ['running', 'If the public site does not name its one proxy hop, every visitor would share the proxy\'s address and the limits on examples and sign-ins would count all visitors together; the deploy checks the setting.'],
  'RISK-235': ['checking', 'Ask\'s answers with a real model were not tried on the newest instructions to the model; QED\'s own answers from the records were.'],
  'RISK-236': ['records', 'When an example household opens, its first fund purchase settles a few seconds later, so Home\'s first figures can change once.'],
  'RISK-237': ['checking', 'A few small words and layout items wait for the next pass: an own Home that opens scrolled down, a handle cut at the widest size, a worst-case figure on the goal preview, setup\'s example figures without the fixed deposit, and one label\'s contrast seen once.'],
  'RISK-215': ['running', 'After a computer\'s clock is set back, QED\'s limit on browser error reports can refuse them until QED is restarted. It affects no money.'],
  'RISK-117': ['build', 'In Safari\'s engine the page\'s security policy blocks some inline styles, which can change how a few details look; the check in that engine fails on these reports.'],
}
/**
 * Register entries about the team's own operations, never shown on the page: its accounts and credentials, an incident,
 * deployment and source hosting, billing, agent tooling and configuration, its documents, records and deadlines, this
 * computer's copies of the review data, and work that is not in this build (RISK-077: a research patch not applied).
 * Closed ones are listed too, in case one reopens.
 */
const OPERATIONS = new Set([
  'RISK-234', // R17 gate 3: the operator's view names the risk register as kept in the team's workspace (the team's own records)
  'RISK-001', 'RISK-002', 'RISK-003', 'RISK-004', 'RISK-007', 'RISK-008', 'RISK-009', 'RISK-010', 'RISK-011', 'RISK-012', 'RISK-013',
  'RISK-016', 'RISK-017', 'RISK-027', 'RISK-033', 'RISK-039', 'RISK-045', 'RISK-047', 'RISK-061', 'RISK-062', 'RISK-077', 'RISK-078',
  // the release's bounty wording, the reading of F-059 and the Sepolia pools (the team's documents and an external testnet);
  // instrument_id's two meanings (engineering ahead of stage S3, nothing a person sees yet)
  'RISK-080', 'RISK-081', 'RISK-082', 'RISK-083',
  // the encryption work's faults before its merge (this computer's copies of the review data), and what restarting the
  // review build would change (the team's own operations)
  'RISK-085', 'RISK-090',
  // the hosting provider's configuration change and its date, the Node version on this QED installation, and the downtime of
  // each deployment (deployment, tools and deadlines: the team's own operations)
  'RISK-095', 'RISK-107', 'RISK-118',
  // R14: the release checks' labelled test accounts left on the hosted service (deployment) and the browser suite's
  // timing under heavy load on the team's computer (its own test tooling)
  'RISK-119', 'RISK-120',
  // account-access work that is not in this build yet (as RISK-077), and the vendored verifier's licence notice (the team's documents)
  'RISK-121', 'RISK-122',
  // the recovery review's follow-ups (latent while email and SMS are off; tracked by the team)
  'RISK-125',
  // R15: the review start script's sealing on this computer, the release check's reading of old public receipts, and how the
  // final presentation is given (the team's own operations, tools and competition arrangements)
  'RISK-126', 'RISK-133', 'RISK-134', 'RISK-143', 'RISK-153',
  // R15 and R16 paperwork (10 Dec 2026): one sentence of the competition film differing from the release head, the
  // owner's own pitch deck and its figures, a test helper's guard, and the hosting provider's source branch not yet in
  // step with what is deployed (competition arrangements, documents, tools and deployment: the team's own)
  'RISK-187', 'RISK-189', 'RISK-190', 'RISK-192',
  // R17: the test suite's timing on a busy computer (RISK-205, RISK-213) and how the team's own scans are wired into its merge check (RISK-206)
  'RISK-205', 'RISK-206', 'RISK-213',
  // R17, 14 Dec: one browser check that failed once for an unknown reason (RISK-217), the team's design document disagreeing with itself
  // on a control's height (RISK-221) and the load test's alert check not wired in (RISK-222): the team's own tests and documents
  'RISK-217', 'RISK-221', 'RISK-222',
  // R17, 14 Dec: two browser checks that failed once each for causes not found (the team's own tests)
  'RISK-225',
])

/** A risk's standing in words, without the register's references. */
function standingOf(status: string): string {
  const s = status.trim().toLowerCase()
  if (/^known limitation/.test(s)) return 'A known limit of this build'
  if (/\bpartly\b|\bin part\b|\bnarrowed\b/.test(s)) return 'Partly dealt with'
  if (/^accepted/.test(s)) return 'Accepted for now'
  return 'Open'
}

interface Reason { id: string; says: string; severity: Severity; standing: string }
interface AreaView { id: Area; title: string; reasons: Reason[] }
function byArea(items: (Reason & { area: Area })[]): AreaView[] {
  return AREAS.map(([id, title]) => ({ id, title, reasons: items.filter((x) => x.area === id).sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity) || a.id.localeCompare(b.id)).map(({ area: _area, ...r }) => r) })).filter((a) => a.reasons.length)
}
/** The open risks as the page shows them: the team's own operations left out and counted, the rest in plain words by area. */
function riskView(risks: Risk[]) {
  const open = risks.filter((r) => r.open && !OPERATIONS.has(r.id))
  const described = open.filter((r) => PLAIN[r.id]).map((r) => ({ id: r.id, area: PLAIN[r.id]![0], says: PLAIN[r.id]![1], severity: r.severity, standing: standingOf(r.status) }))
  const undescribed = open.filter((r) => !PLAIN[r.id])
  const count = (sev: Severity) => open.filter((r) => r.severity === sev).length
  return {
    total: risks.length,
    open: { Critical: count('Critical'), High: count('High'), Medium: count('Medium'), Low: count('Low'), Unknown: count('Unknown') },
    blocking: open.filter((r) => blocks(r.severity)).length,
    operations: risks.filter((r) => r.open && OPERATIONS.has(r.id)).length,
    undescribed: undescribed.length,
    undescribedBlocking: undescribed.filter((r) => blocks(r.severity)),
    areas: byArea(described.filter((r) => blocks(r.severity))),
    lower: byArea(described.filter((r) => !blocks(r.severity))),
  }
}

// ------------------------------------------------------------------------------------------------ requirements

interface Entry { id: string; title: string; status: string; needs: string; level: string; section: string }
interface Requirements { entries: Entry[]; sections: { id: string; title: string }[] }
function requirements(): Requirements {
  const p = join(APP, 'register', 'r7.json')
  if (!existsSync(p)) return { entries: [], sections: [] }
  const j = JSON.parse(readFileSync(p, 'utf8')) as Partial<Requirements>
  return { entries: j.entries ?? [], sections: j.sections ?? [] }
}
/**
 * Requirements of the team's own working method (section S1: checkpoints, leaving the release and its deployment and
 * credentials untouched, tools, launch, migration, completion) and entries about its keys, research programme and
 * logistics: never shown, only counted.
 */
const OWN_SECTIONS = new Set(['S1'])
const OWN_REQUIREMENTS = new Set(['R7-063', 'R7-064', 'R7-083', 'R7-115', 'N-013', 'R13-023', 'R13-026', 'R13-028', 'R13-029', 'R13-030', 'R13-062', 'R13-077'])
/** The levels of the requirements register, as checks a person can picture. */
const LEVEL: Record<string, string> = { P: 'a journey through the app in a browser', I: 'a test through the API', C: 'a component test', E: 'an experiment', D: 'a written analysis', U: 'a claim not yet verified' }
const STATUS: Record<string, string> = { Partly: 'Met in part', 'Not met': 'Not met', Blocked: 'Blocked on something outside this work', 'Owner decision': 'Waiting for the owner’s decision' }
/** Where a requirement stands and what would make it met, in words (its level is how it is checked so far; needs, the least that counts). */
function requirementWords(e: Entry): string {
  const said = STATUS[e.status] ?? e.status
  const needs = `It counts as met only with ${LEVEL[e.needs] ?? 'a check'}.`
  if (!e.level || e.level === '-') return `${said}, and nothing checks it yet. ${needs}`
  if (e.level === e.needs) return `${said}, checked so far by ${LEVEL[e.level] ?? 'a check'}.`
  return `${said}, checked so far by ${LEVEL[e.level] ?? 'a check'}. ${needs}`
}

// ------------------------------------------------------------------------------------------------ evidence, build, release

/**
 * Evidence files on record that say how many steps passed and failed: each JSON file in evidence/, and the summary.json
 * of each folder directly inside it (a run that writes many files keeps its counts there, e.g. the judge journey).
 * Deeper folders are not read: a run moved aside (superseded-dirty/ and the like) is not evidence of this build.
 */
function evidence(): { file: string; passed: number; failed: number; producedAt: string | null }[] {
  const dir = join(APP, 'evidence')
  if (!existsSync(dir)) return []
  const out = []
  const files = [
    ...readdirSync(dir).filter((x) => x.endsWith('.json')),
    ...readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'summary.json'))).map((d) => `${d.name}/summary.json`),
  ].sort()
  for (const f of files) {
    try {
      const j = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { passed?: unknown; failed?: unknown; producedAt?: unknown }
      if (typeof j.passed === 'number' && typeof j.failed === 'number') out.push({ file: `evidence/${f}`, passed: j.passed, failed: j.failed, producedAt: typeof j.producedAt === 'string' ? j.producedAt : null })
    } catch { /* not a run summary */ }
  }
  return out
}

let build: { revision: string | null; dirty: boolean | null; at: number } | null = null
/**
 * Read once per process: the code that is running is the code that was there when it started. From git in a checkout;
 * in a container image, which has no git, from QED_REVISION, which the image build records (apps/qed-demo/Dockerfile);
 * whether that tree had uncommitted changes is then unknown (null).
 */
export function buildIdentity(env: NodeJS.ProcessEnv = process.env): { revision: string | null; dirty: boolean | null } {
  if (!build) {
    const git = (args: string[]): string | null => { try { return execFileSync('git', args, { cwd: APP, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return null } }
    const revision = git(['rev-parse', 'HEAD'])
    const recorded = env.QED_REVISION && /^[0-9a-f]{7,40}$/.test(env.QED_REVISION) ? env.QED_REVISION : null
    if (revision === null && recorded) build = { revision: recorded, dirty: null, at: Date.now() }
    else { const status = git(['status', '--porcelain', '--', '.']); build = { revision, dirty: status === null ? null : status.length > 0, at: Date.now() } }
  }
  return { revision: build.revision, dirty: build.dirty }
}
function release(): { id: string | null; manifestDigest: string | null; files: number | null } {
  try {
    const v = JSON.parse(readFileSync(join(APP, 'chain', 'VENDORED.json'), 'utf8')) as { release?: { id?: string; savedManifestDigest?: string; savedManifestFileCount?: number } }
    return { id: v.release?.id ?? null, manifestDigest: v.release?.savedManifestDigest ?? null, files: v.release?.savedManifestFileCount ?? null }
  } catch { return { id: null, manifestDigest: null, files: null } }
}

/** These hold whatever the records say: they are what this build is. */
const STANDING: Blocker[] = [
  { kind: 'standing', id: 'test-build', title: 'A test build: valueless tokens on a local chain, paper venues and a paper bank', detail: 'Nothing here moves money. Connecting real accounts, a public chain or a hosted service each needs the owner\'s separate decision.', severity: 'Critical' },
  { kind: 'standing', id: 'no-independent-review', title: 'No one outside this work has reviewed it', detail: 'Every review so far was by an agent of the same model family as the author. An independent security assessment and an audit of the contracts are required before any real money.', severity: 'Critical' },
]

/** R17 H-PUBFIX2 (B1): in a build without the team's risk register (the release leaves it in the workspace), its place. */
const REGISTER_IN_WORKSPACE: Blocker = { kind: 'risk', id: 'risk-register-in-workspace', title: 'The risk register is kept in the team\'s workspace, not in this build', detail: 'Its open risks are read in the workspace. This view counts them as one critical blocker and never as none.', severity: 'Critical' }

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/**
 * The view. `sources` stands in for the registers when given (tests): the risk register's text (null: no register in
 * this build) and the requirements register's entries and sections.
 */
export function readiness(sources: { risks?: string | null; requirements?: Requirements } = {}): Record<string, unknown> {
  const homeContext = homeContextFaults()
  const marketData = deploymentSummary()
  const riskFile = join(ROOT, 'docs', 'shared', 'RISK_REGISTER.md')
  const md = sources.risks !== undefined ? sources.risks : existsSync(riskFile) ? readFileSync(riskFile, 'utf8') : null
  const risks = md === null ? null : riskView(parseRisks(md))
  const reg = sources.requirements ?? requirements()
  const reqs = reg.entries.filter((e) => !OWN_SECTIONS.has(e.section) && !OWN_REQUIREMENTS.has(e.id))
  const areaOf = (section: string): string => (reg.sections.find((s) => s.id === section)?.title ?? 'Other requirements').replace(/\s*\((?:mandate )?sections? [^)]*\)\s*$/i, '')
  const runs = evidence()
  const blockers: Blocker[] = [...STANDING]
  for (const a of risks?.areas ?? []) for (const r of a.reasons) blockers.push({ kind: 'risk', id: r.id, title: r.says, detail: r.standing, severity: r.severity, area: a.title })
  const unplaced = risks?.undescribedBlocking ?? []
  if (unplaced.length) blockers.push({ kind: 'risk', id: 'not-yet-described', title: `${plural(unplaced.length, 'open critical or high risk')} in the register ${unplaced.length === 1 ? 'is' : 'are'} not yet described on this page`, detail: `${unplaced.length === 1 ? 'It counts' : 'They count'} as a reason this build is not ready until ${unplaced.length === 1 ? 'it is' : 'they are'}.`, severity: unplaced.some((r) => r.severity === 'Critical') ? 'Critical' : 'High' })
  const failing = runs.filter((e) => e.failed > 0)
  for (const e of failing) blockers.push({ kind: 'evidence', id: e.file, title: `${plural(e.failed, 'failing step')} in ${e.file}`, detail: `${e.passed} passed, ${e.failed} failed${e.producedAt ? `, ${e.producedAt}` : ''}.`, severity: 'High' })
  const unmet = reqs.filter((e) => e.status !== 'Met' && e.status !== 'Not applicable')
  for (const e of unmet) blockers.push({ kind: 'requirement', id: e.id, title: e.title, detail: requirementWords(e), severity: e.status === 'Blocked' || e.status === 'Not met' ? 'High' : 'Medium', area: areaOf(e.section) })
  // R17 H-PUBFIX2 (B1): the release leaves the team's working register in the workspace. Without it the view holds as
  // if its risks were open: one critical blocker in their place, said plainly, never a count of none.
  if (risks === null) blockers.push(REGISTER_IN_WORKSPACE)
  const riskCount = risks === null ? 1 : risks.blocking
  const riskWords = risks === null ? 'the risk register is kept in the team\'s workspace, not in this build' : plural(riskCount, 'open critical or high risk')
  const total = STANDING.length + riskCount + failing.length + unmet.length
  return {
    marketData,
    ready: false,
    verdict: 'Not ready for real money',
    because: `${plural(total, 'blocker')}: ${STANDING.length} standing, ${riskWords}, ${plural(failing.length, 'failing evidence run')}, and ${plural(unmet.length, 'requirement')} not yet met (${unmet.filter((e) => e.status === 'Partly').length} of them in part).`,
    build: buildIdentity(),
    release: release(),
    risks: risks === null ? null : { total: risks.total, open: risks.open, blocking: risks.blocking, operations: risks.operations, undescribed: risks.undescribed, undescribedBlocking: unplaced.length, areas: risks.areas, lower: risks.lower },
    requirements: { total: reqs.length, met: reqs.filter((e) => e.status === 'Met').length, partly: reqs.filter((e) => e.status === 'Partly').length, notMet: reqs.filter((e) => e.status === 'Not met').length, blocked: reqs.filter((e) => e.status === 'Blocked').length, operations: reg.entries.length - reqs.length },
    evidence: runs,
    // G-WALK W-13: what a person reads first, from the same counts as `because`: paper money, not ready, the main reasons
    // in a few lines and how many requirements are open. personReadiness() below is the answer a person gets.
    plain: {
      says: 'QED runs on paper money. It is not ready for real money.',
      reasons: [
        'It is a test build: nothing here moves real money.',
        'No one outside this work has reviewed it yet.',
        ...(risks === null ? ['The risk register is kept in the team\'s workspace, not in this build.'] : riskCount ? [`${plural(riskCount, 'open risk')} ${riskCount === 1 ? 'is' : 'are'} rated critical or high.`] : []),
        ...(failing.length ? [`${failing.length} of QED's own test runs ${failing.length === 1 ? 'is' : 'are'} failing.`] : []),
        `${unmet.length} of ${reqs.length} requirements are not yet met.`,
      ],
      openRequirements: unmet.length,
      blockers: total,
    },
    // money written with no household's home currency in scope, by call site (home-currency.ts, D-250): any is a fault to fix
    homeContext: { total: homeContext.reduce((n, f) => n + f.count, 0), sites: homeContext.map((f) => ({ site: f.site, count: f.count, where: f.where })) },
    // R17 EXCHANGE (ADR-5 decision 9; review m7): the protective amounts' band test, with its one line for the page
    protective: (() => { const drift = recordedDrift(Date.now()); return { table: PROTECTIVE_TABLE_VERSION, drifted: drift.map((x) => ({ row: x.row, currency: x.currency, figure: x.figure.toString(), rule: x.rule.toString(), why: x.why })), words: driftWords(drift) } })(),
    blockers,
  }
}

/** What QED does today, as a person reads it on /readiness (R17 H-CLEAR): each one true of this build, on paper money. */
const BUILT: { title: string; says: string }[] = [
  // R17 H-PUBFIX: true for every home (the parts that work in rupees only are closed to another home, server/parts-table.ts)
  { title: 'Every money task, end to end', says: 'Paying, saving, investing, earning and protecting a rupee household all work end to end today; a household in another currency uses every part that works in its own currency.' },
  // R17 H-PUBFIX2 (M2): the labelled example approves its own paper payments (server/approval-proof.ts exampleApprovalProof)
  { title: 'You approve with your passkey', says: 'Outside the labelled example household, money moves only after you sign on your own device; the example\'s own approval is refused for every other account. QED never receives your fingerprint, face or PIN.' },
  { title: 'Limits kept by code', says: 'The limits you sign are enforced by code the assistant cannot change.' },
  { title: 'Proof of every step', says: 'Every action keeps who did it, why, and the checks it passed.' },
  { title: 'Your money stays in your account', says: 'By design, QED never holds your money or takes deposits.' },
  { title: 'Built to connect', says: 'Adapters for banks through India\'s Account Aggregator network, brokers, payments, identity and cards, each built to the provider\'s published API and tested against a conforming simulator.' },
]

/** The steps that open real money, from QED's compliance research (server/legal.ts, the matrix of 23 Nov 2026). */
const STEPS: { title: string; says: string }[] = [
  { title: 'Licensed partners', says: 'An agreement with a licensed partner for each route: a bank or payment aggregator for payments and UPI AutoPay mandates, a regulated FIU on the Account Aggregator network for account data, an authorised dealer bank for money abroad, a registered broker for investing and a registered investment adviser for advice.' },
  { title: 'Registrations of QED\'s own', says: 'Only where QED\'s own design needs one, such as registering with FIU-IND before QED exchanges or holds digital assets for anyone.' },
  { title: 'An independent review', says: 'An independent security assessment and an audit of the contracts, before the first real payment.' },
  { title: 'One route at a time', says: 'Each route opens only once its partner agreement is recorded in QED.' },
]


/**
 * Readiness as a person reads it (R17 H-CLEAR, the owner's final push of 14 Dec): the path to real money, stated
 * positively and truly. It names the money mode QED runs on today, what is built, and the steps that open real money
 * (licensed partners, QED's own registrations where its design needs one, an independent review, one route at a time),
 * with the build and the release it derives from; the page names the money mode first, in the session's words. It carries
 * no verdict, no count and no list of blockers: those are
 * the team's working records, and the operator's whole answer (readiness() above: every blocker, risk, requirement and
 * evidence run, the installation's market-data mode and its reason, the call sites) stays at GET /api/ops/readiness
 * (server/ops/http.ts). `ready` stays false, as readiness() computes it: nothing here moves real money.
 */
export function personReadiness(full: Record<string, unknown> = readiness()): Record<string, unknown> {
  const { ready, build, release: rel, marketData } = full as { ready: boolean; build: unknown; release: unknown; marketData?: { mode: string } }
  // the money mode itself is named by the page, in the session's own words (src/screens/Readiness.tsx todayWords): only
  // server/mode.ts and server/core.ts read the setting (server/mode.r17-mode.test.ts)
  return {
    ready: ready === true,
    says: 'Real money opens one route at a time, each with a licensed partner.',
    built: BUILT,
    steps: STEPS,
    build,
    release: rel,
    ...(marketData ? { marketData: { mode: marketData.mode } } : {}),
  }
}
