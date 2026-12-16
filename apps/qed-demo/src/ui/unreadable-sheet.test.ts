/**
 * R17 round 3, the interface queue's item 1 (document versions): a request whose stored document this version cannot read comes back
 * `unreadable: true` with its `reason` and none of its document (server/approvals.ts unreadableApproval). The approval sheet says
 * the reason, offers no approval and no "Keep it open", and never counts the request as read. A tampered row's reason is the
 * server's own sentence. UX only: the server refuses to sign or renew such a request whatever the sheet shows.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { preparedFrom, sheetStop } from './instrument.tsx'

const TAMPERED = 'The stored document does not match its hash. Nothing was done.'
const unreadable = { id: 'apv_1', unreadable: true, subject: 'A request this version of QED cannot read', reason: TAMPERED, canSign: false, why: TAMPERED, createdAt: 1, expiresAt: 2 }

describe('the approval sheet on a request that cannot be read', () => {
  it('the request is never counted as read, is not renewable, and carries the server\'s reason', () => {
    expect(preparedFrom(unreadable, 'apv_1')).toEqual({ read: false, renewable: false, unreadable: TAMPERED, prepared: [] })
  })
  it('a readable request is read once its own answer is in; another request\'s answer, or none, is not', () => {
    expect(preparedFrom({ id: 'apv_1', prepared: ['Prepared in a password session.'], renewable: true }, 'apv_1')).toEqual({ read: true, renewable: true, unreadable: null, prepared: ['Prepared in a password session.'] })
    expect(preparedFrom({ id: 'apv_2', renewable: true }, 'apv_1').read).toBe(false)
    expect(preparedFrom(null, 'apv_1').read).toBe(false)
  })
  it('an unreadable answer without a reason still stops the sheet, in plain words', () => {
    expect(preparedFrom({ id: 'apv_1', unreadable: true }, 'apv_1').unreadable).toBe('QED cannot read this request.')
  })
  it('the sheet stops with the reason and a Close button; a blocked order keeps its own words; otherwise nothing stops it', () => {
    expect(sheetStop(TAMPERED, undefined)).toEqual({ head: 'This request cannot be read.', why: TAMPERED, close: 'Close' })
    expect(sheetStop(TAMPERED, 'The market is closed.')).toEqual({ head: 'This request cannot be read.', why: TAMPERED, close: 'Close' })
    expect(sheetStop(null, 'The market is closed.')).toEqual({ head: 'This cannot be sent now.', why: 'The market is closed.', close: 'Change the order' })
    expect(sheetStop(null, undefined)).toBeNull()
  })
  it('a stopped sheet draws no approval and no "Keep it open" (src/ui/instrument.tsx ApprovalSheet)', () => {
    const src = readFileSync(join(import.meta.dirname, 'instrument.tsx'), 'utf8')
    const sheet = src.slice(src.indexOf('export function ApprovalSheet('))
    expect(sheet).toContain(': stop ? null : <span className="approve-act">')
    expect(sheet).toMatch(/const warn = !stop && /)
  })
})
