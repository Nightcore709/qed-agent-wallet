/**
 * Help (/help, R17 DRAFTS RR-8.9): short answers where people get stuck, grouped, each opening in place. A link such as
 * /help#passkey opens that answer (the element's id is the topic's id). A group link only scrolls and closes nothing. An
 * unknown hash says so. Reached from the account menu; other screens link to a topic with helpPath().
 */
import { useEffect, useState } from 'react'
import { Link } from '../../ui/kit.tsx'
import { GROUPS, resolveHash, TOPICS, type HashTarget } from './topics.ts'
import '../../styles/help.css'

const here = (): HashTarget => (typeof location === 'undefined' ? { kind: 'none' } : resolveHash(location.hash))

export function HelpScreen() {
  const [open, setOpen] = useState<Set<string>>(() => { const t = here(); return new Set(t.kind === 'topic' ? [t.id] : []) })
  const [unknown, setUnknown] = useState<string>(() => { const t = here(); return t.kind === 'unknown' ? t.id : '' })
  useEffect(() => {
    const on = () => {
      const t = here()
      setUnknown(t.kind === 'unknown' ? t.id : '')
      if (t.kind === 'topic') { setOpen((cur) => new Set(cur).add(t.id)); requestAnimationFrame(() => document.getElementById(t.id)?.scrollIntoView({ block: 'start' })) }
      if (t.kind === 'group') document.getElementById(`group-${t.id}`)?.scrollIntoView({ block: 'start' })
    }
    window.addEventListener('hashchange', on)
    const t = here()
    if (t.kind === 'topic' || t.kind === 'group') requestAnimationFrame(on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return (
    <div className="more hp">
      <header className="page-head"><div><h1>Help</h1><p>Short answers to where people get stuck.</p></div></header>
      {unknown ? <p role="status" className="hp-unknown">There is no help topic called “{unknown}”. The topics are below.</p> : null}
      <nav aria-label="Help topics" className="hp-jump">
        <ul>{GROUPS.map((g) => <li key={g.id}><a href={`#group-${g.id}`}>{g.title}</a></li>)}</ul>
      </nav>
      {GROUPS.map((g) => (
        <section key={g.id} id={`group-${g.id}`} aria-labelledby={`hp-gh-${g.id}`} className="hp-group">
          <h2 id={`hp-gh-${g.id}`}>{g.title}</h2>
          {TOPICS.filter((t) => t.group === g.id).map((t) => (
            <details key={t.id} id={t.id} className="hp-topic" open={open.has(t.id)} onToggle={(e) => { const o = (e.currentTarget as HTMLDetailsElement).open; setOpen((cur) => { if (cur.has(t.id) === o) return cur; const n = new Set(cur); if (o) n.add(t.id); else n.delete(t.id); return n }) }}>
              <summary>{t.q}</summary>
              <div className="hp-answer">
                {t.a.map((l, i) => <p key={i}>{l}</p>)}
                {t.links?.length ? <p className="hp-links">{t.links.map((l) => <Link key={l.to} to={l.to}>{l.label}</Link>)}</p> : null}
              </div>
            </details>
          ))}
        </section>
      ))}
      <p className="small muted">These answers are not legal or financial advice.</p>
    </div>
  )
}
