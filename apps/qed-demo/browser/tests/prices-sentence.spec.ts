/**
 * The session's price sentence (server/deployment.ts pricesStatement) on a REAL stack started as a public address that may not show some providers: the signed-out session says
 * "generated" when no market's permission is recorded (R17 H-PUBFIX2, M1: it shows no live price), with the sentences the welcome page and Home read. Read over HTTP with the stack's public Host name.
 * NOT a render check: a browser cannot reach this stack. It answers only to its public host name without a port (https://qed.example.test), the extra hosts are health-probe-only,
 * and Chrome cannot override Host on a navigation, so the welcome page and Home are covered by the unit tests (server/live-wording.test.ts) and not rendered here.
 */
import { expect, test } from '../support/test.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'

const PORT = Number(process.env.QED_PRICES_PORT ?? extraPort(156))
let s: Awaited<ReturnType<typeof startExtraStack>>
test.beforeAll(async () => { s = await startExtraStack(PORT, { QED_PUBLIC_ORIGIN: 'https://qed.example.test', QED_EXTRA_HOSTS: `localhost:${PORT}`, QED_AI_PROVIDER: 'none' }) })
test.afterAll(async () => { await s?.stop() })

test('a public stack with no market permission recorded sends the generated price sentences with its session', async ({ request }) => {
  const res = await request.get(`${s.base}/api/session`, { headers: { host: 'qed.example.test' } })
  expect(res.status()).toBe(200)
  const j = await res.json() as { prices?: { kind: string; words: string; at: string } }
  expect(j.prices).toMatchObject({ kind: 'generated', words: 'prices generated on this installation, each labelled with its source and time', at: 'generated prices' })
})
