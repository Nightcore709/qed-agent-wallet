"""The independent oracle of R17's exchange lane for THE PROTECTIVE TABLE (ADR-5 decision 9, amendment A5; the brief's step 2).

Run from the worktree root (the path is absolute because `uv run --directory` moves into envs/quant first):
  uv run --directory <repo>/envs/quant python "$PWD/apps/qed-demo/server/protective-table.r17-exchange.py"
It writes protective-table.r17-exchange.20261210.json beside itself and prints the table.

NOTHING here imports, runs or reads the application. The inputs were TYPED from the files named beside each, as read on 10 Dec
2026 at the worktree's head; the test (protective-table.r17-exchange.test.ts) first holds the application's own inputs equal to
these, so a changed rate fails there with "run the oracle again", never with a stale answer. Every figure is worked out from the
RULE in words, with fractions.Fraction and integer rounding written out below; none is copied from the code it checks.

THE RULE (A5, the brief's step 2), for a rupee figure R (paise) and a currency c:
  1. x = R expressed in smallest units of c, exactly, at the ONE recorded set (rupees per unit of c, below).
  2. A row is a LIMIT (it bounds what may be done: lower is tighter), a MINIMUM (a figure must reach it: higher is tighter) or a
     FEE, which is a PRICE and not a protection (the lead's decision of 10 Dec, m6): it takes NO synthetic tenth (a dirham household
     must not pay about 111% of the rupee fee), and by O-18 as worded (the quantitative review of 11 Dec, F5) it rounds UP to the
     currency's smallest unit, not to two significant figures: BHD 0.202, not 0.210.
  3. A currency whose rate is synthetic moves a further tenth TOWARD THE TIGHTER SIDE before rounding: x * 9/10 for a limit,
     x * 10/9 for a minimum (A5: "a tenth off a limit, a tenth ON a minimum"); never for a fee.
  4. The Hong Kong dollar is a band, 7.75 to 7.85 per US dollar (A3); a new use takes the edge that is tighter for it: 7.75 for
     a limit (fewer Hong Kong dollars to the rupee), 7.85 for a minimum or a fee.
  5. Two significant figures of x, toward the tighter side: down for a limit, up for a minimum; a minimum is never below one
     smallest unit. A fee: x rounded up to one smallest unit (2). The rupee's own figure is the rupee figure itself.
On-chain caps (A5 "each on-chain cap is a row"): the figure a token carries is the smaller of its row (in the token's own base
units) and what today's code carries from the rupee figure at the test market's genesis ratios, rounded down.
"""
import hashlib
import json
import os
from fractions import Fraction as F

DATE = '20261210'
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, f'protective-table.r17-exchange.{DATE}.json')

