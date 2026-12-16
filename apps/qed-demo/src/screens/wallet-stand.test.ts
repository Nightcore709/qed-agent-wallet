/**
 * R17: the blockchain wallet's lead card says where the wallet stands and offers one next action for that state. The state and
 * the action are worked out by two pure functions (Vault.tsx walletStand, walletNext); the card draws what they return. This
 * holds every state the brief names (not set up; set up and empty; holding tokens; paused) and the two between them (offered
 * and not accepted; holding tokens with no mandate in force), and the order in which one state hides another.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ownersHead, ownersLine, walletNext, walletStand, type WalletStand } from './Vault.tsx'

const owned = (over: Partial<{ paused: boolean; mandate: boolean; balance: string | bigint }> = {}): WalletStand =>
  walletStand({ stage: 'owned', paused: false, mandate: true, balance: '9998700', ...over })

describe('where the wallet stands (walletStand)', () => {
  it('names each state of the brief, and the two between them', () => {
    expect(walletStand({ stage: 'none', paused: false, mandate: false, balance: '0' })).toBe('none')
    expect(walletStand({ stage: 'offered', paused: false, mandate: false, balance: '0' })).toBe('offered')
    expect(owned({ mandate: false })).toBe('no-mandate')
    expect(owned({ balance: '0' })).toBe('empty')
    expect(owned()).toBe('holding')
    expect(owned({ paused: true })).toBe('paused')
  })

  it('a wallet that is not owned yet is never read as paused, empty or holding, whatever its figures say', () => {
    for (const stage of ['none', 'offered'] as const) for (const paused of [true, false]) for (const mandate of [true, false]) for (const balance of ['0', '500'])
      expect(walletStand({ stage, paused, mandate, balance })).toBe(stage)
  })

  it('the most pressing state shows: paused before empty, empty before a missing mandate', () => {
    expect(owned({ paused: true, balance: '0', mandate: false })).toBe('paused')
    expect(owned({ paused: true, mandate: false })).toBe('paused')
    expect(owned({ balance: '0', mandate: false })).toBe('empty')
    expect(owned({ balance: 0n })).toBe('empty')
    // a balance too large for a number is still not empty (token units are strings of digits)
    expect(owned({ balance: '123456789012345678901234567890' })).toBe('holding')
  })
})

describe('the one next action for each state (walletNext)', () => {
  const STANDS: WalletStand[] = ['none', 'offered', 'paused', 'empty', 'no-mandate', 'holding']

  it('every state has exactly one action: a place to go, where the step is taken (the card itself signs nothing)', () => {
    for (const s of STANDS) {
      const n = walletNext(s)
      expect(n.label.length, s).toBeGreaterThan(3)
      expect(n.why.endsWith('.'), s).toBe(true)
      expect(n.to, s).toMatch(/^[#/]/)
      expect(Object.keys(n).sort(), s).toEqual(['label', 'to', 'why'])
    }
  })

  it('leads where the state is resolved', () => {
    expect(walletNext('none')).toMatchObject({ label: 'Set it up', to: '#su-h' })
    expect(walletNext('offered')).toMatchObject({ label: 'Accept it', to: '#su-h' })
    expect(walletNext('no-mandate')).toMatchObject({ label: 'Say what QED may do', to: '#vm-h' })
    expect(walletNext('holding')).toMatchObject({ label: 'Pay from it', to: '/pay?from=wallet' })
    expect(walletNext('empty')).toMatchObject({ to: '/vault/treasury#own-money' })
    // R17 SPECS-W fault 4: resuming is a request signed in the sheet, made by the one control in "Stop or change it" (#stop), where
    // the page head's "Resume or change it" leads too. The card leads there; it drew a second "Resume the wallet" button before.
    expect(walletNext('paused')).toEqual({ label: 'Resume it', why: 'While it is paused QED can pay no one from it.', to: '#stop' })
  })

  it('one control on the wallet\'s page asks to resume it: the one in "Stop or change it", beside where Pause was', () => {
    const src = readFileSync(join(import.meta.dirname, 'Vault.tsx'), 'utf8')
    expect(src.match(/propose\('resume'\)/g) ?? []).toHaveLength(1)
    expect(src.match(/>Resume the wallet</g) ?? []).toHaveLength(1)
    const stop = src.slice(src.indexOf('function StopRows('), src.indexOf('\n}\n', src.indexOf('function StopRows(')))
    expect(stop).toContain('id="stop"')
    expect(stop).toMatch(/propose\('resume'\)\}>Resume the wallet</)
  })

  it('names the wallet\'s own token when it asks for some, never another', () => {
    expect(walletNext('empty').label).toBe('Add test rupees')
    expect(walletNext('empty', 'test euros').label).toBe('Add test euros')
    for (const s of STANDS.filter((x) => x !== 'empty')) expect(`${walletNext(s, 'test euros').label} ${walletNext(s, 'test euros').why}`).not.toMatch(/rupee|euro/)
  })

  it('no action claims to approve anything: the passkey signs, the contract enforces', () => {
    for (const s of STANDS) expect(`${walletNext(s).label} ${walletNext(s).why}`).not.toMatch(/\b(approved|authorised|guaranteed)\b/i)
  })
})

describe('who owns it, as the card\'s first words (ownersHead)', () => {
  it('is the sentence the page already makes (ownersLine), split at its colon', () => {
    expect(ownersHead({ shared: false, signers: 1, threshold: 1 })).toMatchObject({ head: 'Your passkey owns it', rest: 'Nothing is done as its owner without your signature.' })
    expect(ownersHead({ shared: false, signers: 2, threshold: 1 })).toMatchObject({ head: 'Your 2 passkeys own it', rest: 'Any one of them can sign as its owner.' })
    expect(ownersHead({ shared: false, signers: 3, threshold: 2 })).toMatchObject({ head: 'Your 3 passkeys own it', rest: '2 of them must sign as its owner.' })
    expect(ownersHead({ shared: true, signers: 3, threshold: 2 })).toMatchObject({ head: '3 members\' passkeys own it', rest: '2 different members must sign as its owner.' })
  })

  it('a wallet none of the person\'s passkeys can sign for says so, as a caution', () => {
    expect(ownersHead({ shared: false, signers: 0, threshold: 1 })).toEqual({ head: 'No passkey of yours that can sign today owns it', rest: '', tone: 'wait' })
  })

  it('says nothing the full sentence does not', () => {
    for (const g of [{ shared: false, signers: 1, threshold: 1 }, { shared: false, signers: 4, threshold: 3 }, { shared: true, signers: 2, threshold: 1 }, { shared: false, signers: 0, threshold: null }]) {
      const full = ownersLine(g).parts.map((p) => (typeof p === 'string' ? p : p.b)).join('')
      const h = ownersHead(g)
      expect(`${h.head}${h.rest ? `: ${h.rest[0]!.toLowerCase()}${h.rest.slice(1)}` : '.'}`).toBe(full)
    }
  })
})
