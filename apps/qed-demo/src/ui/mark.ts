/**
 * QED's mark (R17): a Q that ends in the square mathematicians draw when something is proved. One geometry, on a
 * 32-unit grid, for every picture of it: the Logo and the Seal (kit.tsx) draw it inline, and scripts/icons.ts makes the
 * favicon and the installed-app icons from it. It is always drawn whole; the square is never drawn on its own, and it
 * stays flat (DESIGN.md M3).
 */
/** The ring of the Q: centre (14, 14), outer radius 11, inner radius 7; drawn with fill-rule evenodd. */
export const MARK_RING = 'M3 14a11 11 0 1 0 22 0a11 11 0 1 0-22 0ZM7 14a7 7 0 1 0 14 0a7 7 0 1 0-14 0Z'
/** The tail: the end-of-proof square, 10 units, over the ring's lower right. */
export const MARK_PROOF = 'M18 18h10v10H18Z'
/** The box of the whole mark on the grid (the ring from 3 to 25, the square to 28). */
export const MARK_BOX = { x: 3, y: 3, w: 25, h: 25 } as const
