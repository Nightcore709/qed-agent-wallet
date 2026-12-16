"""The independent oracle of R17's exchange lane for THE PAIR TABLE (ADR-5 decision 3 with A3 and A11; the brief's step 3).

Run from the worktree root (absolute path: `uv run --directory` moves into envs/quant first):
  uv run --directory <repo>/envs/quant python "$PWD/apps/qed-demo/server/pair-table.r17-exchange.py"
It writes pair-table.r17-exchange.20261210.json beside itself.

NOTHING here imports, runs or reads the application. The inputs were TYPED from the files named beside each, as read on 10 Dec 2026;
the test (pair-table.r17-exchange.test.ts) holds the application's own inputs equal to these first, so a changed input fails there
with "run the oracle again". Every figure is worked out from the RULE in words below, with fractions.Fraction.

THE RULE (decision 3, A3): a rate between two currencies is the ratio of their rupee figures in ONE set (the recorded set of 18 Nov
2026: FBIL's four entries, one source, one date). A currency pegged to the US dollar by law is chained through the set's dollar entry
(the dinar's one figure; the dirham's two official rates). The Hong Kong dollar is a band, not a peg (A3): a new use takes the edge
against the household, and its label says the rate lies within the band. A synthetic figure is labelled synthetic (paper only). The
onshore and offshore renminbi are never converted into one another. Every rate is stated to NINE significant figures (decision 3;
the lead's finding of 10 Dec: six decimal places give about four significant figures for BHD per JPY).

Each ordered pair (base, quote) is "units of quote for ONE unit of base". Its MID uses the middle of a peg's two rates (3.6725) and,
for the Hong Kong dollar, the recorded HKMA observation (7.8455, which lies within its band); its LOW and HIGH are the ends of what the
pegs and the band allow, used against the household by the exchange (step 4).
"""
import hashlib
import json
import os
from fractions import Fraction as F

DATE = '20261210'
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, f'pair-table.r17-exchange.{DATE}.json')

# ---------------------------------------------------------------------------------------------- inputs (typed, not read)
# R17 G-RATES (14 Dec 2026): the ONE recorded set is the European Central Bank's euro reference rates of 9 Dec 2026 (units for one euro:
# USD 1.088, JPY 175.38, GBP 0.8339, INR 100.6385). Rupees per ONE unit as exact fractions: the rupee's entry over the currency's
# (100.6385 / 1.088 = 1006385/10880; / 0.8339 = 1006385/8339; / 175.38 = 1006385/1753800). The name FBIL below is the earlier set's;
# it is kept so that the output's keys stay as they were.
FBIL = {'USD': '1006385/10880', 'GBP': '1006385/8339', 'EUR': '100.6385', 'JPY': '1006385/1753800'}
USD_PER_BHD = '2.659'                                                               # server/fx-rates.ts CBB_PEG: Decree (48) of 2001
AED_PER_USD = {'low': '3.672', 'high': '3.673'}   # the Central Bank of the UAE's two official rates (research file, section 9)
AED_MIDDLE = '3.6725'                              # their middle: for labels (and the code's synthetic figure today)
HKD_PER_USD = {'low': '7.75', 'high': '7.85'}      # the Hong Kong dollar's band (ADR-5 A3)
HKD_OBSERVED = '7.8455'                            # server/fx-rates.ts HKMA_USD: one day's observation, within the band
SYNTHETIC_PER_USD = {'SGD': '1.30', 'CNY': '6.65', 'CNH': '6.66'}   # server/fx-rates.ts: QED's illustrative figures
EXPONENT = {'INR': 2, 'USD': 2, 'EUR': 2, 'GBP': 2, 'AED': 2, 'SGD': 2, 'JPY': 0, 'BHD': 3, 'CNY': 2, 'CNH': 2, 'HKD': 2}
CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'JPY', 'BHD', 'CNY', 'CNH', 'HKD']
PUBLISHED = ['USD', 'EUR', 'GBP', 'JPY']   # the set's own entries
PEGGED = ['BHD', 'AED']                    # fixed legal pegs to the US dollar
BANDED = ['HKD']
SYNTHETIC = ['SGD', 'CNY', 'CNH']
SIG = 9


