"""The independent oracle of R17's exact-arithmetic lane (ADR-5 decision 1, A10, A11): known answers, in exact fractions.

Run from the workspace root (it writes the dated fixture beside itself and prints a summary). The path is absolute because
`uv run --directory` moves into envs/quant first:
  uv run --directory envs/quant python "$PWD/apps/qed-demo/server/conversion-oracle.r17-arith.py"

NOTHING here imports, runs or reads the application. The inputs below were typed from the recorded reference rates in
apps/qed-demo/server/fx-rates.ts as read on 10 Dec 2026 (FX_RECORDED, CBB_PEG, SYNTHETIC_CROSSES, RECORDED_REFERENCES, HKMA_USD)
and from ISO 4217's minor units. The tests (server/*.r17-arith.test.ts) first check that the application's own rates and minor
units EQUAL the inputs written into the fixture, so a changed rate fails with "run the oracle again", never with a stale answer.

Every expected value is worked out here from the RULE each site states in words, with fractions.Fraction and integer
rounding written out below; none is copied from the function it checks.
"""
import json
import os
from fractions import Fraction as F

DATE = '20261210'
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, f'conversion-oracle.r17-arith.{DATE}.json')

# ---------------------------------------------------------------------------------------------- inputs (typed, not read)
# Rupees per ONE unit. FBIL reference rates as at 1.00 pm IST on 18 Nov 2026 (FBIL quotes the yen per 100: 58.6000 / 100).
FBIL = {'USD': '93.3558', 'GBP': '123.1363', 'EUR': '102.4994', 'JPY': '0.586'}
# R17 G-RATES (14 Dec 2026): TWO DATED SETS, never mixed. FBIL's above was the one recorded set until the European Central Bank's euro
# reference rates of 9 Dec 2026 took its place (units for one euro: USD 1.088, JPY 175.38, GBP 0.8339, INR 100.6385; rupees per ONE unit
# as exact fractions, the rupee's entry over the currency's). The test's conversions run at 25 Nov 2026, when FBIL's set was in force,
# so sections 1, 2 and 4 are at FBIL's set. Sections 3 and 5 (a rupee figure in another home currency; the example history's line) are
# made by the application at THE SET IN FORCE whatever the clock says, so they are at the ECB's.
ECB = {'USD': '1006385/10880', 'GBP': '1006385/8339', 'EUR': '100.6385', 'JPY': '1006385/1753800'}
USD_PER_BHD = '2.659'            # Central Bank of Bahrain, Decree (48) of 2001, Article 1 (a fixed peg)
PER_USD = {'AED': '3.6725', 'SGD': '1.30', 'CNY': '6.65', 'CNH': '6.66', 'HKD': '7.8455'}  # units of the currency per US dollar
SYNTHETIC = ['AED', 'SGD', 'CNY', 'CNH']   # QED's own illustrative figures, labelled synthetic: never counted as money
EXPONENT = {'INR': 2, 'USD': 2, 'EUR': 2, 'GBP': 2, 'AED': 2, 'SGD': 2, 'JPY': 0, 'BHD': 3, 'CNY': 2, 'CNH': 2, 'HKD': 2}
CURRENCIES = list(EXPONENT)
# the worst case's allowance on a rupee household's balance in each currency, as measured (R17 G-RATES, 14 Dec 2026;
# server/foreign-worst.ts FOREIGN_HAIRCUTS_BPS): 12% dollar, Hong Kong dollar and dinar, 19% pound, 21% euro, 25% yen. No row: nothing counts.
HAIRCUT_BPS = {'USD': 1200, 'HKD': 1200, 'BHD': 1200, 'GBP': 1900, 'EUR': 2100, 'JPY': 2500}
SPREAD_BPS = {'USD': 50, 'EUR': 50, 'GBP': 50, 'JPY': 50, 'AED': 75, 'SGD': 75, 'BHD': 75, 'CNY': 75, 'CNH': 75, 'HKD': 75}

usd = F(FBIL['USD'])
INR_PER = {'INR': F(1), **{c: F(v) for c, v in FBIL.items()}, 'BHD': usd * F(USD_PER_BHD), **{c: usd / F(v) for c, v in PER_USD.items()}}
INR_PER_AT_T = INR_PER
usd_now = F(ECB['USD'])
INR_PER_NOW = {'INR': F(1), **{c: F(v) for c, v in ECB.items()}, 'BHD': usd_now * F(USD_PER_BHD), **{c: usd_now / F(v) for c, v in PER_USD.items()}}


