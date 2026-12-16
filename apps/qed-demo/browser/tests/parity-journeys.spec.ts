/**
 * Currency parity, proven by journeys (R17 mandate 11.1; brief docs/handoff/r17/briefs/rounds-11dec-e.md, PARITY). One journey for
 * each of eight home currencies: INR, USD, GBP, EUR, HKD, CNH, AED and SGD. Each journey
 *   1. opens a household in that home currency (the set-up form, then the database's profile and accounts);
 *   2. reads its money in that currency, with its two decimals, on Home and My accounts, against the database's bank balance;
 *   3. moves money: pays a new payee a sum with minor units from the bank account;
 *   4. quotes on the exchange from My accounts and reads the signing sheet: every home the same lines in the same order, with
 *      "Cost from the reference" (docs/handoff/r17/exchange-interface.md, section 2); every home but the rupee also its "Reference
 *      end used", directly after "Reference" (the rupee desk prices from the reference's middle, so it has no end used);
 *   5. signs the payment and the conversion with the virtual passkey (Chrome only);
 *   6. sees the record: the payment in Activity and on its own record page, the conversion on the desk and in the statement;
 *   7. checks the statement's figures in the home's money against the database.
 * Each journey also opens one part that the parity matrix (docs/handoff/r17/parity-code.md) closes for that home and reads the
 * reason written there; reads no rupee sign, rupee word or rupee number word on any page of a household whose home is not the rupee
 * (the closed part's own reason, which names the rupee, excepted); and ends with no console error.
 *
 * Chrome runs every step. Firefox and WebKit have no virtual authenticator, so there the household is opened with a password
 * account, which reads everything and approves nothing, and the journey stops at the signing step: each sheet is read, its approval
 * is seen disabled, and it is declined with "Not now"; nothing moves. Runs on the suite's main stack; its database is the judge.
 */
import { randomBytes } from 'node:crypto'
import { expect, type Locator, type Page, test } from '../support/test.ts'
import { usualHow } from '../support/compose.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { allowSignups, query } from '../support/stack.ts'
import { chooseHomeCurrency, homeCurrencyOf, fillHousehold } from '../support/household.ts'
import { addPayeeOnSpend } from '../support/payee.ts'

test.use({ actionTimeout: 30_000 })

type Home = 'INR' | 'USD' | 'GBP' | 'EUR' | 'HKD' | 'CNH' | 'AED' | 'SGD'
/** A part the parity matrix closes for the home, where the interface writes the reason: its page, its heading and the reason. */
interface Closed { cell: string; path: string; heading: string; reason: string; fold?: string }
interface Journey { home: Home; name: string; pay: string; exchange: { into: string; amount: string }; closed: Closed }

/** The closed page's sentence (src/ui/closed.tsx; the matrix's "CP"): what the part is, that it works in rupees only, and the home. */
const cp = (what: string, name: string): string => `${what} works in rupees, and your household runs in ${name}.` // R17 H-CLEAR: src/ui/closed.tsx closedSentence

/**
 * The eight journeys. Each pays a sum with minor units, so its two decimals are read back on the sheet, the record and the statement.
 * Each exchange pair is one the exchange prices for that home (quoted on 11 Dec: a pound home prices against the rupee and the yen
 * only, the others against the dollar). Each closed cell is a different part, so the eight together read eight closed pages.
 */
