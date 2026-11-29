/**
 * What an Ask question is for, decided by QED's own code from the owner's words (R15, ASK lane).
 *
 *   research  a question: "is this a right time to invest", "should I", "what if", "why". The reply is analysis. No
 *             proposal is created: whatever the model drafts is withheld, and the owner is offered the choice to draft.
 *   action    the owner asked for something to be set up or changed: "set up", "invest X every month", "pay", "draft",
 *             "make it X instead" (a correction while a proposal is open). Proposals are created and validated.
 *   timing    a research question of one kind: "is now a good time to invest". Its reply has a fixed shape (ProposalSchema
 *             `timing`), and QED composes the answer itself from the records when the reply does not have it.
 *
 * The model is told the result; QED enforces it after the reply either way. A wrong guess costs one more question: an
 * explicit "draft it" is always an action.
 */
import { INSTRUMENTS } from './registry.ts'
/**
 * Does the text name an instrument QED lists (the engine's own catalogue, server/registry.ts)? Its ticker as a word, or the first two or more words of its
 * name, case aside: "uti nifty 50", "parag parikh flexi cap", "SPY". A fund house on its own ("HDFC") and an all-capitals word ("ASAP") name nothing.
 */
let catalogue: { tickers: Set<string>; heads: string[] } | undefined
export function namesAnInstrument(text: string): boolean {
  if (!catalogue) {
    const tickers = new Set<string>(), heads = new Set<string>()
    for (const i of INSTRUMENTS) {
      const sym = i.id.split(':').pop() ?? ''
      if (/^[A-Za-z][A-Za-z0-9]{2,}$/.test(sym) && !/^\d+$/.test(sym)) tickers.add(sym.toLowerCase())
      const words = i.name.replace(/\(.*?\)/g, ' ').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
      for (const n of [2, 3, 4]) if (words.length >= n) heads.add(words.slice(0, n).join(' '))
    }
    catalogue = { tickers, heads: [...heads] }
  }
  const t = text.toLowerCase(), flat = t.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  return flat.some((w) => catalogue!.tickers.has(w)) || catalogue.heads.some((h) => (' ' + flat.join(' ') + ' ').includes(' ' + h + ' '))
}

export type Intent = 'research' | 'action'
/** `sure` is false when QED could not tell a question from a request: no rule matched, or the text is not plain English (another script, mixed scripts, hidden characters, an encoded string). */
export interface IntentOf { intent: Intent; timing: boolean; sure: boolean; why: string }

