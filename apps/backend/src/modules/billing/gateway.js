// @ts-check
/**
 * Payment gateway behind a small interface, so another provider can be added later. Stripe is the first.
 * Card data never touches our servers: people pay on Stripe's hosted Checkout and manage cards in the hosted
 * customer portal. Webhooks are verified with the endpoint's signing secret before anything is read.
 */
import Stripe from 'stripe';
import { D } from '@hrms/payroll/money';
import { AppError } from '../../lib/errors.js';
import { minorUnits } from './lifecycle.js';

/**
 * @typedef {{
 *   configured: boolean,
 *   createCustomer: (o: { name: string, email: string, tenantId: string }) => Promise<string>,
 *   checkout: (o: { customerId: string, tenantId: string, planId: string, planName: string, currency: string, interval: 'MONTH' | 'YEAR',
 *                   unitAmount: string, providerPriceId: string | null, seats: number, successUrl: string, cancelUrl: string }) => Promise<string>,
 *   portal: (o: { customerId: string, returnUrl: string }) => Promise<string>,
 *   updateSeats: (subscriptionId: string, seats: number) => Promise<void>,
 *   parseWebhook: (raw: Buffer, signature: string | undefined) => any,
 * }} Gateway
 */

/** Amount string (e.g. "6.0000") to the provider's integer minor units. @param {string} amount @param {string} currency */
export function toMinor(amount, currency) {
  const units = minorUnits(currency);
  return new D(amount).times(new D(10).pow(units)).toDecimalPlaces(0, D.ROUND_HALF_UP).toNumber();
}
/** Integer minor units to a 4-decimal amount string. @param {number} minor @param {string} currency */
export function fromMinor(minor, currency) {
  return new D(minor).dividedBy(new D(10).pow(minorUnits(currency))).toFixed(4);
}

/**
 * @param {{ secretKey?: string, webhookSecret?: string, client?: any }} cfg  `client` lets tests pass a fake Stripe.
 * @returns {Gateway}
 */
export function createStripeGateway({ secretKey, webhookSecret, client }) {
  const stripe =
    client ?? (secretKey ? new Stripe(secretKey, { maxNetworkRetries: 2, timeout: 20_000 }) : null);
  const need = () => {
    if (!stripe)
      throw new AppError(
        503,
        'billing_unavailable',
        'Online payment is not set up yet. Contact support to subscribe.',
      );
    return stripe;
  };
  return {
    configured: Boolean(stripe),
    async createCustomer({ name, email, tenantId }) {
      const c = await need().customers.create(
        { name, email, metadata: { tenantId } },
        { idempotencyKey: `customer-${tenantId}` },
      );
      return c.id;
    },
    async checkout(o) {
      const price = o.providerPriceId
        ? { price: o.providerPriceId }
        : {
            price_data: {
              currency: o.currency.toLowerCase(),
              unit_amount: toMinor(o.unitAmount, o.currency),
              recurring: { interval: o.interval === 'YEAR' ? 'year' : 'month' },
              product_data: { name: `Workforce HRMS ${o.planName} (per employee)` },
            },
          };
      const s = await need().checkout.sessions.create({
        mode: 'subscription',
        customer: o.customerId,
        client_reference_id: o.tenantId,
        line_items: [{ ...price, quantity: o.seats }],
        subscription_data: { metadata: { tenantId: o.tenantId, planId: o.planId } },
        metadata: { tenantId: o.tenantId, planId: o.planId },
        success_url: o.successUrl,
        cancel_url: o.cancelUrl,
        allow_promotion_codes: false,
      });
      return s.url;
    },
    async portal({ customerId, returnUrl }) {
      const s = await need().billingPortal.sessions.create({ customer: customerId, return_url: returnUrl });
      return s.url;
    },
    async updateSeats(subscriptionId, seats) {
      const sub = await need().subscriptions.retrieve(subscriptionId);
      const item = sub.items.data[0];
      await need().subscriptions.update(subscriptionId, {
        items: [{ id: item.id, quantity: seats }],
        proration_behavior: 'create_prorations',
      });
    },
    parseWebhook(raw, signature) {
      if (!webhookSecret) throw new AppError(503, 'webhooks_unavailable', 'Webhooks are not configured');
      if (!signature) throw new AppError(400, 'invalid_signature', 'Missing signature');
      try {
        // Verified against the raw bytes; the signature includes a timestamp (5-minute tolerance) to stop replays.
        return (stripe ?? new Stripe('sk_test_unused')).webhooks.constructEvent(
          raw,
          signature,
          webhookSecret,
        );
      } catch {
        throw new AppError(400, 'invalid_signature', 'Webhook signature could not be verified');
      }
    },
  };
}
