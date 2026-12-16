/**
 * R17 sweep: households for the matrix. For each home currency, (i) a NEW household straight after sign-up and set-up with the
 * example's bank balance only, and (ii) a SEEDED one: bank, a deposit, a card, two loans (the opening figures), payees, bills, a goal,
 * an automatic saving, an order, a regular investment, an earning job, a payment. Everything goes through the app's own API as
 * that household (a software passkey signs every approval; nothing is written to a database). A step the server refuses is
 * recorded with its status and message: the refusal is parity evidence, not an error of the sweep.
 */
import { actorFor, type Actor, DAY, type J, makeSession } from '../demo-kit.ts'
import { authenticatorFor, signUp } from '../passkey-client.ts'

export type Kind = 'new' | 'seeded' | 'onboarding'
export interface SeedStep { name: string; ok: boolean; status?: number; message: string }
export interface Household {
  currency: string; kind: Kind; handle: string
  /** null when the server refused to open a household in this currency */
  opened: boolean
  refusal: { status: number; message: string } | null
  cookie: string
  actor: Actor | null
  steps: SeedStep[]
  homeCurrency: string | null
  closed: string[]
}

const SCALE_FROM_INR_BANK = 80_000_000 // the rupee example's bank balance, in paise

export async function makeHousehold(base: string, port: number, currency: string, kind: Kind): Promise<Household> {
  const handle = `sw.${currency.toLowerCase()}.${kind}.${process.env.R17_SUFFIX ?? Date.now().toString(36)}`
  const sess = makeSession(base)
  const auth = authenticatorFor(port)
  await signUp(sess.ok, auth, handle, `Sweep ${currency} ${kind}`)
  const actor = actorFor(base, auth, sess)
  const hh: Household = { currency, kind, handle, opened: false, refusal: null, cookie: '', actor, steps: [], homeCurrency: null, closed: [] }
  if (kind === 'onboarding') { hh.cookie = sess.cookie(); return hh }
  const d = await sess.call('GET', `/api/household/defaults?currency=${currency}`)
  const open = await sess.call('POST', '/api/household', d.status === 200
    // R17 G-SETUP: set-up takes no default, so every field is stated (a new household: the example's, nothing in a fixed deposit)
    ? { opening: kind === 'new' ? { ...d.json.opening, fd: 0 } : { ...d.json.opening, fd: Math.round(d.json.opening.bank * 0.15 / 1000) * 1000 }, profile: { ...d.json.profile, homeCurrency: currency } }
    : { opening: { bank: 1_000_000, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { income: 0, spending: 0, line: 0, personalLoanEmi: 0, homeLoanEmi: 0, homeCurrency: currency } })
  if (open.status !== 200) {
    hh.refusal = { status: open.status, message: String(open.json?.error?.fields?.homeCurrency ?? open.json?.error?.message ?? JSON.stringify(open.json).slice(0, 300)) }
    hh.cookie = sess.cookie()
    return hh
  }
  hh.opened = true
  hh.cookie = sess.cookie()
  const s = await sess.ok('GET', '/api/session')
  hh.homeCurrency = String(s.homeCurrency)
  hh.closed = (s.features?.closed ?? []) as string[]
  if (hh.homeCurrency !== currency) throw new Error(`${handle} opened in ${hh.homeCurrency}, not ${currency}`)
  if (kind === 'seeded') await seedHousehold(hh, actor, d.json.opening.bank / SCALE_FROM_INR_BANK)
  hh.cookie = sess.cookie()
  return hh
}

/** Scale a rupee amount in paise to this household's minor units, at least one whole minor unit step of 100. */
const scaled = (paise: number, m: number): number => Math.max(100, Math.round((paise * m) / 100) * 100)

async function seedHousehold(hh: Household, a: Actor, m: number): Promise<void> {
  const now = Date.now()
  const tried = async (name: string, fn: () => Promise<unknown>): Promise<void> => {
    try { await fn(); hh.steps.push({ name, ok: true, message: 'done' }) } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const st = /-> (\d{3})/.exec(msg)
      hh.steps.push({ name, ok: false, status: st ? Number(st[1]) : undefined, message: msg.replace(/\s+/g, ' ').slice(0, 320) })
    }
  }
  let power = '', fibre = '', landlord = ''
  await tried('payees', async () => {
    power = await a.payee('City Power', 'citypower@upi', 'utility')
    fibre = await a.payee('Fibre Broadband', 'fibre@upi', 'utility')
    landlord = await a.payee('Meera Nair', 'meera.nair@upi', 'rent')
  })
  await tried('a payment by hand (rent)', () => a.byHand({ kind: 'payment', purpose: 'spend', payeeId: landlord, amount: scaled(2_500_000, m), memo: 'Rent for November' }))
  await tried('two bills', async () => {
    await a.ok('POST', '/api/bills', { payeeId: power, amount: scaled(245_000, m), dueAt: now + 26 * 3600_000, memo: 'Electricity, November' })
    await a.ok('POST', '/api/bills', { payeeId: fibre, amount: scaled(99_900, m), dueAt: now + 2 * DAY, memo: 'Broadband, December' })
  })
  const isoIn = (days: number): string => new Date(now + days * DAY + 19_800_000).toISOString().slice(0, 10)
  await tried('a goal, with money set aside', async () => {
    const id = await a.instruction('goal', { name: 'Holiday', target: scaled(5_000_000, m), date: isoIn(127) }, {})
    await a.byHand({ kind: 'payment', purpose: 'goal', goalId: id, amount: scaled(500_000, m) })
  })
  await tried('a goal that is behind', () => a.instruction('goal', { name: 'School fees', target: scaled(12_000_000, m), date: isoIn(215), amount: scaled(1_200_000, m) }, {}))
  await tried('an automatic saving (park idle cash)', () => a.instruction('sweep', { instrumentId: 'amfi:118701', keep: scaled(15_000_000, m), minMove: scaled(500_000, m), schedule: { type: 'daily', at: '10:30' }, topUp: true }, { expiresAt: now + 90 * DAY, runMode: 'approve', maxPerRun: scaled(5_000_000, m), maxPerMonth: scaled(30_000_000, m) }))
  await tried('a bills instruction', () => a.instruction('bills', { payeeHandles: ['citypower@upi', 'fibre@upi'], capPerBill: scaled(300_000, m), leadMinutes: 0 }, { expiresAt: now + 90 * DAY, runMode: 'notify', noticeSec: 3600, maxPerRun: scaled(300_000, m), maxPerMonth: scaled(1_000_000, m) }))
  // holdings and an order: the first instrument the market offers this household that can be bought in its own currency
  let inst = ''
  await tried('find an instrument to buy', async () => {
    const feat = (await a.ok('GET', '/api/session')).features as J
    const mk = await a.ok('GET', '/api/market')
    const list = (mk.instruments ?? []) as J[]
    // the rupee household buys a fund; a household that may buy US shares buys one; any other tries the fund and is refused (parity evidence)
    const want = feat.usShares && !feat.rupeeInstruments ? 'xus:SPY' : 'amfi:119110'
    inst = list.some((i) => i.id === want) ? want : String(list[0]?.id ?? '')
    if (!inst) throw new Error('GET /api/market -> 200 no instrument offered')
  })
  await tried(`an order (${inst || 'none'})`, async () => { if (!inst) throw new Error('no instrument'); await a.byHand({ kind: 'order', instrumentId: inst, side: 'buy', amount: scaled(500_000, m) }) })
  await tried('a regular investment (invest)', async () => {
    if (!inst) throw new Error('no instrument')
    await a.instruction('invest', { instrumentId: inst, amount: scaled(100_000, m), schedule: { type: 'daily', at: '10:30' } }, { expiresAt: now + 30 * DAY, runMode: 'approve', maxPerRun: scaled(100_000, m), maxPerMonth: scaled(3_100_000, m) })
  })
  await tried('an earning job (paper escrow)', async () => {
    const job = await a.openPaperJob({ title: 'Quarterly accounts for Lakeview Studio', client: 'Lakeview Studio', milestones: [{ title: 'Books closed', amount: scaled(1_800_000, m) }, { title: 'Filing prepared', amount: scaled(1_200_000, m) }] })
    void job
  })
}
