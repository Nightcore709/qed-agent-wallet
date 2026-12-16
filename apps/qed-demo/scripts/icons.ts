/**
 * QED's mark: every picture of it is made from one geometry by this script, never by hand (R17 LOGO).
 *
 *   node scripts/icons.ts build          the favicon, the installed-app icons and their PNGs in public/, from
 *                                        src/ui/mark.ts and the tokens; public/icons/icons.json records what each PNG
 *                                        was made from (src/ui/mark.test.ts checks it)
 *   node scripts/icons.ts sheet <dir>    a contact sheet of a mark in <dir>/favicon.svg: <dir>/sheet.png (the R17 ideas)
 *
 * A mark for a sheet is one SVG on a 32-unit grid: its shapes carry class "i" (ink, the household's part) or "t" (tide,
 * QED's own hand, DESIGN.md M2), and its <style> gives both themes' colours, day first and night under
 * `prefers-color-scheme: dark`. The installed-app icons are made from the same shapes: a night tile (the manifest's
 * background) and a full-bleed maskable icon whose shapes stay inside the safe zone, the central circle of 80% diameter.
 *
 * Colours are the tokens of src/styles/tokens.css (day: the first `:root` block; night: `:root[data-theme="dark"]`),
 * converted from OKLCH to sRGB here and checked against the browser's own conversion. Contrast is WCAG 2.2's ratio; a
 * mark is a graphical object, so each of its colours needs 3:1 against what it sits on (1.4.11).
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MARK_BOX, MARK_PROOF, MARK_RING } from '../src/ui/mark.ts'

const APP = join(dirname(fileURLToPath(import.meta.url)), '..')

// ------------------------------------------------------------------------------------------------ colour
export type Rgba = [number, number, number, number]

/** CSS `oklch(L% C H [/ A])` to 8-bit sRGB, with whether it lies inside sRGB (outside, each channel is clipped). */
export function oklch(css: string): { rgba: Rgba; inGamut: boolean } {
  const m = css.match(/^oklch\(\s*([\d.]+)%\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+))?\s*\)$/)
  if (!m) throw new Error(`not an oklch() colour: ${css}`)
  const L = Number(m[1]) / 100, C = Number(m[2]), h = (Number(m[3]) * Math.PI) / 180, alpha = m[4] === undefined ? 1 : Number(m[4])
  const a = C * Math.cos(h), b = C * Math.sin(h)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const lin = [4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s]
  const inGamut = lin.every((v) => v >= -1e-4 && v <= 1 + 1e-4)
  const enc = (v: number): number => { const x = Math.min(1, Math.max(0, v)); return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)) }
  return { rgba: [enc(lin[0]!), enc(lin[1]!), enc(lin[2]!), alpha], inGamut }
}
export const hex = (c: Rgba): string => '#' + c.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()
export const fromHex = (h: string): Rgba => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1) as Rgba
/** A translucent colour laid over an opaque one, as the browser blends them (in sRGB). */
export const over = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map((i) => Math.round(top[i]! * top[3] + under[i]! * (1 - top[3]))).concat(1) as Rgba
export function luminance(c: Rgba): number {
  const f = (v: number): number => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])
}
export const contrast = (x: Rgba, y: Rgba): number => { const a = luminance(x), b = luminance(y); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) }

