/** Writes server/no-session-routes.json from the dispatcher (R17, ADR-3 A3): `node scripts/no-session-routes.ts`. A test fails when the file and the dispatcher differ. */
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { noSessionRoutes } from '../server/no-session.ts'

export const renderNoSession = (): string => `${JSON.stringify({ about: 'Every route that needs no session, generated from the dispatcher (server/no-session.ts). Regenerate with `npm run no-session:gen`; a change here is reviewed.', count: noSessionRoutes().length, routes: noSessionRoutes() }, null, 2)}\n`
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'server', 'no-session-routes.json')
  writeFileSync(file, renderNoSession())
  console.log(`wrote ${file}: ${noSessionRoutes().length} routes`)
}
