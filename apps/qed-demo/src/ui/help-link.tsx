/**
 * A link to one answer on the Help page (R17: the DRAFTS lane's topics, /help#<id>), worded as the topic's own question and placed
 * where that question arises. The answer lives on Help alone (one home per feature); a screen only links to it. Two questions in
 * one place are one list, in the order given. A topic Help does not have draws nothing, never a link to an answer that is not there.
 */
import { CircleHelp } from 'lucide-react'
import type { ReactNode } from 'react'
import { helpPath, type Topic, TOPICS } from '../screens/help/topics.ts'
import { Link } from './kit.tsx'

const ask = (t: Topic): ReactNode => <Link to={helpPath(t.id)}><CircleHelp aria-hidden="true" />{t.q}</Link>

export function HelpLink({ topic }: { topic: string | readonly string[] }): ReactNode {
  const list = (typeof topic === 'string' ? [topic] : topic).map((id) => TOPICS.find((x) => x.id === id)).filter((t): t is Topic => !!t)
  if (!list.length) return null
  if (list.length === 1) return <p className="help-link">{ask(list[0]!)}</p>
  return <ul className="help-link">{list.map((t) => <li key={t.id}>{ask(t)}</li>)}</ul>
}