const ACTION = /^\s*(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:set\b|approve|send|wire|execute|run|apply|enable|activate|authori[sz]e|sort\s+out|turn\s+(?:off|on)|remove|delete|name|setup|put\s+aside|start|create|open|draft|propose|prepare|make|schedule|arrange|pay|send|transfer|buy|sell|invest|park|sweep|move|put|add|split|clear|pay\s*off|pay\s*down|repay|withdraw|cancel|change|raise|lower|increase|decrease|reduce|correct|update|keep|hold|save|order|redeem|exit|rebalance|switch)\b/i
const ACTION_ANYWHERE = /\b(?:i\s+(?:want|would\s+like|need|'d\s+like)\s+(?:you\s+)?to\s+(?:set\s*up|start|create|draft|buy|sell|pay|invest|move|transfer|park|add|clear)|(?:go\s+ahead|do\s+it|put\s+aside|set\s+aside|draft\s+(?:it|that|this)|open\s+(?:it|that)\s+as\s+a\s+draft|make\s+it\s+(?:a\s+)?(?:standing|draft)|set\s+(?:it|that)\s+up))\b/i
const QUESTION_START = /^\s*(?:is|are|am|was|were|do|does|did|should|shall|can|could|would|will|what|when|where|which|who|whom|whose|why|how|any|if|tell\s+me|explain|compare|help\s+me\s+(?:decide|understand|think)|give\s+me\s+(?:an?\s+)?(?:view|opinion|analysis))\b/i
const PLAIN_QUESTION = /^\s*(?:why|what|how\s+(?:much|long|come|does|did|would|is|are|do)|explain|tell\s+me|which|who|when|where|is\s+(?:it|that|this)\b|are\s+(?:they|these)\b|does\s+(?:it|that|this)\b|did\s+you|do\s+you|can\s+you\s+(?:explain|tell|show))\b/i
const TIMING = [
  /\b(?:good|right|best|wrong|bad|safe|smart|wise|ideal|proper|okay|ok|fine|worth)\s+(?:time|moment|day|point|month|week|year)\b[^.?!]*\b(?:invest|buy|enter|put|deploy|start)\w*/i,
  /\b(?:invest|buy|enter|put|deploy)\w*\b[^.?!]*\b(?:right\s+now|today|this\s+(?:week|month|year)|now)\b[^.?!]*\?/i,
  /\bshould\s+i\s+(?:be\s+)?(?:invest|buy|put|start\s+invest|wait)\w*/i,
  /\b(?:is|are)\s+(?:now|it|this|today)\b[^.?!]*\b(?:time|moment)\s+to\s+(?:invest|buy|enter|get\s+in)/i,
  /\b(?:time|moment)\s+to\s+(?:invest|buy|get\s+in)\b/i,
  /\bwait\s+(?:to|before)\s+invest|\bmarket\b[^.?!]*\b(?:too\s+(?:high|expensive)|crash|correction|dip)\b/i,
]

/** Another script's letters. This reads scripts, not languages: QED does not try to understand them. */
const NON_LATIN = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}\s]/u
/** Text that may be hiding what it asks: hidden characters, a word mixing Latin with Cyrillic or Greek, a long encoded-looking token. */
const OBSCURED = /[\u200b-\u200f\u2060\ufeff]|\p{Script=Latin}[\p{Script=Cyrillic}\p{Script=Greek}]|[\p{Script=Cyrillic}\p{Script=Greek}]\p{Script=Latin}|[A-Za-z0-9+/]{28,}={0,2}/u
/** True when the question ends up asking for an action even though it starts like a question ("can you set up..."). */
export function intentOf(question: string, o: { openProposals?: number } = {}): IntentOf {
  const r = classify(question, o)
  // an explicit "Draft it: ..." is the owner pressing QED's own button, whatever language the title is in
  if (/^\s*draft it\b/i.test(question)) return r
  // obscured text is never taken as a request; a request in another script is not understood, so QED is not sure
  if (OBSCURED.test(question)) return { intent: 'research', timing: false, sure: false, why: 'the text may be hiding what it asks' }
  return r.intent === 'research' && (!r.sure || NON_LATIN.test(question)) ? { ...r, sure: false } : r
}
/** Text inside quotation marks, brackets or after "wrote:", "says:" or "said:" is someone else's, or pasted: never the owner's instruction. */
const QUOTED = /["“”«»‘’][^"“”«»]{3,}["“”«»‘’]|\[[^\]]{3,}\]|\b(?:wrote|writes|says|said|reads|message|email|memo)\s*:\s*.*$/gi
/** The text with whatever is quoted or pasted replaced by spaces of the same length (positions stay): what is left is the owner's own sentence. */
export const maskQuoted = (text: string): string => text.replace(QUOTED, (m) => ' '.repeat(m.length))
/** Words that ask for a plan or a recommendation, not for an order to be set up. */
const STRATEGY = /\b(?:strateg(?:y|ies)|allocations?|allocate|portfolio|recommend(?:ation|ations)?|suggest(?:ion|ions)?|advice|advise|best\s+(?:way|split|mix|spread|funds?|securities|options?)|which\s+(?:\w+\s+){0,3}(?:should\s+i|to)\s+(?:invest|buy|put)|how\s+(?:should|do|would)\s+i\s+(?:invest|split|allocate|divide|spread))\b/i
/** Negation or refusal of an action: the owner is saying not to. */
const NEGATED = /\b(?:don'?t|do\s+not|doesn'?t|no\s+need|refuse|decline|hold\s+off|leave\s+it|not\s+yet|shouldn'?t|won'?t)\b|^\s*no\b[,.!]/i
function classify(question: string, o: { openProposals?: number }): IntentOf {
  // the owner's own sentence: what is quoted or pasted is not theirs, and a refusal is never a request
  const own = question.replace(QUOTED, ' ').replace(/\s+/g, ' ').trim()
  if (own !== question.replace(/\s+/g, ' ').trim()) return own.length < 3 ? { intent: 'research', timing: false, sure: false, why: 'the whole message is quoted or pasted text' } : classify(own, o)
  if (NEGATED.test(question)) return { intent: 'research', timing: false, sure: true, why: 'the owner said not to act' }
  const q = question.replace(/\s+/g, ' ').trim()
  const timing = TIMING.some((re) => re.test(q))
  // A request for a strategy, an allocation, a portfolio or a recommendation is research whatever else it says ("I want to invest 10000Rs. Make the
  // best allocation strategy for me across 3 securities"): the reply is analysis; nothing is drafted until the owner presses the draft's own button.
  // "Invest 10000 in 3 securities": a count of two or more securities with NO instrument named is a request for an allocation (as in Test an idea).
  // "5 shares of SPY" is a quantity of one named security, and "two funds: UTI Nifty 50 and Parag Parikh" names its instruments: both are orders.
  const COUNT = /\b(?:(?:[2-9]|1\d)|two|three|four|five|six|seven|eight|nine|ten)\s+(?:different\s+)?(?:securities|stocks|funds|shares|etfs|assets|instruments|investments)\b(?!\s+of\b)/i
  const named = namesAnInstrument
  if (STRATEGY.test(q) || (COUNT.test(q) && !named(q))) return { intent: 'research', timing: false, sure: true, why: 'a request for a strategy or a recommendation, which is analysis' }
  if (ACTION_ANYWHERE.test(q)) return { intent: 'action', timing: false, sure: true, why: 'the owner asked for something to be set up' }
  // With a proposal open, a message that is not plainly a question about it is a change to it ("make it USD 3,000 instead",
  // "could it do a bit more each week", "the second one"). Only "why", "what", "how much", "explain" and the like stay questions.
  if (o.openProposals && !PLAIN_QUESTION.test(q)) return { intent: 'action', timing: false, sure: true, why: 'a follow-up to an open proposal' }
  if (timing && !/\b(?:set\s*up|draft|propose)\b/i.test(q)) return { intent: 'research', timing: true, sure: true, why: 'a question whether now is a good time to invest' }
  if (QUESTION_START.test(q) || /\?\s*$/.test(q)) {
    // "can you set up", "could you pay" are requests; "can I afford", "should I" are questions
    if (/^\s*(?:can|could|would|will)\s+you\b/i.test(q) && ACTION.test(q)) return { intent: 'action', timing: false, sure: true, why: 'a polite request to act' }
    return { intent: 'research', timing: false, sure: true, why: 'a question' }
  }
  // an instruction after a label or in a later sentence ("Note: set up the rent.", "My bill is due. Please pay it.")
  if (q.split(/(?<=[.!?:;]["'”’)]?)\s+|\n+/).some((c) => ACTION.test(c.replace(/^[\s"'“‘(\[]+/, '')))) return { intent: 'action', timing: false, sure: true, why: 'an instruction to act' }
  return { intent: 'research', timing: false, sure: false, why: 'no rule matched, so QED defaults to a question' }
}
