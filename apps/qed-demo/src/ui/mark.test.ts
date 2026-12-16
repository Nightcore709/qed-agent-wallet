/**
 * QED's mark (R17 LOGO): every file of it is made by scripts/icons.ts from src/ui/mark.ts and the tokens, never by hand;
 * the PNGs are the sizes they say and were drawn from the SVGs as they are now; the mark is always drawn whole; and its
 * colours keep WCAG's 3:1 for a graphical object on every surface it sits on.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrast, fromHex, PNGS, pngSize, readTokens, sha256, shippedColours, shippedSvgs, SURFACES, surfaces, oklch, FAVICON_FILL } from '../../scripts/icons.ts'
import { MARK_BOX, MARK_PROOF, MARK_RING } from './mark.ts'

const APP = join(import.meta.dirname, '..', '..')
const pub = (f: string): Buffer => readFileSync(join(APP, 'public', f))
const tokens = readTokens(readFileSync(join(APP, 'src/styles/tokens.css'), 'utf8'))
const record = JSON.parse(pub('icons/icons.json').toString()) as { svgs: Record<string, string>; pngs: Record<string, { size: number; from: string; fromSha256: string; sha256: string }> }

describe('the files are made from the mark, not by hand', () => {
  it('each SVG the app serves is what scripts/icons.ts makes from src/ui/mark.ts and tokens.css now', () => {
    for (const [f, svg] of Object.entries(shippedSvgs(tokens))) expect(pub(f).toString(), `${f}: run node scripts/icons.ts build`).toBe(svg)
  })
  it('each PNG is the size it says and was drawn from the current SVG (the hashes recorded beside them)', () => {
    expect(Object.keys(record.pngs).sort()).toEqual(PNGS.map((p) => p.file).sort())
    for (const p of PNGS) {
      const png = pub(p.file), r = record.pngs[p.file]!
      expect(pngSize(png), p.file).toEqual({ width: p.size, height: p.size })
      expect(r.from, p.file).toBe(p.from)
      expect(r.fromSha256, `${p.file} was drawn from an older ${p.from}: run node scripts/icons.ts build`).toBe(sha256(pub(p.from)))
      expect(r.sha256, `${p.file} is not the PNG the script made`).toBe(sha256(png))
    }
  })
  it('the manifest names the icons there are, at their sizes, and its colours are the tile', () => {
    const m = JSON.parse(pub('manifest.webmanifest').toString()) as { background_color: string; theme_color: string; icons: { src: string; sizes: string; type: string; purpose: string }[] }
    for (const i of m.icons) {
      const f = i.src.replace(/^\//, '')
      if (i.type === 'image/png') expect(pngSize(pub(f)), i.src).toEqual({ width: Number(i.sizes.split('x')[0]), height: Number(i.sizes.split('x')[1]) })
      else expect(pub(f).toString(), i.src).toContain('<svg')
    }
    expect(m.icons.some((i) => i.purpose === 'maskable' && i.src === '/icons/icon-maskable-512.png')).toBe(true)
    expect(m.background_color.toUpperCase()).toBe(shippedColours(tokens).tile)
    expect(m.theme_color.toUpperCase()).toBe(shippedColours(tokens).tile)
  })
  it('the favicon is the lead\'s tile: night ground, rx 7, a fixed night ring and square filling at least 80% of it', () => {
    const svg = pub('favicon.svg').toString(), c = shippedColours(tokens)
    expect(svg).toContain(`<rect width="32" height="32" rx="7" fill="${c.tile}"/>`)
    expect([c.tile, c.ring, c.proof]).toEqual(['#070604', '#F4F0E7', '#71D9ED'])
    expect(FAVICON_FILL).toBeGreaterThanOrEqual(0.8)
  })
})

describe('the mark is always whole', () => {
  it('every picture of it has the ring and the square: the Logo, the Seal and the three files', () => {
    const kit = readFileSync(join(APP, 'src/ui/kit.tsx'), 'utf8')
    expect(kit.match(/d=\{MARK_RING\}/g)?.length).toBe(2)
    expect(kit.match(/d=\{MARK_PROOF\}/g)?.length).toBe(2)
    for (const f of Object.keys(shippedSvgs(tokens))) { const s = pub(f).toString(); expect(s, f).toContain(MARK_RING); expect(s, f).toContain(MARK_PROOF) }
  })
  it('the square is flat and inside the box the icons are centred on', () => {
    expect(MARK_PROOF).toBe('M18 18h10v10H18Z')
    expect(MARK_RING.startsWith('M3 14a11 11 0 1 0 22 0')).toBe(true)
    expect(MARK_BOX).toEqual({ x: 3, y: 3, w: 25, h: 25 })
  })
})

describe('contrast: 3:1 or more for each colour of the mark (WCAG 1.4.11)', () => {
  it('the Logo\'s ink and tide on the ground, the bar, the sign-in pane, a sheet and the strongest light, in both themes', () => {
    for (const theme of ['day', 'night'] as const) {
      const s = surfaces(tokens[theme])
      for (const tok of ['--ink', '--qed']) for (const n of SURFACES) {
        const r = contrast(oklch(tokens[theme][tok]!).rgba, s[n]!)
        expect(r, `${theme} ${tok} on ${n}`).toBeGreaterThanOrEqual(3)
      }
    }
  })
  it('the ring and the square on their tile, and the tile on the day ground (the tab and the launcher)', () => {
    const c = shippedColours(tokens)
    expect(contrast(fromHex(c.ring), fromHex(c.tile))).toBeGreaterThanOrEqual(3)
    expect(contrast(fromHex(c.proof), fromHex(c.tile))).toBeGreaterThanOrEqual(3)
    expect(contrast(fromHex(c.tile), oklch(tokens.day['--ground']!).rgba)).toBeGreaterThanOrEqual(3)
  })
})
