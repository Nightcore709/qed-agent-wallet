// Test support: registers the resolve hook that records every module the process resolves (server/adapters/boundary.test.ts, the REAL module graph).
import { register } from 'node:module'
register('./graph-hooks.mjs', import.meta.url)