const JOURNEYS: readonly Journey[] = [
  { home: 'INR', name: 'Indian rupee (INR)', pay: '1234.56', exchange: { into: 'USD', amount: '10.00' },
    // the two cells the matrix closes for the rupee are closed to every household; one has its reason on a screen
    closed: { cell: 'grow.cnhk.domestic', path: '/holdings?market=china-hk', heading: 'Grow. China and Hong Kong.', fold: 'What this desk trades', reason: 'Mainland domestic access is for investors resident in mainland China.' } },
  { home: 'USD', name: 'US dollar (USD)', pay: '12.34', exchange: { into: 'EUR', amount: '100.00' },
    closed: { cell: 'grow.lab', path: '/holdings/lab', heading: 'Portfolio lab', reason: cp('The Portfolio lab', 'US dollar (USD)') } },
  { home: 'GBP', name: 'Pound sterling (GBP)', pay: '12.34', exchange: { into: 'JPY', amount: '100.00' },
    closed: { cell: 'grow.idea', path: '/holdings/idea', heading: 'Test an idea', reason: cp('Testing an idea', 'Pound sterling (GBP)') } },
  { home: 'EUR', name: 'Euro (EUR)', pay: '12.34', exchange: { into: 'USD', amount: '100.00' },
    closed: { cell: 'earn.bounties', path: '/earn/bounties', heading: 'Refutation bounties', reason: cp('Refutation bounties', 'Euro (EUR)') } },
  { home: 'HKD', name: 'Hong Kong dollar (HKD)', pay: '12.34', exchange: { into: 'USD', amount: '100.00' },
    closed: { cell: 'protect.vault', path: '/vault', heading: 'Blockchain wallet', reason: cp('The blockchain wallet', 'Hong Kong dollar (HKD)') } },
  { home: 'CNH', name: 'Chinese renminbi, offshore (CNH)', pay: '12.34', exchange: { into: 'HKD', amount: '100.00' },
    closed: { cell: 'business.settle', path: '/settle', heading: 'Settle up', reason: cp('Settling up through the blockchain wallet', 'Chinese renminbi, offshore (CNH)') } },
  { home: 'AED', name: 'UAE dirham (AED)', pay: '12.34', exchange: { into: 'USD', amount: '100.00' },
    closed: { cell: 'business.desk', path: '/workspace/desk', heading: 'Institutional desk', reason: cp('The institutional desk (netting, quotes and client reports)', 'UAE dirham (AED)') } },
  { home: 'SGD', name: 'Singapore dollar (SGD)', pay: '12.34', exchange: { into: 'USD', amount: '100.00' },
    closed: { cell: 'kind.invest', path: '/holdings/regular/new?kind=invest', heading: 'Invest regularly', reason: cp('This kind of instruction', 'Singapore dollar (SGD)') } },
]

