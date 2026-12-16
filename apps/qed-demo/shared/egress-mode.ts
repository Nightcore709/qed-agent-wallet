/**
 * The money mode a PROCESS runs in, as the egress door and the page's policy read it (R17 stage 2). Kept in its own small module so that the wallet service, which cannot import the
 * server's core, can say its mode too: each process calls `setEgressMode` once when it starts.
 */
import type { MoneyMode } from '../server/mode.ts'

let currentMode: MoneyMode = 'paper'
export function setEgressMode(mode: MoneyMode): void { currentMode = mode }
export const egressMode = (): MoneyMode => currentMode
