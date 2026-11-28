// @ts-check
/**
 * Billing lifecycle rules (pure).
 *
 *   TRIAL ──checkout──▶ ACTIVE ──payment fails──▶ PAST_DUE ──grace ends──▶ SUSPENDED
 *     │                   ▲                          │                        │
 *     └──trial ends──▶ SUSPENDED ◀───────────────────┘        paid ──▶ ACTIVE ◀┘
 *   subscription ends ──▶ CANCELLED
 *
 * Effects (enforced in the access middleware and the device guard): TRIAL, ACTIVE and PAST_DUE work normally
 * (PAST_DUE shows a warning); SUSPENDED and CANCELLED can sign in, read and export their data, and pay, but
 * cannot change anything; the desktop app and background jobs stop for them.
 */

/** Our subscription status for a Stripe subscription status. @param {string} s */
export function subscriptionStatus(s) {
  switch (s) {
    case 'active':
      return 'ACTIVE';
    case 'trialing':
      return 'TRIALING';
    case 'past_due':
    case 'unpaid':
      return 'PAST_DUE';
    case 'canceled':
      return 'CANCELLED';
    default:
      return 'INCOMPLETE'; // incomplete, incomplete_expired, paused
  }
}

/**
 * The company status a subscription status leads to (null = leave it as it is).
 * @param {string} current company status @param {string} sub our subscription status
 */
export function tenantStatusFor(current, sub) {
  if (sub === 'ACTIVE' || sub === 'TRIALING') return 'ACTIVE';
  if (sub === 'PAST_DUE') return current === 'SUSPENDED' ? 'SUSPENDED' : 'PAST_DUE';
  if (sub === 'CANCELLED') return 'CANCELLED';
  return null; // INCOMPLETE: checkout not finished; nothing changes
}

/**
 * What the daily sweep does with a company (null = nothing).
 * @param {{ status: string, trialEndsAt: Date | null, pastDueSince: Date | null, hasActiveSubscription: boolean }} t
 * @param {Date} now @param {number} graceDays
 * @returns {{ status: 'SUSPENDED', reason: string } | null}
 */
export function sweepDecision(t, now, graceDays) {
  if (t.status === 'TRIAL' && !t.hasActiveSubscription && t.trialEndsAt && t.trialEndsAt < now)
    return { status: 'SUSPENDED', reason: 'The free trial ended. Choose a plan to continue.' };
  if (
    t.status === 'PAST_DUE' &&
    t.pastDueSince &&
    now.getTime() - t.pastDueSince.getTime() > graceDays * 86_400_000
  )
    return { status: 'SUSPENDED', reason: 'A payment is overdue. Update the payment method to continue.' };
  return null;
}

/** Statuses that may change data. */
export const WRITABLE = new Set(['TRIAL', 'ACTIVE', 'PAST_DUE']);

/** Minor units per currency (ISO 4217) for the currencies we price in; default 2. @param {string} c */
export const minorUnits = (c) => ({ JPY: 0, KRW: 0, KWD: 3, BHD: 3, OMR: 3 })[c.toUpperCase()] ?? 2;