const PAYEE = { name: 'Alex Morgan', address: 'alex.morgan@bank' }
const SIGN: Partial<Record<Home, string>> = { INR: '₹', GBP: '£', EUR: '€' }
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * An amount of the home's money as its screens write it, worked out here and not by the product's formatter: the sign where one is
 * unambiguous (₹, £, €) and the code otherwise, the lakh grouping for the rupee alone, thousands for the rest, and the currency's two
 * decimals (ISO 4217; CNH takes CNY's).
 */
function money(home: Home, minor: bigint): string {
  const neg = minor < 0n, a = neg ? -minor : minor
  const whole = (a / 100n).toString(), cents = (a % 100n).toString().padStart(2, '0')
  const grouped = home === 'INR' ? whole.replace(/(\d)(?=(\d\d)+\d$)/g, '$1,') : whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${neg ? '−' : ''}${SIGN[home] ?? `${home} `}${grouped}.${cents}`
}
/** The home's sign or its code as a pattern: a screen may set a no-break space between the code and the figure. */
const signRe = (home: Home): string => (SIGN[home] ? `(?:${esc(SIGN[home])}|${home}\\s)` : `${home}\\s`)
/** An amount as a pattern, its spaces any space (Playwright's string matching makes that allowance itself; a pattern does not). */
const moneyRe = (home: Home, minor: bigint): string => esc(money(home, minor)).replace(/ /g, '\\s')
/** Typed decimal text ("12.34") to minor units of a two-decimal currency. */
const minorOf = (typed: string): bigint => { const [w, f = ''] = typed.split('.'); return BigInt(w!) * 100n + BigInt(f.padEnd(2, '0')) }
/** A figure the sheet wrote, in the home's sign or its code ("₹932.44", "GBP 104.21", "£0.50"), to minor units. */
function minorFromText(home: Home, text: string): bigint {
  const m = new RegExp(`^${signRe(home)}([\\d,]+)\\.(\\d\\d)$`).exec(text.trim())
  if (!m) throw new Error(`"${text}" is not an amount of ${home} with two decimals`)
  return BigInt(m[1]!.replace(/,/g, '')) * 100n + BigInt(m[2]!)
}

const bankOf = (userId: string): { currency: string; minor: bigint } => {
  const [b] = query<{ c: string; t: string }>(`SELECT a.asset_id c, b.amount_text t FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = 'bank'`, userId)
  return { currency: b!.c, minor: BigInt(b!.t) }
}
const paymentStates = (userId: string): string[] => query<{ state: string }>(`SELECT state FROM actions WHERE user_id = ? AND kind = 'payment' AND origin = 'owner'`, userId).map((r) => r.state)

/**
 * The rupee's sign, its name, its code, "Rs" before a figure, its minor unit and the lakh and crore: none may appear to a household
 * whose home is not the rupee. Soft, so that one journey reports every page where one appears.
 */
const RUPEE = /.{0,40}(?:₹|\brupees?\b|\bpaise\b|\bINR\b|\bRs\.?(?=\s?\d)|\blakhs?\b|\bcrores?\b).{0,40}/gi
async function noRupee(page: Page, j: Journey, where: string, allowed: readonly string[] = []): Promise<void> {
  if (j.home === 'INR') return
  let text = await page.locator('body').innerText()
  for (const a of allowed) text = text.split(a).join(' ')
  expect.soft(text.match(RUPEE) ?? [], `${j.home}: ${where} shows no rupee sign or rupee word`).toEqual([])
}

/**
 * Every console error and script error of the page, as cross-browser.spec.ts counts them, with two WebKit lines that are not errors
 * of the page:
 * - WebKit's style-src refusals (RISK-117): counted and attached, never failed.
 * - WebKit's line for a read of this site that a page load cancelled: "Fetch API cannot load <address> due to access control
 *   checks". WebKit gives it as a console error or, with the stack of the read (QED's api(), which catches the failure), as a page
 *   error. It is not counted when Playwright saw that request cancelled (cross-browser.spec.ts's proof), or when it came while the
 *   page was loading a new document: the journey's own page.goto, whose load cancels the reads still on their way. Playwright does
 *   not always see those reads at all (11 Dec: Home's eight reads, cancelled by the load of My accounts, with no request event).
 *   Both are read when the journey ends, so the order of the events does not matter.
 * Nothing else is excused: a response the server refused with a 4xx or 5xx (the page asking for what is closed to the household,
 * or a limiter) fails, listed with its address.
 */
/**
 * WebKit refuses the style it draws each native <select> with (RISK-117: counted and attached in `watch`, never failed) and reports
 * every refusal to /api/csp-report, which takes 30 reports from one address a minute (server/api.ts REPORTS_PER_IP_MINUTE) and answers
 * the rest 429. These journeys all come from one address, and since every home draws the exchange desk (FIX-X, 11 Dec) the eight of
 * them report about fifty refusals within a minute. So in WebKit a journey first waits until the refusals of the last minute leave
 * room for its own. Nothing is excused and no limit changes: a 429 still fails the journey.
 */
const refusalsAt: number[] = []
/** The most refusals one journey has drawn is 7 (11 Dec): room for that, with a margin. */
const ROOM = 10
async function roomForReports(browserName: string): Promise<void> {
  if (browserName !== 'webkit') return
  while (refusalsAt.filter((t) => Date.now() - t < 61_000).length + ROOM > 30) await new Promise((r) => setTimeout(r, 1_000))
}

function watch(page: Page, browserName: string): () => string[] {
  const seen: { kind: string; text: string; loading: boolean }[] = [], refused: string[] = [], failed: string[] = [], cancelled = new Set<string>()
  const site = new URL(String(test.info().project.use.baseURL)).host
  let styleRefusals = 0, loading = false
  // from the request that loads a new document into the page until that document's load event
  page.on('request', (r) => { try { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) loading = true } catch { /* no frame yet: not this page's load */ } })
  page.on('load', () => { loading = false })
  page.on('pageerror', (e) => seen.push({ kind: 'pageerror', text: e.message, loading }))
  page.on('requestfailed', (r) => {
    const why = r.failure()?.errorText ?? ''
    failed.push(`${r.method()} ${new URL(r.url()).pathname}: ${why}`)
    if (why === 'cancelled') cancelled.add(r.url())
  })
  page.on('response', (r) => { if (r.status() >= 400) refused.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`) })
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const t = m.text()
    if (browserName === 'webkit' && /style-src-attr|Refused to apply a stylesheet because its hash, its nonce/.test(t)) {
      styleRefusals++
      refusalsAt.push(Date.now())
      test.info().annotations = test.info().annotations.filter((a) => a.type !== 'csp-style-attr-refusals')
      test.info().annotations.push({ type: 'csp-style-attr-refusals', description: String(styleRefusals) })
      return
    }
    seen.push({ kind: 'console', text: t, loading })
  })
  const cancelledRead = (s: { text: string; loading: boolean }): boolean => {
    const named = /(\S+) due to access control checks/.exec(s.text)?.[1] ?? ''
    if (browserName !== 'webkit' || !named.includes(site)) return false
    return s.loading || [...cancelled].some((u) => u.endsWith(named.replace(/^https?:/, '')) || named.endsWith(u.replace(/^https?:/, '')))
  }
  return () => {
    const errors = seen.filter((s) => !cancelledRead(s)).map((s) => `${s.kind}: ${s.text}`)
    if (!errors.length) return errors
    // what the network said, beside the errors, so that each can be read against the request it names
    return [...errors, ...(refused.length ? [`(responses refused: ${refused.join(', ')})`] : []), ...(failed.length ? [`(requests failed: ${failed.join('; ')})`] : [])]
  }
}

