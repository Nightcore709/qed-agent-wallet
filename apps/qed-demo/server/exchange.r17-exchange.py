"""The independent oracle of R17's exchange lane for THE EXCHANGE FOR EVERY HOME (ADR-5 decisions 3 and 5, A3, A8; the brief's step 4).

Run from the worktree root (absolute path: `uv run --directory` moves into envs/quant first):
  uv run --directory <repo>/envs/quant python "$PWD/apps/qed-demo/server/exchange.r17-exchange.py"
It writes exchange.r17-exchange.20261210.json beside itself.

NOTHING here imports, runs or reads the application; the inputs are typed (the test holds them equal to the application's own).

THE RULE of one conversion between a household's HOME currency and ONE other currency:
  1. The reference, in home units for ONE unit of the other, from the one recorded set: for a rupee household its MIDDLE (what the rupee
     desk prices today: A3 keeps the Hong Kong dollar as it is there, and the dirham's peg changes a label only); for any other home,
     the END against the household (A3: a new use takes the edge tighter for it): the most home money per unit when it BUYS the other
     currency, the least when it SELLS it.
  2. One spread: the LARGER of the two currencies' tiers (decision 5; the rupee's tier is nought), moved against the household.
  3. Stated to NINE significant figures, rounded against the household (up when it buys, down when it sells).
  4. The amount converted ONCE at the stated rate: what the household pays rounded up, what it receives rounded down.
  5. The fee: the protective table's desk fee in the home currency (charged apart; rounded up, no synthetic tenth: a price).
"""
import hashlib
import json
import os
from fractions import Fraction as F

DATE = '20261210'
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, f'exchange.r17-exchange.{DATE}.json')

# R17 G-RATES (14 Dec 2026): the ONE recorded set is the European Central Bank's euro reference rates of 9 Dec 2026 (units for one euro:
# USD 1.088, JPY 175.38, GBP 0.8339, INR 100.6385). Rupees per ONE unit as exact fractions: the rupee's entry over the currency's
# (100.6385 / 1.088 = 1006385/10880; / 0.8339 = 1006385/8339; / 175.38 = 1006385/1753800). The name FBIL below is the earlier set's;
# it is kept so that the output's keys stay as they were.
FBIL = {'USD': '1006385/10880', 'GBP': '1006385/8339', 'EUR': '100.6385', 'JPY': '1006385/1753800'}
USD_PER_BHD = '2.659'
AED_PER_USD = {'low': '3.672', 'high': '3.673', 'mid': '3.6725'}
HKD_PER_USD = {'low': '7.75', 'high': '7.85', 'mid': '7.8455'}
SYNTHETIC_PER_USD = {'SGD': '1.30', 'CNY': '6.65', 'CNH': '6.66'}
EXPONENT = {'INR': 2, 'USD': 2, 'EUR': 2, 'GBP': 2, 'AED': 2, 'SGD': 2, 'JPY': 0, 'BHD': 3, 'CNY': 2, 'CNH': 2, 'HKD': 2}
TIER_BPS = {'INR': 0, 'USD': 50, 'EUR': 50, 'GBP': 50, 'JPY': 50, 'AED': 75, 'SGD': 75, 'BHD': 75, 'CNY': 75, 'CNH': 75, 'HKD': 75}   # server/fx.ts DESK.spreadBps
FEE = {'INR': 5000, 'USD': 55, 'EUR': 50, 'GBP': 42, 'AED': 199, 'SGD': 71, 'JPY': 88, 'BHD': 204, 'CNY': 360, 'CNH': 361, 'HKD': 425}  # the protective table's desk-fee row, VERSION 2 at the ECB's set (R17 G-RATES; O-18: up to the smallest unit)
CURRENCIES = list(EXPONENT)
SIG = 9
USD = F(FBIL['USD'])


def floor(x: F) -> int:
    return x.numerator // x.denominator


