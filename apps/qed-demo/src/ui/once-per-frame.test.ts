/**
 * R17 round 3, the lead's item 2 (WebKit): Home's card board laid itself out inside its ResizeObserver's callback, changing the size of
 * the very cards it watches, so the browser reported "ResizeObserver loop completed with undelivered notifications" as a page error
 * (browser/tests/cross-browser-r15.spec.ts:62). Found by evidence/design/r17-design/tools/ro-probe.ts on the lane's stack: the board's
 * callback over section.panel.hm-* ran twice in the frame of each error. The pass the observer asks for now runs once, in the next
 * animation frame; the board's own first pass, and a pass a new card or a disclosure asks for, are unchanged.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { oncePerFrame } from './kit.tsx'

let queued: Map<number, () => void>, next: number
const g = globalThis as unknown as { requestAnimationFrame?: (cb: () => void) => number; cancelAnimationFrame?: (id: number) => void }
const saved = { raf: g.requestAnimationFrame, caf: g.cancelAnimationFrame }
beforeEach(() => {
  queued = new Map(); next = 1
  g.requestAnimationFrame = (cb) => { const id = next++; queued.set(id, cb); return id }
  g.cancelAnimationFrame = (id) => { queued.delete(id) }
})
afterEach(() => { g.requestAnimationFrame = saved.raf; g.cancelAnimationFrame = saved.caf })
const frame = (): void => { const now = [...queued.values()]; queued.clear(); now.forEach((cb) => cb()) }

describe('work asked for by a ResizeObserver runs once, in the next animation frame', () => {
  it('nothing runs while the observer delivers; asked three times, it runs once in the frame', () => {
    let runs = 0
    const later = oncePerFrame(() => { runs++ })
    later.ask(); later.ask(); later.ask()
    expect(runs).toBe(0)
    frame()
    expect(runs).toBe(1)
    frame()
    expect(runs).toBe(1)
  })
  it('asked again after it ran, it runs again in the following frame', () => {
    let runs = 0
    const later = oncePerFrame(() => { runs++ })
    later.ask(); frame(); later.ask(); frame()
    expect(runs).toBe(2)
  })
  it('cancelled (the board is taken down), it never runs', () => {
    let runs = 0
    const later = oncePerFrame(() => { runs++ })
    later.ask(); later.cancel(); frame()
    expect(runs).toBe(0)
  })
  it('the board\'s observer asks for a pass, and the board cancels a pending one when it is taken down (src/ui/kit.tsx useMasonry)', () => {
    const src = readFileSync(join(import.meta.dirname, 'kit.tsx'), 'utf8')
    const board = src.slice(src.indexOf('export function useMasonry('), src.indexOf('export function useStickySide'))
    expect(board).toContain('new ResizeObserver(later.ask)')
    expect(board).toMatch(/later\.cancel\(\)/)
    expect(board).not.toContain('new ResizeObserver(apply)')
  })
})
