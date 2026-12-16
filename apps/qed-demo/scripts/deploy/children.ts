/**
 * The supervisor's three long-running children (scripts/deploy/supervise.ts builds them from here), and which of them
 * receives the key-encryption key's pipe in `live` (R17, ADR-6 A3, review C of stage 1). The answer is this explicit
 * flag, false by default; it is never inferred from how a child switches user. Only the wallet service reads the key (its
 * sealed secrets). The API and the engine run as a user of their own and hold no key (R15): they are not marked, whatever
 * their command line looks like.
 */
import { join } from 'node:path'

/** What a child runs, and whether it receives the key. Its name, its user (asApi, keepCaps) and its settings stay on the supervisor's own line for it. */
export interface ChildCommand { args: string[]; cwd: string; receivesKey?: boolean }

export function childSpecs(app: string): { wallet: ChildCommand; engine: ChildCommand; api: ChildCommand } {
  return {
    wallet: { args: [join(app, 'chain', 'serve.ts')], cwd: join(app, 'chain'), receivesKey: true },
    engine: { args: [join(app, 'server', 'main.ts'), 'engine'], cwd: app },
    api: { args: [join(app, 'server', 'main.ts'), 'api'], cwd: app },
  }
}
