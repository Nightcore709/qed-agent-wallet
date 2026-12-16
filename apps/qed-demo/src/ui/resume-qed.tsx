/**
 * Resuming QED from the status sheet (R17 G-RESUME, 14 Dec 2026). The owner paused QED and could not resume it: the sheet read
 * "is the confirmation fresh?" from the session it loaded minutes before, sent Resume without asking for the passkey, and showed
 * the server's "Confirm with your passkey to continue." with nothing behind it, as often as it was pressed.
 *
 * Now Resume is sent first and the server says what it needs. When it asks for the passkey, the passkey is asked for and Resume
 * sent once more. When it holds the passkey (one added after the first, in its first 24 hours) or the session (after a
 * recovery), its words say why and until when, and the sheet offers the way that works now (server/resume-words.ts): the older
 * passkey, offered alone; asking for approval authority, on Security; adding a first passkey. Pausing is untouched: one tap.
 */
import type { ReactNode } from 'react'
import { api, ApiError } from '../lib/core.ts'
import { confirmWithPasskey } from '../lib/passkey.ts'
import { Btn, Link, Problem, useAction } from './kit.tsx'

/**
 * `done`: what follows a resume (reload the session, close the sheet). `leave`: closes the sheet when one of its links leads to
 * another page. `view`: the refusal and the ways it offers, for the sheet's body; `clear` empties it (the sheet opening again).
 */
export function useResumeQed(done: () => Promise<void>, leave: () => void): { run: () => Promise<boolean>; busy: boolean; clear: () => void; view: ReactNode; foot: ReactNode } {
  const clearStop = () => api('POST', '/api/stop/clear')
  // what the server says it needs decides, never what the page read earlier (a lapsed confirmation, a passkey added in another tab)
  const main = useAction(async () => {
    try { await clearStop() }
    catch (e) {
      if (!(e instanceof ApiError) || e.code !== 'stepup_required' || e.fields.resumeWay === 'add-passkey') throw e
      await confirmWithPasskey()
      await clearStop()
    }
    await done()
  })
  // the held passkey's way: a confirmation offered only to the passkeys past their first 24 hours, then Resume once more
  const older = useAction(async () => { await confirmWithPasskey({ settled: true }); await clearStop(); await done() })
  const held = main.error
  const way = held?.fields.resumeWay
  // the way that works now, as a control: the one the refusal leads with is the filled one (a link to another page closes the sheet)
  // R17 DELTA-G D-07: when that way is the older passkey, it takes the place of the sheet's own Resume button, in the foot: at 320 px
  // the body's button sat half behind the foot, and the prominent button only repeated the refusal
  const olderLeads = !!held && held.fields.older === '1' && way === 'older-passkey'
  const olderBtn = (fill: boolean) => <Btn tone={fill ? 'fill' : undefined} busy={older.busy} onClick={() => void older.run()}>Resume with your older passkey</Btn>
  const view = held ? (
    <div className="stack" style={{ ['--gap' as string]: '8px' }}>
      <Problem error={held} />
      <div className="row">
        {way === 'ask-authority' || way === 'authority-asked' ? <span onClickCapture={leave}><Link to="/security#authority" className={way === 'ask-authority' ? 'btn fill' : 'btn'}>{way === 'ask-authority' ? 'Ask for approval authority' : 'See the request'}</Link></span> : null}
        {way === 'add-passkey' ? <span onClickCapture={leave}><Link to="/security#passkeys" className="btn fill">Add a passkey</Link></span> : null}
        {held.fields.older === '1' && !olderLeads ? olderBtn(false) : null}
      </div>
      <Problem error={older.error} />
    </div>
  ) : null
  return { run: main.run, busy: main.busy || older.busy, clear: () => { main.clear(); older.clear() }, view, foot: olderLeads ? olderBtn(true) : null }
}
