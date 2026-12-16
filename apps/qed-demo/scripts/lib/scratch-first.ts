/** Import this FIRST: ES modules run in import order, so the scratch rule is judged before any heavy module of the script loads (a refusal is then fast and touches nothing). */
import { basename } from 'node:path'
import { requireScratch } from './scratch-only.ts'

requireScratch(basename(process.argv[1] ?? 'script'))
