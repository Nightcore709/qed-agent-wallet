"""The independent oracle of R17 G-RATES for THE PROTECTIVE TABLE, VERSION 2 (ADR-5 A5 and A12; the owner's decision of 14 Dec 2026).

Run from the worktree root (the path is absolute because `uv run --directory` moves into envs/quant first):
  uv run --directory <repo>/envs/quant python "$PWD/apps/qed-demo/server/protective-table-v2.r17-grates.py"
It writes protective-table-v2.r17-grates.20261214.json beside itself.

NOTHING here imports, runs or reads the application. The ECB's figures were TYPED from the row dated 2026-12-09 of the ECB's file
eurofxref-hist.csv (units of each currency for ONE euro); the other inputs are those of version 1's oracle
(protective-table.r17-exchange.py), typed again. Version 1's FIGURES are read from that oracle's own output
(protective-table.r17-exchange.20261210.json), which is not the application either. The test
(protective-table-v2.r17-grates.test.ts) holds the application's own set equal to these inputs first.

THE RULE at the new set is A5's, unchanged (see version 1's oracle). VERSION 2 IS NEVER LOOSER THAN VERSION 1 (A12: "no row of the
protective table rises on a change of set"): a limit is the SMALLER of version 1's figure and the rule at the new set; a minimum
the LARGER; a fee, a price, is the rule at the new set, and this oracle says whether that is ever below version 1's.
"""
import json
import os
from fractions import Fraction as F

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'protective-table-v2.r17-grates.20261214.json')
V1 = os.path.join(HERE, 'protective-table.r17-exchange.20261210.json')

# The ECB's euro foreign exchange reference rates, the row dated 2026-12-09: units of the currency for ONE euro.
ECB_PER_EUR = {'USD': '1.088', 'JPY': '175.38', 'GBP': '0.8339', 'INR': '100.6385'}
USD_PER_BHD = '2.659'
PER_USD = {'AED': '3.6725', 'SGD': '1.30', 'CNY': '6.65', 'CNH': '6.66', 'HKD': '7.8455'}
SYNTHETIC = ['AED', 'SGD', 'CNY', 'CNH']
HKD_BAND = {'limit': '7.75', 'minimum': '7.85'}
EXPONENT = {'INR': 2, 'USD': 2, 'EUR': 2, 'GBP': 2, 'AED': 2, 'SGD': 2, 'JPY': 0, 'BHD': 3, 'CNY': 2, 'CNH': 2, 'HKD': 2}
ROWS = [
    ('new-passkey-limit', 'limit', 1_000_000), ('step-up', 'limit', 1_000_000), ('password-free-day', 'limit', 1_000_000),
    ('new-payee-hold-above', 'limit', 1_000_000), ('chain-daily-cap', 'limit', 1_000_000), ('chain-earned-per-window', 'limit', 100_000),
    ('chain-earned-per-payer', 'limit', 25_000), ('chain-authority-base', 'limit', 1_000), ('chain-tranche-max', 'limit', 200_000),
    ('least-goal', 'minimum', 10_000), ('least-bills-cap', 'minimum', 100), ('default-floor', 'minimum', 50_000_000), ('desk-fee', 'fee', 5_000),
]


def floor(x: F) -> int:
    return x.numerator // x.denominator


def ceil(x: F) -> int:
    return -((-x.numerator) // x.denominator)


def step_of(x: F) -> int:
    return 10 ** max(0, len(str(max(floor(x), 1))) - 2)


def two_sf(x: F, side: str) -> int:
    if floor(x) < 1:
        return 1 if side == 'up' else 0
    s = step_of(x)
    return (floor(x / s) if side == 'down' else ceil(x / s)) * s


INR_PER_EUR = F(ECB_PER_EUR['INR'])
USD = INR_PER_EUR / F(ECB_PER_EUR['USD'])  # rupees for one US dollar: the rupee's entry over the dollar's


def inr_per(c: str, use: str) -> F:
    """Rupees for ONE unit of c in the ECB's set; `use`: 'limit' or 'minimum' (the Hong Kong dollar's band edge)."""
    if c == 'INR':
        return F(1)
    if c == 'EUR':
        return INR_PER_EUR
    if c in ECB_PER_EUR:
        return INR_PER_EUR / F(ECB_PER_EUR[c])
    if c == 'BHD':
        return USD * F(USD_PER_BHD)
    if c == 'HKD':
        return USD / F(HKD_BAND[use])
    return USD / F(PER_USD[c])


def rule(paise: int, side: str, c: str) -> int:
    if c == 'INR':
        return paise
    x = F(paise, 100) / inr_per(c, 'limit' if side == 'limit' else 'minimum') * 10 ** EXPONENT[c]
    if side == 'fee':
        return max(1, ceil(x))
    if c in SYNTHETIC:
        x = x * F(9, 10) if side == 'limit' else x * F(10, 9)
    return two_sf(x, 'down' if side == 'limit' else 'up')


def main() -> None:
    with open(V1, encoding='utf-8') as f:
        v1 = {r['id']: {c: int(e['figure']) for c, e in r['figures'].items()} for r in json.load(f)['rows']}
    rows, moved, held, fee_below = [], [], [], []
    for rid, side, paise in ROWS:
        per = {}
        for c in EXPONENT:
            at_new, was = rule(paise, side, c), v1[rid][c]
            fig = min(was, at_new) if side == 'limit' else max(was, at_new) if side == 'minimum' else at_new
            if side == 'fee' and at_new < was:
                fee_below.append(f'{rid} {c}')
            if fig != was:
                moved.append(f'{rid} {c} {was} to {fig}')
            elif at_new != was:
                held.append(f'{rid} {c} {was} (the rule at the new set: {at_new})')
            per[c] = {'figure': str(fig), 'ruleAtNewSet': str(at_new), 'version1': str(was)}
        rows.append({'id': rid, 'side': side, 'inrPaise': str(paise), 'figures': per})
    usd = USD
    out = {
        'what': 'The protective table, version 2 (ADR-5 A5, A12; R17 G-RATES), worked out with exact fractions outside the application.',
        'set': {'ecbPerEur': ECB_PER_EUR, 'fileDate': '2026-12-09',
                'rupeesPerUnit': {'USD': f'{usd.numerator}/{usd.denominator}', 'GBP': str(INR_PER_EUR / F(ECB_PER_EUR['GBP'])), 'EUR': ECB_PER_EUR['INR'], 'JPY': str(INR_PER_EUR / F(ECB_PER_EUR['JPY']))},
                'usdPerBhd': USD_PER_BHD, 'perUsd': PER_USD, 'synthetic': SYNTHETIC, 'hkdBand': HKD_BAND, 'exponent': EXPONENT},
        'rows': rows, 'moved': moved, 'held': held, 'feeBelowVersion1': fee_below,
    }
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(out, f, indent=1)
        f.write('\n')
    print(f'{len(moved)} figures moved, {len(held)} held at version 1, fees below version 1: {fee_below}')
    print(out['set']['rupeesPerUnit'])


main()