export type Theme = 'day' | 'night'
/** The custom properties of tokens.css by theme: day is the first `:root {` block, night is `:root[data-theme="dark"]`. */
export function readTokens(css: string): Record<Theme, Record<string, string>> {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const body = (selector: RegExp): string => {
    const at = text.search(selector)
    if (at < 0) throw new Error(`tokens.css: no block ${selector}`)
    let i = text.indexOf('{', at), depth = 0
    const from = i
    for (; i < text.length; i++) { if (text[i] === '{') depth++; else if (text[i] === '}' && --depth === 0) break }
    return text.slice(from + 1, i)
  }
  const decls = (b: string): Record<string, string> => Object.fromEntries([...b.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]))
  return { day: decls(body(/:root\s*\{/)), night: decls(body(/:root\[data-theme="dark"\]\s*\{/)) }
}

/** The surfaces the mark sits on, per theme, each made opaque over the ground: the page, the top bar (and the
 *  operator console's bar), the sign-in card, an opaque sheet, and the atmosphere's strongest light. */
export const SURFACES = ['--ground', '--bar', '--pane-3', '--sheet', '--glow-a'] as const
export function surfaces(tokens: Record<string, string>): Record<string, Rgba> {
  const ground = oklch(tokens['--ground']!).rgba
  return Object.fromEntries(SURFACES.map((n) => { const c = oklch(tokens[n]!).rgba; return [n, c[3] < 1 ? over(c, ground) : c] }))
}

// ------------------------------------------------------------------------------------------------ the mark
export interface Mark { title: string; desc: string; shapes: { cls: 'i' | 't'; markup: string }[]; colours: Record<Theme, { i: string; t: string }> }

/** Reads the mark's SVG: its title and description, its shapes by class, and both themes' colours from its <style>. */
export function readMark(svg: string): Mark {
  const title = svg.match(/<title>([\s\S]*?)<\/title>/)?.[1]?.trim() ?? ''
  const desc = svg.match(/<desc>([\s\S]*?)<\/desc>/)?.[1]?.trim() ?? ''
  const style = svg.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? ''
  const at = style.indexOf('@media')
  const rule = (part: string, cls: string): string => {
    const m = part.match(new RegExp(`\\.${cls}\\s*\\{\\s*fill\\s*:\\s*(#[0-9A-Fa-f]{6})\\s*;?\\s*\\}`))
    if (!m) throw new Error(`the mark's <style> has no fill for .${cls}`)
    return m[1]!.toUpperCase()
  }
  const dayPart = at < 0 ? style : style.slice(0, at), nightPart = at < 0 ? '' : style.slice(at)
  if (!/prefers-color-scheme\s*:\s*dark/.test(nightPart)) throw new Error('the mark needs its night colours under @media (prefers-color-scheme: dark)')
  const shapes = [...svg.matchAll(/<(path|rect|circle)\b[^>]*\bclass="(i|t)"[^>]*\/>/g)].map((m) => ({ cls: m[2] as 'i' | 't', markup: m[0] }))
  if (!shapes.length) throw new Error('the mark has no shapes with class "i" or "t"')
  return { title, desc, shapes, colours: { day: { i: rule(dayPart, 'i'), t: rule(dayPart, 't') }, night: { i: rule(nightPart, 'i'), t: rule(nightPart, 't') } } }
}

/** The shapes with their colours written in, moved and scaled about the grid's centre so their box is centred. */
function placed(mark: Mark, theme: Theme, box: Box, scale: number): string {
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2
  const body = mark.shapes.map((s) => s.markup.replace(/\sclass="[it]"/, ` fill="${mark.colours[theme][s.cls]}"`)).join('')
  return `<g transform="translate(16 16) scale(${+scale.toFixed(4)}) translate(${+(-cx).toFixed(3)} ${+(-cy).toFixed(3)})">${body}</g>`
}
export interface Box { x: number; y: number; w: number; h: number }
/** The installed-app icon ("any"): the night ground as a rounded tile, the mark at 62.5% of it. */
export function tileSvg(mark: Mark, box: Box, ground: string): string {
  const scale = 20 / Math.max(box.w, box.h)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><title>${mark.title}</title><rect width="32" height="32" rx="7" fill="${ground}"/>${placed(mark, 'night', box, scale)}</svg>`
}
/** The maskable icon: full bleed, the mark's box inside 96% of the safe zone (the central circle of 80% diameter). */
export function maskableSvg(mark: Mark, box: Box, ground: string): string {
  const scale = (0.4 * 32 * 0.96) / Math.hypot(box.w / 2, box.h / 2)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><title>${mark.title}</title><rect width="32" height="32" fill="${ground}"/>${placed(mark, 'night', box, scale)}</svg>`
}

// ------------------------------------------------------------------------------------------------ the contact sheet
const dataUrl = (svg: string): string => 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')

interface Row { theme: Theme; colour: 'i' | 't'; hex: string; ratios: Record<string, number> }
export function contrastRows(mark: Mark, tokens: Record<Theme, Record<string, string>>): Row[] {
  const rows: Row[] = []
  for (const theme of ['day', 'night'] as const) {
    const s = surfaces(tokens[theme])
    for (const colour of ['i', 't'] as const) {
      const c = fromHex(mark.colours[theme][colour])
      rows.push({ theme, colour, hex: mark.colours[theme][colour], ratios: Object.fromEntries(Object.entries(s).map(([n, bg]) => [n, contrast(c, bg)])) })
    }
  }
  return rows
}

async function sheet(dir: string): Promise<void> {
  const { chromium } = await import('playwright')
  const svg = readFileSync(join(dir, 'favicon.svg'), 'utf8')
  const mark = readMark(svg)
  const tokens = readTokens(readFileSync(join(APP, 'src/styles/tokens.css'), 'utf8'))
  const ground = { day: hex(oklch(tokens.day['--ground']!).rgba), night: hex(oklch(tokens.night['--ground']!).rgba) }
  const bar = { day: hex(surfaces(tokens.day)['--bar']!), night: hex(surfaces(tokens.night)['--bar']!) }

  // the mark's colours must be the tokens: --ink for "i", --qed for "t", in each theme
  const want = { i: '--ink', t: '--qed' } as const
  const lines: string[] = []
  for (const theme of ['day', 'night'] as const) for (const k of ['i', 't'] as const) {
    const tok = oklch(tokens[theme][want[k]]!)
    const ok = hex(tok.rgba) === mark.colours[theme][k]
    lines.push(`${theme} .${k} ${mark.colours[theme][k]} = ${want[k]} ${tokens[theme][want[k]]} -> ${hex(tok.rgba)}${tok.inGamut ? '' : ' (outside sRGB, clipped)'} ${ok ? 'ok' : 'MISMATCH'}`)
    if (!ok) throw new Error(lines.at(-1))
  }
  const rows = contrastRows(mark, tokens)
  const worst = Math.min(...rows.flatMap((r) => Object.values(r.ratios)))

  const font = readFileSync(join(APP, 'src/fonts/inter-tight/inter-tight-latin-wght-normal.woff2')).toString('base64')
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    // the box of the shapes, measured by the browser
    const probe = await (await browser.newContext()).newPage()
    await probe.setContent(`<!doctype html>${svg.replace(/<\?xml[^>]*>/, '')}`)
    const box = await probe.evaluate(() => { const s = document.querySelector('svg')!; const g = document.createElementNS('http://www.w3.org/2000/svg', 'g'); for (const el of [...s.querySelectorAll('.i,.t')]) g.appendChild(el); s.appendChild(g); const b = (g as SVGGElement).getBBox(); return { x: b.x, y: b.y, w: b.width, h: b.height } })
    const tile = tileSvg(mark, box, ground.night), mask = maskableSvg(mark, box, ground.night)

    // the night row draws the mark with its dark-scheme rule always on: the same colours a dark browser draws (checked below)
    const nightSvg = svg.replace(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/, '@media all')
    const pane = (theme: Theme): string => {
      const bg = ground[theme], url = dataUrl(theme === 'day' ? svg : nightSvg)
      return `<div class="row" style="background:${bg};color:${theme === 'day' ? '#201712' : '#F4F0E7'}">
        <div class="lab">${theme === 'day' ? 'Day' : 'Night'} ground ${bg}</div>
        ${[16, 32, 192, 512].map((s) => `<figure><img src="${url}" width="${s}" height="${s}" alt=""><figcaption>${s}</figcaption></figure>`).join('')}
        <figure><canvas class="nn" data-src="${url}" data-bg="${bg}" width="128" height="128"></canvas><figcaption>16 px, 8&times; nearest neighbour</figcaption></figure>
        <figure class="bar" style="background:${bar[theme]}"><img src="${url}" width="26" height="26" alt=""><b>QED</b><figcaption>top bar ${bar[theme]}</figcaption></figure>
      </div>`
    }
    const table = `<table><tr><th>theme</th><th>colour</th>${SURFACES.map((n) => `<th>${n}</th>`).join('')}</tr>${rows.map((r) => `<tr><td>${r.theme}</td><td>${r.colour === 'i' ? 'ink' : 'tide'} ${r.hex}</td>${SURFACES.map((n) => `<td>${r.ratios[n]!.toFixed(2)}</td>`).join('')}</tr>`).join('')}
      <tr><td>tile</td><td>night ground ${ground.night}</td><td colspan="5">ink ${contrast(fromHex(mark.colours.night.i), fromHex(ground.night)).toFixed(2)}, tide ${contrast(fromHex(mark.colours.night.t), fromHex(ground.night)).toFixed(2)} on the tile; the tile's edge on the day ground ${contrast(fromHex(ground.night), fromHex(ground.day)).toFixed(2)}</td></tr></table>`
    const html = `<!doctype html><meta charset="utf-8"><style>
      @font-face { font-family: 'Inter Tight'; src: url(data:font/woff2;base64,${font}) format('woff2'); font-weight: 100 900; }
      body { margin: 0; padding: 24px; background: #8A8580; font: 15px/1.4 'Inter Tight', system-ui; color: #070604; width: 1340px; }
      h1 { margin: 0 0 4px; font-size: 26px; font-weight: 720; } p { margin: 0 0 14px; max-width: 1240px; }
      .row { display: flex; align-items: flex-end; gap: 22px; padding: 16px 18px; border-radius: 8px; margin-bottom: 10px; }
      .lab { width: 110px; align-self: flex-start; font-size: 13px; }
      figure { margin: 0; display: grid; justify-items: center; gap: 6px; } figcaption { font-size: 12px; }
      canvas.nn { width: 128px; height: 128px; image-rendering: pixelated; }
      .bar { grid-auto-flow: column; align-items: center; gap: 10px; padding: 10px 16px; border-radius: 999px; }
      .bar b { font-size: 20px; font-weight: 720; letter-spacing: .04em; } .bar figcaption { grid-row: 2; grid-column: 1 / span 2; }
      .apps { display: flex; align-items: flex-end; gap: 22px; padding: 16px 18px; border-radius: 8px; background: #D8D2CA; margin-bottom: 10px; }
      .safe { position: relative; } .safe svg.ring { position: absolute; left: 0; top: 0; }
      .circle img { clip-path: circle(50%); }
      table { border-collapse: collapse; font-size: 13px; background: #F4EEE6; } th, td { padding: 4px 10px; border: 1px solid #C9C2B8; text-align: left; font-variant-numeric: tabular-nums; }
    </style>
    <h1>${esc(mark.title)}</h1><p>${esc(mark.desc)}</p>
    ${pane('day')}${pane('night')}
    <div class="apps">
      <figure><img src="${dataUrl(tile)}" width="192" height="192" alt=""><figcaption>icon 192 (any)</figcaption></figure>
      <figure class="safe"><img src="${dataUrl(mask)}" width="512" height="512" alt=""><svg class="ring" width="512" height="512" viewBox="0 0 512 512"><circle cx="256" cy="256" r="204.8" fill="none" stroke="#FF3B30" stroke-width="2" stroke-dasharray="8 6"/></svg><figcaption>maskable 512, the safe zone (80% circle) in red: <span id="outside"></span></figcaption></figure>
      <figure class="circle"><img src="${dataUrl(mask)}" width="192" height="192" alt=""><figcaption>maskable, cut to a circle</figcaption></figure>
      <figure><img src="${dataUrl(mask)}" width="180" height="180" alt=""><figcaption>apple-touch 180</figcaption></figure>
    </div>
    ${table}
    <p style="margin-top:8px;font-size:13px">Lowest ratio of any colour of the mark on any surface: <b>${worst.toFixed(2)}</b> (WCAG 1.4.11 asks 3.00). Rendered by apps/qed-demo/scripts/icons.ts from ${esc(dir.replace(APP + '/', ''))}/favicon.svg.</p>
    <script>
      const load = (src, w, h, bg) => new Promise((ok) => { const img = new Image(); img.onload = () => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); if (bg) { x.fillStyle = bg; x.fillRect(0, 0, w, h) } x.drawImage(img, 0, 0, w, h); ok(c) }; img.src = src })
      window.ready = (async () => {
        for (const cv of document.querySelectorAll('canvas.nn')) { const small = await load(cv.dataset.src, 16, 16, cv.dataset.bg); const x = cv.getContext('2d'); x.imageSmoothingEnabled = false; x.drawImage(small, 0, 0, 128, 128) }
        const m = await load(${JSON.stringify(dataUrl(mask))}, 512, 512, null); const d = m.getContext('2d').getImageData(0, 0, 512, 512).data
        const g = [${fromHex(ground.night).slice(0, 3).join(',')}]; let n = 0
        for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) { if (Math.hypot(x + .5 - 256, y + .5 - 256) <= 204.8) continue; const i = (y * 512 + x) * 4; if (Math.abs(d[i] - g[0]) + Math.abs(d[i + 1] - g[1]) + Math.abs(d[i + 2] - g[2]) > 6) n++ }
        document.getElementById('outside').textContent = n + ' pixels of the mark outside it'
        return n
      })()
    </script>`

    // the colours a browser drew the mark in, the two most frequent opaque ones
    const colours = async (scheme: 'light' | 'dark', url: string): Promise<string[]> => {
      const p = await (await browser.newContext({ colorScheme: scheme })).newPage()
      await p.setContent('<!doctype html><body></body>')
      return p.evaluate(async (u: string) => {
        const img = new Image(); await new Promise((ok) => { img.onload = ok; img.src = u })
        const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d')!; x.drawImage(img, 0, 0, 256, 256)
        const d = x.getImageData(0, 0, 256, 256).data; const n = new Map<string, number>()
        for (let i = 0; i < d.length; i += 4) if (d[i + 3] === 255) { const k = '#' + [d[i]!, d[i + 1]!, d[i + 2]!].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase(); n.set(k, (n.get(k) ?? 0) + 1) }
        return [...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map((e) => e[0]).sort()
      }, url)
    }
    const lightDrew = await colours('light', dataUrl(svg)), darkDrew = await colours('dark', dataUrl(svg)), forcedDrew = await colours('light', dataUrl(nightSvg))
    const expect = (t: Theme) => [mark.colours[t].i, mark.colours[t].t].sort().join(' ')
    lines.push(`a light browser drew the mark in ${lightDrew.join(' ')} (day: ${expect('day')}); a dark one in ${darkDrew.join(' ')} (night: ${expect('night')}); the sheet's night row in ${forcedDrew.join(' ')}`)
    if (lightDrew.join(' ') !== expect('day') || darkDrew.join(' ') !== expect('night') || forcedDrew.join(' ') !== expect('night')) process.exitCode = 1

    const page = await (await browser.newContext({ viewport: { width: 1388, height: 900 }, deviceScaleFactor: 1, colorScheme: 'light' })).newPage()
    await page.setContent(html)
    const outside = await page.evaluate(() => (window as unknown as { ready: Promise<number> }).ready)
    const browserHex = await page.evaluate((list: string[]) => list.map((css) => { const c = document.createElement('canvas'); c.width = c.height = 1; const x = c.getContext('2d')!; x.fillStyle = css; x.fillRect(0, 0, 1, 1); const d = x.getImageData(0, 0, 1, 1).data; return '#' + [d[0]!, d[1]!, d[2]!].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase() }), [tokens.day['--ink']!, tokens.day['--qed']!, tokens.night['--ink']!, tokens.night['--qed']!, tokens.day['--ground']!, tokens.night['--ground']!])
    lines.push(`the browser's own conversion of day ink, day tide, night ink, night tide, day ground, night ground: ${browserHex.join(' ')}`)
    const out = join(dir, 'sheet.png')
    await page.screenshot({ path: out, fullPage: true })
    lines.push(`box of the shapes ${JSON.stringify(box)}; maskable: ${outside} pixels outside the safe zone; lowest contrast ${worst.toFixed(2)}`)
    lines.push(...rows.map((r) => `${r.theme} ${r.colour === 'i' ? 'ink ' : 'tide'} ${r.hex}: ${SURFACES.map((n) => `${n} ${r.ratios[n]!.toFixed(2)}`).join(', ')}`))
    lines.push(`tile ${ground.night}: night ink ${contrast(fromHex(mark.colours.night.i), fromHex(ground.night)).toFixed(2)}, night tide ${contrast(fromHex(mark.colours.night.t), fromHex(ground.night)).toFixed(2)}; tile edge on the day ground ${contrast(fromHex(ground.night), fromHex(ground.day)).toFixed(2)}`)
    lines.push(`wrote ${out}`)
    console.log(lines.join('\n'))
    if (outside !== 0) process.exitCode = 1
  } finally {
    await browser.close()
  }
}

// ------------------------------------------------------------------------------------------------ the shipped files
/** The colours of the shipped files, all night tokens: the tile is the manifest's background, --ground. */
export function shippedColours(tokens: Record<Theme, Record<string, string>>): { tile: string; ring: string; proof: string } {
  return { tile: hex(oklch(tokens.night['--ground']!).rgba), ring: hex(oklch(tokens.night['--ink']!).rgba), proof: hex(oklch(tokens.night['--qed']!).rgba) }
}
/** The favicon's mark fills 26 of the tile's 32 units (81%), so it stays legible at 16 px; the app icon's fills 20 (62.5%). */
export const FAVICON_FILL = 26 / 32, TILE_FILL = 20 / 32
const shapes = (c: { ring: string; proof: string }, size: number): string => {
  const s = size / Math.max(MARK_BOX.w, MARK_BOX.h), cx = MARK_BOX.x + MARK_BOX.w / 2, cy = MARK_BOX.y + MARK_BOX.h / 2
  return `<g transform="translate(16 16) scale(${+s.toFixed(4)}) translate(${-cx} ${-cy})"><path fill="${c.ring}" fill-rule="evenodd" d="${MARK_RING}"/><path fill="${c.proof}" d="${MARK_PROOF}"/></g>`
}
/** The three SVGs the app serves, made from src/ui/mark.ts and the tokens. The favicon is a night tile, not a mark that
 *  follows the theme: a tab's colour can differ from the page's scheme (a browser theme, a custom theme), and a ring
 *  drawn for the wrong one fades into the tab; on its own tile the mark reads on any tab. */
export function shippedSvgs(tokens: Record<Theme, Record<string, string>>): Record<'favicon.svg' | 'icons/mark.svg' | 'icons/mark-maskable.svg', string> {
  const c = shippedColours(tokens)
  const head = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><title>QED</title>'
  const safe = (0.4 * 32 * 0.96) * 2 * Math.max(MARK_BOX.w, MARK_BOX.h) / Math.hypot(MARK_BOX.w, MARK_BOX.h)
  return {
    'favicon.svg': `${head}<rect width="32" height="32" rx="7" fill="${c.tile}"/>${shapes(c, 32 * FAVICON_FILL)}</svg>\n`,
    'icons/mark.svg': `${head}<rect width="32" height="32" rx="7" fill="${c.tile}"/>${shapes(c, 32 * TILE_FILL)}</svg>\n`,
    'icons/mark-maskable.svg': `${head}<rect width="32" height="32" fill="${c.tile}"/>${shapes(c, safe)}</svg>\n`,
  }
}
/** Each PNG, its pixel size and the SVG it is drawn from. A tile's corners stay transparent; the full-bleed ones are opaque. */
export const PNGS = [
  { file: 'icons/icon-192.png', size: 192, from: 'icons/mark.svg' },
  { file: 'icons/icon-512.png', size: 512, from: 'icons/mark.svg' },
  { file: 'icons/icon-maskable-512.png', size: 512, from: 'icons/mark-maskable.svg' },
  { file: 'icons/apple-touch-icon.png', size: 180, from: 'icons/mark-maskable.svg' },
] as const
export const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')
/** A PNG's width and height, from its IHDR chunk. */
export function pngSize(b: Buffer): { width: number; height: number } {
  if (b.length < 24 || b.toString('latin1', 1, 4) !== 'PNG' || b.toString('latin1', 12, 16) !== 'IHDR') throw new Error('not a PNG')
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
}

async function build(): Promise<void> {
  const { chromium } = await import('playwright')
  const pub = join(APP, 'public')
  const tokens = readTokens(readFileSync(join(APP, 'src/styles/tokens.css'), 'utf8'))
  const svgs = shippedSvgs(tokens)
  for (const [f, s] of Object.entries(svgs)) writeFileSync(join(pub, f), s)
  const c = shippedColours(tokens)
  const lines = [`colours: tile ${c.tile} (night --ground), ring ${c.ring} (night --ink) ${contrast(fromHex(c.ring), fromHex(c.tile)).toFixed(2)}:1, square ${c.proof} (night --qed) ${contrast(fromHex(c.proof), fromHex(c.tile)).toFixed(2)}:1 on the tile`]
  const record: { generatedBy: string; svgs: Record<string, string>; pngs: Record<string, { size: number; from: string; fromSha256: string; sha256: string }> } = { generatedBy: 'apps/qed-demo/scripts/icons.ts build', svgs: {}, pngs: {} }
  for (const [f, s] of Object.entries(svgs)) record.svgs[f] = sha256(s)
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    // the box of the shapes as the browser measures it must be the one src/ui/mark.ts declares
    const probe = await (await browser.newContext()).newPage()
    await probe.setContent(`<!doctype html><svg viewBox="0 0 32 32"><g id="m"><path fill-rule="evenodd" d="${MARK_RING}"/><path d="${MARK_PROOF}"/></g></svg>`)
    const box = await probe.evaluate(() => { const b = (document.getElementById('m') as unknown as SVGGElement).getBBox(); return { x: b.x, y: b.y, w: b.width, h: b.height } })
    if (JSON.stringify(box) !== JSON.stringify(MARK_BOX)) throw new Error(`the mark's box is ${JSON.stringify(box)}, mark.ts says ${JSON.stringify(MARK_BOX)}`)
    for (const p of PNGS) {
      const svg = svgs[p.from]
      const page = await (await browser.newContext({ viewport: { width: p.size, height: p.size }, deviceScaleFactor: 1 })).newPage()
      await page.setContent(`<!doctype html><body style="margin:0;background:transparent"><img id="i" width="${p.size}" height="${p.size}" style="display:block" src="${dataUrl(svg)}"></body>`)
      await page.waitForFunction(() => (document.getElementById('i') as HTMLImageElement).complete)
      const png = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: p.size, height: p.size } })
      const { width, height } = pngSize(png)
      if (width !== p.size || height !== p.size) throw new Error(`${p.file} came out ${width}x${height}`)
      // what a launcher sees: the tile's corners are clear, a full-bleed icon has none; and nothing of the mark
      // outside a maskable icon's safe zone
      const check = await page.evaluate(({ size, maskable }: { size: number; maskable: boolean }) => {
        const img = document.getElementById('i') as HTMLImageElement, cv = document.createElement('canvas'); cv.width = cv.height = size
        const x = cv.getContext('2d')!; x.drawImage(img, 0, 0, size, size); const d = x.getImageData(0, 0, size, size).data
        const at = (px: number, py: number) => Array.from(d.slice((py * size + px) * 4, (py * size + px) * 4 + 4))
        const corner = at(0, 0)[3]!, tile = at(Math.floor(size / 2), 2)
        let outside = 0
        if (maskable) for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
          if (Math.hypot(px + .5 - size / 2, py + .5 - size / 2) <= .4 * size) continue
          const q = at(px, py); if (Math.abs(q[0]! - tile[0]!) + Math.abs(q[1]! - tile[1]!) + Math.abs(q[2]! - tile[2]!) > 6) outside++
        }
        return { corner, outside }
      }, { size: p.size, maskable: p.from === 'icons/mark-maskable.svg' })
      const full = p.from === 'icons/mark-maskable.svg'
      if (full ? check.corner !== 255 : check.corner !== 0) throw new Error(`${p.file}: corner alpha ${check.corner}`)
      if (check.outside) throw new Error(`${p.file}: ${check.outside} pixels of the mark outside the safe zone`)
      writeFileSync(join(pub, p.file), png)
      record.pngs[p.file] = { size: p.size, from: p.from, fromSha256: sha256(svg), sha256: sha256(png) }
      lines.push(`${p.file} ${p.size}x${p.size} from ${p.from}: corner alpha ${check.corner}${full ? `, ${check.outside} pixels outside the safe zone` : ''}`)
    }
  } finally {
    await browser.close()
  }
  writeFileSync(join(pub, 'icons/icons.json'), JSON.stringify(record, null, 2) + '\n')
  lines.push('wrote public/favicon.svg, public/icons/mark.svg, public/icons/mark-maskable.svg, the four PNGs and public/icons/icons.json')
  console.log(lines.join('\n'))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2)
  if (cmd === 'sheet' && arg) await sheet(resolve(arg))
  else if (cmd === 'build') await build()
  else { console.error('usage: node scripts/icons.ts build | sheet <dir with favicon.svg>'); process.exitCode = 2 }
}