# ---------------------------------------------------------------------------------------------- integer rounding, written out
def floor(x: F) -> int:
    return x.numerator // x.denominator


def ceil(x: F) -> int:
    return -((-x.numerator) // x.denominator)


def half_away(x: F) -> int:
    """To the nearest whole number, a half going away from zero."""
    return floor(x + F(1, 2)) if x >= 0 else -floor(-x + F(1, 2))


def frac(x: F) -> str:
    return f'{x.numerator}/{x.denominator}' if x.denominator != 1 else str(x.numerator)


def cross(a: str, b: str) -> F:
    """Whole units of b for one whole unit of a, through the rupee figures of the one recorded set, exactly."""
    return INR_PER[a] / INR_PER[b]


def worth(minor: int, a: str, b: str, per_unit: F | None = None) -> F:
    """`minor` smallest units of a, in smallest units of b, exactly: whole units of a, times the rate, in b's smallest units."""
    rate = cross(a, b) if per_unit is None else per_unit
    return F(minor, 10 ** EXPONENT[a]) * rate * 10 ** EXPONENT[b]


# ---------------------------------------------------------------------------------------------- 1. the one conversion
AMOUNTS = [0, 1, 2, 7, 99, 100, 101, 12_345, 100_000, 999_999, 1_234_567, 1_249_000, 987_654_321_012]
PAIRS = []
for a in CURRENCIES:
    for b in CURRENCIES:
        if a == b:
            continue
        # every pair that touches the yen (0 places) or the dinar (3), every pair with the rupee, and two crosses of two-place currencies
        if {a, b} & {'JPY', 'BHD', 'INR'} or (a, b) in [('USD', 'EUR'), ('EUR', 'USD'), ('GBP', 'HKD'), ('HKD', 'GBP')]:
            PAIRS.append((a, b))
conversion = []
for a, b in PAIRS:
    for m in AMOUNTS:
        x = worth(m, a, b)
        conversion.append({'from': a, 'to': b, 'minor': str(m), 'exact': frac(x), 'floor': str(floor(x)), 'ceil': str(ceil(x)), 'halfExpand': str(half_away(x))})

# The quantitative reviewer's figures, RECOMPUTED here (ADR-5 A11): USD 1,000.00 = JPY 159,310 = BHD 376.081; INR 10,000 = JPY 17,064 = BHD 40.284.
reviewer = {
    'usd1000_in_jpy_floor': str(floor(worth(100_000, 'USD', 'JPY'))),
    'usd1000_in_bhd_floor': str(floor(worth(100_000, 'USD', 'BHD'))),
    'inr10000_in_jpy_floor': str(floor(worth(1_000_000, 'INR', 'JPY'))),
    'inr10000_in_bhd_floor': str(floor(worth(1_000_000, 'INR', 'BHD'))),
    # what a translation that forgets both exponents gives (the fault the reviewer showed): a hundred times too many yen
    'usd1000_in_jpy_exponents_forgotten': str(floor(F(100_000) * cross('USD', 'JPY'))),
}

# ---------------------------------------------------------------------------------------------- 2. the worst case's count of a foreign balance
# Rule (server/foreign-worst.ts, in words): the balance at its reference rate in rupees, rounded down to the paisa; then less the
# allowance, rounded down. A synthetic rate counts for nothing.
counted = []
for c in ['USD', 'EUR', 'GBP', 'JPY', 'BHD', 'HKD', 'AED', 'SGD', 'CNY', 'CNH']:
    for held in [1, 99, 100_000, 159_310, 376_081, 1_234_567, 50_000_000]:
        paise = floor(worth(held, c, 'INR'))
        counted.append({'currency': c, 'held': str(held), 'atReference': str(paise),
                        'counted': '0' if c in SYNTHETIC or c not in HAIRCUT_BPS else str((paise * (10_000 - HAIRCUT_BPS[c])) // 10_000), 'synthetic': c in SYNTHETIC})

# The same with the reference moved by a stress scenario (server/stress.ts, in words): the rate times (1 + parts per million / 10^6)
# first, then the count above.
stress = []
for c in ['USD', 'JPY', 'BHD', 'HKD']:
    for held in [100_000, 1_234_567]:
        for ppm in [-200_000, -37_500, 100_000]:
            paise = floor(worth(held, c, 'INR', cross(c, 'INR') * F(1_000_000 + ppm, 1_000_000)))
            stress.append({'currency': c, 'held': str(held), 'ppm': ppm, 'counted': str((paise * (10_000 - HAIRCUT_BPS[c])) // 10_000)})

# ---------------------------------------------------------------------------------------------- 3. a rupee figure in another home currency
# Rule (server/home-currency.ts, in words): the rupee figure at the recorded rate, in the currency's own smallest units, kept to three
# decimals of one unit (cut, not rounded) for a threshold (DOWN) and an opening figure (nearest, a half up); then two significant figures
# of that. A minimum (UP) is the EXACT ceiling, with NO cut (the cut could leave it one step below the rupee figure: review, 10 Dec 2026);
# never less than 0 (down) or 1 (up, nearest).
def two_figures(paise: int, c: str):
    exact = worth(paise, 'INR', c)                       # in c's smallest units
    kept = F(floor(exact * 1000), 1000)                  # three decimals of one smallest unit, cut
    digits = len(str(floor(kept))) if kept >= 1 else 1
    step = 10 ** max(0, digits - 2)
    down = max(0, floor(kept / step) * step)
    up = max(1, ceil(exact / step) * step)                # exact: never lower in value than the rupee figure
    up_with_the_cut = max(1, ceil(kept / step) * step)    # the earlier arithmetic, for the record
    nearest = max(1, floor(kept / step + F(1, 2)) * step)
    return {'currency': c, 'paise': str(paise), 'down': str(down), 'up': str(up), 'nearest': str(nearest),
            'upWithTheCut': str(up_with_the_cut), 'exact': frac(exact)}


INR_PER = INR_PER_NOW   # section 3 is at the set in force (the ECB's)
RUPEE_FIGURES = [1, 37, 99, 100, 101, 5_000, 10_000, 12_345, 100_000, 999_999, 1_000_000, 7_000_000, 12_000_000, 30_000_000, 50_000_000, 80_000_000, 200_000_000, 99_999_999_999]
from_rupee = [two_figures(p, c) for c in CURRENCIES if c != 'INR' for p in RUPEE_FIGURES]
# the figures where the earlier cut left a minimum one step LOW (found by the review's exhaustive search over INR 1 to 1,00,000, and recomputed here)
# R17 G-RATES: the figures are the set's own, so they are searched again at the ECB's set: the FIRST such rupee figure for each currency
def first_near_step(c: str) -> int:
    for p in range(1, 100_001):
        t = two_figures(p, c)
        if t['up'] != t['upWithTheCut']:
            return p
    raise SystemExit(f'no rupee figure up to INR 1,00,000 leaves {c} one step low')


near_step = [two_figures(first_near_step(c), c) for c in ['USD', 'BHD', 'EUR', 'GBP', 'AED', 'HKD']]
# exact halves (a tie is rounded UP, a half up: a change to half-even is caught). Found by search; the floor of the figure is EVEN, where half-even differs.
half_figures = []
for c in CURRENCIES:
    if c == 'INR':
        continue
    unit = worth(1, 'INR', c)            # smallest units of c for one paisa
    n = 0
    for sdig in range(0, 9):             # the step is 10^sdig (two significant figures of a figure with sdig + 2 digits)
        for j in range(1, 40_000, 2):    # an exact half of a step: (j/2) * 10^sdig, with j odd
            exact = F(j * 10 ** sdig, 2)
            p = exact / unit
            if p.denominator != 1 or p < 1 or len(str(floor(exact))) - 2 != max(sdig, 0) or floor(exact / 10 ** sdig) % 2:
                continue
            half_figures.append(two_figures(int(p), c)); n += 1
            break
        if n == 2:
            break

INR_PER = INR_PER_AT_T   # back to the set in force at the test's instant

# ---------------------------------------------------------------------------------------------- 4. the desk's price
# Rule (server/fx.ts ROUNDING_RULE, in words): the rate is the reference moved by the spread against the owner and stated to six places,
# rounded against the owner (up when the owner buys the other currency, down when they sell it). The amount is then converted once at
# that stated rate to the currency's smallest unit: what the owner pays is rounded up, what they receive is rounded down.
def price(home: str, foreign: str, owner_buys_foreign: bool, fixed_foreign: bool, amount: int, bps: int):
    mid = cross(foreign, home)                                             # home units for one foreign unit
    moved = mid * F(10_000 + (bps if owner_buys_foreign else -bps), 10_000)
    micro = ceil(moved * 10 ** 6) if owner_buys_foreign else floor(moved * 10 ** 6)
    stated = F(micro, 10 ** 6)
    if fixed_foreign:
        fx = amount
        x = worth(fx, foreign, home, stated)
        hm = ceil(x) if owner_buys_foreign else floor(x)                   # the owner pays home (up) or receives home (down)
    else:
        hm = amount
        x = worth(hm, home, foreign, 1 / stated)
        fx = floor(x) if owner_buys_foreign else ceil(x)                   # the owner receives foreign (down) or pays foreign (up)
    return {'home': home, 'foreign': foreign, 'sell': home if owner_buys_foreign else foreign, 'buy': foreign if owner_buys_foreign else home,
            'fixed': ('buy' if fixed_foreign else 'sell') if owner_buys_foreign else ('sell' if fixed_foreign else 'buy'),
            'amount': str(amount), 'spreadBps': bps, 'mid': frac(mid), 'micro': str(micro), 'homeMinor': str(hm), 'foreignMinor': str(fx)}


desk = []
for home, foreign in [('INR', 'USD'), ('INR', 'JPY'), ('INR', 'BHD'), ('INR', 'HKD'), ('INR', 'EUR'), ('JPY', 'USD'), ('BHD', 'USD'), ('JPY', 'BHD'), ('BHD', 'JPY'), ('USD', 'JPY')]:
    for buys in [True, False]:
        for fixed_foreign in [True, False]:
            for amount in [1, 12_345, 100_000, 7_654_321]:
                desk.append(price(home, foreign, buys, fixed_foreign, amount, SPREAD_BPS[foreign] if foreign in SPREAD_BPS else 50))

# What the spread cost against the reference mid (server/fx.ts spreadCost, in words): the distance between the home money of a fill and the
# other currency's amount at the mid, in the home currency's smallest units, to the nearest (a half away from zero).
spread_cost = []
# the fills priced above (every pair, both ways, the amount fixed on either side), and two odd sizes that land near a half
for hm, fx, home, foreign in [(int(d['homeMinor']), int(d['foreignMinor']), d['home'], d['foreign']) for d in desk if d['amount'] in ('12345', '100000')] + [(1, 2, 'INR', 'JPY'), (12_345, 49, 'INR', 'BHD')]:
    spread_cost.append({'home': home, 'foreign': foreign, 'homeMinor': str(hm), 'foreignMinor': str(fx), 'cost': str(half_away(abs(F(hm) - worth(fx, foreign, home))))})

# exact halves of the spread cost: |home - foreign at the mid| ends in exactly .5, with an even whole part (where half-even would differ). By search.
spread_half = []
for home, foreign in [('INR', 'USD'), ('INR', 'EUR'), ('INR', 'GBP'), ('INR', 'JPY'), ('INR', 'BHD'), ('JPY', 'USD'), ('BHD', 'USD'), ('USD', 'JPY'), ('JPY', 'BHD'), ('HKD', 'USD')]:
    unit = worth(1, foreign, home)       # home smallest units for one foreign smallest unit
    if unit.denominator % 2:
        continue
    n = 0
    for k in range(1, 100_000, 2):       # odd multiples of q/2: the worth ends in exactly .5
        fx = (unit.denominator // 2) * k
        x = worth(fx, foreign, home)
        if x.denominator != 2:
            continue
        for hm in (floor(x) - 3, floor(x) - 4):   # one of the two distances has an even whole part
            d = abs(F(hm) - x)
            if floor(d) % 2 == 0 and hm >= 0:
                spread_half.append({'home': home, 'foreign': foreign, 'homeMinor': str(hm), 'foreignMinor': str(fx), 'cost': str(half_away(d))}); n += 1; break
        if n == 2:
            break

# US cents an amount of another currency counts as (server/fx.ts usdCents, in words): at the two references, rounded UP (never undercounted).
usd_cents = [{'currency': c, 'minor': str(m), 'cents': str(ceil(worth(m, c, 'USD')))} for c in ['EUR', 'GBP', 'JPY', 'BHD', 'HKD', 'AED'] for m in [1, 12_345, 100_000, 159_310, 376_081]]

# ---------------------------------------------------------------------------------------------- 5. the example history's purchase abroad
# Rule (server/spending-history.ts, in words): a purchase of 40.00 in another currency (euros for a dollar household, dollars for every other).
# The rate shown on the line is the home currency for one unit of the other, to eight places, cut; it is made from the two recorded rupee
# rates AS THE SET-UP SCREEN STATES THEM (six places, a half up, shortened when exact). The home amount is the original at that shown rate,
# to the nearest smallest unit of the home currency (a half up).
def stated_six(x: F) -> F:
    return F(half_away(x * 10 ** 6), 10 ** 6)


INR_PER = INR_PER_NOW   # section 5 is at the set in force (the ECB's): the set-up rate a new household is given
example_line = []
for home in CURRENCIES:
    if home == 'INR':
        orig_ccy, per_orig, per_home = 'USD', stated_six(INR_PER['USD']), F(1)
    else:
        orig_ccy = 'EUR' if home == 'USD' else 'USD'
        per_orig, per_home = stated_six(INR_PER[orig_ccy]), stated_six(INR_PER[home])
    rate8 = floor(per_orig / per_home * 10 ** 8)
    orig = 4_000  # 40.00: the dollar and the euro both have two places
    amount = half_away(worth(orig, orig_ccy, home, F(rate8, 10 ** 8)))
    example_line.append({'home': home, 'originalCurrency': orig_ccy, 'original': str(orig), 'rate8': str(rate8), 'homeAmount': str(amount)})

fixture = {
    'what': 'Known answers for R17 exact arithmetic (ADR-5 decision 1, A10, A11), computed with exact fractions outside the application.',
    'script': 'apps/qed-demo/server/conversion-oracle.r17-arith.py', 'date': '2026-12-10',
    'inputs': {'fbilRupeesPerUnit': FBIL, 'ecbRupeesPerUnit': ECB, 'usdPerBhd': USD_PER_BHD, 'perUsd': PER_USD, 'synthetic': SYNTHETIC, 'exponent': EXPONENT, 'haircutBps': HAIRCUT_BPS, 'spreadBps': SPREAD_BPS},
    'inrPerUnit': {c: frac(INR_PER_AT_T[c]) for c in CURRENCIES if c != 'INR'},
    'reviewer': reviewer, 'conversion': conversion, 'counted': counted, 'stress': stress, 'fromRupee': from_rupee, 'nearStep': near_step, 'halfFigures': half_figures, 'spreadHalf': spread_half,
    'desk': desk, 'spreadCost': spread_cost, 'usdCents': usd_cents, 'exampleLine': example_line,
}
with open(OUT, 'w', encoding='utf-8') as f:
    json.dump(fixture, f, indent=1, sort_keys=False)
    f.write('\n')

print(f'wrote {os.path.relpath(OUT, os.path.join(HERE, "..", "..", ".."))}')
print(f'cases: conversion {len(conversion)} over {len(PAIRS)} ordered pairs; counted {len(counted)}; stress {len(stress)}; fromRupee {len(from_rupee)}; desk {len(desk)}; '
      f'spreadCost {len(spread_cost)}; usdCents {len(usd_cents)}; exampleLine {len(example_line)}; nearStep {len(near_step)}')
print('the reviewer\'s figures, recomputed:', reviewer)


def text(minor: int, c: str) -> str:
    e = EXPONENT[c]
    s = str(minor).rjust(e + 1, '0')
    return f'{c} {int(s[:len(s) - e]):,}' + (f'.{s[len(s) - e:]}' if e else '')


print('limit from INR 10,000 (two figures, down) | minimum from INR 100 (two figures, up) | value of each as % of the rupee figure')
for c in CURRENCIES:
    if c == 'INR':
        continue
    lim, mn = two_figures(1_000_000, c), two_figures(10_000, c)
    pl = F(int(lim['down'])) / worth(1_000_000, 'INR', c) * 100
    pm = F(int(mn['up'])) / worth(10_000, 'INR', c) * 100
    print(f'  {text(int(lim["down"]), c):>16} ({float(pl):6.2f}%) | {text(int(mn["up"]), c):>12} ({float(pm):6.2f}%)')
print('a minimum that the earlier cut to three decimals left BELOW the rupee figure:')
for r in near_step:
    print(f'  {r["currency"]}: INR paise {r["paise"]} is exactly {float(F(r["exact"])):.6f} smallest units; rounded "up" it is {r["up"]} (the earlier arithmetic gave {r["upWithTheCut"]})')
print(f'exact halves: {len(half_figures)} rupee figures, {len(spread_half)} spread costs')
