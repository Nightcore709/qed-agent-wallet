/**
 * The production length of each security wait, in ONE place (R17, M3). The code that applies a wait (passkeys.ts, records.ts, fx.ts, owner.ts) and the
 * rule that refuses a setting that weakens it (server/mode.ts) read these numbers, so the two cannot disagree. Seconds.
 */
export const PRODUCTION_WAIT_SEC = {
  /** a change that lowers protection (QED_PROTECTION_DELAY_SEC) */ protection: 72 * 3600,
  /** a recovery before a new passkey may be added (QED_RECOVERY_DELAY_SEC) */ recovery: 72 * 3600,
  /** the limit on a passkey just added (QED_COOL_OFF_SEC) */ coolOff: 24 * 3600,
  /** a deletion request (QED_DELETION_DELAY_SEC) */ deletion: 7 * 86_400,
  /** how long a quote lasts (QED_QUOTE_TTL_SEC): a LONGER life is the weaker side */ quoteTtl: 60,
  /** a payment to a new payee (QED_NEW_PAYEE_HOLD_SEC; new-payee.ts holds hours, 24 by default) */ newPayeeHold: 24 * 3600,
} as const
