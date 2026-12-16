/**
 * Every port of ADR-3's table, in one list (ADR-3 section 2). A new port is a file here, its `PORT` listed below, and its row in
 * the table of docs/handoff/r17/ADR-3-adapters.md; server/ports/ports.test.ts fails until all three agree.
 */
import type { PortDef } from './common.ts'
import { PORT as identity } from './identity.ts'
import { PORT as screening } from './screening.ts'
import { PORT as bankLink } from './bank-link.ts'
import { PORT as payments } from './payments.ts'
import { PORT as mandate } from './mandate.ts'
import { PORT as crossBorder } from './cross-border.ts'
import { PORT as card } from './card.ts'
import { PORT as broker } from './broker.ts'
import { PORT as exchange } from './exchange.ts'
import { PORT as marketData } from './market-data.ts'
import { PORT as escrow } from './escrow.ts'
import { PORT as paidServices } from './paid-services.ts'
import { PORT as keyCustody } from './key-custody.ts'
import { PORT as message } from './message.ts'
import { PORT as statement } from './statement.ts'
import { PORT as travelRule } from './travel-rule.ts'
import { PORT as calendar } from './calendar.ts'

/** The port file for each id (the scan reads each file's interface). */
export const PORT_FILES: Readonly<Record<string, string>> = {
  identity: 'identity.ts', screening: 'screening.ts', 'bank-link': 'bank-link.ts', payments: 'payments.ts', mandate: 'mandate.ts', 'cross-border': 'cross-border.ts', card: 'card.ts',
  broker: 'broker.ts', exchange: 'exchange.ts', 'market-data': 'market-data.ts', escrow: 'escrow.ts', 'paid-services': 'paid-services.ts', 'key-custody': 'key-custody.ts',
  message: 'message.ts', statement: 'statement.ts', 'travel-rule': 'travel-rule.ts', calendar: 'calendar.ts',
}
export const PORTS: readonly PortDef[] = [identity, screening, bankLink, payments, mandate, crossBorder, card, broker, exchange, marketData, escrow, paidServices, keyCustody, message, statement, travelRule, calendar]
export const portById = (id: string): PortDef | undefined => PORTS.find((p) => p.id === id)
