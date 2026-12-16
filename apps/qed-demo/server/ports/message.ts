/**
 * Message port (ADR-3 section 2): email, SMS, push. Owned by the existing mail queue (ADR-3 section 3: at most once; a stale send is
 * marked failed), not by the outbox. `lookup` asks the provider by QED's own reference, which is how a send whose answer was lost is
 * settled without sending it again.
 */
import { definePort, type IdempotencyKey, type Keyed, type ProviderRef } from './common.ts'

export type MessageChannel = 'email' | 'sms' | 'push'
export interface MessageRequest { readonly channel: MessageChannel; readonly to: string; readonly subject: string; readonly body: string; readonly purpose: string }
export interface MessageReceipt { readonly providerRef: ProviderRef }
export interface MessageRecord { readonly providerRef: ProviderRef; readonly qedReference: IdempotencyKey | string; readonly to: string; readonly status: 'queued' | 'sent' | 'unknown' }
export interface MessagePort {
  send(req: Keyed<MessageRequest>): Promise<MessageReceipt>
  lookup(qedReference: string): Promise<MessageRecord | null>
}
export const PORT = definePort({ id: 'message', reads: ['lookup'], changes: ['send'], queued: false })
