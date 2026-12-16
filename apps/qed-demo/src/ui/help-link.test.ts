/**
 * R17 round 3, the interface queue's item 8 (the DRAFTS lane's Help, merged into claude/r14 at 5f2cb50c during this round): each
 * screen the queue names links to its Help topics, in the topic's own question, where that question arises. The answers live on
 * Help alone (one home per feature); a screen only links.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TOPICS } from '../screens/help/topics.ts'
import { HelpLink } from './help-link.tsx'

const PLACES: Record<string, string[]> = {
  'screens/Security.tsx': ['passkey', 'locked-out', 'no-messages'],
  'screens/Safeguards.tsx': ['floor', 'due'],
  'screens/YourData.tsx': ['my-data'],
  'screens/Activity.tsx': ['held'],
}

describe('screens link to their Help topics', () => {
  it('a link reads as the topic\'s own question and opens that answer on Help', () => {
    const html = renderToStaticMarkup(createElement(HelpLink, { topic: 'passkey' }))
    expect(html).toContain('href="/help#passkey"')
    expect(html).toContain(TOPICS.find((t) => t.id === 'passkey')!.q)
  })
  it('two questions in one place are one list, each its own link, in the order given', () => {
    const html = renderToStaticMarkup(createElement(HelpLink, { topic: ['locked-out', 'no-messages'] }))
    expect(html.startsWith('<ul class="help-link">')).toBe(true)
    expect(html.indexOf('href="/help#locked-out"')).toBeLessThan(html.indexOf('href="/help#no-messages"'))
    expect(html.match(/<li>/g)).toHaveLength(2)
  })
  it('a topic Help does not have draws nothing (never a link to an answer that is not there)', () => {
    expect(renderToStaticMarkup(createElement(HelpLink, { topic: 'no-such-topic' }))).toBe('')
  })
  it('each screen the queue names links each of its topics, and every one of those topics exists', () => {
    for (const [file, topics] of Object.entries(PLACES)) {
      const src = readFileSync(join(import.meta.dirname, '..', file), 'utf8')
      for (const t of topics) {
        expect(TOPICS.some((x) => x.id === t), t).toBe(true)
        expect(src, `${file} links ${t}`).toMatch(new RegExp(`<HelpLink topic=(?:"${t}"|\\{\\[[^\\]]*'${t}'[^\\]]*\\]\\}) />`))
      }
    }
  })
})
