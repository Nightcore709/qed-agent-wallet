/**
 * The one quiet line that offers a new version of QED (R17; lib/update.ts says when it may be shown). It sits with the other
 * lines under the bar, in the shell and on the signed-out page, so it is made once and stays while pages change, not once per
 * page. Its region is always there and polite, so a screen reader hears the line when it appears; it takes no focus and moves
 * nothing on the page. "Reload" loads the new interface; "Not now" keeps it from being offered again in this tab.
 *
 * UX only: reloading changes nothing on the server and signs nothing.
 */
import type { ReactNode } from 'react'
import { useUpdateOffer } from '../lib/update.ts'

export function UpdateLine(): ReactNode {
  const u = useUpdateOffer()
  return (
    <div className="update-line" role="status" aria-live="polite">
      {u.show ? (
        <p className="banner quiet" data-testid="update-ready">
          <span>A new version of QED is ready.</span>
          <button type="button" className="linkish" onClick={u.apply}>Reload</button>
          <button type="button" className="linkish update-later" onClick={u.later}>Not now</button>
        </p>
      ) : null}
    </div>
  )
}
