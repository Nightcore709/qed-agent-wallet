/**
 * R17 DELTA-G D-02: household set-up's summary shows a figure only once a home currency is chosen. Before that every figure is
 * shown as "—": "₹0" on a device in New York, before any currency was chosen, was a figure in a currency nobody picked.
 */
export const setupFigure = (currency: string, x: number, money: (x: number) => string): string => (currency ? money(x) : '—')

/** What stands in the hero's place until a home currency is chosen (a bare "—" is a hollow figure); null once it is. */
export const setupHeroWait = (currency: string): string | null => (currency ? null : 'Choose your home currency and this figure fills in.')
