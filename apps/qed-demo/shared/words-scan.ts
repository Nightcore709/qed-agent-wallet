/**
 * Finds the WORDS "rupee", "rupees" and "paise" in the text a person can read: string literals, template text and JSX text of a
 * source file (comments and identifiers are not text). Used by server/home-money-scan.test.ts, which holds the list of files that
 * may name the rupee and why. A household reads its own currency's name, never another's, unless the thing really is in that
 * currency (the rupee-only parts of QED) or the sentence says plainly that it works in rupees only.
 */
const WORD = /(?<![\w-])(rupees?|paise)(?![\w-])/i
/** A region that is only the class or key "paise" (a CSS class of the figure's decimals) names no currency. */
const isKey = (r: string): boolean => /^\s*paise\s*$/.test(r)

export interface WordHit { line: number; text: string }

/** Every line of `source` whose reader-visible text names the rupee or the paisa. `jsx` also reads text between tags. */
export function rupeeWordHits(source: string, jsx: boolean): WordHit[] {
  const hits: WordHit[] = []
  let inBlock = false, inTemplate = false
  const lines = source.split('\n')
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]!
    const t = line.trim()
    // a declaration at the left margin cannot be inside a template: a miscounted backtick is forgotten here
    if (/^(export|const|function|import|interface|type|let|\/\*\*|\/\/)/.test(line)) inTemplate = false
    if (inBlock) { if (t.includes('*/')) inBlock = false; continue }
    if (!inTemplate) {
      if (t.startsWith('/*')) { if (!t.includes('*/')) inBlock = true; continue }
      if (t.startsWith('//') || t.startsWith('* ') || t === '*') continue
    }
    // a line that says why it names the rupee: `rupee-ok: <reason>` in a comment on the same line
    if (/rupee-ok:\s*\S/.test(line)) continue
    const regions: string[] = []
    let cur = '', mode: 'code' | 'sq' | 'dq' | 'tpl' = inTemplate ? 'tpl' : 'code', depth = 0
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!, d = line[i + 1]
      if (mode === 'code') {
        if (c === '/' && d === '/' && (i === 0 || line[i - 1] !== ':')) break
        if (c === '/' && d === '*') { const e = line.indexOf('*/', i + 2); if (e < 0) { inBlock = true; break } i = e + 1; continue }
        if (c === "'" ) { mode = 'sq'; cur = ''; continue }
        if (c === '"') { mode = 'dq'; cur = ''; continue }
        if (c === '`') { mode = 'tpl'; cur = ''; inTemplate = true; continue }
        if (jsx && c === '>' && line[i - 1] !== '=' && line[i - 1] !== '-') {
          let j = i + 1
          while (j < line.length && line[j] !== '<' && line[j] !== '{' && line[j] !== '>') j++
          const text = line.slice(i + 1, j)
          if (!/[=;()]/.test(text)) regions.push(text)
        }
        continue
      }
      if (c === '\\') { i++; continue }
      if (mode === 'sq' && c === "'") { regions.push(cur); mode = 'code'; continue }
      if (mode === 'dq' && c === '"') { regions.push(cur); mode = 'code'; continue }
      if (mode === 'tpl') {
        if (depth > 0) { if (c === '{') depth++; else if (c === '}') depth--; continue }
        if (c === '$' && d === '{') { depth = 1; i++; continue }
        if (c === '`') { regions.push(cur); mode = 'code'; inTemplate = false; continue }
      }
      cur += c
    }
    if (mode === 'tpl' && inTemplate) regions.push(cur)
    if (regions.some((r) => WORD.test(r) && !isKey(r))) hits.push({ line: n + 1, text: t.slice(0, 200) })
  }
  return hits
}
