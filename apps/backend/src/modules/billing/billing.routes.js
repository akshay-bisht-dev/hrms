// @ts-check
import { Router } from 'express';
import { CheckoutBody } from '@hrms/shared/schemas/billing';
import { db } from '../../lib/db.js';
import { platformDb } from '../../lib/db.js';
import { validate } from '../../middleware/validate.js';
import { registry } from '../../openapi/registry.js';

const BASE = '/api/v1/billing';
const doc = (
  /** @type {string} */ method,
  /** @type {string} */ path,
  /** @type {string} */ summary,
  extra = {},
) =>
  registry.registerPath({
    method: /** @type {any} */ (method),
    path: `${BASE}${path}`,
    tags: ['Billing'],
    summary,
    responses: { 200: { description: 'OK' } },
    ...extra,
  });
doc('get', '/plans', 'Public plans and prices (per employee)');
doc('get', '', 'Your plan, status, subscription, invoices and usage (subscription.manage)');
doc('post', '/checkout', 'Start a hosted checkout for a plan', {
  request: { body: { content: { 'application/json': { schema: CheckoutBody } } } },
});
doc('post', '/portal', 'Open the hosted billing portal (payment methods, invoices, cancellation)');
doc('post', '/webhooks/stripe', 'Stripe webhook (signed; idempotent per event)');

/**
 * @param {{ access: any, billing: ReturnType<typeof import('./billing.service.js').createBillingService> }} deps
 */
export function billingRouter({ access, billing }) {
  const r = Router();
  const manage = access.permission('subscription.manage');
  void db;
  r.get('/plans', access.public(), async (_req, res) => {
    const plans = await platformDb().plan.findMany({
      where: { isPublic: true },
      include: { planPrices: true },
      orderBy: { code: 'asc' },
    });
    res.set('Cache-Control', 'public, max-age=300').json({
      data: plans.map((p) => ({
        code: p.code,
        name: p.name,
        maxEmployees: p.maxEmployees,
        features: p.features,
        prices: p.planPrices.map((x) => ({
          currency: x.currency,
          interval: x.interval,
          unitAmount: x.unitAmount.toFixed(4),
        })),
      })),
    });
  });
  r.get('/', manage, async (_req, res) =>
    res.set('Cache-Control', 'no-store').json(await billing.overview()),
  );
  r.post('/checkout', manage, validate({ body: CheckoutBody }), async (req, res) =>
    res.json(await billing.checkout(req.body)),
  );
  r.post('/portal', manage, async (_req, res) => res.json(await billing.portal()));
  r.post('/webhooks/stripe', access.public(), async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    res.json(await billing.webhook(raw, req.get('stripe-signature') ?? undefined));
  });
  return r;
}