# ---------------------------------------------------------------------------------------------- inputs (typed, not read)
# server/fx-rates.ts FX_RECORDED: FBIL reference rates as at 1.00 pm IST on 18 Nov 2026, rupees per ONE unit (yen: 58.6000 / 100).
FBIL = {'USD': '93.3558', 'GBP': '123.1363', 'EUR': '102.4994', 'JPY': '0.586'}
# server/fx-rates.ts CBB_PEG: Central Bank of Bahrain, Decree (48) of 2001, Article 1: 1 BHD = 2.659 USD (a fixed legal peg).
USD_PER_BHD = '2.659'
# server/fx-rates.ts SYNTHETIC_CROSSES and RECORDED_REFERENCES: units of the currency per US dollar as the code holds them.
PER_USD = {'AED': '3.6725', 'SGD': '1.30', 'CNY': '6.65', 'CNH': '6.66', 'HKD': '7.8455'}
# The code's own classification: these four are labelled synthetic (fx-rates.ts), the rest are not.
SYNTHETIC = ['AED', 'SGD', 'CNY', 'CNH']
# ADR-5 A3 (accepted 10 Dec 2026): the Hong Kong dollar's band, Hong Kong dollars per US dollar.
HKD_BAND = {'limit': '7.75', 'minimum': '7.85'}
# The dirham's peg as the lead read it on the Central Bank of the UAE's page (research file section 9): 3.672 and 3.673 per US
# dollar. Used ONLY to show that no row moves when step 3 records the peg; the table itself is at the code's 3.6725.
AED_PEG = {'limit': '3.672', 'minimum': '3.673'}
# ISO 4217 minor units (CNH takes CNY's).
EXPONENT = {'INR': 2, 'USD': 2, 'EUR': 2, 'GBP': 2, 'AED': 2, 'SGD': 2, 'JPY': 0, 'BHD': 3, 'CNY': 2, 'CNH': 2, 'HKD': 2}
CURRENCIES = list(EXPONENT)
# shared/chain-assets.ts CHAIN_TOKENS: each test token's decimals and its synthetic genesis ratio per tUSD.
TOKEN_DECIMALS = {'INR': 2, 'USD': 6, 'EUR': 6, 'GBP': 2, 'AED': 2, 'SGD': 2, 'JPY': 0, 'BHD': 3, 'CNY': 2, 'CNH': 2, 'HKD': 2}
GENESIS_PER_USD = {'INR': '84', 'USD': '1', 'EUR': '0.92', 'GBP': '0.79', 'AED': '3.67', 'SGD': '1.30', 'JPY': '150', 'BHD': '0.376', 'CNY': '7.10', 'CNH': '7.10', 'HKD': '7.80'}

# The rows of table version 1: id, side, the rupee figure in paise, and where the rupee figure lives in the code today.
ROWS = [
    ('new-passkey-limit', 'limit', 1_000_000, 'server/passkeys.ts NEW_PASSKEY_LIMIT_PAISE'),
    ('step-up', 'limit', 1_000_000, 'server/owner.ts STEP_UP_PAISE'),
    ('password-free-day', 'limit', 1_000_000, 'server/approvals.ts PASSWORD_FREE_PAISE_PER_DAY'),
    ('new-payee-hold-above', 'limit', 1_000_000, 'server/new-payee.ts DEFAULT_HOLD_ABOVE'),
    ('chain-daily-cap', 'limit', 1_000_000, 'chain/rail/config.ts workspaceDailyCapINR (default)'),
    ('chain-earned-per-window', 'limit', 100_000, 'chain/rail/config.ts authorityEarnedCap.perWindow (default)'),
    ('chain-earned-per-payer', 'limit', 25_000, 'chain/rail/config.ts authorityEarnedCap.perPayer (default)'),
    ('chain-authority-base', 'limit', 1_000, 'chain/rail/host.ts the authority budget\'s base'),
    ('chain-tranche-max', 'limit', 200_000, 'chain/rail/policy.ts trancheBounds max'),
    ('least-goal', 'minimum', 10_000, 'server/goals.ts the least goal'),
    ('least-bills-cap', 'minimum', 100, 'server/programs.ts the least cap for one bill'),
    ('default-floor', 'minimum', 50_000_000, 'server/household.ts DEFAULT_PROFILE.line'),
    ('desk-fee', 'fee', 5_000, 'server/fx.ts DESK.feeMinor'),
]
CHAIN_ROWS = [r[0] for r in ROWS if r[0].startswith('chain-')]


# ---------------------------------------------------------------------------------------------- integer rounding, written out
def floor(x: F) -> int:
    return x.numerator // x.denominator