def ceil(x: F) -> int:
    return -((-x.numerator) // x.denominator)


def frac(x: F) -> str:
    return f'{x.numerator}/{x.denominator}' if x.denominator != 1 else str(x.numerator)


def magnitude(x: F) -> int:
    e = 0
    while x >= 10:
        x /= 10
        e += 1
    while x < 1:
        x *= 10
        e -= 1
    return e


def sig(x: F, up: bool) -> F:
    places = SIG - 1 - magnitude(x)
    n = ceil(x * F(10) ** places) if up else floor(x * F(10) ** places)
    if n >= 10 ** SIG:
        places -= 1
        n = ceil(x * F(10) ** places) if up else floor(x * F(10) ** places)
    return F(n) / F(10) ** places


def rupees(c: str, end: str) -> F:
    """Rupees for ONE unit of c at 'mid', 'low' (fewest rupees) or 'high' (most)."""
    if c == 'INR':
        return F(1)
    if c in FBIL:
        return F(FBIL[c])
    if c == 'BHD':
        return USD * F(USD_PER_BHD)
    if c == 'AED':
        return USD / F(AED_PER_USD['mid' if end == 'mid' else 'high' if end == 'low' else 'low'])
    if c == 'HKD':
        return USD / F(HKD_PER_USD['mid' if end == 'mid' else 'high' if end == 'low' else 'low'])
    return USD / F(SYNTHETIC_PER_USD[c])


def quote(home: str, other: str, owner_buys: bool, fixed: str, amount: int) -> dict:
    """One conversion: `fixed` is 'other' or 'home', `amount` in that currency's smallest units."""
    if home == 'INR':
        ref = rupees(other, 'mid') / rupees(home, 'mid')
    elif owner_buys:   # the most home money per unit of the other: the other at its high end, home at its low end
        ref = rupees(other, 'high') / rupees(home, 'low')
    else:
        ref = rupees(other, 'low') / rupees(home, 'high')
    spread = max(TIER_BPS[home], TIER_BPS[other])
    moved = ref * F(10_000 + (spread if owner_buys else -spread), 10_000)
    stated = sig(moved, owner_buys)
    eh, eo = EXPONENT[home], EXPONENT[other]
    if fixed == 'other':
        o = amount
        h_exact = F(o, 10 ** eo) * stated * 10 ** eh
        h = ceil(h_exact) if owner_buys else floor(h_exact)
    else:
        h = amount
        o_exact = F(h, 10 ** eh) / stated * 10 ** eo
        o = floor(o_exact) if owner_buys else ceil(o_exact)
    return {'home': home, 'other': other, 'ownerBuys': owner_buys, 'fixed': fixed, 'amount': str(amount), 'reference': frac(ref), 'spreadBps': spread,
            'stated': frac(stated), 'homeMinor': str(h), 'otherMinor': str(o), 'feeMinor': str(FEE[home])}


CASES = [
    ('INR', 'USD', True, 'other', 100_000),     # the rupee desk's own case: INR pays for USD 1,000.00
    ('INR', 'JPY', False, 'other', 159_310),    # the rupee desk sells yen
    ('INR', 'HKD', True, 'other', 100_000),     # a rupee home keeps the HKMA observation (A3: as it is)
    ('USD', 'EUR', True, 'other', 100_000),     # a dollar home buys euros: a cross of one set, one tier of 50
    ('USD', 'EUR', False, 'other', 100_000),    # and sells them
    ('USD', 'JPY', True, 'other', 159_310),     # A11's yen, bought by a dollar home
    ('USD', 'BHD', False, 'home', 100_000),     # a dollar home sells dinars for USD 1,000.00 exactly
    ('USD', 'INR', False, 'other', 1_000_000),  # a dollar home sells rupees 10,000.00: the rupee leg (the remittance count)
    ('GBP', 'HKD', True, 'other', 100_000),     # a pound home buys HKD at the band's dearer edge, the larger tier (75)
    ('AED', 'USD', False, 'other', 10_000),     # a dirham home sells USD 100.00 at the peg's less favourable end
    ('AED', 'USD', True, 'home', 100_000),      # a dirham home spends AED 1,000.00 on dollars
    ('HKD', 'INR', True, 'other', 1_000_000),   # a Hong Kong dollar home buys rupees 10,000.00
    ('BHD', 'JPY', True, 'other', 100_000),     # the dinar and the yen (homes once step 6 opens them): pricing only
    ('JPY', 'USD', False, 'home', 1_000_000),   # a yen home sells dollars to receive exactly JPY 1,000,000 (pricing only)
]


def main() -> None:
    quotes = [quote(*c) for c in CASES]
    spreads = {f'{a}/{b}': max(TIER_BPS[a], TIER_BPS[b]) for i, a in enumerate(CURRENCIES) for b in CURRENCIES[i + 1:]}
    # a round trip never returns more than it took: home -> other -> home, both legs at this rule, for every ordered pair and three sizes
    trips = []
    for h in CURRENCIES:
        for o in CURRENCIES:
            if h == o or {h, o} == {'CNY', 'CNH'}:
                continue
            for amount in (1, 1_000, 10 ** (EXPONENT[h] + 5)):
                buy = quote(h, o, True, 'home', amount)
                got = int(buy['otherMinor'])
                back = quote(h, o, False, 'other', got) if got > 0 else {'homeMinor': '0'}
                trips.append({'home': h, 'other': o, 'start': str(amount), 'end': back['homeMinor']})
    out = {
        'what': 'Executable quotes of the exchange for every home (ADR-5 decisions 3, 5; A3, A8), worked out with exact fractions outside the application.',
        'script': 'apps/qed-demo/server/exchange.r17-exchange.py', 'date': '2026-12-10',
        'inputs': {'fbilRupeesPerUnit': FBIL, 'usdPerBhd': USD_PER_BHD, 'aedPerUsd': AED_PER_USD, 'hkdPerUsd': HKD_PER_USD, 'syntheticPerUsd': SYNTHETIC_PER_USD, 'exponent': EXPONENT, 'tierBps': TIER_BPS, 'feeMinor': FEE, 'significantFigures': SIG},
        'spreads': spreads, 'quotes': quotes, 'roundTrips': trips,
    }
    out['scriptSha256'] = hashlib.sha256(open(os.path.abspath(__file__), 'rb').read()).hexdigest()
    with open(OUT, 'w') as f:
        json.dump(out, f, indent=1)
        f.write('\n')
    print(f'exchange oracle; script sha256 {out["scriptSha256"]}; {len(spreads)} pair spreads; {len(trips)} round trips')
    for q in quotes:
        print(f"  {q['home']} home {'buys' if q['ownerBuys'] else 'sells'} {q['other']}: fixed {q['fixed']} {q['amount']} -> home {q['homeMinor']}, other {q['otherMinor']}, spread {q['spreadBps']}, stated {float(F(q['stated'])):.9g}")
    profit = [t for t in trips if int(t['end']) > int(t['start'])]
    print(f'round trips that returned more than they took: {len(profit)}')
    print(f'wrote {OUT}')


if __name__ == '__main__':
    main()
