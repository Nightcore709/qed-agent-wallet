/** The one JSON call (major minors of round 2): an unreadable body or an unlisted 4xx is in doubt, never "refused" and never an empty OK. */
import { describe, expect, it } from 'vitest'
import { jsonCall } from './json-call.ts'

const answer = (status: number, body: string | null): typeof fetch => (async () => (body === null ? new Response(new ReadableStream({ pull(c) { c.error(new Error('cut')) } }), { status }) : new Response(body, { status }))) as unknown as typeof fetch
const call = (t: typeof fetch, o: Parameters<typeof jsonCall>[5] = {}) => jsonCall(t, 'Test', 'https://x.invalid/a', { method: 'GET' }, [200], o)

describe('jsonCall', () => {
  it('a body that fails to read is in doubt, on an OK status and on an error status', async () => {
    await expect(call(answer(200, null))).rejects.toMatchObject({ kind: 'in-doubt' })
    await expect(call(answer(400, null), { refused: [400] })).rejects.toMatchObject({ kind: 'in-doubt' })
  })
  it('a 4xx the caller did not list is in doubt; a listed one is refused; 408, 409, 425 and 429 are in doubt even when listed', async () => {
    await expect(call(answer(418, '{}'))).rejects.toMatchObject({ kind: 'in-doubt' })
    await expect(call(answer(404, '{}'))).rejects.toMatchObject({ kind: 'in-doubt' })
    await expect(call(answer(404, '{}'), { refused: [404] })).rejects.toMatchObject({ kind: 'refused' })
    for (const st of [408, 409, 425, 429]) await expect(call(answer(st, '{}'), { refused: [st] })).rejects.toMatchObject({ kind: 'in-doubt' })
    await expect(call(answer(500, '{}'), { refused: [500] })).rejects.toMatchObject({ kind: 'in-doubt' })
  })
  it('an empty OK body is read as nothing, not as JSON; a non-JSON OK body is in doubt', async () => {
    expect((await call(answer(200, ''))).body).toBeNull()
    await expect(call(answer(200, '<html>'))).rejects.toMatchObject({ kind: 'in-doubt' })
  })
})