# ---------------------------------------------------------------------------------------------- integer rounding, written out
def floor(x: F) -> int:
    return x.numerator // x.denominator


def ceil(x: F) -> int:
    return -((-x.numerator) // x.denominator)


def half_away(x: F) -> int:
    return floor(x + F(1, 2)) if x >= 0 else -floor(-x + F(1, 2))


def frac(x: F) -> str:
    return f'{x.numerator}/{x.denominator}' if x.denominator != 1 else str(x.numerator)


def magnitude(x: F) -> int:
    """The power of ten of x's first significant digit: 0 for 1 <= x < 10, -3 for 0.00236."""
    e = 0
    while x >= 10:
        x /= 10
        e += 1
    while x < 1:
        x *= 10
        e -= 1
    return e


def sig_text(x: F, mode: str, sig: int = SIG) -> str:
    """x stated to `sig` significant figures, rounded by `mode` ('half', 'down', 'up'), as plain decimal text."""
    e = magnitude(x)
    places = sig - 1 - e                 # decimal places that keep `sig` significant figures
    scaled = x * F(10) ** places
    n = half_away(scaled) if mode == 'half' else floor(scaled) if mode == 'down' else ceil(scaled)
    if n >= 10 ** sig:                   # rounding carried into a new digit (9.99... to 10.0): one place fewer
        places -= 1
        scaled = x * F(10) ** places
        n = half_away(scaled) if mode == 'half' else floor(scaled) if mode == 'down' else ceil(scaled)
    if places <= 0:
        return str(n * 10 ** (-places))
    s = str(n).rjust(places + 1, '0')
    return f'{s[:-places]}.{s[-places:]}'


def six_places(x: F) -> str:
    n = half_away(x * 10 ** 6)
    s = str(n).rjust(7, '0')
    return f'{s[:-6]}.{s[-6:]}'


def significant(text: str) -> int:
    digits = text.replace('.', '').lstrip('0')
    return len(digits)


# ---------------------------------------------------------------------------------------------- the one set, exactly
USD = F(FBIL['USD'])


def rupees(c: str, end: str) -> F:
    """Rupees for ONE unit of c: end 'mid', 'low' (the fewest rupees the pegs and band allow) or 'high' (the most)."""
    if c == 'INR':
        return F(1)
    if c in FBIL:
        return F(FBIL[c])
    if c == 'BHD':
        return USD * F(USD_PER_BHD)
    if c == 'AED':
        per = F(AED_MIDDLE) if end == 'mid' else F(AED_PER_USD['high'] if end == 'low' else AED_PER_USD['low'])
        return USD / per
    if c == 'HKD':
        per = F(HKD_OBSERVED) if end == 'mid' else F(HKD_PER_USD['high'] if end == 'low' else HKD_PER_USD['low'])
        return USD / per
    return USD / F(SYNTHETIC_PER_USD[c])


def kind_of(a: str, b: str) -> str:
    pair = {a, b}
    if pair == {'CNY', 'CNH'}:
        return 'refused'
    if pair & set(SYNTHETIC):
        return 'synthetic'
    if pair & set(BANDED):
        return 'band'
    if pair & set(PEGGED):
        return 'peg'
    # R17 G-RATES: the ECB's set is published against the EURO, so only a pair with the euro is the published figure; every other
    # pair of two entries (the rupee with the dollar, the dollar with the pound) is a calculation from two published figures
    if 'EUR' in pair:
        return 'published'
    return 'cross'


def main() -> None:
    pairs = []
    for a in CURRENCIES:
        for b in CURRENCIES:
            if a == b:
                continue
            kind = kind_of(a, b)
            entry = {'base': a, 'quote': b, 'kind': kind}
            if kind != 'refused':
                mid = rupees(a, 'mid') / rupees(b, 'mid')
                low = rupees(a, 'low') / rupees(b, 'high')
                high = rupees(a, 'high') / rupees(b, 'low')
                entry.update({'mid': frac(mid), 'midText': sig_text(mid, 'half'), 'low': frac(low), 'lowText': sig_text(low, 'down'), 'high': frac(high), 'highText': sig_text(high, 'up'), 'sixPlaces': six_places(mid), 'sixPlacesSignificant': significant(six_places(mid))})
            pairs.append(entry)

    def convert(minor: int, a: str, b: str, rounding: str) -> int:
        x = F(minor, 10 ** EXPONENT[a]) * rupees(a, 'mid') / rupees(b, 'mid') * 10 ** EXPONENT[b]
        return floor(x) if rounding == 'floor' else ceil(x)

    known = {
        # A11 (the quantitative review's figures, recomputed at the ECB's set): USD 1,000.00 = JPY 161,194 = BHD 376.081, rounded down
        # (JPY 159,310 at the set before it; the amount 159,310 is still converted back below, as a known answer)
        'USD100000_to_JPY_floor': str(convert(100_000, 'USD', 'JPY', 'floor')),
        'USD100000_to_BHD_floor': str(convert(100_000, 'USD', 'BHD', 'floor')),
        # and back, both directions, rounded down
        'JPY159310_to_USD_floor': str(convert(159_310, 'JPY', 'USD', 'floor')),
        'BHD376081_to_USD_floor': str(convert(376_081, 'BHD', 'USD', 'floor')),
        'JPY159310_to_BHD_floor': str(convert(159_310, 'JPY', 'BHD', 'floor')),
        'BHD376081_to_JPY_floor': str(convert(376_081, 'BHD', 'JPY', 'floor')),
        # the lead's finding 2: BHD per JPY to nine significant figures (six places give four)
        'BHD_per_JPY_9sf': sig_text(rupees('JPY', 'mid') / rupees('BHD', 'mid'), 'half'),
        'BHD_per_JPY_6dp': six_places(rupees('JPY', 'mid') / rupees('BHD', 'mid')),
        'JPY_per_BHD_9sf': sig_text(rupees('BHD', 'mid') / rupees('JPY', 'mid'), 'half'),
        'EUR100000_to_GBP_floor': str(convert(100_000, 'EUR', 'GBP', 'floor')),
        'GBP100000_to_EUR_floor': str(convert(100_000, 'GBP', 'EUR', 'floor')),
    }
    counts = {}
    for p in pairs:
        counts[p['kind']] = counts.get(p['kind'], 0) + 1

    out = {
        'what': 'The pair table at the recorded set of 18 Nov 2026 (ADR-5 decision 3, A3, A11), worked out with exact fractions outside the application.',
        'script': 'apps/qed-demo/server/pair-table.r17-exchange.py',
        'date': '2026-12-10',
        'inputs': {'fbilRupeesPerUnit': FBIL, 'usdPerBhd': USD_PER_BHD, 'aedPerUsd': AED_PER_USD, 'aedMiddle': AED_MIDDLE, 'hkdPerUsd': HKD_PER_USD, 'hkdObserved': HKD_OBSERVED, 'syntheticPerUsd': SYNTHETIC_PER_USD, 'exponent': EXPONENT, 'significantFigures': SIG},
        'counts': counts,
        'known': known,
        'pairs': pairs,
    }
    out['scriptSha256'] = hashlib.sha256(open(os.path.abspath(__file__), 'rb').read()).hexdigest()
    with open(OUT, 'w') as f:
        json.dump(out, f, indent=1)
        f.write('\n')
    print(f'pair table at the recorded set; script sha256 {out["scriptSha256"]}')
    print('kinds of the 110 ordered pairs:', counts)
    print('known answers:', json.dumps(known, indent=1))
    few = [(p['base'], p['quote'], p['sixPlaces'], p['sixPlacesSignificant']) for p in pairs if p['kind'] != 'refused' and p['sixPlacesSignificant'] < SIG]
    print(f'pairs whose six-decimal statement has fewer than {SIG} significant figures: {len(few)} (fewest: {sorted(few, key=lambda t: t[3])[:3]})')
    print(f'wrote {OUT}')


if __name__ == '__main__':
    main()