/** The signing sheet's lines, in order: each line's label and its value (src/ui/instrument.tsx ActionDoc), every space one space. */
const sheetLines = (sheet: Locator): Promise<{ label: string; value: string }[]> =>
  sheet.locator('article dt').evaluateAll((dts) => dts.map((dt) => ({ label: (dt.textContent ?? '').replace(/\s+/g, ' ').trim(), value: (dt.nextElementSibling?.querySelector('strong')?.textContent ?? '').replace(/\s+/g, ' ').trim() })))

/** Open an account and a household in the journey's home currency; returns the account's id. */
async function openHousehold(page: Page, j: Journey, chrome: boolean): Promise<string> {
  const handle = `par${j.home.toLowerCase()}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  if (chrome) {
    await page.getByRole('button', { name: 'Use a passkey instead' }).click()
    await page.getByLabel('Handle').fill(handle)
    await page.getByLabel('Name to sign with').fill('Meera Iyer')
    await page.getByRole('button', { name: 'Create account with a passkey' }).click()
    await page.getByRole('button', { name: 'Continue' }).click()
  } else {
    // the ordinary sign-up: an email address and a password (a test value made here); the passkey step is declined
    allowSignups()
    await page.getByText('Choose your handle (optional)').click()
    await page.getByLabel('Handle').fill(handle)
    await page.getByLabel('Name to sign with').fill('Meera Iyer')
    await page.getByLabel('Email', { exact: true }).fill(`${handle}@example.in`)
    await page.getByLabel('Password', { exact: true }).fill(`${randomBytes(9).toString('base64url')} phrase`)
    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    // the offer of a passkey is declined with its own "Not now", never the update line's (src/ui/update-line.tsx sits outside the page)
    const offer = page.getByRole('main').filter({ has: page.getByRole('heading', { level: 1, name: 'Faster, more secure access' }) })
    await expect(offer).toBeVisible()
    await offer.getByRole('button', { name: 'Not now', exact: true }).click()
  }
  await chooseHomeCurrency(page, j.home)
  // the example figures are in the chosen currency; the form names the rupee only as the rate they were converted from
  if (j.home !== 'INR') expect(await page.locator('.setup').innerText(), `${j.home}: the set-up form shows no rupee sign`).not.toContain('₹')
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  expect(homeCurrencyOf(query, handle), `the household ${handle} was opened in the wrong currency`).toBe(j.home)
  const [u] = query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)
  // the bank account and the card are kept in the home currency
  expect(query<{ c: string }>(`SELECT DISTINCT asset_id c FROM accounts WHERE user_id = ? AND code IN ('bank', 'card')`, u!.id)).toEqual([{ c: j.home }])
  return u!.id
}

for (const j of JOURNEYS) {
  test(`${j.home}: opens a household in ${j.home}, reads it, pays, quotes on the exchange, signs, and reads the record and the statement`, async ({ page, browserName }) => {
    test.setTimeout(240_000)
    const chrome = browserName === 'chromium'
    if (chrome) await addAuthenticator(page)
    const consoleErrors = watch(page, browserName)
    await roomForReports(browserName)
    const payMinor = minorOf(j.pay)
    let userId = '', opening = 0n, converted = 0n

    await test.step(`1. opens a household in ${j.home}`, async () => {
      userId = await openHousehold(page, j, chrome)
      opening = bankOf(userId).minor
      expect(bankOf(userId).currency).toBe(j.home)
    })

    await test.step(`2. reads its money in ${j.home}, with its two decimals`, async () => {
      // opening the household lands on Home, whose first reads are then on their way: the journey reads Home as it is drawn rather
      // than loading it again over them (in WebKit a load cancels those reads, and WebKit names each "due to access control checks")
      if (new URL(page.url()).pathname !== '/') await page.goto('/')
      const figures = page.getByRole('list', { name: 'Your bank, net worth and investments' })
      await expect(figures.getByRole('listitem').filter({ hasText: 'In your bank' })).toContainText(money(j.home, opening))
      await expect(page.getByRole('region', { name: 'Free to use' }).getByRole('paragraph').first()).toHaveText(new RegExp(`^−?${signRe(j.home)}[\\d,]+\\.\\d\\d$`))
      await noRupee(page, j, 'Home')
      await page.goto('/accounts')
      const bank = page.getByRole('list', { name: 'What you have' }).getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Bank account' }) })
      await expect(bank).toContainText(money(j.home, opening))
      await noRupee(page, j, 'My accounts')
    })

    await test.step(`the parity matrix closes ${j.closed.cell} for ${j.home}: its page gives the reason`, async () => {
      await page.goto(j.closed.path)
      await expect(page.getByRole('heading', { level: 1, name: j.closed.heading })).toBeVisible()
      if (j.closed.fold) {
        await page.getByText(j.closed.fold, { exact: true }).click()
        await expect(page.getByTestId('cnhk-not-built')).toContainText(j.closed.reason)
      } else {
        const closed = page.getByTestId('closed-page')
        await expect(closed.getByText('Works in rupees', { exact: true })).toBeVisible()
        await expect(closed.getByText(j.closed.reason, { exact: true })).toBeVisible()
        await expect(closed.getByRole('link', { name: /^Back to / })).toBeVisible()
      }
      await noRupee(page, j, `the closed part at ${j.closed.path}`, [j.closed.reason, 'Works in rupees']) // R17 H-CLEAR: the note's title names what the part works in
    })

    await test.step(`3. moves money: pays a new payee ${money(j.home, payMinor)} from the bank account${chrome ? ', signed with the passkey (5)' : ', up to the signing step'}`, async () => {
      await page.goto('/pay')
      await addPayeeOnSpend(page, PAYEE.name, PAYEE.address)
      await page.getByLabel('How much').fill(j.pay)
      await usualHow(page)
      await page.getByRole('button', { name: 'See what this would do' }).click()
      const sheet = page.getByRole('dialog', { name: 'Approve this payment' })
      await expect(sheet.getByRole('article', { name: `Pay ${money(j.home, payMinor)} to ${PAYEE.name}` })).toBeVisible()
      expect((await sheetLines(sheet)).find((l) => l.label === 'Leaves your bank')?.value).toBe(money(j.home, payMinor))
      await noRupee(page, j, 'the payment\'s signing sheet')
      const approve = sheet.getByRole('button', { name: 'Approve and send with your passkey' })
      if (!chrome) {
        // a password account approves nothing: the journey stops here, and the request is withdrawn
        await expect(approve).toBeDisabled()
        await sheet.getByRole('button', { name: 'Not now', exact: true }).click()
        await expect(sheet).toBeHidden()
        return
      }
      await approve.click()
      await expect(sheet).toBeHidden()
      await expect(page.getByRole('link', { name: 'Its record and receipt' })).toBeVisible()
      await expect.poll(() => paymentStates(userId), { timeout: 60_000 }).toEqual(['done'])
      expect(bankOf(userId).minor).toBe(opening - payMinor)
    })

    await test.step(`4. quotes ${j.home === 'INR' ? 'rupees' : j.home} into ${j.exchange.into} on the exchange and reads the signing sheet${chrome ? ', signed with the passkey (5)' : ', up to the signing step'}`, async () => {
      await page.goto('/accounts')
      await expect(page.getByRole('heading', { level: 1, name: 'My accounts' })).toBeVisible()
      // exchange-interface.md: the exchange is open to every home; the interface must offer it on My accounts, where the rupee's is
      const open = page.getByRole('button', { name: 'Change money between currencies' })
      await expect.soft(open, `${j.home}: My accounts offers the exchange ("Change money between currencies")`).toBeVisible()
      if (!(await open.isVisible())) return
      await open.click()
      const desk = page.locator('section.fx-desk')
      await expect(desk.getByRole('heading', { name: 'Change money between currencies' })).toBeVisible()
      if (j.home === 'INR') {
        // the rupee desk: the amount is what is received
        await desk.getByLabel('Into').selectOption(j.exchange.into)
        await desk.getByRole('button', { name: 'Receive' }).click()
        await desk.getByLabel(`Amount in ${j.exchange.into}`).fill(j.exchange.amount)
      } else {
        // another home sells its own money: the amount is what it pays (exchange-interface.md, section 2)
        await desk.getByLabel('From').selectOption(j.home)
        await desk.getByLabel('Into').selectOption(j.exchange.into)
        await desk.getByRole('button', { name: 'Pay' }).click()
        await desk.getByLabel(`Amount in ${j.home}`).fill(j.exchange.amount)
      }
      const choices = await desk.locator('select option').allInnerTexts()
      await desk.getByRole('button', { name: 'Get a quote' }).click()
      const sheet = page.getByRole('dialog', { name: 'Approve this conversion' })
      await expect(sheet).toBeVisible()
      await expect(sheet.locator('article dt').first()).toBeVisible()
      const lines = await sheetLines(sheet), labels = lines.map((l) => l.label)
      const value = (label: string): string => lines.find((l) => l.label === label)?.value ?? ''
      const sign = signRe(j.home)
      // the executable rate and the reference, each in the home's money per unit of the other; the fee, what is paid and received
      expect(value('Rate')).toMatch(new RegExp(`^${sign}[\\d.]+ per ${j.exchange.into}$`))
      expect(value('Reference')).toMatch(new RegExp(`^${sign}[\\d.]+ per ${j.exchange.into}$`))
      // every home reads the same lines in the same order (FIX-X). The rupee desk prices from the reference's middle, so no end of a
      // band is used against the household and it has no "Reference end used"; its rupee leg has the Liberalised Remittance Scheme's
      // line. No other journey sells rupees, so no other has that line.
      const LINES = ['Rate', 'Reference', 'Spread', 'Cost from the reference', 'Fee', 'You pay', 'You receive', 'Quote expires']
      expect(labels, `${j.home}: the sheet's lines`).toEqual(j.home === 'INR' ? [...LINES, 'Liberalised Remittance Scheme'] : [...LINES.slice(0, 2), 'Reference end used', ...LINES.slice(2)])
      if (j.home !== 'INR') expect(value('Reference end used')).toMatch(new RegExp(`^${sign}[\\d.]+ per ${j.exchange.into}$`))
      // the full cost from the reference, as a percent and in the home's money: the figure a person compares (ADR-5)
      expect(value('Cost from the reference')).toMatch(new RegExp(`^\\d+\\.\\d\\d% \\(${sign}[\\d,]+\\.\\d\\d\\)$`))
      await noRupee(page, j, 'the conversion\'s signing sheet', choices)
      const approve = sheet.getByRole('button', { name: 'Approve and convert with your passkey' })
      if (!chrome) {
        await expect(approve).toBeDisabled()
        await sheet.getByRole('button', { name: 'Not now', exact: true }).click()
        await expect(sheet).toBeHidden()
        return
      }
      const pays = value('You pay'), fee = value('Fee'), receives = value('You receive')
      const before = bankOf(userId).minor
      await approve.click()
      await expect(sheet).toBeHidden()
      // the fill, on the desk: what was paid and what was received
      const fill = desk.getByRole('article', { name: 'The conversion' })
      await expect(fill).toContainText(pays)
      await expect(fill).toContainText(receives)
      // what left the bank: "You pay", which states the fee included (R17 G-FX, walk fault W-09: it once left the fee out)
      converted = minorFromText(j.home, pays)
      expect(converted, 'what is paid includes the fee').toBeGreaterThan(minorFromText(j.home, fee))
      await expect.poll(() => bankOf(userId).minor).toBe(before - converted)
      // R17 G-RATES (walk fault W-17): the money just bought is on My accounts, under "Balances by currency", not gone; and Home leaves
      // it out of the net position only where its rate is synthetic
      if (j.home !== 'INR') {
        await page.reload()
        await page.getByRole('button', { name: 'Change money between currencies' }).click()
        const held = page.getByTestId('by-currency-held')
        await expect(held.getByRole('heading', { name: 'Balances by currency' })).toBeVisible()
        await expect(held.locator(`[data-currency="${j.exchange.into}"]`)).toContainText(receives)
        await expect(held).not.toContainText(/₹|rupee/i)
      }
    })

    if (chrome) {
      await test.step('6. sees the record of the payment, in Activity and on its own page', async () => {
        await page.goto('/activity')
        const row = page.getByRole('button', { name: new RegExp(`Paid ${PAYEE.name}.*${moneyRe(j.home, -payMinor)}.*Completed`) })
        await row.click()
        await expect(page.getByRole('main')).toContainText(`${money(j.home, opening - payMinor)} after`)
        await noRupee(page, j, 'Activity')
        await page.getByRole('link', { name: 'Open the record' }).click()
        await expect(page).toHaveURL(/\/record\/act_/)
        await expect(page.getByRole('heading', { level: 1, name: `Pay ${money(j.home, payMinor)} to ${PAYEE.name}` })).toBeVisible()
        await expect(page.getByRole('main')).toContainText(money(j.home, payMinor))
        await noRupee(page, j, 'the payment\'s record')
      })

      await test.step(`7. the statement's figures are in ${j.home} and agree with the database`, async () => {
        const now = bankOf(userId).minor
        expect(now).toBe(opening - payMinor - converted)
        await page.goto('/passbook')
        const statement = page.getByRole('region', { name: 'Bank statement' })
        await expect(statement.getByRole('status')).toContainText(`Balance at the start ${money(j.home, 0n)}; money in ${money(j.home, opening)}; money out ${money(j.home, opening - now)}; balance now ${money(j.home, now)}.`)
        await expect(statement.getByRole('row').filter({ hasText: `To ${PAYEE.name}` })).toContainText(money(j.home, payMinor))
        // the conversion's line: what was paid and the fee, as one line out of the bank (Activity lists it too, with its receipt:
        // R17 G-FX, walk fault W-19)
        if (converted) await expect(statement.getByRole('row').filter({ hasText: /^.*Changed .* into / })).toContainText(money(j.home, converted))
        await noRupee(page, j, 'the statement')
      })
    }

    expect(consoleErrors(), `${j.home} in ${browserName}: no console error`).toEqual([])
  })
}