def ceil(x: F) -> int:
    return -((-x.numerator) // x.denominator)


def half_away(x: F) -> int:
    return floor(x + F(1, 2)) if x >= 0 else -floor(-x + F(1, 2))


def frac(x: F) -> str:
    return f'{x.numerator}/{x.denominator}' if x.denominator != 1 else str(x.numerator)


def step_of(x: F) -> int:
    """The unit of the second significant figure of x (a count of smallest units); 1 below a hundred."""
    whole = floor(x)
    return 10 ** max(0, len(str(max(whole, 1))) - 2)


def two_sf(x: F, side: str) -> int:
    """Two significant figures of a positive count of smallest units, toward `side`: 'down' or 'up' (never below one unit up)."""
    if floor(x) < 1:
        return 1 if side == 'up' else 0
    s = step_of(x)
    return (floor(x / s) if side == 'down' else ceil(x / s)) * s


def two_sf_nearest(x: F) -> int:
    if floor(x) < 1:
        return 1
    s = step_of(x)
    return half_away(x / s) * s


# ---------------------------------------------------------------------------------------------- the recorded set, exactly
USD = F(FBIL['USD'])


def inr_per(c: str, use: str, aed: str | None = None) -> F:
    """Rupees for ONE unit of c. `use`: 'mid' (the recorded figure), 'limit' or 'minimum' (a band's tighter edge)."""
    if c == 'INR':
        return F(1)
    if c in FBIL:
        return F(FBIL[c])
    if c == 'BHD':
        return USD * F(USD_PER_BHD)
    if c == 'HKD' and use != 'mid':
        return USD / F(HKD_BAND[use])
    if c == 'AED' and aed is not None:
        return USD / F(aed)
    return USD / F(PER_USD[c])


def exact_minor(paise: int, c: str, use: str, aed: str | None = None) -> F:
    """The rupee figure in smallest units of c, exactly (paise / 100 rupees, at rupees-per-unit, times 10^exponent)."""
    return F(paise, 100) / inr_per(c, use, aed) * 10 ** EXPONENT[c]


def rule(paise: int, side: str, c: str, aed: str | None = None) -> tuple[int, F, int]:
    """The row's figure for c under A5, the exact figure it rounds, and the rounding step there."""
    if c == 'INR':
        return paise, F(paise), step_of(F(paise))
    use = 'limit' if side == 'limit' else 'minimum'
    x = exact_minor(paise, c, use, aed)
    if side == 'fee':
        return max(1, ceil(x)), x, 1  # O-18: up to the smallest unit; no tenth
    if c in SYNTHETIC:
        x = x * F(9, 10) if side == 'limit' else x * F(10, 9)
    return two_sf(x, 'down' if side == 'limit' else 'up'), x, step_of(x)


def value_paise(figure: int, c: str) -> F:
    """What a figure is worth in paise at the recorded MID (7.8455 for HKD, 3.6725 for AED): the percentage column."""
    return F(figure, 10 ** EXPONENT[c]) * inr_per(c, 'mid') * 100


def today(paise: int, row: str, side: str, c: str) -> dict:
    """What the code does today at this site, for the report's before-and-after (server/home-currency.ts fromRupeeFigure: the
    figure cut to thousandths of a smallest unit first, then two significant figures; thresholdIn down, floorIn up, the opening
    figures to the nearest; at the recorded mid, no tenth, no band). The desk fee is charged in rupees only today."""
    if c == 'INR':
        return {'figure': str(paise), 'how': 'the rupee figure'}
    if row == 'desk-fee':
        return {'figure': None, 'how': 'charged in rupees only: the desk changes rupees and one other currency'}
    if row in CHAIN_ROWS:
        return {'figure': str(chain_carry(paise, c)), 'how': 'carried at the genesis ratios, rounded down, in the token\'s base units'}
    x = exact_minor(paise, c, 'mid')
    cut = F(floor(x * 1000), 1000)  # trunc to three decimals of one smallest unit, as fromRupeeFigure does
    mode = 'nearest' if row == 'default-floor' else ('down' if side == 'limit' else 'up')
    if floor(cut) < 1:
        fig = 0 if mode == 'down' else 1
    else:
        s = step_of(cut)
        fig = (floor(cut / s) if mode == 'down' else ceil(cut / s) if mode == 'up' else half_away(cut / s)) * s
    return {'figure': str(fig), 'how': f'fromRupeeFigure {mode}, at the recorded mid'}


def chain_carry(paise: int, c: str) -> int:
    """shared/chain-assets.ts fromInr: paise / (10^2 * 84) tUSD, times perUsd(c) * 10^decimals(c), rounded down."""
    return floor(F(paise) / (100 * F(GENESIS_PER_USD['INR'])) * F(GENESIS_PER_USD[c]) * 10 ** TOKEN_DECIMALS[c])


def main() -> None:
    rows = []
    for rid, side, paise, where in ROWS:
        per = {}
        for c in CURRENCIES:
            fig, x, step = rule(paise, side, c)
            v = value_paise(fig, c)
            entry = {'figure': str(fig), 'exact': frac(x), 'step': str(step), 'valuePaise': frac(v), 'percentOfRupee': f'{float(v / paise) * 100:.2f}', 'today': today(paise, rid, side, c)}
            if c == 'AED':
                entry['atThePeg'] = {end: str(rule(paise, side, c, aed=AED_PEG[end])[0]) for end in ('limit', 'minimum')}
            if rid in CHAIN_ROWS:
                row_raw = fig * 10 ** (TOKEN_DECIMALS[c] - EXPONENT[c])
                carry = chain_carry(paise, c)
                entry['token'] = {'rowRaw': str(row_raw), 'genesisRaw': str(carry), 'carried': str(min(row_raw, carry))}
            per[c] = entry
        rows.append({'id': rid, 'side': side, 'inrPaise': str(paise), 'where': where, 'figures': per})

    out = {
        'what': 'The protective table, version 1 (ADR-5 decision 9, A5), worked out with exact fractions outside the application.',
        'script': 'apps/qed-demo/server/protective-table.r17-exchange.py',
        'date': '2026-12-10',
        'set': {'name': 'the recorded set of 18 Nov 2026 (server/fx-rates.ts)', 'fbilRupeesPerUnit': FBIL, 'usdPerBhd': USD_PER_BHD, 'perUsd': PER_USD, 'synthetic': SYNTHETIC, 'hkdBand': HKD_BAND, 'aedPeg': AED_PEG, 'exponent': EXPONENT},
        'chain': {'tokenDecimals': TOKEN_DECIMALS, 'genesisPerUsd': GENESIS_PER_USD},
        'rows': rows,
    }
    script_sha = hashlib.sha256(open(os.path.abspath(__file__), 'rb').read()).hexdigest()
    out['scriptSha256'] = script_sha
    with open(OUT, 'w') as f:
        json.dump(out, f, indent=1)
        f.write('\n')

    # the table, printed
    print(f'protective table version 1 at the recorded set of 18 Nov 2026; script sha256 {script_sha}')
    print(f'{"row":<24} {"side":<8} ' + ' '.join(f'{c:>12}' for c in CURRENCIES))
    for r in rows:
        print(f'{r["id"]:<24} {r["side"]:<8} ' + ' '.join(f'{int(r["figures"][c]["figure"]) / 10 ** EXPONENT[c]:>12,.{EXPONENT[c]}f}' for c in CURRENCIES))
    print('\npercent of the rupee figure at the recorded mid:')
    for r in rows:
        print(f'{r["id"]:<24} {r["side"]:<8} ' + ' '.join(f'{r["figures"][c]["percentOfRupee"]:>12}' for c in CURRENCIES))
    print('\nchanges from today (row figure against today\'s code at the same site), in smallest units:')
    for r in rows:
        for c in CURRENCIES:
            t = r['figures'][c]['today']['figure']
            f = r['figures'][c]['figure'] if r['id'] not in CHAIN_ROWS else r['figures'][c]['token']['carried']
            if t is not None and t != f:
                print(f'   {r["id"]:<24} {c}: today {t} -> table {f}')
    moved = [(r['id'], e) for r in rows for e in ('limit', 'minimum') if r['figures']['AED']['atThePeg'][e] != r['figures']['AED']['figure']]
    print(f'\nAED rows that would move at the peg\'s ends (3.672, 3.673) instead of 3.6725: {moved if moved else "none"}')
    print(f'wrote {OUT}')


if __name__ == '__main__':
    main()
